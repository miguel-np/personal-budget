"""Audit-only receipt and strict result contract; do not print secret or full package content."""
import datetime as dt
import hashlib
import json
import pathlib
import re
import sys
from collections import Counter

def load(path):
    if path.stat().st_size > 250 * 1024 * 1024:
        raise ValueError("report exceeds verification bound")
    return json.loads(path.read_text())

def digest(path):
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()

def validate_db(db):
    timestamp = dt.datetime.fromisoformat(db["built"].replace("Z", "+00:00"))
    age = (dt.datetime.now(dt.timezone.utc) - timestamp).total_seconds()
    if not db.get("valid") or not db["schemaVersion"].startswith("v6.") or not 0 <= age <= 86400:
        raise ValueError("DB invalid or stale")
    if not db["from"].startswith("https://grype.anchore.io/databases/") or "checksum=sha256" not in db["from"]:
        raise ValueError("unexpected DB source")
    return timestamp.isoformat()

def inventory(path, image):
    if re.fullmatch(r"sha256:[a-f0-9]{64}", image) is None:
        raise ValueError("image identity invalid")
    syft = load(path / "syft.json")
    cdx = load(path / "cdx.json")
    metadata = syft["source"]["metadata"]
    if syft["source"]["type"] != "image" or metadata["imageID"] != image:
        raise ValueError("SBOM not bound to exact image")
    if metadata["os"] + "/" + metadata["architecture"] != (path / "platform").read_text().strip():
        raise ValueError("platform mismatch")
    if cdx["bomFormat"] != "CycloneDX" or cdx["metadata"]["component"]["type"] != "container":
        raise ValueError("invalid CycloneDX SBOM")
    items, comps = syft["artifacts"], cdx["components"]
    if not items or not comps or any(not item.get("name") or not item.get("version") for item in items):
        raise ValueError("empty/incomplete SBOM")
    purls = {i["purl"] for i in items if i.get("purl")}
    cdx_purls = {i["purl"] for i in comps if i.get("purl")}
    if not purls or not purls.issubset(cdx_purls):
        raise ValueError("CycloneDX missing cataloged PURLs")
    print("INVENTORY", image, len(items), len(comps), "SYFT SHA256", digest(path / "syft.json"), "CDX SHA256", digest(path / "cdx.json"))
    print("CATALOG TYPES", json.dumps(Counter(i["type"] for i in items), sort_keys=True))
    return items

def contrast(path, image):
    trivy = load(path / "trivy.cdx.json")
    comp = trivy["metadata"]["component"]
    props = [v.get("value") for v in comp["properties"] if v.get("name") == "aquasecurity:trivy:ImageID"]
    if props != [image] or comp["type"] != "container" or trivy["bomFormat"] != "CycloneDX":
        raise ValueError("Trivy inventory identity mismatch")
    def identities(items):
        return {i["purl"].split("?")[0].split("#")[0] for i in items if i.get("purl")}
    a = identities(trivy["components"])
    b = identities(load(path / "syft.json")["artifacts"])
    if not a or not b:
        raise ValueError("missing package identities")
    print("COVERAGE", image, "trivy", len(a), "syft", len(b), "common", len(a & b), "trivy-only", len(a-b), "syft-only", len(b-a))
    # Differences are evidence to review, not suppressions.
    for title, diff in [("TRIVY_ONLY", a-b), ("SYFT_ONLY", b-a)]:
        print(title, json.dumps(Counter(i.split(":")[1].split("/")[0] for i in diff), sort_keys=True))
        print(title+"_SAMPLE", json.dumps(sorted(diff)[:40], ensure_ascii=True))

