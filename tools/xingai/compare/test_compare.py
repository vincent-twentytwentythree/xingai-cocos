"""Small public fixtures for the private opening-trace comparison tool."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from compare import compare_traces, load_trace, normalize_godot


DIGEST = "b" * 64
REVISION = "a" * 40


def fixture(*lines):
    return {
        "version": 1,
        "sourceRevision": REVISION,
        "inventoryDigest": DIGEST,
        "route": "branch",
        "initialState": {"flags": {"248": False}},
        "inputs": [{"kind": "choice", "index": 0}],
        "checkpoints": normalize_godot(lines),
    }


class ComparisonTests(unittest.TestCase):
    def test_godot_printed_apostrophes_are_distinct_from_literal_backslashes(self):
        prefix = "[R_110 5.0 #156 d1] dialog "
        [row] = normalize_godot([prefix + r"""["don\'t", "path\\'s", "literal\\\'s"]"""])
        self.assertEqual(row["data"]["arguments"], ["don't", "path\\'s", "literal\\'s"])
        with self.assertRaises(ValueError):
            normalize_godot([prefix + r'["bad\q"]'])

    def test_location_and_first_flag_difference(self):
        prefix = ("== scenario 2: R_001", "  [sec R_001 4.2] Intro ")
        expected = fixture(*prefix, "[R_001 4.2 #55 d0] set_flag [248.0, 1.0]", "== scenario 4: R_002")
        repeated = fixture(*prefix, "[R_001 4.2 #55 d0] set_flag [248, 1]", "== scenario 4: R_002")
        changed = fixture(*prefix, "[R_001 4.2 #55 d0] set_flag [248, 0]", "== scenario 6: R_003")
        self.assertIsNone(compare_traces(expected, repeated, inventory_digest=DIGEST, require_fixture=True))
        mismatch = compare_traces(expected, changed)
        self.assertEqual((mismatch["scenario"], mismatch["scene"], mismatch["section"], mismatch["instruction"]),
                         ("R_001", 4, 2, 55))
        self.assertEqual((mismatch["field"], mismatch["expected"], mismatch["actual"]), ("data.flagValue", 1, 0))

    def test_missing_final_checkpoint(self):
        expected = fixture("== scenario 2: R_001", "== scenario 4: R_002")
        actual = fixture("== scenario 2: R_001")
        mismatch = compare_traces(expected, actual)
        self.assertEqual((mismatch["reason"], mismatch["index"], mismatch["scenario"]),
                         ("missing_checkpoint", 1, "R_002"))
        self.assertTrue(mismatch["expectedPresent"])
        self.assertFalse(mismatch["actualPresent"])
        self.assertEqual(compare_traces(actual, expected)["reason"], "extra_checkpoint")

    def test_identical_stale_and_forced_traces_fail(self):
        expected = fixture("== scenario 2: R_001", "== flow-test: skipping story R_001")
        stale = compare_traces(expected, expected, inventory_digest="c" * 64)
        self.assertEqual((stale["reason"], stale["field"]), ("stale_trace", "inventoryDigest"))
        forced = compare_traces(expected, expected)
        self.assertEqual((forced["reason"], forced["index"], forced["scenario"]), ("forced_skip", 1, "R_001"))
        for option in ("WG_GOD", "WG_SKIPBATTLES"):
            expected["options"] = {option: "1"}
            forced = compare_traces(expected, expected)
            self.assertEqual((forced["reason"], forced["field"]), ("forced_skip", f"options.{option}"))

    def test_nested_comparison_preserves_draw_order_and_json_types(self):
        location = {"scenario": "R_001", "scene": 0, "section": 0, "instruction": 2}
        sideband = {"kind": "random", **location, "data": {"draws": [{"bound": 3}, {"bound": 5}]}}
        expected = fixture("== scenario 2: R_001", "@@XINGAI " + json.dumps(sideband))
        actual = deepcopy(expected)
        actual["checkpoints"][1]["data"]["draws"].reverse()
        self.assertEqual(compare_traces(expected, actual)["field"], "data.draws[0].bound")
        actual["initialState"]["flags"]["248"] = 0
        mismatch = compare_traces(expected, actual)
        self.assertEqual(mismatch["field"], 'initialState.flags["248"]')
        self.assertIs(mismatch["expected"], False)
        self.assertIs(type(mismatch["actual"]), int)

    def test_capture_reader_separates_bound_traces_from_legacy_logs(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            trace = directory / "array.json"
            trace.write_text(json.dumps(["== scenario 2: R_001"]), encoding="utf-8")
            capture = directory / "capture.json"
            capture.write_text(json.dumps({"revision": REVISION, "inventoryDigest": DIGEST}), encoding="utf-8")
            legacy = load_trace(trace, legacy_capture=capture, route="branch")
            self.assertIsNone(compare_traces(legacy, legacy, inventory_digest=DIGEST))
            self.assertEqual(compare_traces(legacy, legacy, require_fixture=True)["field"], "initialState")
            trace.write_text(json.dumps(legacy), encoding="utf-8")
            self.assertEqual(load_trace(trace), legacy)

    def test_normalization_removes_only_volatile_log_fields(self):
        common = ("== scenario 3: S_001", "  [sec S_001 1.2] Enemy turn 7 phase 2")
        log = normalize_godot([*common, "round 5 (turn 7/20) t=314 ms: player side 1, enemy side 4, third 0",
                               "WARNING: /tmp/first/game/project.godot", "  [speaker] /tmp/first/game  "],
                              path_roots=("/tmp/first",))
        self.assertEqual(log[1]["data"], {"title": "Enemy", "turn": 7, "phase": 2})
        self.assertEqual(log[2]["data"]["turn"], 7)
        self.assertEqual(log[3]["data"]["message"], "WARNING: <local>/game/project.godot")
        self.assertEqual(log[4]["data"]["text"], "/tmp/first/game  ")
