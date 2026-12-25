"""Exercise package validation and publication without private assets."""

from hashlib import sha256
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from .inputs import BINARY_SIZES, BOOT_KEYS, SUBTABLES, TABLES, compact_json, read_inventory, scenario_identity
from .publish import import_content, import_lock
from .verify import read_object, verify_package


REVISION = "a" * 40
HEADER = {
    ".jpg": b"\xff\xd8\xff", ".mp3": b"ID3", ".ogv": b"OggS", ".otf": b"OTTO",
    ".png": b"\x89PNG\r\n\x1a\n", ".txt": b"local test", ".wav": b"RIFF\0\0\0\0WAVE",
}


class PackageTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.source = self.root / "source"
        self.target = self.root / "creator/resources/xingai"
        self.staging = self.root / "staging"
        self.inventory = self.root / "inventory.json"
        for key in BOOT_KEYS | {"gfx/screens/04.jpg", "gfx/units/one.png", "gfx/units/two.png", "audio/bgm/19.mp3"}:
            self.write(key, HEADER[Path(key).suffix])
        for key, length in TABLES.items():
            self.write(key, compact_json([{"id": i} for i in range(length)]))
        for key, fields in SUBTABLES.items():
            self.write(key, compact_json({field: list(range(length)) for field, length in fields.items()}))
        for key, length in BINARY_SIZES.items():
            self.write(key, bytes(length))
        for key in ("scripts/R_000.json", "scripts/R_001.json"):
            row = scenario_identity(key)
            self.write(key, compact_json({"file": row["id"] + ".eex", "scenario_index": row["index"],
                                          "kind": row["kind"], "scenes": [{"sections": []}]}))

    def write(self, key, data):
        path = self.source / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def index(self):
        files = {}
        scenarios = []
        for path in sorted(self.source.rglob("*")):
            if path.is_file():
                key = path.relative_to(self.source).as_posix()
                payload = path.read_bytes()
                files[key] = {"bytes": len(payload), "sha256": sha256(payload).hexdigest()}
                if key.startswith("scripts/"):
                    scenarios.append({**scenario_identity(key), "scenes": 1, "sections": 0})
        return self.put_index({"version": 1, "files": files, "scenarios": scenarios})

    def put_index(self, inventory):
        inventory["digest"] = sha256(compact_json(inventory["files"])).hexdigest()
        self.inventory.write_bytes(compact_json(inventory))
        return inventory

    def install(self, inventory):
        return import_content(self.source, self.target, self.staging, inventory, REVISION)

    def test_repeat_output_and_source_independent_resolution(self):
        inventory = self.index()
        self.assertEqual(read_inventory(self.inventory), inventory)
        first = self.install(inventory)
        boot_path = self.target / "boot.json"
        mtime = boot_path.stat().st_mtime_ns
        boot = read_object(boot_path)
        self.assertEqual(set(boot["files"]), BOOT_KEYS)
        self.assertEqual(boot["aliases"]["gfx/screens/00.png"], "gfx/screens/00.jpg")
        generation = self.target / "packages" / first["generation"]
        scripts = read_object(generation / "index/scripts.json")
        audio = read_object(generation / "index/audio.json")
        art = read_object(generation / "index/gfx.json")
        self.assertNotEqual(scripts["files"]["scripts/R_000.json"]["shard"], scripts["files"]["scripts/R_001.json"]["shard"])
        self.assertNotIn("audio/bgm/19.mp3", boot["files"])
        self.assertIn("audio/bgm/19.mp3", audio["files"])
        self.assertEqual(art["files"]["gfx/units/one.png"], art["files"]["gfx/units/two.png"])
        repeat = self.install(inventory)
        self.assertTrue(first.pop("published"))
        self.assertFalse(repeat.pop("published"))
        self.assertEqual(first, repeat)
        self.assertEqual(boot_path.stat().st_mtime_ns, mtime)
        self.source.rename(self.root / "source-disconnected")
        self.assertEqual(verify_package(self.target, inventory)["files"], len(inventory["files"]))

    def test_retry_after_termination_during_publish(self):
        first_inventory = self.index()
        first = self.install(first_inventory)
        self.write("audio/bgm/19.mp3", b"ID3revised")
        second_inventory = self.index()
        script = """
from importlib import import_module
from pathlib import Path
import os
import sys
from unittest.mock import patch

importer = import_module('tools.xingai.import.publish')
inputs = import_module('tools.xingai.import.inputs')
source, target, staging, index = map(Path, sys.argv[1:])
replace = os.replace
def interrupt(staged, live):
    if live == target / 'boot.json':
        os._exit(96)
    replace(staged, live)
with patch.object(importer.os, 'replace', interrupt):
    importer.import_content(source, target, staging, inputs.read_inventory(index), 'a' * 40)
"""
        child = subprocess.run([sys.executable, "-c", script, str(self.source), str(self.target),
                                str(self.staging), str(self.inventory)], check=False)
        self.assertEqual(child.returncode, 96)
        self.assertEqual(verify_package(self.target, first_inventory)["generation"], first["generation"])
        self.assertEqual(len(list((self.target / "packages").glob("*/index"))), 2)
        second = self.install(second_inventory)
        self.assertTrue(second["published"])
        self.assertNotEqual(first["generation"], second["generation"])
        self.assertEqual(verify_package(self.target, second_inventory)["generation"], second["generation"])
        self.assertFalse(list(self.staging.glob("*/pending")))

    def test_rejects_concurrent_import_and_bad_inputs(self):
        inventory = self.index()
        with import_lock(self.staging, self.target):
            with self.assertRaisesRegex(ValueError, "already running"):
                self.install(inventory)
        self.install(inventory)
        boot = (self.target / "boot.json").read_bytes()
        (self.source / "gfx/screens/04.jpg").unlink()
        with self.assertRaisesRegex(ValueError, "Missing indexed input gfx/screens/04.jpg"):
            self.install(inventory)
        self.write("gfx/screens/04.jpg", b"changed")
        with self.assertRaisesRegex(ValueError, "gfx/screens/04.jpg: source bytes differ"):
            self.install(inventory)
        self.write("gfx/screens/04.jpg", HEADER[".jpg"])
        self.write("data/classes.json", b"[]")
        with self.assertRaisesRegex(ValueError, "data/classes.json: expected 80"):
            self.install(self.index())
        self.assertEqual((self.target / "boot.json").read_bytes(), boot)

    def test_manifest_names_duplicate_scenario_and_case_collisions(self):
        inventory = self.index()
        inventory["scenarios"].append(inventory["scenarios"][0])
        self.put_index(inventory)
        with self.assertRaisesRegex(ValueError, "duplicate scenario ID R_000"):
            read_inventory(self.inventory)
        inventory["scenarios"].pop()
        inventory["files"]["gfx/screens/04.JPG"] = inventory["files"]["gfx/screens/04.jpg"]
        self.put_index(inventory)
        with self.assertRaisesRegex(ValueError, "Case collision: gfx/screens/04.JPG and gfx/screens/04.jpg"):
            read_inventory(self.inventory)
        del inventory["files"]["gfx/screens/04.JPG"]
        inventory["files"]["gfx/Units/one.png"] = inventory["files"]["gfx/units/one.png"]
        self.put_index(inventory)
        with self.assertRaisesRegex(ValueError, "Case collision: gfx/Units/one.png and gfx/units/one.png"):
            read_inventory(self.inventory)

    def test_source_free_verifier_reports_bad_shard(self):
        inventory = self.index()
        result = self.install(inventory)
        boot = read_object(self.target / "boot.json")
        shard = boot["files"]["video/logo.ogv"]["shard"]
        path = self.target / "packages" / result["generation"] / "data" / (shard + ".bin")
        path.write_bytes(b"wrong bytes")
        with self.assertRaisesRegex(ValueError, "video/logo.ogv.source: shard bytes differ"):
            verify_package(self.target, inventory)
