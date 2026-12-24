"""Validate one native OCI archive without extracting it or trusting descriptor names."""
import gzip
import hashlib
import json
from pathlib import PurePosixPath
import re
import sys
import tarfile

SHA256 = re.compile(r"sha256:[0-9a-f]{64}")
SOURCE = "https://github.com/miguel-np/personal-budget"


def digest_stream(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return "sha256:" + digest.hexdigest()


def archive_files(archive):
    files = {}
    for member in archive.getmembers():
        name = member.name.removeprefix("./")
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or member.issym() or member.islnk():
            raise ValueError("Unsafe OCI archive member")
        if member.isdir():
            continue
        if not member.isfile() or name in files:
            raise ValueError("Unexpected or duplicate OCI archive member")
        files[name] = member
    return files


def read_json(archive, member):
    if member.size > 16 * 1024 * 1024:
        raise ValueError("Unexpectedly large OCI JSON descriptor")
    with archive.extractfile(member) as stream:
        return json.load(stream)


def descriptor_member(archive, files, descriptor, media_type):
    if "urls" in descriptor or "data" in descriptor:
        raise ValueError("External or inline OCI descriptor data is not allowed")
    digest = descriptor["digest"]
    if not SHA256.fullmatch(digest) or descriptor["mediaType"] != media_type:
        raise ValueError("Unexpected OCI descriptor digest or media type")
    name = "blobs/sha256/" + digest.removeprefix("sha256:")
    member = files[name]
    if member.size != descriptor["size"]:
        raise ValueError("Incorrect OCI descriptor size")
    with archive.extractfile(member) as stream:
        if digest_stream(stream) != digest:
            raise ValueError("Incorrect OCI descriptor content digest")
    return member


def verify_layout(archive, architecture, source_commit):
    if architecture not in ("amd64", "arm64") or not re.fullmatch(r"[0-9a-f]{40}", source_commit):
        raise ValueError("Unsupported native platform or source commit")
    files = archive_files(archive)
    if read_json(archive, files["oci-layout"]) != {"imageLayoutVersion": "1.0.0"}:
        raise ValueError("Unexpected OCI layout version")
    index = read_json(archive, files["index.json"])
    with archive.extractfile(files["index.json"]) as stream:
        index_digest = digest_stream(stream)
    if index["schemaVersion"] != 2 or len(index["manifests"]) != 1:
        raise ValueError("Expected exactly one native image manifest")
    descriptor = index["manifests"][0]
    platform = descriptor["platform"]
    if platform["os"] != "linux" or platform["architecture"] != architecture:
        raise ValueError("Unexpected native manifest platform")
    manifest_member = descriptor_member(archive, files, descriptor, "application/vnd.oci.image.manifest.v1+json")
    manifest = read_json(archive, manifest_member)
    if manifest["schemaVersion"] != 2 or "subject" in manifest or "artifactType" in manifest:
        raise ValueError("Unexpected OCI runtime manifest schema")
    config_member = descriptor_member(archive, files, manifest["config"], "application/vnd.oci.image.config.v1+json")
    config = read_json(archive, config_member)
    labels = config["config"]["Labels"]
    if (config["os"], config["architecture"], labels.get("org.opencontainers.image.version"),
        labels.get("org.opencontainers.image.source"), labels.get("org.opencontainers.image.revision")) != (
            "linux", architecture, "26.12.0", SOURCE, source_commit):
        raise ValueError("Unexpected OCI image config identity")
    diff_ids = config["rootfs"]["diff_ids"]
    layers = manifest["layers"]
    if config["rootfs"]["type"] != "layers" or not layers or len(layers) != len(diff_ids):
        raise ValueError("Incomplete OCI root filesystem")
    expected_names = {"oci-layout", "index.json", manifest_member.name.removeprefix("./"),
                      config_member.name.removeprefix("./")}
    for layer, diff_id in zip(layers, diff_ids, strict=True):
        member = descriptor_member(archive, files, layer, "application/vnd.oci.image.layer.v1.tar+gzip")
        expected_names.add(member.name.removeprefix("./"))
        with archive.extractfile(member) as compressed, gzip.GzipFile(fileobj=compressed) as stream:
            if digest_stream(stream) != diff_id:
                raise ValueError("Incorrect uncompressed OCI layer digest")
    if set(files) != expected_names:
        raise ValueError("Unexpected files in native OCI archive")
    return {
        "sourceCommit": source_commit,
        "platform": "linux/" + architecture,
        "platformVariant": platform.get("variant"),
        "indexDigest": index_digest,
        "manifestDigest": descriptor["digest"],
        "manifestSize": descriptor["size"],
        "configDigest": manifest["config"]["digest"],
        "configSize": manifest["config"]["size"],
        "rootfsDiffIds": diff_ids,
        "layerDigests": [layer["digest"] for layer in layers],
        "layerSizes": [layer["size"] for layer in layers],
    }


def main():
    archive_path, architecture, source_commit = sys.argv[1:]
    with open(archive_path, "rb") as stream:
        archive_sha = digest_stream(stream)
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:*") as archive:
            evidence = verify_layout(archive, architecture, source_commit)
    print(json.dumps({**evidence, "archiveDigest": archive_sha}, indent=2))


if __name__ == "__main__":
    main()
