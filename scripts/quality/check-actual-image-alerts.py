"""Report new fixable high and critical vulnerabilities in the pinned Actual images."""

import csv
import json
from pathlib import Path
import re
import sys


def validated_results(report, version, digest, platform, runtime_id=None):
    artifact = report["ArtifactName"].removeprefix("registry-1.docker.io/")
    expected_base = f"actualbudget/actual-server:{version}@{digest}"
    if runtime_id is None:
        matches = artifact == expected_base
    else:
        matches = (re.fullmatch(r"sha256:[0-9a-f]{64}", runtime_id)
                   and report["Metadata"]["ImageID"] == runtime_id
                   and report["Metadata"]["ImageConfig"]["config"]["Labels"]["org.opencontainers.image.base.name"] == expected_base)
    if report["ArtifactType"] != "container_image" or not matches:
        raise ValueError(f"Unexpected image in Trivy report for Actual {version}")
    image_config = report["Metadata"]["ImageConfig"]
    if f'{image_config["os"]}/{image_config["architecture"]}' != platform:
        raise ValueError(f"Unexpected platform in Trivy report for Actual {version}")

    results = report["Results"]
    expected = {("os-pkgs", "debian"), ("lang-pkgs", "node-pkg")}
    # With --list-all-pkgs, a clean result can omit Vulnerabilities, but
    # coverage must still include analyzed packages from both ecosystems.
    observed = {
        (result["Class"], result["Type"])
        for result in results
        if isinstance(result.get("Packages"), list) and result["Packages"]
    }
    if not expected <= observed:
        raise ValueError(f"Incomplete Trivy package coverage for Actual {version}")
    if runtime_id is not None:
        packages = {(pkg["Name"], pkg["Version"]) for result in results if result["Type"] == "node-pkg"
                    for pkg in result.get("Packages", [])}
        required = {("http-cache-semantics", "4.3.0")}
        if version in ("26.10.0", "26.11.0"):
            required.add(("axios", "1.21.0"))
        if not required <= packages or packages & {("http-cache-semantics", "4.2.0"), ("axios", "1.18.1"), ("axios", "1.20.0")}:
            raise ValueError(f"Unverified runtime patches for Actual {version}")
    return results


def main():
    report_directory = Path(sys.argv[1])
    verified_images = json.loads(Path("docs/update-compatibility.json").read_text())["imageDigests"]
    reviewed = json.loads(Path("docs/actual-image-alert-baseline.json").read_text())
    if not verified_images or reviewed["imageDigests"] != verified_images or reviewed["platform"] != "linux/amd64":
        raise ValueError("Pinned Actual images/platform differ from the independently reviewed alert baseline")
    high_severities = {"HIGH", "CRITICAL"}
    with Path("docs/auditoria-imagenes.csv").open(newline="") as baseline_file:
        known = {
            (row["Actual"], row["ID"], row["Gravedad"], row["Paquete"], row["Instalada"], row["Ruta o sistema"])
            for row in csv.DictReader(baseline_file)
            if row["Gravedad"] in high_severities and row["Correccion indicada"]
        }
    new_findings = set()
    for version, digest in verified_images.items():
        base = json.loads((report_directory / f"{version}.base.json").read_text())
        validated_results(base, version, digest, reviewed["platform"])
        runtime_id = (report_directory / f"{version}.id").read_text().strip()
        report = json.loads((report_directory / f"{version}.json").read_text())
        for result in validated_results(report, version, digest, reviewed["platform"], runtime_id):
            for alert in (result.get("Vulnerabilities") or []):
                if alert["Severity"] not in high_severities or not alert.get("FixedVersion"):
                    continue
                location = alert.get("PkgPath") or result["Target"].rsplit(" (", 1)[-1].removesuffix(")")
                key = (version, alert["VulnerabilityID"], alert["Severity"], alert["PkgName"], alert["InstalledVersion"], location)
                if key not in known:
                    new_findings.add(key)
    for finding in sorted(new_findings):
        print(" | ".join(finding))
    print(f"{len(new_findings)} new fixable high or critical findings")
    return int(bool(new_findings))


if __name__ == "__main__":
    sys.exit(main())
