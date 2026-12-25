"""Validate the indexed source paths, table dimensions and asset headers."""

from hashlib import sha256
import json
from pathlib import PurePosixPath
import re


GROUPS = {"audio", "data", "fonts", "gfx", "scripts", "video"}
FORMATS = {".bin", ".jpg", ".json", ".mp3", ".ogv", ".otf", ".png", ".txt", ".wav"}
SHA256 = re.compile(r"[a-f0-9]{64}\Z")
SCENARIO = re.compile(r"scripts/([RS])_(\d{3})\.json\Z")
TABLES = {
    "data/persons.json": 1024,
    "data/classes.json": 80,
    "data/class_families.json": 40,
    "data/items.json": 256,
    "data/shops.json": 128,
    "data/strategies.json": 144,
}
BINARY_SIZES = {"data/exe_image.bin": 1320960, "data/gbk.bin": 48132}
SUBTABLES = {
    "data/names.json": {"classes": 80, "class_families": 40, "terrain": 34},
    "data/skills.json": {"specials": 255, "item_effects": 230, "queries": 163},
    "data/sprite_tables.json": {"r_sprite": 1024, "s_sprite": 1024},
    "data/terrain.json": {"names": 34},
    "data/texts.json": {"texts": 2507},
}
BOOT_KEYS = frozenset({
    "gfx/screens/00.jpg", "gfx/screens/01.png", "gfx/screens/02.png", "gfx/screens/03.png",
    "gfx/ui/u_select/11.png", "audio/bgm/18.mp3", "audio/se/se15.wav", "video/logo.ogv",
    "fonts/NotoSerifSC-game.otf", "fonts/OFL.txt",
})


def compact_json(value, *, ascii_only=True):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=ascii_only,
                      allow_nan=False).encode("utf-8")


def parse_json(payload, name):
    def pairs(entries):
        result = {}
        for key, value in entries:
            if key in result:
                raise ValueError(f"duplicate JSON field {key!r}")
            result[key] = value
        return result

    def reject_constant(value):
        raise ValueError(f"invalid JSON number {value}")

    try:
        return json.loads(payload, object_pairs_hook=pairs, parse_constant=reject_constant)
    except ValueError as error:
        raise ValueError(f"{name}: {error}") from error


def asset_key(key):
    path = PurePosixPath(key)
    if path.as_posix() != key or any(not re.fullmatch(r"[A-Za-z0-9_@.-]+", part) or part in (".", "..")
                                    for part in key.split("/")):
        raise ValueError(f"Unsafe asset path {key!r}")
    if len(path.parts) < 2 or path.parts[0] not in GROUPS or path.suffix not in FORMATS:
        raise ValueError(f"Unsupported asset path {key}")
    return path


def scenario_identity(key):
    match = SCENARIO.fullmatch(key)
    if not match:
        raise ValueError(f"Unsupported scenario path {key}")
    prefix, number = match.groups()
    return {
        "id": f"{prefix}_{number}", "kind": "story" if prefix == "R" else "battle",
        "index": 2 * int(number) + (prefix == "S"), "key": key,
    }


def read_inventory(path):
    document = parse_json(path.read_bytes(), path)
    if not isinstance(document, dict) or type(document.get("version")) is not int or document["version"] != 1:
        raise ValueError(f"{path}: unsupported inventory version")
    files = document.get("files")
    if not isinstance(files, dict) or not files:
        raise ValueError(f"{path}: missing inventory files")
    folded = {}
    for key in files:
        if key.casefold() in folded:
            raise ValueError(f"Case collision: {folded[key.casefold()]} and {key}")
        folded[key.casefold()] = key
    for key, metadata in files.items():
        asset_key(key)
        if (not isinstance(metadata, dict) or metadata.keys() != {"bytes", "sha256"}
                or type(metadata["bytes"]) is not int or metadata["bytes"] < 0
                or not isinstance(metadata["sha256"], str) or not SHA256.fullmatch(metadata["sha256"])):
            raise ValueError(f"{key}: invalid inventory byte count or SHA-256")
    missing = (BOOT_KEYS | TABLES.keys() | SUBTABLES.keys() | BINARY_SIZES.keys()) - files.keys()
    if missing:
        raise ValueError(f"Missing required inventory input {min(missing)}")
    if sha256(compact_json(files)).hexdigest() != document.get("digest"):
        raise ValueError(f"{path}: inventory digest does not match indexed files")

    rows = document.get("scenarios")
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"{path}: missing scenario index")
    scenarios = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("key"), str):
            raise ValueError(f"{path}: invalid scenario row")
        key = row["key"]
        identity = scenario_identity(key)
        if type(row.get("index")) is not int or any(row.get(field) != value for field, value in identity.items()):
            raise ValueError(f"{key}: inventory scenario identity mismatch")
        if key in scenarios:
            raise ValueError(f"{key}: duplicate scenario ID {identity['id']}")
        scenarios[key] = row
    expected = {key for key in files if SCENARIO.fullmatch(key)}
    if expected != scenarios.keys():
        raise ValueError(f"{min(expected ^ scenarios.keys())}: inventory scenario coverage mismatch")
    return document


