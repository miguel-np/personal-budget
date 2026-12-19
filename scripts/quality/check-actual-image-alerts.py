"""Report new fixable high and critical vulnerabilities in the pinned Actual images."""

import csv
import json
from pathlib import Path
import sys


def main():
    report_directory = Path(sys.argv[1])
    verified_images = json.loads(Path("docs/update-compatibility.json").read_text())["imageDigests"]
    high_severities = {"HIGH", "CRITICAL"}
    with Path("docs/auditoria-imagenes.csv").open(newline="") as baseline_file:
        known = {
            (row["Actual"], row["ID"], row["Gravedad"], row["Paquete"], row["Instalada"], row["Ruta o sistema"])
            for row in csv.DictReader(baseline_file)
            if row["Gravedad"] in high_severities and row["Correccion indicada"]
        }
    if not verified_images:
        raise ValueError("No pinned images in the Actual compatibility matrix")
    new_findings = set()
    for version, digest in verified_images.items():
        report = json.loads((report_directory / f"{version}.json").read_text())
        if report["ArtifactName"].removeprefix("registry-1.docker.io/") != f"actualbudget/actual-server:{version}@{digest}":
            raise ValueError(f"Unexpected image in Trivy report for Actual {version}")
        if not report["Results"]:
            raise ValueError(f"Empty Trivy report for Actual {version}")
        for result in report["Results"]:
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
