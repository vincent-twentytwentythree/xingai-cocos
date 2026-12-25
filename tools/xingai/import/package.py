"""Stage data, shard bytes and write Creator resources with stable identities."""

from collections import defaultdict
from hashlib import sha256
import json
from pathlib import PurePosixPath
from uuid import UUID, uuid5

from .inputs import BOOT_KEYS, compact_json, read_input, scenario_identity


VERSION = 1
SHARD_BYTES = 2 * 1024 * 1024
NAMESPACE = UUID("f2feb6b3-274c-430a-972b-5875049ca2f2")
RESOURCE_ROOT = "xingai"
IMPORTERS = {
    "directory": ("1.2.0", []),
    "json": ("2.0.1", [".json"]),
    "buffer": ("1.0.3", [".bin", ".json"]),
}


def stamp(inventory, revision):
    specification = {"version": VERSION, "inventoryDigest": inventory["digest"],
                     "sourceRevision": revision, "shardBytes": SHARD_BYTES}
    generation = sha256(compact_json(specification)).hexdigest()
    return {**specification, "generation": generation}


def sidecar(path):
    return path.with_name(path.name + ".meta")


def metadata(path, resource, importer):
    version, files = IMPORTERS[importer]
    uuid = str(uuid5(NAMESPACE, resource))
    meta = {"ver": version, "importer": importer, "imported": True, "uuid": uuid,
            "files": files, "subMetas": {}, "userData": {}}
    sidecar(path).write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")


def json_asset(path, resource, data):
    path.write_bytes(compact_json(data, ascii_only=False) + b"\n")
    metadata(path, resource, "json")


def shard_group(key):
    path = PurePosixPath(key)
    namespace = path.parts[0]
    if key in BOOT_KEYS and namespace in {"fonts", "gfx"}:
        return "boot/" + namespace, False
    # Each file in these groups can be fetched and released independently.
    if (namespace in {"audio", "video"} or namespace == "scripts" and path.name != "opcodes.json"
            or path.parts[:2] in {("gfx", "maps"), ("gfx", "backgrounds")} and path.suffix != ".json"):
        return key, True
    return path.parent.as_posix(), False


def empty_catalog(header):
    return {**header, "files": {}, "shards": {}, "aliases": {}}


def assemble(source, target, inventory, revision):
    header = stamp(inventory, revision)
    prefix = f"packages/{header['generation']}"
    generation = target / prefix
    generation.mkdir(parents=True)
    boot = empty_catalog(header)
    boot["catalogs"] = {}
    files = inventory["files"]
    scenarios = {row["key"]: row for row in inventory["scenarios"]}
    catalogs = defaultdict(lambda: empty_catalog(header))
    groups = defaultdict(list)
    for key in sorted(files):
        groups[shard_group(key)].append(key)

    def shard(group, number, keys, singleton):
        shard_id = f"{group}.source" if singleton else f"{group}/shard-{number:03}"
        path = generation / "data" / (shard_id + ".bin")
        path.parent.mkdir(parents=True, exist_ok=True)
        locations = {}
        offset = 0
        digest = sha256()
        used_by = set()
        with path.open("wb") as stream:
            for key in keys:
                source_info = files[key]
                payload = read_input(source / key, key, source_info, scenarios)
                fingerprint = source_info["sha256"]
                if fingerprint not in locations:
                    locations[fingerprint] = offset
                    stream.write(payload)
                    digest.update(payload)
                    offset += len(payload)
                namespace = "boot" if key in BOOT_KEYS else key.split("/", 1)[0]
                catalog = boot if namespace == "boot" else catalogs[namespace]
                catalog["files"][key] = {**source_info, "shard": shard_id, "offset": locations[fingerprint]}
                if key.endswith(".jpg"):
                    alias = key.removesuffix(".jpg") + ".png"
                    if alias not in files:
                        catalog["aliases"][alias] = key
                used_by.add(namespace)
        info = {"bytes": offset, "sha256": digest.hexdigest()}
        for namespace in used_by:
            (boot if namespace == "boot" else catalogs[namespace])["shards"][shard_id] = info
        metadata(path, f"{RESOURCE_ROOT}/{prefix}/data/{shard_id}.bin", "buffer")

    for (group, singleton), keys in sorted(groups.items()):
        batch = []
        size = 0
        number = 0
        for key in keys:
            length = files[key]["bytes"]
            if batch and size + length > SHARD_BYTES:
                shard(group, number, batch, singleton)
                number += 1
                batch, size = [], 0
            batch.append(key)
            size += length
        shard(group, number, batch, singleton)

    index = generation / "index"
    index.mkdir()
    for namespace, catalog in sorted(catalogs.items()):
        if namespace == "scripts":
            catalog["scenarios"] = [scenario_identity(key) for key in sorted(scenarios)]
        boot["catalogs"][namespace] = f"index/{namespace}"
        json_asset(index / f"{namespace}.json", f"{RESOURCE_ROOT}/{prefix}/index/{namespace}.json", catalog)

    for folder in [target, *sorted(path for path in target.rglob("*") if path.is_dir())]:
        relative = folder.relative_to(target).as_posix()
        resource = RESOURCE_ROOT if relative == "." else f"{RESOURCE_ROOT}/{relative}"
        metadata(folder, resource, "directory")
    json_asset(target / "boot.json", f"{RESOURCE_ROOT}/boot.json", boot)
    return boot