def check_source_tree(source, indexed):
    if not source.is_dir():
        raise ValueError(f"Missing source assets directory {source}")
    actual = set()
    folded = {}
    for path in sorted(source.rglob("*")):
        if path.name == ".DS_Store" or path.suffix in (".uid", ".import"):
            continue
        key = path.relative_to(source).as_posix()
        if path.is_symlink():
            raise ValueError(f"Unexpected symlink {key}")
        if key.casefold() in folded:
            raise ValueError(f"Case collision: {folded[key.casefold()]} and {key}")
        folded[key.casefold()] = key
        if path.is_file():
            actual.add(key)
        elif not path.is_dir():
            raise ValueError(f"Unsupported filesystem entry {key}")
    if absent := indexed.keys() - actual:
        raise ValueError(f"Missing indexed input {min(absent)}")
    if extra := actual - indexed.keys():
        raise ValueError(f"Unindexed source input {min(extra)}")


def validate_json(key, payload, scenarios):
    data = parse_json(payload, key)
    if key in TABLES:
        length = TABLES[key]
        if not isinstance(data, list) or len(data) != length:
            raise ValueError(f"{key}: expected {length} indexed records")
        for index, row in enumerate(data):
            if not isinstance(row, dict) or type(row.get("id")) is not int or row["id"] != index:
                raise ValueError(f"{key}: duplicate or out-of-order record ID at {index}")
    if key in SUBTABLES:
        if not isinstance(data, dict):
            raise ValueError(f"{key}: expected a JSON object")
        for field, length in SUBTABLES[key].items():
            value = data.get(field)
            if not isinstance(value, list) or len(value) != length:
                raise ValueError(f"{key}: {field} must contain {length} records")
    if key in scenarios:
        row = scenarios[key]
        if (not isinstance(data, dict) or type(data.get("scenario_index")) is not int
                or (data.get("file"), data.get("kind"), data["scenario_index"]) != (
                    row["id"] + ".eex", row["kind"], row["index"],
                )):
            raise ValueError(f"{key}: source scenario identity mismatch")
        scenes = data.get("scenes")
        if not isinstance(scenes, list) or len(scenes) != row.get("scenes") or any(
            not isinstance(scene, dict) or not isinstance(scene.get("sections"), list) for scene in scenes
        ):
            raise ValueError(f"{key}: source scene metadata mismatch")
        if sum(len(scene["sections"]) for scene in scenes) != row.get("sections"):
            raise ValueError(f"{key}: source section count mismatch")


def read_input(path, key, expected, scenarios):
    payload = path.read_bytes()
    if len(payload) != expected["bytes"] or sha256(payload).hexdigest() != expected["sha256"]:
        raise ValueError(f"{key}: source bytes differ from inventory, regenerate xingai:inventory")
    if key in BINARY_SIZES and len(payload) != BINARY_SIZES[key]:
        raise ValueError(f"{key}: expected {BINARY_SIZES[key]} binary bytes")
    suffix = path.suffix
    if suffix == ".json":
        validate_json(key, payload, scenarios)
    signatures = {
        ".jpg": (b"\xff\xd8\xff",), ".mp3": (b"ID3", b"\xff"), ".ogv": (b"OggS",),
        ".otf": (b"OTTO",), ".png": (b"\x89PNG\r\n\x1a\n",), ".wav": (b"RIFF",),
    }
    if suffix in signatures and (not payload.startswith(signatures[suffix])
                                 or suffix == ".wav" and payload[8:12] != b"WAVE"):
        raise ValueError(f"{key}: invalid {suffix} file header")
    return payload
