"""Sampling must never grant full credit or skip a required tactical check."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.xingai.replay_regression import resume_paths
from tools.xingai.report import ROOT, compare_route, file_hash
from tools.xingai.sampling import message_hold
from tools.xingai.scenario_tests import add_run, eighth_battles, finalize, sample_label
from tools.xingai.tactical_evidence import sampled_inspections


class TestSampling(unittest.TestCase):
    def test_defeat_recording_does_not_count_as_a_win_or_enter_full_queue(self):
        with TemporaryDirectory(dir=ROOT) as tmp:
            folder = Path(tmp)
            rows = {"S_079": {"id": "S_079", "tests": []}}
            tape = folder / "tape.json"
            terminal = {"result": 3, "round": 23}
            tape.write_text(json.dumps({"entry": {"file": "S_079"}, "result": terminal,
                                        "stop": {"reason": "game-over"}, "commands": [{}]}))
            (folder / "battle").mkdir()
            (folder / "battle/replay.json").write_text(json.dumps({
                "build": {"id": "test"}, "testMode": "quarter", "outcome": terminal,
                "terminal": terminal, "completedCommands": 1,
                "sources": {"reference": {"path": str(tape), "sha256": file_hash(tape)}}}))
            add_run(rows, folder)
            self.assertEqual(finalize(rows), [])
            self.assertEqual(rows["S_079"]["coverage"], "blocked")
            self.assertEqual(rows["S_079"]["tests"][0]["status"], "defeat replay")

    def test_stopped_story_retains_native_input_count_without_credit(self):
        with TemporaryDirectory(dir=ROOT) as tmp:
            folder = Path(tmp)
            rows = {"R_015": {"id": "R_015", "tests": []}}
            (folder / "summary.json").write_text(json.dumps({
                "testMode": "quarter", "firstGap": {"phase": "story-reference"}, "chapters": [{}],
            }))
            log = folder / "chapter-01" / "story-godot" / "run.log"
            log.parent.mkdir(parents=True)
            log.write_text('@@XINGAI {"kind":"input","scenario":"R_015"}\n' * 2
                           + '@@XINGAI {"kind":"wait","scenario":"R_015"}\n@@XINGAI {"kind":')
            add_run(rows, folder)
            self.assertEqual(finalize(rows), [])
            self.assertEqual(rows["R_015"]["coverage"], "blocked")
            self.assertEqual(sample_label(rows["R_015"]["tests"][0]), " · 2 native inputs")

    def test_rejected_battle_input_is_counted_without_credit_or_a_replay(self):
        with TemporaryDirectory(dir=ROOT) as tmp:
            folder = Path(tmp)
            rows = {"S_018": {"id": "S_018", "tests": []}}
            (folder / "native-attempt.json").write_text(json.dumps({"scenario": "S_018", "testMode": "quarter"}))
            trace = folder / "battle-godot" / "trace-1.jsonl"
            trace.parent.mkdir()
            trace.write_text("".join(json.dumps({"scenario": "S_018", "kind": kind}) + "\n"
                                     for kind in ("input", "player-command", "input")))
            add_run(rows, folder)
            self.assertEqual(finalize(rows), [])
            test, = rows["S_018"]["tests"]
            self.assertEqual((test["nativeInputs"], test["nativeCommands"]), (2, 1))
            self.assertEqual(rows["S_018"]["coverage"], "blocked")

    def test_incomplete_pilot_is_blocked_without_a_paired_recording(self):
        with TemporaryDirectory(dir=ROOT) as tmp:
            rows = {"S_069": {"id": "S_069", "tests": []}}
            (Path(tmp) / "summary.json").write_text(json.dumps({
                "testMode": "quarter", "firstGap": {"phase": "pilot", "detail": "direct transition"},
                "chapters": [{"battle": {"file": "S_069"}, "pilotAttempts": []}],
            }))
            add_run(rows, Path(tmp))
            self.assertEqual(finalize(rows), [])
            self.assertEqual(rows["S_069"]["coverage"], "blocked")
            test = rows["S_069"]["tests"][0]
            self.assertEqual((test["mode"], test["status"]), ("quarter", "pilot incomplete"))

    def test_actual_sample_counts_are_distinct_from_game_commands(self):
        self.assertEqual(sample_label({"commands": 228, "idleChecks": 18, "eligibleIdleChecks": 72}),
                         " · 228 commands · 18/72 idle checks")
        self.assertEqual(sample_label({"verification": {"dialogueClicks": 258, "dialogueReadbacks": 65}}),
                         " · 65/258 dialogue reads")
        self.assertEqual(sample_label({"status": "pilot loss"}), "")

    def test_eighth_commands_count_only_distinct_successful_battle_recordings(self):
        hit = dict(mode="eighth", status="matched", recording="a", commands=228)
        rows = [{"tests": [hit, dict(hit, recording="b", status="blocked")]},
                {"tests": [hit, dict(hit, recording="c", mode="full"),
                           dict(mode="eighth", status="matched", recording="story")]}]
        self.assertEqual(eighth_battles(rows), {"a": 228})

    def test_halved_or_quartered_only_when_the_recording_is_longer(self):
        self.assertEqual([message_hold(600, mode) for mode in ('full', 'half', 'quarter', 'eighth')], [600, 300, 150, 75])
        self.assertEqual(message_hold(0, 'quarter'), 0)
        self.assertEqual(message_hold(100, 'half'), 100)

    def test_sparse_events_preserve_first_prompt_and_order(self):
        events = [{"kind": "player-input" if i % 2 else "walk"} for i in range(20)]
        eligible = list(range(1, 20, 2))
        for mode, stride in [('eighth', 8), ('quarter', 4), ('half', 2)]:
            sample = eligible[::stride]
            replay = {"testMode": mode, "idleInspectionSampling": {
                "eligible": 10, "sampled": len(sample), "eligibleEvents": eligible},
                "idleInspections": [{"event": i} for i in sample]}
            self.assertEqual(sampled_inspections(events, replay), set(eligible) - set(sample))
            replay["idleInspections"].pop(0)
            with self.assertRaisesRegex(ValueError, "sampled idle"):
                sampled_inspections(events, replay)

    def test_sampled_receipts_cannot_pass_in_regular_report(self):
        for mode in ('eighth', 'quarter', 'half'):
            result = compare_route(Path("."), {"name": "sample", "testMode": mode}, {}, {}, {})
            self.assertEqual(result["status"], "blocked")
            self.assertIn("full replay", str(result["firstMismatch"]))

    def test_full_queue_deduplicates_recording_and_verifies_hash(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'replay.json'
            path.write_text("{}")
            attempt = {"mode": "quarter", "status": "matched", "recording": str(path), "sha256": file_hash(path)}
            rows = {key: {"id": key, "tests": []} for key in ("R_001", "R_002", "R_003", "S_003", "S_004")}
            rows["R_001"]["tests"] = [attempt, {**attempt, "mode": "full"}]
            rows["R_002"]["tests"] = [attempt]
            rows["R_003"]["tests"] = [attempt, {**attempt, "mode": "half"}]
            rows["S_003"]["tests"] = [{"mode": "full", "status": "blocked"}]
            queue = finalize(rows)
            self.assertEqual([r["coverage"] for r in rows.values()],
                             ["full", "quarter", "half", "blocked", "untested"])
            self.assertEqual(len(queue), 1)
            self.assertEqual(queue[0]["scenarios"], ["R_002", "R_003"])
            self.assertEqual(resume_paths({"resumeFull": queue}), [path])
            path.write_text("{ }")
            with self.assertRaisesRegex(ValueError, "changed since registration"):
                resume_paths({"resumeFull": queue})
