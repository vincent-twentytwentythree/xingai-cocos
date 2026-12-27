"""A baseline groups verified story visits and their dependent battles."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.xingai.connected_evidence import artifact
from tools.xingai.replay_regression import connected_runs, recorded_runs, select_groups, sequence, visit_index, write_json


class RegressionPlanTest(unittest.TestCase):
    def test_direct_battle_recording_keeps_both_predecessors(self):
        with TemporaryDirectory() as out:
            root = Path(out)
            build = {"inventoryDigest": "test"}
            parent = root / "entry.json"
            write_json(parent, {})
            for name in ("R_060", "S_060", "S_062"):
                battle = name.startswith("S")
                tape = root / f"{name}-tape.json"
                write_json(tape, {"entry": {"file": name}} if battle else
                           {"route": [{"file": name}, {"file": "S_060"}]})
                sources = {"reference" if battle else "tape": artifact(tape),
                           "predecessor" if battle else "entry": artifact(parent)}
                parent = root / f"{name}.json"
                write_json(parent, {"build": build, "sources": sources})
            roots = recorded_runs([parent, parent], build)
            self.assertEqual(select_groups(roots, ["S_062"]), [(0, roots[0])])
            story, first, second = sequence(roots[0])
            self.assertEqual((first.entry, second.entry), (story.path, first.path))

    def test_terminal_visit_uses_final_segment_without_inventing_a_successor(self):
        rows = [{"file": "R_116", "digest": n} for n in range(4)]
        self.assertEqual(visit_index(rows, rows[-2:], "R_116", terminal=True), 3)
        with self.assertRaisesRegex(ValueError, "Missing or ambiguous"):
            visit_index(rows, rows[-2:], "R_116")
        with self.assertRaisesRegex(ValueError, "Missing or ambiguous"):
            visit_index(rows, rows[:2], "R_116", terminal=True)

    def test_retries_preserve_baseline_group_numbers(self):
        roots = ["first", "second", "third"]
        self.assertEqual(select_groups(roots, numbers=[2, 2]), [(2, "third")])
        with self.assertRaisesRegex(ValueError, "Unknown regression group"):
            select_groups(roots, numbers=[0, 3])

    def test_repeat_file_uses_its_recorded_neighbours(self):
        visits = [{"file": name, "n": n} for n, name in enumerate(("R_094", "R_028", "R_028", "S_028"))]
        self.assertEqual(visit_index(visits, visits[:3], "R_028"), 1)
        self.assertEqual(visit_index(visits, visits[1:], "R_028"), 2)
        with self.assertRaises(ValueError):
            visit_index(visits, visits[1:], "S_028")

    def test_shared_story_runs_once_and_preserves_the_battle_dependency(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            def save(name, data):
                path = root / name
                write_json(path, data)
                return artifact(path)

            build = {"id": "baseline"}
            visits = [{"file": name} for name in ("R_089", "R_068", "S_068")]
            tape = save("story-tape", {})
            story = save("story", {"sources": {"entry": save("entry", {}), "tape": tape},
                                   "segments": visits, "build": build})
            battle = save("battle", {"sources": {"predecessor": story, "reference": save("battle-tape", {})},
                                     "build": build})

            measured = Path(story["path"]).parent / "measured"
            measured.mkdir()

            def scenario(name, obs):
                obs["godotCapture"] = save("measured/" + name, {})
                return {"id": name, "routes": [{"status": "matched", "route": "main",
                                                  "observations": save(name, obs)["path"]}]}

            rows = [scenario("S_068", {"chromeReplay": battle, "chromePredecessor": story}),
                    scenario("R_089", {"chromeReplay": story, "visits": visits[:2]}),
                    scenario("R_068", {"chromeReplay": story, "visits": visits})]
            report = {"build": build, "scenarios": rows}
            roots, separate = connected_runs(report)
            self.assertFalse(separate)
            self.assertEqual(len(roots), 1)
            self.assertEqual([r[1] for r in roots[0].routes], [0, 1])
            self.assertEqual(roots[0].routes[1][3], measured)
            self.assertNotEqual(roots[0].tape.parent, measured)
            self.assertEqual(roots[0].children[0].entry, roots[0].path)
            save("story-tape", {"changed": True})
            with self.assertRaisesRegex(ValueError, "Changed matched source"):
                connected_runs(report)
