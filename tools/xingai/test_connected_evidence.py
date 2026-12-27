from base64 import b64encode
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.xingai.connected_evidence import (
    RNG_ADDRESS, SAVE_RANGES, VISIT, file_hash, first_dialogue, read_chrome_save,
    read_godot_save, save_checksum,
)


class ConnectedEvidenceTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.body = self.folder / "autosave.json"
        self.summary = self.folder / "autosave.info.json"
        offset = RNG_ADDRESS - SAVE_RANGES[0]
        self.memory = {"ranges": [b64encode(bytes(offset) + b"\x02\0\0\0").decode(), ""],
                       "heap": "", "pages": {}}

    def write(self, path, value):
        path.write_text(json.dumps(value), encoding="utf-8")

    def test_godot_rejects_mid_stage_extra(self):
        summary = {"version": 1, "scenario": 2, "chapter_title": "Victory", "time": "test"}
        body = {**summary, "mem": self.memory, "extra": {}, "party": [0, 1],
                "inventory": [], "ivars": {}, "play_time": 100}
        self.write(self.summary, summary)
        self.write(self.body, body)
        state = {"party": [0, 1]}
        self.assertEqual(read_godot_save(self.folder, state, self.memory)["autosave.json"]["sha256"],
                         file_hash(self.body))
        successor = {"file": "R_002", "index": 4}
        with self.assertRaisesRegex(ValueError, "observed successor entry"):
            read_godot_save(self.folder, state, self.memory, successor)
        self.write(self.body, {**body, "scenario": 4})
        self.write(self.summary, {**summary, "scenario": 4})
        read_godot_save(self.folder, state, self.memory, successor)
        self.write(self.summary, summary)
        self.write(self.body, {**body, "extra": {"scene": 1}})
        with self.assertRaisesRegex(ValueError, "observed successor entry"):
            read_godot_save(self.folder, state, self.memory)

    def test_chrome_binds_the_native_envelope_to_observed_entry(self):
        summary = {"version": 1, "scenario": 2, "chapterTitle": "勝利"}
        cursor = {"id": "R_001", "scene": 0, "lastIf": -1, "nextWaitId": 1,
                  "phase": {"kind": "select", "section": 0, "pc": 0, "selected": None},
                  "workSinceBoundary": 0, "backJumpsSinceProgress": 0}
        body = {"summary": summary, "playTime": 100, "random": {"seed": 2, "ordinal": 100},
                "checkpoint": {"kind": "story", "stage": {"kind": "entry"}, "cursor": cursor},
                "memory": {**self.memory, "pages": [], "imageChanges": []}}
        payload = json.dumps(body, ensure_ascii=False)
        self.write(self.body, {"format": "xingai-campaign", "version": 1,
                               "payload": payload, "checksum": save_checksum(payload)})
        self.write(self.summary, summary)
        receipt = {**VISIT, "body": self.body.name, "bodySha256": file_hash(self.body),
                   "summary": self.summary.name, "summarySha256": file_hash(self.summary)}
        entry = {"memory": self.memory, "randomSeed": 2}
        read_chrome_save(self.folder, receipt, entry, 100)
        with self.assertRaisesRegex(ValueError, "memory or RNG"):
            read_chrome_save(self.folder, receipt, entry, 101)
        self.body.write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "hashes or visit"):
            read_chrome_save(self.folder, receipt, entry, 100)

    def test_first_input_proves_the_dialogue_site(self):
        dialogue = {"request": {"kind": "input", "payload": {"kind": "dialogue"}},
                    "location": {"file": "R_001.eex", "index": 2, "scene": 1, "section": 0,
                                 "instruction": 48}}
        effect = {"request": {"kind": "effect"}}
        self.assertEqual(first_dialogue({"waits": [effect, dialogue]}), {"kind": "dialogue"})
        dialogue["location"]["instruction"] = 47
        with self.assertRaisesRegex(ValueError, "different script location"):
            first_dialogue({"waits": [effect, dialogue]})
