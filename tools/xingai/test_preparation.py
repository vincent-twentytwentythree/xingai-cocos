"""Synthetic tests for inventory ownership and trace failure diagnostics."""
import json
from pathlib import Path
import random
import unittest

from inventory import assign, scenario
from reference import compare, validate_route


class PreparationTests(unittest.TestCase):
    def test_nested_conditions_and_extensions(self):
        condition = {"op": 114, "ext": {"sub": 5}}
        script = {
            "file": "S_010.eex", "kind": "battle", "scenario_index": 21,
            "scenes": [{"sections": [{"conditions": [{"op": 2}], "body": [
                {"op": 1, "cond": condition}, {"op": 17, "args": [23]}
            ]}]}],
        }
        row = scenario("scripts/S_010.json", json.dumps(script))
        self.assertEqual(row["instructions"], 4)
        self.assertEqual(row["extensions"], {5: 1})
        self.assertEqual(row["jumpOperands"], [[23]])
        with self.assertRaisesRegex(ValueError, "identity"):
            scenario("scripts/R_010.json", json.dumps(script))

    def test_order_independent_assignment(self):
        rows = [dict(id=f"{prefix}_{n:03}", kind=kind, instructions=n % 7 + 1)
                for prefix, kind in [("R", "story"), ("S", "battle")] for n in range(20)]
        def batches():
            return {key: [r["id"] for r in group] for key, group in assign(rows).items()}
        original = batches()
        random.Random(42).shuffle(rows)
        self.assertEqual(original, batches())
        self.assertCountEqual([item for group in original.values() for item in group], [r["id"] for r in rows])
        self.assertCountEqual(original["opening"], ["R_000", "R_001"])

    def test_mismatch_points_to_instruction(self):
        trace = ["[R_001 4.2 #55 d0] set_flag", "flag=1"]
        compare(trace, trace.copy())
        with self.assertRaisesRegex(ValueError, "R_001 4.2 #55.*flag=1 != flag=0"):
            compare(trace, [trace[0], "flag=0"])
        with self.assertRaisesRegex(ValueError, "lengths differ"):
            compare(trace, trace[:1])

    def test_require_expected_exit(self):
        events = ["== scenario 0: R_000", "== scenario 2: R_001",
                  "== scenario 300: R_150", "  [menu] one", "== scenario 214: R_107"]
        validate_route(events, "R_107")
        with self.assertRaisesRegex(ValueError, "Unexpected route"):
            validate_route(events, "R_110")

    def test_workload_has_one_owner_per_scenario(self):
        path = Path(__file__).resolve().parents[2] / "docs/scenarios/WORKLOAD.md"
        lines = [line.split(" | ") for line in path.read_text().splitlines() if line.startswith("| ")]
        assignments = [(key, row[0][2:]) for row in lines if len(row) == 4 and row[1].isdigit()
                       for key in row[3][:-2].split(", ")]
        details = [(row[0][2:], row[2]) for row in lines if len(row) == 7 and row[1].isdigit()]
        self.assertCountEqual(assignments, details)
        ids = {key for key, _ in details}
        self.assertEqual(len(ids), 249)
        self.assertEqual(len(details), 249)
        self.assertEqual(sum(key.startswith("R_") for key in ids), 126)
        self.assertEqual(sum(key.startswith("S_") for key in ids), 123)
