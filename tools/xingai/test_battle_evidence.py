import json
import tempfile
import unittest
from pathlib import Path

from tools.xingai.battle_evidence import (
    checked_godot, checked_instructions, commands, compare_instructions, first_difference, random_events,
    reference_random_sites, section_rng_timeline,
    timed_inputs, verify_served_build, visible_events,
)
from tools.xingai.build_identity import file_hash
from tools.xingai.compare.traces import checkpoint
from tools.xingai.tactical_evidence import MEMORY_FIELDS, UNIT_FIELDS, compare_tactical


class BattleEvidenceTests(unittest.TestCase):
    def test_battle_capture_must_match_loaded_resources_and_boot_files(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            boot = ("index.html", "assets/main/index.js")
            shard = "assets/resources/native/00/shard.bin"
            for file in (*boot, shard):
                path = directory / file
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(file)
            browser = {"browser": "Chrome/159", "servedHashes": {
                file: file_hash(directory / file) for file in boot}}
            with self.assertRaisesRegex(ValueError, "missing loaded build resources"):
                verify_served_build(browser, directory, {shard})
            browser["servedFiles"] = {**browser["servedHashes"], shard: file_hash(directory / shard)}
            verify_served_build(browser, directory, {shard})
            (directory / shard).write_text("different script shard")
            with self.assertRaisesRegex(ValueError, "differs from the selected build: .*shard.bin"):
                verify_served_build(browser, directory, {shard})
            browser["servedFiles"][shard] = file_hash(directory / shard)
            browser["servedHashes"][boot[1]] = "stale"
            with self.assertRaisesRegex(ValueError, "boot files changed"):
                verify_served_build(browser, directory, {shard})
            browser["servedHashes"][boot[1]] = browser["servedFiles"][boot[1]]
            browser["servedFiles"]["../external.js"] = "invalid"
            with self.assertRaisesRegex(ValueError, "Invalid served file path"):
                verify_served_build(browser, directory, {shard})

    def test_measured_capture_requires_its_manifest_digest(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            tape = {"scenario": "S_000"}
            build = {"sourceRevision": "revision"}
            capture = {"source": {"revision": "revision", "changes": ""}, "playerProfileVerified": True,
                       "events": 1, "matchingRuns": 2}
            (directory / "tape.json").write_text(json.dumps(tape))
            manifest = directory / "capture.json"
            manifest.write_text(json.dumps(capture))
            for run in range(1, 3):
                (directory / f"trace-{run}.jsonl").write_text("{}\n")
            checked_godot(directory, build, tape)
            with self.assertRaisesRegex(ValueError, "two identical verified Godot replays"):
                checked_godot(directory, build, tape, require_recorded_digest=True)
            capture["traceSha256"] = file_hash(directory / "trace-1.jsonl")
            manifest.write_text(json.dumps(capture))
            checked_godot(directory, build, tape, require_recorded_digest=True)
            (directory / "trace-2.jsonl").write_text("[]\n")
            with self.assertRaisesRegex(ValueError, "two identical verified Godot replays"):
                checked_godot(directory, build, tape, require_recorded_digest=True)

    def test_instruction_comparison_preserves_repeated_sites_and_opcodes(self):
        reference = [
            [0, 0, "section-condition", 0, None, 0],
            [0, 0, "body", 0, 80.0, 1],
            [0, 0, "if-condition", 0, None, 5],
            [0, 0, "body", 0, 80.0, 1],
            [0, 0, "if-condition", 0, None, 5],
            [2, 0, "body", 0, None, 17],
        ]
        chrome = [row[:4] + [int(row[4] or 81), row[5]] for row in reference]
        self.assertEqual(checked_instructions(reference, len(reference), "Godot", godot=True), reference)
        self.assertEqual(checked_instructions(chrome, len(chrome), "Chrome"), chrome)
        self.assertIsNone(compare_instructions(reference, chrome))
        chrome[4][5] = 6
        mismatch = compare_instructions(reference, chrome)
        self.assertEqual((mismatch["index"], mismatch["expected"]["opcode"], mismatch["actual"]["opcode"]),
                         (4, 5, 6))
        del chrome[3:5]
        mismatch = compare_instructions(reference, chrome)
        self.assertEqual((mismatch["index"], mismatch["actual"]["scene"]), (3, 2))
        self.assertIsNone(compare_instructions(reference, chrome[:3])["actual"])
        with self.assertRaisesRegex(ValueError, "missing or incomplete"):
            checked_instructions(chrome, len(reference), "Chrome")
        with self.assertRaisesRegex(ValueError, "missing condition, opening or aftermath"):
            checked_instructions(chrome[:3], 3, "Chrome")

    def test_commands_come_from_actual_controls(self):
        godot = [
            {"action": "select-unit", "slot": 0, "round": 2},
            {"action": "move-unit", "cell": [9, 1], "round": 2},
            {"action": "battle-command", "label": "待命", "round": 2},
            {"action": "battle-command", "label": "是", "round": 2},
        ]
        chrome = [
            {"action": "fast-forward"},
            {"action": "select-unit", "slot": "0", "round": "2"},
            {"action": "move", "cell": "9,1", "round": "2"},
            {"action": "wait", "round": "2"},
            {"action": "end-phase", "round": "2"},
            {"action": "confirm-end-phase", "round": "2"},
        ]
        expected = commands(godot, godot=True)
        self.assertEqual(commands(chrome, godot=False), expected)
        chrome[2]["cell"] = "9,2"
        gap = first_difference(expected, commands(chrome, godot=False), "commands")
        self.assertEqual((gap["field"], gap["expected"], gap["actual"]), ("commands[1].command.cell.y", 1, 2))
        self.assertEqual(len(commands(chrome[:-1], godot=False)), 3)

    def test_timed_input_alignment_accounts_for_reveal_menu_and_speed(self):
        site = [1, 0, 2209]
        location = dict(zip(("scene", "section", "instruction"), site))
        invocation = {"scene": 1, "section": 0, "pc": 2209}
        rect = [0, 0, 640, 480]
        godot = [
            {"action": "reveal_text"},
            {"action": "advance_text"},
            {"action": "open-battle-menu", "event": "right_click", "cell": [3, 0]},
            {"action": "battle-system-command", "label": "结束回合"},
            {"action": "battle-command", "label": "是"},
        ]
        godot = [{"ordinal": i, "site": site, "round": 2, "logical": [320, 240], "event": "left_click", **row}
                 for i, row in enumerate(godot)]
        chrome = [
            {"action": "dialogue", "wait": {"state": "typing"}},
            {"action": "dialogue", "wait": {"state": "ready"}},
            {"action": "fast-forward", "key": "F", "round": "1"},
            {"action": "end-phase"},
            {"action": "confirm-end-phase"},
        ]
        chrome = [{"ordinal": i, "site": invocation, "round": "2", "x": 320, "y": 240, "rect": rect, **row}
                  for i, row in enumerate(chrome)]
        visible = {"windows": [{"site": site, "kind": "critical-dialogue",
                                "reference": {"pages": [{"input": {"details": {"ordinal": 1}}, "hitTargets": [rect]}]},
                                "chrome": {"pages": [{"input": chrome[1]}]}}]}
        browser = {"viewport": rect[2:], "states": [{"after": 3, "fastForward": "true"}],
                   "windows": [{"file": "S_000", "ready": False, "input": 0, "kind": "dialogue",
                                "location": location, "viewport": rect[2:], "targets": [{"x": 320, "y": 240}]}]}
        expected, physical_reference = timed_inputs(godot, visible, godot=True)
        actual, physical_chrome = timed_inputs(chrome, visible, godot=False, browser=browser)
        self.assertEqual(actual, expected)
        self.assertEqual([row["action"] for row in actual], ["reveal", "advance", "request-end-phase", "end-phase"])
        self.assertEqual([item["ordinal"] for item in physical_reference + physical_chrome], [2, 2])
        with self.assertRaisesRegex(ValueError, "window observations without an accounted input"):
            timed_inputs(chrome[1:], visible, godot=False, browser=browser)
        with self.assertRaisesRegex(ValueError, "unexpected context menu"):
            timed_inputs(godot[:3] + godot[4:], visible, godot=True)
        with self.assertRaisesRegex(ValueError, "unverified speed setting"):
            timed_inputs(chrome + [{**chrome[2], "ordinal": 5}], visible, godot=False, browser=browser)

    def test_timed_geometry_projection_requires_approved_correction(self):
        original = {"boxes": [[456, 625, 120, 120]], "camera": [0, 480], "hitTargets": [[0, 0, 640, 480]],
                    "lines": ["Text"], "speaker": "Speaker"}
        chrome = {**original, "boxes": [[456, 145, 120, 120]], "camera": [0, 478]}
        approval = {"page": 0, "approved": True, "reason": "original dialogue portrait or frame is clipped"}
        report = {"windows": [{"site": [0, 0, 108], "kind": "dialogue", "reference": {"pages": [original]},
                               "chrome": {"pages": [chrome]}, "visibilityExceptions": [approval]}]}
        [window] = visible_events(report, "chrome", timed=True)
        [page] = window["data"]["observed"]["pages"]
        self.assertEqual(page["boxes"], original["boxes"])
        self.assertEqual(page["camera"], chrome["camera"])
        self.assertEqual(chrome["boxes"], [[456, 145, 120, 120]])
        approval["approved"] = False
        [window] = visible_events(report, "chrome", timed=True)
        self.assertEqual(window["data"]["observed"]["pages"][0]["boxes"], chrome["boxes"])

    def test_rng_is_located_between_observed_sections(self):
        first = checkpoint("section", ("S_000", 0, 0, None), selected=0)
        second = checkpoint("section", ("S_000", 1, 0, None), selected=0)
        fields = {"bound": 100, "before": 2, "after": 2207042835, "value": 8, "consumed": True}
        reference = checkpoint("random", ("S_000", 0, 0, 15), ordinal=1, **fields)
        replay = {**fields, "ordinal": 0, "site": {"scene": 0, "section": 0, "pc": 15}}
        expected = random_events([reference], godot=True)
        self.assertEqual(random_events([replay], godot=False), expected)
        sites = reference_random_sites([first, reference, second])
        self.assertEqual(section_rng_timeline([first, second], expected, sites), [first, expected[0], second])
        self.assertNotEqual(section_rng_timeline([first, second], expected, [2]), [first, expected[0], second])
        with self.assertRaisesRegex(ValueError, "missing or out-of-order section"):
            section_rng_timeline([first, second], expected, [3])
        with self.assertRaisesRegex(ValueError, "draws are missing or out of order"):
            random_events([{**replay, "ordinal": 2}], godot=False)

    def test_tactical_comparison_expands_deltas_and_locates_changed_unit(self):
        site = ("S_000", 1, 0, 42)
        dimensions = {"width": 2, "height": 1}
        unit = [0] * len(UNIT_FIELDS)
        enemy = [1] + unit[1:]
        memory = dict.fromkeys(MEMORY_FIELDS, 0)
        memory["party"] = [0]
        initial = {"units": [unit, enemy], "grid": [[0, 0, 0], [1, 3, 1]], "memory": memory}
        turn = {"units": [[1]], "grid": [[1, 3, 255]], "memory": {"lastAction": 1}}
        data = {"map": 0, "phase": 0, "round": 1, "rngDraws": 0}
        events = [("deployment", initial), ("player-input", turn),
                  ("player-wait", {"units": [], "slot": 0})]
        reference = [
            checkpoint("format", (None, None, None, None), version=2,
                       unitFields=list(UNIT_FIELDS), gridFields=["cellIndex", "terrain", "occupant"],
                       emptyOccupant=255),
            checkpoint("grid-format", site, **dimensions),
            *(checkpoint(kind, site, **data, **changes, battleDraws=0) for kind, changes in events),
        ]
        chrome = {"version": 2, "dimensions": dimensions,
                  "events": [{"kind": kind, "site": {"scene": 1, "section": 0, "pc": 57},
                              "data": {**data, **changes}} for kind, changes in events]}
        self.assertIsNone(compare_tactical(reference, chrome, "S_000")["firstMismatch"])
        chrome["events"][1]["data"]["units"] = [enemy]
        mismatch = compare_tactical(reference, chrome, "S_000")["firstMismatch"]
        self.assertEqual((mismatch["kind"], mismatch["field"], mismatch["instruction"], mismatch["chromeSite"]),
                         ("player-input", 'units["1"]', 42, ["S_000", 1, 0, 57]))
        chrome["events"] = chrome["events"][:1]
        mismatch = compare_tactical(reference, chrome, "S_000")["firstMismatch"]
        self.assertEqual((mismatch["index"], mismatch["actualPresent"]), (1, False))
        chrome["events"][0]["data"]["grid"] = [[0, 0, 0]]
        with self.assertRaisesRegex(ValueError, "incomplete tactical field"):
            compare_tactical(reference, chrome, "S_000")

    def test_connected_tactical_audits_measurements_and_retains_order_differences(self):
        site = ("S_067", 1, 0, 42)
        point = {"scene": 1, "section": 0, "pc": 42}
        dimensions = {"width": 1, "height": 2}
        data = {"map": 67, "round": 2, "phase": 0, "rngDraws": 1, "rngState": 42, "units": [],
                "result": 0, "vmScene": 1}
        deployment = {"grid": [[0, 0, 0], [1, 3, 255]], "memory": dict.fromkeys(MEMORY_FIELDS, 0)}
        idle = {"grid": [], "memory": {}, "selectable": [{"slot": 0, "cell": [0, 0]}]}
        presentation = {"camera": [0, 48], "objectives": "Victory", "menuInput": "right-click"}
        movement = {"slot": 0, "from": [0, 0], "reachedCells": [[0, 0], [0, 1]],
                    "legalDestinations": [[0, 0], [0, 1]]}
        events = [("deployment", deployment), ("player-input", idle), ("player-movement", movement),
                  ("player-input", idle), ("script-checkpoint", {}), ("ai-end", {"slot": 1})]
        reference = [
            checkpoint("format", (None, None, None, None), version=2,
                       unitFields=list(UNIT_FIELDS), gridFields=["cellIndex", "terrain", "occupant"],
                       emptyOccupant=255),
            checkpoint("grid-format", site, **dimensions),
            *(checkpoint(kind, site, **({**data, **values, "battleDraws": 1}
                                       | (presentation if kind == "player-input" else {})
                                       | ({"automationDestinations": [[0, 0]]} if kind == "player-movement" else {})))
              for kind, values in events),
        ]
        chrome = {"version": 2, "dimensions": dimensions,
                  "events": [{"kind": kind, "site": point, "data": {**data, **values}}
                             for kind, values in events]}
        receipt = {**data, **deployment, "camera": [0, 48], "objectives": "Other text"}
        result = compare_tactical(reference, chrome, "S_067", connected=True, first_player_turn=receipt,
                                  system_menu={"commands": ["end-phase"]})
        self.assertIsNone(result["firstMismatch"])
        self.assertEqual(result["presentation"]["camera"]["firstGap"]["reason"], "missing_prompt_measurement")
        self.assertEqual(result["presentation"]["objectives"]["firstGap"]["actual"], "Other text")
        self.assertEqual(result["presentation"]["menuInput"]["nativeGesture"], "right-click")
        self.assertEqual(result["automationPlanning"]["native"][0]["excludedLegalDestinations"], [[0, 1]])

        del chrome["events"][2]["data"]["reachedCells"]
        result = compare_tactical(reference, chrome, "S_067", connected=True)
        self.assertEqual(result["firstMismatch"]["field"], "reachedCells")
        self.assertEqual(result["playerMeasurements"]["reachedCells"]["missing"], 1)

        chrome["events"][2]["data"]["reachedCells"] = movement["reachedCells"]
        chrome["events"][3:] = reversed(chrome["events"][4:])
        result = compare_tactical(reference, chrome, "S_067", connected=True)
        self.assertEqual(result["firstMismatch"]["expected"], "player-input")
        self.assertEqual(result["firstCombatOrderMismatch"]["expected"], "script-checkpoint")
        self.assertEqual(result["playerMeasurements"]["selectable"]["missing"], 1)


if __name__ == "__main__":
    unittest.main()
