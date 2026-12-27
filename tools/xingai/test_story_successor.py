"""Check automatic successor evidence while preserving the paired story entry."""

from base64 import b64encode
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.xingai.connected_battle_evidence import checked_battle_segments
from tools.xingai.connected_evidence import artifact
from tools.xingai.opening_evidence import SAVE_RANGES
from tools.xingai.reference_player import write_json
from tools.xingai.story_successor import story_checkpoint


BATTLE = {"file": "S_003", "index": 7}
ENTRY = {"file": "R_004", "index": 8}
NEXT = {"file": "R_062", "index": 124}
SCENARIO_OFFSET = 0x4B0776 - SAVE_RANGES[0]


def snapshot(index, extra_byte=0):
    data = bytes([extra_byte]) + bytes(SCENARIO_OFFSET - 1) + index.to_bytes(2, "little")
    return {"state": {"scenarioIndex": index, "gold": 123}, "randomSeed": 456,
            "memory": {"ranges": [b64encode(data).decode(), ""], "pages": {}, "heap": ""},
            "battle": {"result": 2, "round": 11}}


def segment(visit):
    return {"id": visit["file"], "index": visit["index"], "entry": snapshot(visit["index"]),
            "events": [], "random": [], "waits": [], "replies": [], "sorties": [], "faults": []}


class StoryCheckpointTests(unittest.TestCase):
    def test_checkpoint_requires_an_actual_intermediate_story_entry(self):
        state = {"scenarioIndex": NEXT["index"]}
        tape = {"route": [ENTRY, NEXT, BATTLE], "intermediate": [{**NEXT, "state": state}]}
        capture = {"stopAtEntry": False}
        self.assertEqual(story_checkpoint(capture, tape, 1), (1, state))
        for invalid in (None, -1, 0, 2, 3):
            with self.assertRaises(ValueError):
                story_checkpoint(capture, tape, invalid)
        tape["intermediate"][0]["file"] = ENTRY["file"]
        with self.assertRaisesRegex(ValueError, "identity differs"):
            story_checkpoint(capture, tape, 1)

    def test_default_requires_the_recorded_stop_at_entry(self):
        tape = {"route": [ENTRY, NEXT], "destination": {**NEXT, "beforeStageStart": True},
                "destinationState": {"scenarioIndex": NEXT["index"]}}
        self.assertEqual(story_checkpoint({"stopAtEntry": True}, tape, None), (1, tape["destinationState"]))
        with self.assertRaises(ValueError):
            story_checkpoint({"stopAtEntry": False}, tape, None)


class AutomaticStorySuccessorTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        opening = segment(BATTLE)
        opening.update(destination=ENTRY["file"], finish="scenes-exhausted", exit=snapshot(BATTLE["index"]))
        automatic = segment(ENTRY)
        automatic.update(destination=NEXT["file"], finish="scenario-end", exit=snapshot(NEXT["index"] - 1),
                         events=[{"kind": "instruction",
                                  "data": {"operation": "goto_scenario", "arguments": [NEXT["index"] - 1]}}])
        self.segments = [opening, automatic, segment(NEXT)]
        self.inputs = [{"file": None, "site": None}, {"file": "S_003.eex", "site": {"file": "S_003.eex"}}]

    def receipts(self):
        manifests = []
        for ordinal, segment in enumerate(self.segments):
            filename = f"segment-{ordinal}-{segment['id']}.json"
            path = self.folder / filename
            write_json(path, segment)
            manifests.append({"file": segment["id"], "index": segment["index"], "filename": filename,
                              "sha256": artifact(path)["sha256"], "draws": 0, "entry": segment["entry"]["battle"],
                              "exit": segment.get("exit", {}).get("battle"), "destination": segment.get("destination")})
        return {"segments": manifests, "inputs": self.inputs}

    def verify(self):
        return checked_battle_segments(self.folder, self.receipts(), BATTLE, ENTRY)

    def test_retains_the_paired_entry_and_every_automatic_segment(self):
        segments, paths, automatic = self.verify()
        self.assertEqual(segments, self.segments)
        self.assertEqual(segments[1]["entry"]["state"]["scenarioIndex"], ENTRY["index"])
        self.assertEqual([path.name for path in paths], ["segment-0-S_003.json", "segment-1-R_004.json",
                                                        "segment-2-R_062.json"])
        self.assertEqual(automatic, [{"from": ENTRY, "to": NEXT}])

    def test_two_segment_capture_keeps_ordinary_successor_waits(self):
        self.segments = self.segments[:2]
        self.segments[1] = segment(ENTRY)
        self.segments[1]["waits"].append({"request": {"kind": "input"}})
        segments, _, automatic = self.verify()
        self.assertEqual(segments[1], self.segments[1])
        self.assertEqual(automatic, [])

    def test_pending_automatic_effect_can_be_observed_at_tail(self):
        location = {"file": "R_062.eex", "scene": 2}
        wait = {"after": 20, "location": location, "request": {"kind": "effect", "payload": {"kind": "background"}}}
        self.segments[-1]["waits"].append(wait)
        self.assertEqual(self.verify()[2], [{"from": ENTRY, "to": NEXT}])

    def test_rejects_any_observed_successor_or_unlocated_final_click(self):
        for click in ({"file": "R_004.eex"}, {"file": "S_003.eex", "site": {"file": "R_062.eex"}}, {"file": None}):
            with self.subTest(click=click):
                self.inputs.append(click)
                with self.assertRaisesRegex(ValueError, "Physical input"):
                    self.verify()
                self.inputs.pop()

    def test_rejects_choice_in_intermediate_story(self):
        choice = {"after": 20, "location": {"file": "R_004.eex"}, "request": {"kind": "input"}}
        self.segments[1]["waits"].append(choice)
        self.segments[1]["replies"].append({**choice, "reply": {"kind": "input"}})
        with self.assertRaisesRegex(ValueError, "unverified effect wait"):
            self.verify()

    def test_rejects_changed_tail_even_when_visit_is_unchanged(self):
        replay = self.receipts()
        tail = deepcopy(self.segments[-1])
        tail["events"] = [{"kind": "unknown"}]
        write_json(self.folder / replay["segments"][-1]["filename"], tail)
        with self.assertRaisesRegex(ValueError, "Chrome segment changed"):
            checked_battle_segments(self.folder, replay, BATTLE, ENTRY)

    def test_rejects_jump_without_an_executed_instruction(self):
        self.segments[1]["events"][0]["data"]["arguments"] = [NEXT["index"]]
        with self.assertRaisesRegex(ValueError, "Missing recorded automatic scenario jump"):
            self.verify()

    def test_rejects_changed_memory_between_story_visits(self):
        self.segments[2]["entry"] = snapshot(NEXT["index"], extra_byte=10)
        with self.assertRaisesRegex(ValueError, "outside the scenario register"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