def actual_identity(path, profile):
    items = load(path / "syft.json")["artifacts"]
    src = load(path / "syft.json")["source"]["metadata"]
    if not any(i["type"] == "apk" for i in items):
        raise ValueError("missing Actual OS inventory")
    # Retain exact patched package location and unique matcher semantics.
    names = {
        "axios": "axios", "cross-spawn": "cross-spawn", "glob": "glob",
        "minimatch": "minimatch", "@isaacs/nonrecursive-glob-match":
        "minimatch/node_modules/@isaacs/nonrecursive-glob-match",
        "semver": "semver", "tar": "tar",
    }
    policy = json.loads(pathlib.Path("infrastructure/actual/approved-scan-packages.json").read_text())
    lock = json.loads(pathlib.Path("infrastructure/actual/package-lock.json").read_text())
    versions = policy["packages"] if profile == "approved" else {
        n: "1.23.0" if n == "axios" else lock["packages"]["node_modules/"+rel]["version"] for n, rel in names.items()
    }
    config = json.loads(__import__("base64").b64decode(src["config"]))
    labels = config["config"]["Labels"]
    source_sha = policy["sourceCommit"] if profile == "approved" else "fd28627d0039064fcedcc404b4ebbcf45dfa50c6"
    if labels["org.opencontainers.image.revision"] != source_sha or labels["org.opencontainers.image.version"] != "26.12.0":
        raise ValueError("Actual labels differ from reviewed identity")
    def paths(i):
        return {str(l.get("path", "")).lstrip("/") for l in i.get("locations", [])}
    for n, rel in names.items():
        wanted = "app/node_modules/"+rel+"/package.json"
        matches = [i for i in items if wanted in paths(i)]
        if len(matches) != 1 or matches[0]["name"] != n or matches[0]["version"] != versions[n]:
            raise ValueError("Actual package location mismatch: "+n)
        if n in {"minimatch", "@isaacs/nonrecursive-glob-match"} and len([i for i in items if i["name"]==n]) != 1:
            raise ValueError("Actual duplicate matcher: "+n)
    print("ACTUAL_PATCH_IDENTITY", profile, json.dumps(versions, sort_keys=True))

def result(path, image, policy, status):
    items = inventory(path, image)
    grype = load(path / "grype.json")
    db = load(path / "db.json")
    built = validate_db(db)
    used = grype["descriptor"]["db"]["status"]
    if validate_db(used) != built or used["from"] != db["from"]:
        raise ValueError("DB report does not match the scan")
    if grype.get("ignoredMatches"):
        raise ValueError("ignored findings present")
    matches = grype["matches"]
    if not isinstance(matches, list):
        raise ValueError("missing matches")
    ids = {i["id"] for i in items}
    if any(m["artifact"]["id"] not in ids for m in matches):
        raise ValueError("match not linked to exact inventory")
    counts = Counter(m["vulnerability"]["severity"] for m in matches)
    threshold_hits = sum(counts.values()) if policy == "zero" else counts["High"] + counts["Critical"]
    # Unknown severity also fails zero policy; Grype CLI may not classify it at negligible threshold.
    if status == 2 and not threshold_hits or status == 0 and policy == "high" and threshold_hits:
        raise ValueError("CLI status and reported data conflict")
    print("GRYPE", image, "DB", built, "matches", json.dumps(counts, sort_keys=True), "policy_hits", threshold_hits)
    for m in matches:
        v, a = m["vulnerability"], m["artifact"]
        fields = [v["id"], a["name"], a["version"], v["severity"], v["fix"]["state"]]
        print("FINDING", json.dumps(fields, ensure_ascii=True))
    (path / "vuln-count").write_text(str(threshold_hits))

def secret(path, image, status):
    report = load(path / "secret.json")
    if report["Metadata"]["ImageID"] != image:
        raise ValueError("secret report image identity mismatch")
    count = sum(len(r.get("Secrets") or []) for r in report.get("Results", []))
    if (status == 0) != (count == 0):
        raise ValueError("secret scan status mismatch")
    print("SECRET", image, "count", count)
    (path / "secret-count").write_text(str(count))

def main():
    mode, raw, *args = sys.argv[1:]
    path = pathlib.Path(raw)
    if mode == "inventory": inventory(path, args[0])
    elif mode == "contrast": contrast(path, args[0])
    elif mode == "actual": actual_identity(path, args[0])
    elif mode == "result": result(path, args[0], args[1], int(args[2]))
    elif mode == "secret": secret(path, args[0], int(args[1]))
    elif mode == "enforce":
        if int((path / "vuln-count").read_text()) or int((path / "secret-count").read_text()):
            raise SystemExit(1)
    else: raise ValueError("unknown audit mode")

if __name__ == "__main__":
    main()
