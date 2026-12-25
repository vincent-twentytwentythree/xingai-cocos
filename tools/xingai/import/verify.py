"""Verify the published index and all packaged bytes without the source tree."""

from collections import defaultdict
from hashlib import sha256
import re
from uuid import uuid5

from .inputs import BOOT_KEYS, SHA256, parse_json, scenario_identity
from .package import NAMESPACE, RESOURCE_ROOT, sidecar, stamp


SHARD_ID = re.compile(r"[A-Za-z0-9_@.-]+(?:/[A-Za-z0-9_@.-]+)*\Z")


def read_object(path):
    document = parse_json(path.read_bytes(), path)
    if not isinstance(document, dict):
        raise ValueError(f"{path}: expected a JSON object")
    return document


def check_meta(path, resource, importer):
    metadata = read_object(sidecar(path))
    if metadata.get("uuid") != str(uuid5(NAMESPACE, resource)) or metadata.get("importer") != importer:
        raise ValueError(f"{sidecar(path)}: unexpected Creator asset identity or importer")


def verify_generation(target, boot, inventory):
    revision = boot.get("sourceRevision")
    if revision is not None and (not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", revision)):
        raise ValueError("boot.json: invalid source revision")
    header = stamp(inventory, revision)
    if any(boot.get(key) != value for key, value in header.items()):
        raise ValueError("boot.json: stale inventory or invalid generation")
    prefix = f"packages/{header['generation']}"
    generation = target / prefix
    files = inventory["files"]
    scopes = {key.split("/", 1)[0] for key in files.keys() - BOOT_KEYS}
    catalog_index = {scope: f"index/{scope}" for scope in scopes}
    if boot.get("catalogs") != catalog_index:
        raise ValueError("boot.json: catalog coverage mismatch")
    all_files, all_aliases, shards = {}, {}, {}
    shard_entries = defaultdict(list)

    for scope, catalog_path in [("boot", None), *sorted(catalog_index.items())]:
        if catalog_path is None:
            catalog = boot
        else:
            path = generation / f"{catalog_path}.json"
            catalog = read_object(path)
            check_meta(path, f"{RESOURCE_ROOT}/{prefix}/{catalog_path}.json", "json")
        if any(catalog.get(field) != value for field, value in header.items()):
            raise ValueError(f"Catalog {scope}: wrong package generation")
        if any(not isinstance(catalog.get(field), dict) for field in ("files", "shards", "aliases")):
            raise ValueError(f"Catalog {scope}: invalid file, shard or alias index")
        if scope == "scripts":
            scenario_rows = sorted(inventory["scenarios"], key=lambda row: row["key"])
            if catalog.get("scenarios") != [scenario_identity(row["key"]) for row in scenario_rows]:
                raise ValueError("Catalog scripts: scenario identity mismatch")
        expected_keys = BOOT_KEYS if scope == "boot" else {
            key for key in files.keys() - BOOT_KEYS if key.startswith(scope + "/")
        }
        if catalog["files"].keys() != expected_keys:
            raise ValueError(f"Catalog {scope}: file coverage mismatch at {min(catalog['files'].keys() ^ expected_keys)}")
        for key, entry in catalog["files"].items():
            if (not isinstance(entry, dict) or entry.keys() != {"bytes", "sha256", "offset", "shard"}
                    or any(entry[field] != value for field, value in files[key].items())
                    or type(entry["offset"]) is not int or entry["offset"] < 0
                    or not isinstance(entry["shard"], str) or entry["shard"] not in catalog["shards"]):
                raise ValueError(f"{key}: invalid packaged file entry")
            shard_entries[entry["shard"]].append((key, entry))
        for name, entry in catalog["shards"].items():
            if (not SHARD_ID.fullmatch(name) or any(token in {".", ".."} for token in name.split("/"))
                    or not isinstance(entry, dict) or entry.keys() != {"bytes", "sha256"}
                    or type(entry["bytes"]) is not int or entry["bytes"] < 0
                    or not isinstance(entry["sha256"], str) or not SHA256.fullmatch(entry["sha256"])
                    or name in shards and shards[name] != entry):
                raise ValueError(f"Catalog {scope}: invalid shard entry {name}")
        all_files.update(catalog["files"])
        all_aliases.update(catalog["aliases"])
        shards.update(catalog["shards"])

    expected_aliases = {key.removesuffix(".jpg") + ".png": key for key in files
                        if key.endswith(".jpg") and key.removesuffix(".jpg") + ".png" not in files}
    if all_aliases != expected_aliases:
        raise ValueError("Catalogs: image alias coverage mismatch")
    if shard_entries.keys() != shards.keys():
        raise ValueError("Catalogs: unreferenced shard")
    for name, entry in shards.items():
        path = generation / "data" / (name + ".bin")
        check_meta(path, f"{RESOURCE_ROOT}/{prefix}/data/{name}.bin", "buffer")
        contents = path.read_bytes()
        if len(contents) != entry["bytes"] or sha256(contents).hexdigest() != entry["sha256"]:
            raise ValueError(f"{name}: shard bytes differ from published index")
        for key, member in shard_entries[name]:
            start = member["offset"]
            end = start + member["bytes"]
            if end > len(contents) or sha256(memoryview(contents)[start:end]).hexdigest() != member["sha256"]:
                raise ValueError(f"{key}: file range differs from inventory in shard {name}")
    return {"generation": header["generation"], "sourceRevision": revision,
            "inventoryDigest": header["inventoryDigest"], "files": len(all_files), "aliases": len(all_aliases),
            "shards": len(shards), "bytes": sum(entry["bytes"] for entry in shards.values()),
            "bootFiles": len(boot["files"]), "bootBytes": sum(entry["bytes"] for entry in boot["shards"].values())}


def verify_package(target, inventory):
    boot_path = target / "boot.json"
    check_meta(target, RESOURCE_ROOT, "directory")
    check_meta(boot_path, f"{RESOURCE_ROOT}/boot.json", "json")
    return verify_generation(target, read_object(boot_path), inventory)
