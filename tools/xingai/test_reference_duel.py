"""Check the clone hooks and the five known S_067 duel requests."""
import json
from pathlib import Path
import tempfile
import unittest

from tools.xingai import reference_duel
from tools.xingai.reference_next_battle import HOOKS
from tools.xingai.reference_player import PATCHES, patch
from tools.xingai.report import ROOT

ORIGINAL = ROOT.parent / "xingai-godot/game"
EVIDENCE = ROOT / ".xingai/evidence/t28-frame"


class ReferenceDuelTest(unittest.TestCase):
    @unittest.skipUnless(ORIGINAL.is_dir(), "Supplied Godot project is unavailable")
    def test_attaches_duel_hooks_to_the_clone_alongside_the_player_hooks(self):
        with tempfile.TemporaryDirectory() as temp:
            for name, changes in reference_duel.HOOKS.items():
                original = ORIGINAL / "src" / name
                source = original.read_text()
                cloned = Path(temp) / original.name
                cloned.write_text(source)
                patch(cloned, PATCHES.get(name, ()))
                patch(cloned, HOOKS[name])
                for _, replacement in changes:
                    self.assertIn(replacement, cloned.read_text())
                self.assertEqual(original.read_text(), source)

    @unittest.skipUnless(ORIGINAL.is_dir() and EVIDENCE.is_dir(), "Local reference and capture required")
    def test_historical_web_requests_match_five_native_script_pages(self):
        script = json.loads((ORIGINAL / "assets/scripts/S_067.json").read_text())
        body = script["scenes"][1]["sections"][18]["body"]
        positions = (5, 6, 9, 15, 20)
        pages = [
            (pc, [134, 3][body[pc]["args"][0]], body[pc]["args"][1].split("\n"))
            for pc in positions
        ]
        self.assertEqual([body[pc]["op"] for pc in positions], [96, 96, 99, 99, 99])
        web = json.loads((EVIDENCE / "victory-held/segment-0-S_067.json").read_text())
        observed = []
        for reply in web["replies"]:
            payload = reply["request"].get("payload", {})
            if payload.get("layout") != "scripted-duel":
                continue
            site = reply["location"]
            self.assertEqual((site["file"], site["scene"], site["section"]), ("S_067.eex", 1, 18))
            self.assertEqual(reply["reply"]["payload"], {"kind": "ack"})
            observed.append((site["instruction"], payload["speaker"], payload["text"].split("\n")))
        self.assertEqual(observed, pages)

        with (EVIDENCE / "native-paced/trace-1.jsonl").open() as trace:
            native_rows = [json.loads(line) for line in trace]
        self.assertTrue(any(
            row["scenario"] == "S_067" and row["scene"] == 1
            and row["section"] == 18 and row["kind"] == "section"
            for row in native_rows
        ))
        self.assertFalse(any(row["kind"] == "duel-page" for row in native_rows))
