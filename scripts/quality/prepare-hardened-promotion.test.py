"""Synthetic tests: rejected evidence cannot reach artifact preparation or publication."""
import datetime as dt
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SPEC = importlib.util.spec_from_file_location("promotion", Path(__file__).with_name("prepare-hardened-promotion.py"))
PROMOTION = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PROMOTION)
SHA = "a" * 40
D = "sha256:" + "b" * 64
NOW = dt.datetime(2026, 12, 24, 12, tzinfo=dt.timezone.utc)
RUN = {"id": 7, "head_sha": SHA, "head_branch": "main", "event": "push", "workflow_id": 10,
       "repository": {"id": 2, "full_name": PROMOTION.REPO},
       "head_repository": {"id": 2, "full_name": PROMOTION.REPO},
       "status": "completed", "conclusion": "success", "run_attempt": 1}
JOB = {"name": "verify-candidate", "status": "completed", "conclusion": "success",
       "started_at": "2026-12-24T11:00:00Z", "completed_at": "2026-12-24T11:30:00Z",
       "steps": [{"name": "Retain the verified native OCI candidate for a separate approved promotion",
                  "conclusion": "success"}]}
ARTIFACT = {"id": 9, "name": "actual-hardened-oci-amd64", "digest": D, "expired": False,
            "created_at": "2026-12-24T11:29:00Z", "expires_at": "2026-12-27T11:29:00Z",
            "workflow_run": {"id": 7, "head_sha": SHA, "head_branch": "main", "repository_id": 2,
                             "head_repository_id": 2}}


