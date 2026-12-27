"""Acceptance evidence for a tiny exported build, including fail-closed cases."""

from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from uuid import uuid5

from tools.xingai.build_identity import compressed_uuid, inputs, package
from tools.xingai.compare.traces import checkpoint
from tools.xingai.report import compare_batch


REVISION = "a" * 40
SCRIPT = b"opening scenario"


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(inputs.compact_json(value))


class ReportTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.build = self.root / "web"
        self.inventory = self.root / "inventory.json"
        self.evidence = self.root / "evidence"
        self.scenario = self.evidence / "opening/R_000"
        self.record = self.scenario / "record.json"
        self.script_key = "scripts/R_000.json"
        self.script_hash = sha256(SCRIPT).hexdigest()
        metadata = {"bytes": len(SCRIPT), "sha256": self.script_hash}
        required = inputs.BOOT_KEYS | inputs.TABLES.keys() | inputs.SUBTABLES.keys() | inputs.BINARY_SIZES.keys()
        files = {key: {"bytes": 0, "sha256": sha256(b"").hexdigest()} for key in required}
        files[self.script_key] = metadata
        self.digest = sha256(inputs.compact_json(files)).hexdigest()
        row = {"id": "R_000", "index": 0, "kind": "story", "key": self.script_key, "batch": "opening"}
        write_json(self.inventory, {"version": 1, "digest": self.digest, "files": files, "scenarios": [row]})
        stamp = package.stamp({"digest": self.digest}, REVISION)
        prefix = f"xingai/packages/{stamp['generation']}"
        scripts = f"{prefix}/index/scripts"
        shard = f"{prefix}/data/scripts/shard-000"
        assets = (
            ("xingai/boot", "json", {**stamp, "catalogs": {"scripts": "index/scripts"}}),
            (scripts, "json", {"files": {self.script_key: {**metadata, "offset": 1, "shard": "scripts/shard-000"}}}),
            (shard, "bin", b"p" + SCRIPT),
        )
        resources = self.build / "assets/resources"
        config = {"paths": {}, "uuids": [], "versions": {"import": [], "native": []},
                  "packs": {}, "importBase": "import", "nativeBase": "native"}
        for index, (resource, ext, data) in enumerate(assets):
            uuid = uuid5(package.NAMESPACE, f"{resource}.{ext}")
            config["paths"][str(index)] = [resource, 1, 1]
            config["uuids"].append(compressed_uuid(uuid))
            folder = "import" if ext == "json" else "native"
            path = resources / folder / uuid.hex[:2] / f"{uuid}.{ext}"
            if ext == "json":
                write_json(path, [None] * 5 + [[[0, resource.rsplit("/", 1)[-1], data]]])
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                self.shard = path
        write_json(resources / "config.json", config)
        (self.build / "index.html").write_text("<html></html>", encoding="utf-8")
        identity, code = compare_batch(self.inventory, self.build, identify=True)
        self.assertEqual(code, 0)
        self.build_id = identity["build"]["id"]
        write_json(self.record, {
            "version": 1, "id": "R_000", "key": self.script_key, "sha256": self.script_hash,
            "inventoryDigest": self.digest, "buildId": self.build_id,
            "routes": [{"name": name, "status": "complete", "uncoveredBranches": [],
                        "reproduction": f"Play {name} from New Game"}
                       for name in ("accept", "decline")],
        })
        for name in ("accept", "decline"):
            self.write_route(name)

    def write_route(self, name):
        current = self.scenario / name
        initial = {"gold": 0}
        fixture = current / "entry.json"
        write_json(fixture, {"predecessor": {"kind": "new_game", "capture": "Godot title"},
                             "initialState": initial})
        location = ("R_000", 0, 0, None)
        trace = {
            "version": 1, "sourceRevision": REVISION, "inventoryDigest": self.digest,
            "route": name, "initialState": initial, "inputs": [{"ordinal": 0, "action": "new_game"}],
            "entryFixtureSha256": sha256(fixture.read_bytes()).hexdigest(),
            "randomSource": {"algorithm": "game generator", "initialState": 17},
            "randomDrawCount": 1, "runtimeFaults": [], "options": {}, "forcedSkips": [], "checkpoints": [
                checkpoint("scenario", ("R_000", None, None, None), index=0),
                checkpoint("section", location, title="opening"),
                checkpoint("random", location, ordinal=0, value=1),
                checkpoint("state", location, checkpoint="grant", state={"gold": 20}),
                checkpoint("visible", location, check="dialogue", viewport=[960, 720],
                           observed={"text": "Opening", "target": [0, 32, 100, 24]}),
                checkpoint("exit", location, terminal="fixture complete"),
            ],
        }
        write_json(current / "reference.json", trace)
        write_json(current / "replay.json", {**trace, "buildId": self.build_id})

    def edit(self, path, mutate):
        value = json.loads(path.read_text())
        mutate(value)
        write_json(path, value)

    def scan(self, **options):
        return compare_batch(self.inventory, self.build, self.evidence, batch="opening", **options)

    def first_block(self):
        output, code = self.scan()
        self.assertEqual(code, 1)
        self.assertEqual(output["counts"]["matched"], 0)
        return output["scenarios"][0]["firstMismatch"]

    def test_matches_two_routes_and_preserves_evidence(self):
        output, code = self.scan()
        self.assertEqual(code, 0)
        self.assertEqual(output["counts"]["matched"], 1)
        accept, decline = output["scenarios"][0]["routes"]
        self.assertEqual([accept["route"], decline["route"]], ["accept", "decline"])
        self.assertEqual(accept["reference"]["inputs"], 1)
        self.assertEqual(accept["replay"]["exit"], {"terminal": "fixture complete"})

    def test_cli_report_and_batch_comparator_agree(self):
        common = ["--batch", "opening", "--inventory", str(self.inventory),
                  "--build", str(self.build), "--evidence", str(self.evidence)]
        outputs = [subprocess.check_output([sys.executable, "-m", module, *common])
                   for module in ("tools.xingai.report", "tools.xingai.compare")]
        self.assertEqual(*outputs)

    def test_build_change_rejects_stale_evidence(self):
        (self.build / "application.js").write_text("new release", encoding="utf-8")
        self.assertIn("buildId", self.first_block()["detail"])

    def test_packaged_script_must_match_actual_bytes(self):
        self.shard.write_bytes(b"?" * (len(SCRIPT) + 1))
        with self.assertRaisesRegex(ValueError, "packaged script bytes differ"):
            self.scan()

    def test_missing_record_and_route(self):
        self.edit(self.record, lambda record: record["routes"].pop())
        self.assertEqual(self.first_block()["reason"], "missing_route")
        self.record.unlink()
        self.assertEqual(self.first_block()["reason"], "missing_record")

    def test_duplicate_routes_and_ids(self):
        self.edit(self.record, lambda record: record["routes"].append(record["routes"][0]))
        self.assertIn("Duplicate route", self.first_block()["detail"])
        extra = self.scenario.parent / "R_001"
        extra.mkdir()
        (extra / "record.json").write_bytes(self.record.read_bytes())
        output, code = self.scan()
        self.assertEqual(code, 1)
        self.assertTrue(output["invalidEvidence"])
        self.edit(self.inventory, lambda data: data["scenarios"].append(data["scenarios"][0]))
        with self.assertRaisesRegex(ValueError, "duplicate scenario ID"):
            self.scan()

    def test_additional_required_route_cannot_be_omitted(self):
        plan = self.root / "routes.json"
        write_json(plan, {"R_000": ["branch"]})
        output, code = self.scan(plan_path=plan)
        self.assertEqual(code, 1)
        self.assertEqual(output["scenarios"][0]["routes"][-1]["route"], "branch")

    def test_invalid_identity_fields(self):
        original = self.record.read_bytes()
        for field in ("id", "key", "sha256", "inventoryDigest", "buildId"):
            with self.subTest(field=field):
                self.record.write_bytes(original)
                self.edit(self.record, lambda record: record.update({field: "wrong"}))
                self.assertIn(field, self.first_block()["detail"])

    def test_rejects_skip_unknown_handler_and_absent_checkpoints(self):
        replay = self.scenario / "accept/replay.json"
        original = replay.read_bytes()
        changes = (
            (lambda trace: trace.update(options={"WG_SKIPBATTLES": True}), "forced_skip"),
            (lambda trace: trace["checkpoints"].insert(-1, checkpoint("missing-handler",
                ("R_000", 0, 0, 7), handler=121)), "missing-handler"),
            (lambda trace: trace["checkpoints"].pop(4), "visible"),
            (lambda trace: trace["checkpoints"].pop(), "exit checkpoint"),
        )
        for mutate, text in changes:
            with self.subTest(text=text):
                replay.write_bytes(original)
                self.edit(replay, mutate)
                self.assertIn(text, str(self.first_block()))

    def test_rejects_missing_trace_provenance_input_tape_and_draws(self):
        reference = self.scenario / "accept/reference.json"
        original = reference.read_bytes()
        for field in ("entryFixtureSha256", "inputs", "randomDrawCount", "runtimeFaults"):
            with self.subTest(field=field):
                reference.write_bytes(original)
                self.edit(reference, lambda trace: trace.pop(field))
                self.assertEqual(self.first_block()["reason"], "invalid_evidence")

    def test_predecessor_requires_artifact_and_destination(self):
        directory = self.scenario / "accept"
        fixture = directory / "entry.json"
        predecessor = directory / "predecessor.json"
        write_json(predecessor, {"scenario": "R_000", "destination": "wrong", "state": {"gold": 0}})
        self.edit(fixture, lambda data: data.update(predecessor={
            "kind": "scenario", "scenario": "R_000", "capture": "original scenario exit",
            "sha256": sha256(predecessor.read_bytes()).hexdigest(),
        }))
        self.assertIn("outgoing state and destination", self.first_block()["detail"])
        predecessor.unlink()
        self.assertIn("predecessor.json", self.first_block()["detail"])

    def test_first_difference_keeps_checkpoint_location(self):
        replay = self.scenario / "accept/replay.json"
        self.edit(replay, lambda trace: trace["checkpoints"][3]["data"]["state"].update(gold=21))
        mismatch = self.first_block()
        self.assertEqual((mismatch["index"], mismatch["scenario"], mismatch["field"]),
                         (3, "R_000", "data.state.gold"))

    def test_explicit_partial_result_keeps_first_gap(self):
        self.edit(self.record, lambda record: record["routes"][0].update(
            status="blocked", firstMismatch={"reason": "no_reference_exit"},
            reproduction="Replay accept from New Game"))
        self.assertEqual(self.first_block()["reason"], "no_reference_exit")
