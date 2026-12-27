"""Identify the published Creator Web artifact and its packaged source revision."""

from hashlib import sha256
from importlib import import_module
import re
from uuid import uuid5

from .compare.traces import read_json

inputs = import_module("tools.xingai.import.inputs")
package = import_module("tools.xingai.import.package")
REVISION = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")
BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


def file_hash(path):
    digest = sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def compressed_uuid(value):
    digits = value.hex
    encoded = [digits[:2]]
    for offset in range(2, len(digits), 3):
        chunk = int(digits[offset:offset + 3], 16)
        encoded.extend((BASE64[chunk >> 6], BASE64[chunk & 63]))
    return "".join(encoded)


def resource_file(resources, config, resource, extension, *, native=False):
    try:
        paths = config["paths"]
        matches = [int(key) for key, item in paths.items() if item[0] == resource]
        if len(matches) != 1:
            raise ValueError("expected one resource entry")
        index = matches[0]
        uuid = uuid5(package.NAMESPACE, f"{resource}.{extension}")
        if config["uuids"][index] not in (str(uuid), compressed_uuid(uuid)):
            raise ValueError("unexpected resource UUID")
        folder = "native" if native else "import"
        if config[f"{folder}Base"] != folder or (
                not native and any(index in entries for entries in config["packs"].values())):
            raise ValueError("unexpected bundle layout")
        versions = config["versions"][folder]
        version = dict(zip(versions[::2], versions[1::2])).get(index)
        if version is not None and (not isinstance(version, str) or not re.fullmatch(r"[0-9a-f]+", version)):
            raise ValueError("invalid resource version")
        suffix = f".{version}.{extension}" if version else f".{extension}"
        return resources / folder / uuid.hex[:2] / f"{uuid}{suffix}"
    except (AttributeError, IndexError, KeyError, TypeError, ValueError) as error:
        raise ValueError(f"{resources}: invalid packaged resource {resource}: {error}") from error


def json_asset(resources, config, resource):
    path = resource_file(resources, config, resource, "json")
    asset = read_json(path)
    try:
        _, name, data = asset[5][0]
        if name != resource.rsplit("/", 1)[-1] or not isinstance(data, dict):
            raise ValueError("expected a Creator JsonAsset")
        return data
    except (IndexError, KeyError, TypeError, ValueError) as error:
        raise ValueError(f"{path}: invalid packaged JsonAsset: {error}") from error


def check_scripts(resources, config, stamp, boot, inventory, selected):
    catalog_path = boot.get("catalogs", {})
    if not isinstance(catalog_path, dict) or catalog_path.get("scripts") != "index/scripts":
        raise ValueError(f"{resources}: missing packaged script catalog")
    prefix = f"xingai/packages/{stamp['generation']}"
    catalog = json_asset(resources, config, f"{prefix}/index/scripts")
    files = catalog.get("files")
    if not isinstance(files, dict):
        raise ValueError(f"{resources}: invalid packaged script index")
    shards = {}
    for row in selected:
        key = row["key"]
        metadata = files.get(key)
        expected = inventory["files"][key]
        if not isinstance(metadata, dict) or any(metadata.get(field) != value for field, value in expected.items()):
            raise ValueError(f"{key}: packaged script index differs from the inventory")
        shard = metadata.get("shard")
        offset = metadata.get("offset")
        if not isinstance(shard, str) or not re.fullmatch(r"scripts/[A-Za-z0-9_.-]+", shard) or (
                type(offset) is not int or offset < 0):
            raise ValueError(f"{key}: invalid packaged shard location")
        if shard not in shards:
            shards[shard] = resource_file(resources, config, f"{prefix}/data/{shard}", "bin", native=True)
        with shards[shard].open("rb") as stream:
            stream.seek(offset)
            script = stream.read(expected["bytes"])
        if len(script) != expected["bytes"] or sha256(script).hexdigest() != expected["sha256"]:
            raise ValueError(f"{key}: packaged script bytes differ from the inventory")


def served_script_files(build, generation, selected):
    """Get the deployed resource files Chrome must have loaded to execute these scripts."""
    resources = build / "assets/resources"
    config_path = resources / "config.json"
    config = read_json(config_path)
    prefix = f"xingai/packages/{generation}"
    catalog_path = f"{prefix}/index/scripts"
    catalog = json_asset(resources, config, catalog_path)
    shards = {catalog["files"][row["key"]]["shard"] for row in selected}
    paths = {config_path, resource_file(resources, config, "xingai/boot", "json"),
             resource_file(resources, config, catalog_path, "json")}
    for shard in shards:
        paths.add(resource_file(resources, config, f"{prefix}/data/{shard}", "bin", native=True))
    return {path.relative_to(build).as_posix() for path in paths}


def identify_build(build, inventory, selected):
    if not build.is_dir() or not (build / "index.html").is_file():
        raise ValueError(f"{build}: expected an exported Creator Web build")
    files = {}
    for path in sorted(build.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"{path}: build symlinks are unsupported")
        if path.is_file():
            files[path.relative_to(build).as_posix()] = file_hash(path)
        elif not path.is_dir():
            raise ValueError(f"{path}: unsupported build entry")
    resources = build / "assets/resources"
    config = read_json(resources / "config.json")
    boot = json_asset(resources, config, "xingai/boot")
    revision = boot.get("sourceRevision")
    if not isinstance(revision, str) or not REVISION.fullmatch(revision):
        raise ValueError(f"{build}: packaged source revision is missing or invalid")
    stamp = package.stamp(inventory, revision)
    if any(boot.get(key) != value for key, value in stamp.items()):
        raise ValueError(f"{build}: packaged content is stale for this inventory")
    check_scripts(resources, config, stamp, boot, inventory, selected)
    return {
        "id": sha256(inputs.compact_json(files)).hexdigest(),
        "inventoryDigest": inventory["digest"],
        "sourceRevision": revision,
        "generation": stamp["generation"],
        "files": len(files),
    }
