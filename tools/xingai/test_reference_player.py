"""Regression tests for handling player evidence from Godot."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from reference_player import decode_output, patch, verify_player_trace


class PlayerReferenceTests(unittest.TestCase):
    def test_patch_refuses_changed_source_without_partial_edits(self):
        with TemporaryDirectory() as directory:
            script = Path(directory) / "main.gd"
            script.write_text("first anchor\n")
            with self.assertRaisesRegex(ValueError, "Reference source changed"):
                patch(script, [("first anchor", "instrumented"), ("missing anchor", "other")])
            self.assertEqual(script.read_text(), "first anchor\n")

    def test_decode_keeps_observed_skip_and_checkpoints_in_sequence(self):
        source = (
            "Godot Engine v4.8\n"
            "== scenario 0: R_000\n"
            '@@XINGAI {"data":{"state":{}},"instruction":null,"kind":"state",'
            '"scenario":"R_000","scene":null,"section":null}\n'
            '  [sec R_000 0.0] Title\n'
            '== flow-test: skipping story R_000\n'
            '@@XINGAI_DIAGNOSTIC {"kind":"frame","data":{"label":"title"}}\n'
        )
        events, diagnostic = decode_output(source)
        self.assertEqual([event["kind"] for event in events], ["scenario", "state", "section", "forced_skip"])
        self.assertEqual(diagnostic, [{"kind": "frame", "data": {"label": "title"}}])

    def test_require_player_inputs_and_matching_choice_register(self):
        def event(kind, data, scenario=None):
            return {"kind": kind, "scenario": scenario, "data": data}

        profile = Path("/tmp/isolated-xingai")
        checkpoints = [
            event("movie_finish", {"name": "logo", "natural": True}),
            event("input", {"action": "new_game_hover"}),
            event("input", {"action": "new_game"}),
            event("title_selection", {"action": "new_game", "index": 0}),
        ]
        checkpoints.extend(event("state", {"checkpoint": "scenario-entry", "state": {}}, scenario)
                           for scenario in ["R_000", "R_001", "R_150", "R_107"])
        checkpoints.extend([
            event("input", {"action": "choice", "row": 0}),
            event("state", {"checkpoint": "choice", "details": {"register": 1}}),
            event("destination_entry", {"destination": "R_107", "scriptLoaded": True}),
            event("capture_complete", {"destination": "R_107"}),
        ])
        diagnostic = [
            event("environment", {"profile": str(profile), "audio": "CoreAudio"}),
            *(event("audio_mix", {"label": name, "peak": 0.1, "frames": 20})
              for name in ("logo", "title", "title-hover")),
        ]
        _, inputs = verify_player_trace(checkpoints, diagnostic, "accept", profile)
        self.assertEqual(len(inputs), 3)

        wrong_choice = deepcopy(checkpoints)
        wrong_choice[-3]["data"]["details"]["register"] = 2
        with self.assertRaisesRegex(ValueError, "Unexpected choices or registers"):
            verify_player_trace(wrong_choice, diagnostic, "accept", profile)

        with self.assertRaisesRegex(ValueError, "outside the isolated profile"):
            verify_player_trace(checkpoints, diagnostic, "accept", profile.parent)


if __name__ == "__main__":
    unittest.main()
