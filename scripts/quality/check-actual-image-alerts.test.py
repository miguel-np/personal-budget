"""Synthetic checks of the Actual image report identity and coverage gate."""
from copy import deepcopy
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

spec = spec_from_file_location("gate", Path(__file__).with_name("check-actual-image-alerts.py"))
gate = module_from_spec(spec)
spec.loader.exec_module(gate)


class ReportChecks(unittest.TestCase):
    def setUp(self):
        self.digest = "sha256:" + "a" * 64
        self.report = {
            "ArtifactType": "container_image",
            "ArtifactName": "registry-1.docker.io/actualbudget/actual-server:1.2.3@" + self.digest,
            "Metadata": {"ImageConfig": {"os": "linux", "architecture": "amd64"}},
            "Results": [
                {"Class": "os-pkgs", "Type": "debian", "Packages": [{"Name": "example-os"}]},
                {"Class": "lang-pkgs", "Type": "node-pkg", "Target": "app/package-lock.json",
                 "Packages": [{"Name": "example-js"}]},
            ],
        }

    def validate(self, report):
        return gate.validated_results(report, "1.2.3", self.digest, "linux/amd64")

    def test_clean_report_has_package_coverage_without_findings(self):
        self.assertEqual(self.validate(self.report), self.report["Results"])

    def test_rejects_different_identity_and_platform(self):
        for key, value in (("ArtifactType", "filesystem"), ("ArtifactName", "other:1.2.3@" + self.digest)):
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.validate({**self.report, key: value})
        other = deepcopy(self.report)
        other["Metadata"]["ImageConfig"]["architecture"] = "arm64"
        with self.assertRaises(ValueError):
            self.validate(other)

    def test_fails_when_one_ecosystem_or_package_inventory_is_missing(self):
        for results in ([], self.report["Results"][:1], self.report["Results"][1:]):
            with self.subTest(results=results), self.assertRaises(ValueError):
                self.validate({**self.report, "Results": results})
        incomplete = deepcopy(self.report)
        incomplete["Results"][1].pop("Packages")
        with self.assertRaises(ValueError):
            self.validate(incomplete)


if __name__ == "__main__":
    unittest.main()
