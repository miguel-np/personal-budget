"""Prepare a digest-preserving multi-platform OCI layout from qualified CI artifacts."""
import datetime as dt
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import zipfile

import importlib.util
import tarfile

OCI_SPEC = importlib.util.spec_from_file_location('verified_hardened_oci', Path(__file__).with_name('verify-hardened-oci.py'))
OCI_MODULE = importlib.util.module_from_spec(OCI_SPEC)
OCI_SPEC.loader.exec_module(OCI_MODULE)
verify_layout = OCI_MODULE.verify_layout

REPO = "miguel-np/personal-budget"
IMAGE = "ghcr.io/miguel-np/personal-budget-actual"
ARCHITECTURES = ("amd64", "arm64")
FILES = {"actual-hardened-oci.tar", "actual-hardened-oci-evidence.json", "actual-hardened-trivy.json",
         "actual-hardened-trivy-db.json", "actual-hardened-identity.json"}
INDEX_TYPE = "application/vnd.oci.image.index.v1+json"
MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"
SHA = re.compile(r"sha256:[a-f0-9]{64}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def json_bytes(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def utc(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def api(endpoint):
    return json.loads(subprocess.check_output(["gh", "api", endpoint]))


def main_sha():
    branch = api("repos/" + REPO + "/branches/main")
    require(branch["protected"] is True, "Main is not protected.")
    return branch["commit"]["sha"]


def successful_main_run(run, sha, workflow_id):
    require(run["head_sha"] == sha and run["head_branch"] == "main" and
            run["event"] in ("push", "workflow_dispatch") and run["workflow_id"] == workflow_id and
            run["repository"]["full_name"] == REPO and run["head_repository"]["full_name"] == REPO and
            run["status"] == "completed" and run["conclusion"] == "success",
            "A successful exact protected-main run is required.")


REQUIRED_JOBS = {
    "ci.yml": {"quality", "browser-e2e", "windows-quality", "actual-container-smoke",
               "actual-container-smoke-arm64", "native-applicability", "actual-update-acceptance",
               "actual-update-acceptance-arm64", "actual-update-acceptance-full",
               "actual-update-acceptance-full-arm64"},
    "security.yml": {"npm-audit (audit)", "npm-audit (audit:production)", "secret-scan",
                     "actual-image-scan", "dependency-and-secret-scan", "codeql"},
}



def verify_exact_jobs(name, jobs):
    required = REQUIRED_JOBS[name]
    names = [job["name"] for job in jobs]
    require(len(names) <= 100 and len(names) == len(set(names)) and required <= set(names) and
            all(job["status"] == "completed" and job["conclusion"] == "success" for job in jobs),
            f"Required {name} jobs are missing, skipped or failed.")
    if name == "ci.yml":
        for arch in ("actual-update-acceptance-full", "actual-update-acceptance-full-arm64"):
            job = next(item for item in jobs if item["name"] == arch)
            steps = [step for step in job["steps"] if step["name"] ==
                     "Verify the exact published hardened runtime through canonical local commands"]
            require(len(steps) == 1 and steps[0]["status"] == "completed" and steps[0]["conclusion"] == "success",
                    "Release requires freshly executed full native acceptance on both platforms.")


def exact_checks(sha):
    for name in REQUIRED_JOBS:
        workflow = api(f"repos/{REPO}/actions/workflows/{name}")
        runs = api(f"repos/{REPO}/actions/workflows/{name}/runs?branch=main&head_sha={sha}&per_page=100")
        require(runs["total_count"] <= 100, "Too many exact-source workflow runs.")
        eligible = [r for r in runs["workflow_runs"] if r["event"] in ("push", "workflow_dispatch")]
        require(bool(eligible), f"Missing required {name} push/manual run.")
        latest = max(eligible, key=lambda r: (r["created_at"], r["id"]))
        successful_main_run(latest, sha, workflow["id"])
        jobs = api(f"repos/{REPO}/actions/runs/{latest['id']}/attempts/{latest['run_attempt']}/jobs?per_page=100")
        require(jobs["total_count"] == len(jobs["jobs"]), "Incomplete exact-source workflow jobs.")
        verify_exact_jobs(name, jobs["jobs"])


def select_job(jobs, arch):
    name = "verify-candidate" if arch == "amd64" else "verify-candidate-arm64"
    matches = [job for job in jobs if job["name"] == name]
    require(len(matches) == 1, "Missing or ambiguous native candidate job.")
    job = matches[0]
    require(job["status"] == "completed" and job["conclusion"] == "success" and
            any(step["name"] == "Retain the verified native OCI candidate for a separate approved promotion"
                and step["conclusion"] == "success" for step in job["steps"]),
            "Native candidate did not retain accepted OCI bytes.")
    return job


def select_artifact(artifacts, arch, run, job, now):
    matches = [a for a in artifacts if a["name"] == "actual-hardened-oci-" + arch]
    require(len(matches) == 1, "Missing or ambiguous retained native artifact.")
    artifact = matches[0]
    ref = artifact["workflow_run"]
    require(not artifact["expired"] and SHA.fullmatch(artifact["digest"]) and
            ref["id"] == run["id"] and ref["head_sha"] == run["head_sha"] and
            ref["head_branch"] == "main" and ref["repository_id"] == run["repository"]["id"] and
            ref["head_repository_id"] == run["head_repository"]["id"] and
            utc(job["started_at"]) <= utc(artifact["created_at"]) <= utc(job["completed_at"]) and
            utc(artifact["expires_at"]) > now, "Artifact is expired, stale, or not from the selected exact attempt.")
    return artifact


def unpack_artifact(archive, target, expected_digest):
    require(digest(archive) == expected_digest, "Artifact ZIP digest mismatch.")
    target.mkdir(mode=0o700)
    found = set()
    with zipfile.ZipFile(archive) as bundle:
        for entry in bundle.infolist():
            name = PurePosixPath(entry.filename)
            kind = stat.S_IFMT(entry.external_attr >> 16)
            require(not name.is_absolute() and ".." not in name.parts and "\\" not in entry.filename and
                    kind in (0, stat.S_IFREG, stat.S_IFDIR), "Unsafe artifact ZIP entry.")
            if entry.is_dir():
                continue
            require(name.name in FILES and name.name not in found and kind != stat.S_IFDIR,
                    "Unexpected or duplicate artifact file.")
            require(0 < entry.file_size <= (2 * 1024**3 if name.name.endswith(".tar") else 64 * 1024**2),
                    "Unexpected artifact file size.")
            found.add(name.name)
            with bundle.open(entry) as source, (target / name.name).open("xb") as dest:
                shutil.copyfileobj(source, dest)
    require(found == FILES, "Incomplete native OCI artifact.")


def verify_db_freshness(path, now):
    db = json.loads(path.read_text())
    updated, downloaded, expires = (utc(db[field]) for field in ("UpdatedAt", "DownloadedAt", "NextUpdate"))
    require(updated <= downloaded <= now + dt.timedelta(minutes=5) and
            expires > updated and expires > now, "Candidate vulnerability database is stale or invalid; rerun candidate.")


def verify_promotion_freshness(output, now):
    for arch in ARCHITECTURES:
        directory = output / arch
        path = directory / "actual-hardened-trivy-db.json"
        identity = json.loads((directory / "actual-hardened-identity.json").read_text())
        require(identity["dbMetadataSha256"] == digest(path)[7:],
                "Candidate vulnerability database metadata changed after verification.")
        verify_db_freshness(path, now)


def verify_native(directory, arch, source_sha, now):
    archive = directory / "actual-hardened-oci.tar"
    with tarfile.open(archive, "r:*") as stream:
        evidence = verify_layout(stream, arch, source_sha)
    evidence["archiveDigest"] = digest(archive)
    expected = json.loads((directory / "actual-hardened-oci-evidence.json").read_text())
    require(evidence == expected, "Native archive evidence differs from verified OCI bytes.")
    verify_db_freshness(directory / "actual-hardened-trivy-db.json", now)
    verifier = Path(__file__).resolve().parents[1] / "verify-hardened-actual-report.mjs"
    calculated = json.loads(subprocess.check_output([
        "node", str(verifier), str(directory / "actual-hardened-trivy.json"),
        evidence["configDigest"], arch, source_sha, str(directory / "actual-hardened-trivy-db.json")
    ]))
    identity = json.loads((directory / "actual-hardened-identity.json").read_text())
    require(calculated == identity, "Native scan identity does not match the retained OCI object.")
    return evidence


def copy_blobs(directory, layout, evidence):
    allowed = {evidence["manifestDigest"], evidence["configDigest"], *evidence["layerDigests"]}
    with tarfile.open(directory / "actual-hardened-oci.tar", "r:*") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            if member.isdir() or not name.startswith("blobs/sha256/"):
                continue
            blob = "sha256:" + PurePosixPath(name).name
            require(blob in allowed and member.isfile(), "Unexpected OCI blob.")
            target = layout / "blobs" / "sha256" / blob[7:]
            if not target.exists():
                with archive.extractfile(member) as source, target.open("xb") as dest:
                    shutil.copyfileobj(source, dest)
            require(digest(target) == blob, "Copied OCI blob digest mismatch.")
    require(all((layout / "blobs" / "sha256" / blob[7:]).is_file() for blob in allowed),
            "Native OCI blob set is incomplete.")


def create_index(layout, entries):
    manifests = []
    for arch in ARCHITECTURES:
        evidence = entries[arch]
        require(evidence["platform"] == "linux/" + arch, "Native platform mismatch.")
        platform = {"os": "linux", "architecture": arch}
        if evidence["platformVariant"]:
            platform["variant"] = evidence["platformVariant"]
        manifests.append({"mediaType": MANIFEST_TYPE, "digest": evidence["manifestDigest"],
                          "size": evidence["manifestSize"], "platform": platform})
    raw = json_bytes({"schemaVersion": 2, "mediaType": INDEX_TYPE, "manifests": manifests})
    index_digest = "sha256:" + hashlib.sha256(raw).hexdigest()
    (layout / "blobs" / "sha256" / index_digest[7:]).write_bytes(raw)
    (layout / "oci-layout").write_bytes(json_bytes({"imageLayoutVersion": "1.0.0"}))
    (layout / "index.json").write_bytes(json_bytes({"schemaVersion": 2, "manifests": [
        {"mediaType": INDEX_TYPE, "digest": index_digest, "size": len(raw)}
    ]}))
    return index_digest


def prepare(run_id, source_sha, output):
    require(re.fullmatch(r"[1-9][0-9]{0,18}", run_id) and re.fullmatch(r"[a-f0-9]{40}", source_sha),
            "Invalid candidate run ID or expected source SHA.")
    require(main_sha() == source_sha, "Protected main changed; qualify its current SHA.")
    workflow = api(f"repos/{REPO}/actions/workflows/actual-hardened.yml")
    run = api(f"repos/{REPO}/actions/runs/{run_id}")
    successful_main_run(run, source_sha, workflow["id"])
    exact_checks(source_sha)
    attempt = run["run_attempt"]
    jobs = api(f"repos/{REPO}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100")
    artifacts = api(f"repos/{REPO}/actions/runs/{run_id}/artifacts?per_page=100")
    require(jobs["total_count"] <= 100 and artifacts["total_count"] <= 100, "Unexpected candidate result count.")
    now = dt.datetime.now(dt.timezone.utc)
    selected = {arch: select_artifact(artifacts["artifacts"], arch, run, select_job(jobs["jobs"], arch), now)
                for arch in ARCHITECTURES}
    output.mkdir(mode=0o700)
    layout = output / "layout"
    (layout / "blobs" / "sha256").mkdir(parents=True)
    entries = {}
    for arch, artifact in selected.items():
        archive = output / (arch + ".zip")
        with archive.open("xb") as dest:
            subprocess.run(["gh", "api", f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip"], stdout=dest, check=True)
        directory = output / arch
        unpack_artifact(archive, directory, artifact["digest"])
        archive.unlink()
        evidence = verify_native(directory, arch, source_sha, now)
        entries[arch] = evidence
        copy_blobs(directory, layout, evidence)
        (directory / "actual-hardened-oci.tar").unlink()
    index_digest = create_index(layout, entries)
    release = {"sourceCommit": source_sha, "candidateRunId": int(run_id), "candidateAttempt": attempt,
               "image": IMAGE, "indexDigest": index_digest, "platforms": entries,
               "artifacts": {arch: {"id": a["id"], "digest": a["digest"]} for arch, a in selected.items()}}
    (output / "promotion.json").write_text(json.dumps(release, indent=2) + "\n")
    print(index_digest)


def verify_readback(source, destination):
    source_manifest = json.loads((source / "index.json").read_text())["manifests"]
    remote_manifest = json.loads((destination / "index.json").read_text())["manifests"]
    require(len(source_manifest) == len(remote_manifest) == 1 and
            all(source_manifest[0][field] == remote_manifest[0][field] for field in ("mediaType", "digest", "size")),
            "Published OCI index differs from tested image.")
    original = source / "blobs" / "sha256"
    observed = destination / "blobs" / "sha256"
    require(observed.is_dir(), "Published OCI layout is missing.")
    require({path.name for path in original.iterdir()} == {path.name for path in observed.iterdir()},
            "Published OCI blob set differs from tested image.")
    for path in original.iterdir():
        require(path.is_file() and (observed / path.name).is_file() and
                digest(path) == digest(observed / path.name) == "sha256:" + path.name,
                "Published OCI blob digest mismatch.")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "freshness":
        verify_promotion_freshness(Path(sys.argv[2]), dt.datetime.now(dt.timezone.utc))
    elif len(sys.argv) == 4 and sys.argv[1] == "readback":
        verify_readback(Path(sys.argv[2]), Path(sys.argv[3]))
    elif len(sys.argv) == 4:
        prepare(sys.argv[1], sys.argv[2], Path(sys.argv[3]))
    else:
        raise SystemExit("Expected run ID, source SHA, and output directory; readback source destination; or freshness output.")
