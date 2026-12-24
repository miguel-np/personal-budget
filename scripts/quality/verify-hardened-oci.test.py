"""Synthetic in-memory OCI archive checks; no Docker or runtime data."""
import gzip
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
from pathlib import Path
import tarfile
import unittest

spec = spec_from_file_location("gate", Path(__file__).with_name("verify-hardened-oci.py"))
gate = module_from_spec(spec)
spec.loader.exec_module(gate)
SOURCE_COMMIT = "a" * 40


def canonical(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


def blob(files, data, media_type):
    digest = hashlib.sha256(data).hexdigest()
    files["blobs/sha256/" + digest] = data
    return {"digest": "sha256:" + digest, "size": len(data), "mediaType": media_type}


def fixture(architecture="amd64", *, bad_rootfs=False, wrong_commit=False,
            descriptor_scope=None, descriptor_extra=None, manifest_extra=None):
    files = {"oci-layout": canonical({"imageLayoutVersion": "1.0.0"})}
    layer = b"synthetic layer"
    layer_descriptor = blob(files, gzip.compress(layer), "application/vnd.oci.image.layer.v1.tar+gzip")
    if descriptor_scope == "layer":
        layer_descriptor.update(descriptor_extra)
    diff_id = "sha256:" + hashlib.sha256(layer).hexdigest()
    config = {
        "os": "linux", "architecture": architecture,
        "config": {"Labels": {
            "org.opencontainers.image.version": "26.12.0",
            "org.opencontainers.image.source": gate.SOURCE,
            "org.opencontainers.image.revision": "b" * 40 if wrong_commit else SOURCE_COMMIT,
        }},
        "rootfs": {"type": "layers", "diff_ids": ["sha256:" + "f" * 64 if bad_rootfs else diff_id]},
    }
    config_descriptor = blob(files, canonical(config), "application/vnd.oci.image.config.v1+json")
    if descriptor_scope == "config":
        config_descriptor.update(descriptor_extra)
    manifest = {"schemaVersion": 2, "config": config_descriptor, "layers": [layer_descriptor]}
    if manifest_extra is not None:
        manifest.update(manifest_extra)
    descriptor = blob(files, canonical(manifest), "application/vnd.oci.image.manifest.v1+json")
    descriptor["platform"] = {"os": "linux", "architecture": architecture}
    if descriptor_scope == "manifest":
        descriptor.update(descriptor_extra)
    files["index.json"] = canonical({"schemaVersion": 2, "manifests": [descriptor]})
    return files


def verify_files(files, architecture="amd64"):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for path, data in files.items():
            member = tarfile.TarInfo(path)
            member.size = len(data)
            archive.addfile(member, io.BytesIO(data))
    stream.seek(0)
    with tarfile.open(fileobj=stream) as archive:
        return gate.verify_layout(archive, architecture, SOURCE_COMMIT)


class OciChecks(unittest.TestCase):
    def test_native_archives_have_verified_content_and_config(self):
        for architecture in ("amd64", "arm64"):
            evidence = verify_files(fixture(architecture), architecture)
            self.assertEqual(evidence["platform"], "linux/" + architecture)
            self.assertEqual(evidence["sourceCommit"], SOURCE_COMMIT)
            self.assertEqual(len(evidence["layerDigests"]), 1)

    def test_rejects_wrong_platform_or_source(self):
        with self.assertRaises(ValueError):
            verify_files(fixture("arm64"), "amd64")
        with self.assertRaises(ValueError):
            verify_files(fixture(wrong_commit=True))

    def test_rejects_changed_blob_bytes(self):
        files = fixture()
        name = next(path for path in files if path.startswith("blobs/"))
        files[name] = b"x" * len(files[name])
        with self.assertRaises(ValueError):
            verify_files(files)

    def test_rejects_wrong_decompressed_layer_digest(self):
        with self.assertRaises(ValueError):
            verify_files(fixture(bad_rootfs=True))

    def test_rejects_external_or_inline_descriptor_data(self):
        for scope in ("manifest", "config", "layer"):
            for extra in ({"urls": ["https://example.invalid/oci-blob"]}, {"urls": []}, {"data": "YQ=="}, {"data": ""}):
                with self.subTest(scope=scope, field=next(iter(extra))):
                    with self.assertRaisesRegex(ValueError, "External or inline OCI descriptor data"):
                        verify_files(fixture(descriptor_scope=scope, descriptor_extra=extra))

    def test_rejects_artifact_manifest_fields(self):
        for extra in ({"subject": {"digest": "sha256:" + "a" * 64}}, {"artifactType": "application/example"}):
            with self.subTest(field=next(iter(extra))):
                with self.assertRaisesRegex(ValueError, "Unexpected OCI runtime manifest schema"):
                    verify_files(fixture(manifest_extra=extra))

    def test_rejects_extra_files_or_traversal(self):
        for name in ("extra", "../outside"):
            files = fixture()
            files[name] = b"extra"
            with self.assertRaises(ValueError):
                verify_files(files)


if __name__ == "__main__":
    unittest.main()