class PromotionValidationTests(unittest.TestCase):
    def test_exact_run_requires_successful_main_and_source(self):
        PROMOTION.successful_main_run(RUN, SHA, 10)
        for override in ({"event": "pull_request"}, {"head_sha": "c" * 40},
                         {"conclusion": "failure"}, {"head_branch": "feature"}, {"workflow_id": 11},
                         {"head_repository": {"full_name": "other/repo", "id": 3}}):
            with self.subTest(override=override), self.assertRaises(ValueError):
                PROMOTION.successful_main_run({**RUN, **override}, SHA, 10)

    def test_release_requires_actual_full_acceptance_on_both_architectures(self):
        names = {"quality", "browser-e2e", "windows-quality", "actual-container-smoke",
                 "actual-container-smoke-arm64", "native-applicability", "actual-update-acceptance",
                 "actual-update-acceptance-arm64", "actual-update-acceptance-full",
                 "actual-update-acceptance-full-arm64"}
        step = {"name": "Verify the exact published hardened runtime through canonical local commands",
                "status": "completed", "conclusion": "success"}
        jobs = [{"name": name, "status": "completed", "conclusion": "success",
                 "steps": [step] if name.startswith("actual-update-acceptance-full") else []}
                for name in sorted(names)]
        PROMOTION.verify_exact_jobs("ci.yml", jobs)
        for invalid in (
            [job for job in jobs if job["name"] != "actual-update-acceptance-full-arm64"],
            [{**job, "conclusion": "skipped"} if job["name"] == "actual-update-acceptance-full" else job for job in jobs],
            [{**job, "steps": []} if job["name"] == "actual-update-acceptance-full-arm64" else job for job in jobs],
            [{**job, "steps": [{**step, "conclusion": "skipped"}]} if job["name"] == "actual-update-acceptance-full" else job for job in jobs],
        ):
            with self.assertRaises(ValueError):
                PROMOTION.verify_exact_jobs("ci.yml", invalid)

    def test_missing_native_job_and_failed_retention_rejected(self):
        self.assertEqual(PROMOTION.select_job([JOB], "amd64"), JOB)
        for jobs, arch in (([JOB], "arm64"), ([{**JOB, "steps": []}], "amd64"),
                           ([{**JOB, "conclusion": "failure"}], "amd64"), ([JOB, JOB], "amd64")):
            with self.assertRaises(ValueError):
                PROMOTION.select_job(jobs, arch)

    def test_missing_duplicate_expired_or_stale_artifact_rejected(self):
        self.assertEqual(PROMOTION.select_artifact([ARTIFACT], "amd64", RUN, JOB, NOW), ARTIFACT)
        for items in ([], [ARTIFACT, ARTIFACT], [{**ARTIFACT, "expired": True}],
                      [{**ARTIFACT, "digest": "unknown"}],
                      [{**ARTIFACT, "created_at": "2026-12-24T10:59:59Z"}],
                      [{**ARTIFACT, "expires_at": "2026-12-24T11:59:59Z"}],
                      [{**ARTIFACT, "workflow_run": {**ARTIFACT["workflow_run"], "head_sha": "d" * 40}}]):
            with self.assertRaises(ValueError):
                PROMOTION.select_artifact(items, "amd64", RUN, JOB, NOW)

    def test_missing_arm_artifact_fails_before_download_or_files(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "prepared"
            now = dt.datetime.now(dt.timezone.utc)
            current_job = {**JOB, "started_at": (now - dt.timedelta(minutes=30)).isoformat(),
                           "completed_at": (now - dt.timedelta(minutes=1)).isoformat()}
            current_artifact = {**ARTIFACT, "created_at": (now - dt.timedelta(minutes=2)).isoformat(),
                                "expires_at": (now + dt.timedelta(days=1)).isoformat()}
            responses = ({"id": 10}, RUN, {"total_count": 2, "jobs": [
                current_job, {**current_job, "name": "verify-candidate-arm64"}]},
                {"total_count": 1, "artifacts": [current_artifact]})
            with patch.object(PROMOTION, "main_sha", return_value=SHA), \
                 patch.object(PROMOTION, "exact_checks"), \
                 patch.object(PROMOTION, "api", side_effect=responses), \
                 patch.object(PROMOTION.subprocess, "run") as download:
                with self.assertRaisesRegex(ValueError, "Missing or ambiguous retained native artifact"):
                    PROMOTION.prepare("7", SHA, output)
                download.assert_not_called()
                self.assertFalse(output.exists())

    def test_wrong_digest_and_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "example.zip"
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("../actual-hardened-oci.tar", b"fixture")
            with self.assertRaises(ValueError):
                PROMOTION.unpack_artifact(archive, root / "bad-hash", D)
            self.assertFalse((root / "bad-hash").exists())
            with self.assertRaises(ValueError):
                PROMOTION.unpack_artifact(archive, root / "path", PROMOTION.digest(archive))

    def test_exact_artifact_files_are_required(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "example.zip"
            with zipfile.ZipFile(archive, "w") as bundle:
                for name in PROMOTION.FILES:
                    bundle.writestr("nested/" + name, b"fixture")
            target = root / "native"
            PROMOTION.unpack_artifact(archive, target, PROMOTION.digest(archive))
            self.assertEqual({p.name for p in target.iterdir()}, PROMOTION.FILES)

    def test_database_freshness_rechecked_for_both_native_platforms_at_expiry(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            expires = NOW + dt.timedelta(minutes=1)
            for arch in PROMOTION.ARCHITECTURES:
                directory = root / arch
                directory.mkdir()
                db = directory / "actual-hardened-trivy-db.json"
                db.write_text(json.dumps({
                    "UpdatedAt": (NOW - dt.timedelta(hours=1)).isoformat(),
                    "DownloadedAt": NOW.isoformat(),
                    "NextUpdate": (expires if arch == "arm64" else NOW + dt.timedelta(hours=1)).isoformat(),
                }))
                (directory / "actual-hardened-identity.json").write_text(json.dumps({
                    "dbMetadataSha256": PROMOTION.digest(db)[7:],
                }))
            PROMOTION.verify_promotion_freshness(root, NOW)
            PROMOTION.verify_promotion_freshness(root, expires - dt.timedelta(microseconds=1))
            with self.assertRaisesRegex(ValueError, "stale or invalid"):
                PROMOTION.verify_promotion_freshness(root, expires)
            changed = root / "arm64" / "actual-hardened-trivy-db.json"
            metadata = json.loads(changed.read_text())
            metadata["NextUpdate"] = (NOW + dt.timedelta(hours=2)).isoformat()
            changed.write_text(json.dumps(metadata))
            with self.assertRaisesRegex(ValueError, "metadata changed"):
                PROMOTION.verify_promotion_freshness(root, expires)

    def test_database_freshness_rejects_inconsistent_future_database_dates(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "db.json"
            for dates in (
                (NOW + dt.timedelta(minutes=4), NOW + dt.timedelta(minutes=4), NOW + dt.timedelta(minutes=3)),
                (NOW, NOW + dt.timedelta(minutes=6), NOW + dt.timedelta(hours=1)),
                (NOW, NOW - dt.timedelta(minutes=1), NOW + dt.timedelta(hours=1)),
            ):
                path.write_text(json.dumps(dict(zip(
                    ("UpdatedAt", "DownloadedAt", "NextUpdate"), (value.isoformat() for value in dates),
                    strict=True,
                ))))
                with self.assertRaisesRegex(ValueError, "stale or invalid"):
                    PROMOTION.verify_db_freshness(path, NOW)

    def test_index_deterministic_and_remote_byte_mismatch_rejected(self):
        entries = {"amd64": {"platform": "linux/amd64", "platformVariant": None,
                             "manifestDigest": D, "manifestSize": 100},
                   "arm64": {"platform": "linux/arm64", "platformVariant": "v8",
                             "manifestDigest": "sha256:" + "c" * 64, "manifestSize": 200}}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            a, b = root / "a", root / "b"
            for layout in (a, b):
                (layout / "blobs" / "sha256").mkdir(parents=True)
            index = PROMOTION.create_index(a, entries)
            self.assertEqual(PROMOTION.create_index(b, dict(reversed(list(entries.items())))), index)
            raw = (a / "blobs" / "sha256" / index[7:]).read_bytes()
            self.assertEqual([x["platform"]["architecture"] for x in json.loads(raw)["manifests"]], ["amd64", "arm64"])
            PROMOTION.verify_readback(a, b)
            (b / "blobs" / "sha256" / index[7:]).write_bytes(b"tampered")
            with self.assertRaises(ValueError):
                PROMOTION.verify_readback(a, b)


if __name__ == "__main__":
    unittest.main()
