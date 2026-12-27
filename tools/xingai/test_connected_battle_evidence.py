"""Check that connected battle audits retain distinct inputs and evidence sites."""

from base64 import b64encode
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest

from tools.xingai.connected_battle_evidence import (
    ability_controls, authored_waits, chrome_dialogue_boxes, complete_pair, native_ready_windows, ordered_commands, ready_audit, section_and_rng,
    picture_clock_receipt, check_battle_finish, checked_battle_segments, visible_controls, window_check,
)
from tools.xingai.connected_evidence import artifact
from tools.xingai.opening_evidence import ITEM_BAG_ADDRESS, ITEM_BAG_SLOTS, SAVE_RANGES, memory_state, write
from tools.xingai.report import compare_route


SITE = {"scene": 0, "section": 0, "instruction": 107}


class ConnectedBattleEvidenceTests(unittest.TestCase):
    def test_picture_clock_comes_from_native_events(self):
        batch = {"beforeCommand": 0, "slots": {"2": [10, 10, 12]}}
        events = [{"kind": "picture-clock", "data": batch}]
        tape = {"commands": [{}], "pictureClock": [batch]}
        self.assertEqual(picture_clock_receipt(events, tape), [{"beforeCommand": 0, "counts": {"2": 3}}])
        with self.assertRaisesRegex(ValueError, "trace"):
            picture_clock_receipt([], tape)
        batch["slots"]["2"].append(9)
        with self.assertRaisesRegex(ValueError, "backwards"):
            picture_clock_receipt(events, tape)

    def test_poll_clock_deliveries_match_the_native_journals_in_order(self):
        polls = [[1, True, {"0": [1]}], [1, False, {"0": [2]}]]
        batch = {"beforeCommand": 0, "slots": {}, "polls": polls}
        events = [{"kind": "picture-clock", "data": batch}]
        tape = {"commands": [{}], "pictureClock": [batch]}
        browser = {"picturePollReceipt": {"delivered": 2, "counts": {"0": 2}}}
        self.assertEqual(picture_clock_receipt(events, tape, browser), [{"beforeCommand": 0, "counts": {}}])
        with self.assertRaisesRegex(ValueError, "deliveries"):
            picture_clock_receipt(events, tape, {})
        polls.reverse()
        with self.assertRaisesRegex(ValueError, "Reordered"):
            picture_clock_receipt(events, tape, browser)

    def test_direct_successor_receipt_cannot_include_battle_execution(self):
        visit = {"file": "S_069", "index": 139}
        destination = {"file": "S_065", "index": 131}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def receipt(ordinal, row, **updates):
                filename = f"segment-{ordinal}-{row['file']}.json"
                segment = {"id": row["file"], "index": row["index"], "entry": {"battle": {}},
                           "events": [], "waits": [], "replies": [], "sorties": [], "random": [], "faults": [],
                           **updates}
                return {**row, "filename": filename, "entry": {}, "draws": 0,
                        "destination": segment.get("destination"), "sha256": write(root / filename, segment)}

            battle = receipt(0, visit, destination=destination["file"])
            successor = receipt(1, destination)
            replay = {"segments": [battle, successor], "inputs": [{"file": "S_069.eex"}]}
            checked_battle_segments(root, replay, visit, destination)
            with self.assertRaisesRegex(ValueError, "past the successor battle entry"):
                checked_battle_segments(root, {**replay, "inputs": [{"file": "S_065.eex"}]}, visit, destination)
            for activity in ({"lastSite": SITE}, {"waits": [{"request": {}}]}, {"finish": "scenario-end"}):
                with self.assertRaisesRegex(ValueError, "past the successor battle entry"):
                    successor = receipt(1, destination, **activity)
                    checked_battle_segments(root, {**replay, "segments": [battle, successor]}, visit, destination)

    def test_explicit_battle_exit_requires_native_site_and_destination_registers(self):
        site = {"file": "S_101.eex", "operation": "end", "scene": 2, "section": 0, "pc": 9}
        battle = {"id": "S_101", "finish": "scenario-end", "exitSite": site,
                  "exit": {"state": {"scenarioIndex": 187}}}
        successor = {"index": 188, "entry": {"state": {"scenarioIndex": 188}}}
        native = {"scene": 2, "section": 0, "instruction": 9}
        check_battle_finish(battle, successor, native)
        for invalid in ({"finish": "cancelled"}, {"exitSite": {**site, "pc": 10}},
                        {"exit": {"state": {"scenarioIndex": 203}}}):
            with self.assertRaisesRegex(ValueError, "Explicit battle exit"):
                check_battle_finish({**battle, **invalid}, successor, native)

    def test_chrome_paint_origin_has_exact_layout_units(self):
        self.assertEqual(chrome_dialogue_boxes([[0, 221.999984741211, 24, 24]]), [[0, 222, 24, 24]])
        self.assertEqual(chrome_dialogue_boxes([[0, 221.9999, 24, 24]]), [[0, 221.984375, 24, 24]])
        self.assertEqual(chrome_dialogue_boxes([[0, 221.984375, 24, 24]]), [[0, 221.984375, 24, 24]])
        boxes = [[393.77783203125, 126.333343505859, 120, 120], [0, 12, 24, 23.99]]
        expected = [[393.765625, 126.328125, 120, 120], [0, 12, 24, 23.99]]
        self.assertEqual(chrome_dialogue_boxes(boxes), expected)
        self.assertNotEqual(chrome_dialogue_boxes(boxes), boxes)
        boxes[0][0] += 1 / 64
        self.assertNotEqual(chrome_dialogue_boxes(boxes), expected)

    def test_paint_residue_must_come_from_measured_camera(self):
        boxes = [[364.999969482422, 166.000030517578, 24, 24]]
        camera = [472.000030517578, 199.999969482422]
        self.assertEqual(chrome_dialogue_boxes(boxes, camera), [[365, 166, 24, 24]])
        self.assertEqual(chrome_dialogue_boxes(boxes, [472, 200])[0][0], 364.984375)
        self.assertEqual(chrome_dialogue_boxes(boxes)[0][0], 364.984375)
        boxes[0][0] -= 1 / 64
        self.assertEqual(chrome_dialogue_boxes(boxes, camera)[0][0], 364.96875)

    def test_one_wait_can_have_two_independently_advanced_pages(self):
        def event(kind, **data):
            return {**SITE, "kind": kind, "data": data}

        first = event("window", speaker="于禁", lines=["上"])
        second = event("window", speaker="于禁", lines=["下"])
        advance = event("input", action="advance_text", details={})
        reveal = event("input", action="reveal_text", details={})
        wait = {**SITE, "kind": "wait", "data": {"kind": "dialogue", "payload": {"text": "上\n下"}}}
        clicks = [wait, first, advance, reveal, event("window-camera", camera=[0, 0]), second, advance]
        windows = native_ready_windows(clicks, "S_006")
        self.assertEqual([w["waitOrdinal"] for w in windows], [0, 0])
        self.assertEqual([w["pages"][0]["lines"] for w in windows], [["上"], ["下"]])
        self.assertEqual([w["pages"][0]["input"] for w in windows], [advance["data"]] * 2)
        for gap in ([], [advance, event("section")], [advance, event("input", action="other", details={})]):
            observed = native_ready_windows([wait, first, *gap, second], "S_006")
            self.assertEqual(observed[-1]["kind"], "unknown")

    def test_missing_controls_remain_reportable(self):
        move = {"kind": "move", "cell": [0, 0]}
        movement = {"slot": 0, "legalDestinations": [[0, 0]]}
        tape = {"commands": [{"command": move}, {"command": {"kind": "wait"}}],
                "waits": [{"data": {"kind": "player-movement", "payload": movement}},
                          {"data": {"kind": "command-menu",
                                    "payload": {"controls": [{"label": "攻击", "enabled": False}]}}}]}
        browser = {"windows": [], "actionMenus": [{"index": 1, "actual": []}]}
        battle = {"tactical": {"events": [{"kind": "player-movement", "data": movement}]}}
        result = visible_controls([], tape, browser, battle, {})
        self.assertEqual(result["controlObservationGaps"], [
            {"reason": "missing_movement_controls", "command": 0, "nativeMeasured": True,
             "chromeMeasured": False, "chromeTacticalMeasured": True},
        ])
        self.assertEqual(result["actionMenuMismatches"], [])

    def test_inherited_dialogue_uses_ready_click_and_battle_order(self):
        location = {"scene": 1, "section": 0, "instruction": 2187}
        viewport = [640, 480]
        screen = [0, 0, *viewport]
        boxes = [[20, 30, 24, 24], [500, 60, 120, 120], [156, 84, 344, 84]]
        page = {"speaker": "关羽", "lines": ["鼠辈听了！", "某乃关羽关云长也！"], "boxes": boxes,
                "hitTargets": [screen], "viewport": viewport, "hit": 0}
        waiting = {"kind": "dialogue", "payload": {"speaker": 3, "text": "\r\n".join(page["lines"])}}

        def event(kind, data):
            return {**location, "scenario": "S_067", "kind": kind, "data": data}

        timing = {"requestedMs": 600, "heldMs": 600, "readyAtMs": 400, "actionAtMs": 1000,
                  "readyCamera": [0, 0], "actionCamera": [0, 0]}
        native_advance = {"action": "advance_text", "details": {"ordinal": 2, "event": "left_click",
                          "logical": [320, 240], "messageTiming": timing}}
        events = [event("phase-start", {"round": 9, "phase": 1}), event("wait", waiting),
                  event("window-camera", {"camera": [0, 0]}), event("window", page), event("input", native_advance)]
        click = {"ordinal": 0, "file": "S_067.eex", "action": "dialogue", "round": "9", "phase": "running",
                 "side": "ally", "x": 320, "y": 240, "messageTiming": timing, "site": {**location, "pc": 2187},
                 "wait": {"kind": "dialogue", "state": "ready", "text": "关羽\n\n" + "\n".join(page["lines"])}}
        shown = {**page, "file": "S_067", "kind": "dialogue", "ready": True, "location": location,
                 "speakerId": 3, "camera": [0, 0], "input": 0, "targets": [{"x": 320, "y": 240, "hit": 0}]}
        browser = {"messageHoldMs": 600, "windows": [shown], "inputs": [click]}
        _, runtime = ready_audit(events, browser, "S_067")
        self.assertEqual([(row["nativeInput"], row["chromeInput"]) for row in runtime], [(2, 0)])
        self.assertIsNone(authored_waits({"waits": [event("wait", waiting)]}, {"waits": [], "replies": []},
                                         runtime)["firstMismatch"])
        marked = deepcopy(events)
        marked[1]["data"]["payload"]["text"] = "[C0D鼠辈听了！]\r\n某乃关羽关云长也！"
        self.assertEqual(ready_audit(marked, browser, "S_067")[1], [])
        coloured = deepcopy(browser)
        coloured["windows"][0]["battleText"] = marked[1]["data"]["payload"]["text"]
        self.assertEqual(len(ready_audit(marked, coloured, "S_067")[1]), 1)

        changes = {
            "battle side": lambda data: data["inputs"][0].update(side="enemy"),
            "speaking unit": lambda data: data["windows"][0].update(speakerId=6),
            "physical hit": lambda data: data["windows"][0]["targets"][0].update(hit=-1),
            "hit target": lambda data: data["windows"][0].update(hitTargets=[[0, 0, 500, 480]]),
            "clicked text": lambda data: data["inputs"][0]["wait"].update(text="Other line"),
            "ready advance": lambda data: data["inputs"][0]["wait"].update(state="typing"),
            "elapsed time": lambda data: data["inputs"][0]["messageTiming"].update(heldMs=590),
        }
        for label, alter in changes.items():
            with self.subTest(label=label):
                altered = deepcopy(browser)
                alter(altered)
                self.assertEqual(ready_audit(events, altered, "S_067")[1], [])

        command_before_ready = deepcopy(browser)
        command_before_ready["inputs"].insert(0, {"action": "move", "ordinal": 0})
        command_before_ready["inputs"][1]["ordinal"] = 1
        command_before_ready["windows"][0]["input"] = 1
        self.assertEqual(ready_audit(events, command_before_ready, "S_067")[1], [])

    def test_wait_at_same_instruction_remains_ordered(self):
        native = [{"data": {"kind": "message", "payload": {"text": text}}, **SITE}
                  for text in ("one", "two")]
        web = [{"after": 1, "location": SITE, "request": {"kind": "input", "payload": {"kind": "grant", "text": text}}}
               for text in ("two", "one")]
        result = authored_waits({"waits": native}, {"waits": web, "replies": web})
        self.assertEqual(result["firstMismatch"]["index"], 0)
        self.assertFalse(result["messagesMatch"])
        self.assertEqual(sum(len(gap["native"]) for gap in result["differences"]), 1)
        self.assertTrue(authored_waits({"waits": native}, {"waits": web[::-1], "replies": web[::-1]})["messagesMatch"])
        with self.assertRaisesRegex(ValueError, "wait and reply order"):
            authored_waits({"waits": native}, {"waits": web, "replies": web[::-1]})

    def test_physical_click_site_is_independent_of_command_plan(self):
        title = [{"data": {"action": action, "details": {"ordinal": i}}}
                 for i, action in enumerate(("title-load", "continue-autosave"))]
        click = {**SITE, "data": {"action": "move-unit", "details": {"ordinal": 2, "round": 2, "cell": [1, 2]}}}
        commands = [{"round": 2, "command": {"kind": "move", "cell": [1, 2]}}]
        web_title = [{"action": action, "ordinal": i}
                     for i, action in enumerate(("skip-intro", "title-load", "continue-autosave"))]
        web_click = {"action": "move", "ordinal": 3, "round": "2", "cell": "1,2", "file": "S_067.eex",
                     "site": {**SITE, "pc": 108}}
        result = ordered_commands({"inputs": [*title, click], "commands": commands},
                                  {"inputs": [*web_title, web_click], "tape": {"commands": commands},
                                   "completedCommands": 1}, "S_067")
        self.assertEqual(result["difference"], ("physicalCommands[0].instruction", 107, 108))

    def test_targeted_commands_preserve_each_physical_click(self):
        for ability, label in (("strategy", "策略"), ("item", "道具"), ("skill", "必杀")):
            with self.subTest(ability=ability):
                commands = [{"round": 2, "command": {"kind": ability, "id": 15, "cell": [3, 7]}}]
                native = [{"action": "battle-command", "label": label},
                          {"action": f"{ability}-select", "id": 15},
                          {"action": f"{ability}-target", "id": 15, "cell": [3, 7]}]
                tape = {"commands": commands, "inputs": [
                    {**SITE, "data": {"action": row.pop("action"), "details": {
                        **row, "ordinal": i, "round": 2, "slot": 0}}} for i, row in enumerate(native)]}
                clicks = [{"action": action} for action in ("skip-intro", "title-load", "continue-autosave")]
                clicks.extend([{"action": ability}, {"action": f"choose-{ability}", "id": "15"},
                               {"action": f"{ability}-target", "cell": "3,7"}])
                web = {"tape": {"commands": commands}, "completedCommands": 1,
                       "inputs": [{**row, "ordinal": i, "round": "2", "file": "S_060.eex",
                                   "site": {**SITE, "pc": SITE["instruction"]}}
                                  for i, row in enumerate(clicks)]}
                self.assertIsNone(ordered_commands(tape, web, "S_060")["difference"])
                web["inputs"][4]["id"] = "16"
                self.assertEqual(ordered_commands(tape, web, "S_060")["difference"],
                                 ("physicalCommands[1].id", 15, 16))
                tape["inputs"][2]["data"]["details"]["slot"] = 3
                with self.assertRaisesRegex(ValueError, "slot or round"):
                    ordered_commands(tape, web, "S_060")
                tape["inputs"].pop()
                with self.assertRaisesRegex(ValueError, "Incomplete ability"):
                    ordered_commands(tape, web, "S_060")

    def test_target_picker_checks_controls_highlights_and_occupants(self):
        control = {"id": 16, "row": 0, "label": "火　4", "enabled": True, "box": [100, 140, 160, 20]}
        panel = {"slot": 9, "title": "策略", "box": [100, 120, 160, 40], "controls": [control]}
        occupant = {"slot": 51, "cell": [5, 2], "hp": 110}
        targets = {"slot": 9, "id": 16, "itemMode": 0, "mode": 2, "legalCells": [[5, 2], [19, 2]],
                   "targets": [occupant]}
        tape = {"commands": [{"command": {"kind": "strategy", "id": 16, "cell": [5, 2]}}],
                "waits": [{"data": {"kind": "strategy-select", "payload": panel}},
                          {"data": {"kind": "strategy-target", "payload": targets}}]}
        choice = {**control, "label": "火 4", "hit": [180, 150]}
        menu = {**panel, "index": 0, "kind": "strategy", "controls": [choice], "chosen": choice}
        picker = {**targets, "index": 0, "kind": "strategy", "camera": [0, 0], "cells": [[5, 2]],
                  "occupants": [occupant], "chosen": {"cell": [5, 2], "target": 51}}
        web = {"inputs": [{"action": "choose-strategy", "logical": [180, 150], "id": 16}],
               "abilityMenus": [menu], "abilityTargets": [picker]}
        self.assertEqual(ability_controls(tape, web), [])
        for field, key, value, issue in (("abilityMenus", "box", [101, 120, 160, 40], "menu"),
                                         ("inputs", "logical", [100, 139], "click"),
                                         ("abilityTargets", "cells", [], "highlights"),
                                         ("abilityTargets", "occupants", [], "target")):
            broken = deepcopy(web)
            broken[field][0][key] = value
            self.assertEqual(ability_controls(tape, broken)[0]["fields"], [issue])
        web["abilityMenus"].clear()
        self.assertEqual(ability_controls(tape, web)[0]["reason"], "missing_ability_controls")

    def test_rng_uses_predecessor_ordinal_and_section_position(self):
        draw = {"before": 2, "after": 11, "bound": 100, "value": 3, "consumed": True}
        sections = [{**SITE, "kind": "section"}]
        native = [{"kind": "battle-seed", "data": {"seed": 2}}, *sections,
                  {**SITE, "kind": "random", "data": {**draw, "ordinal": 1}}]
        web_draw = {**draw, "ordinal": 9, "site": {**SITE, "pc": 107}, "eventIndex": 0}
        web = {"events": sections, "random": [web_draw], "exit": {"randomSeed": 11}}
        replay = {"clockReads": [{"supplied": 2}], "tape": {"seed": 2}}
        result, end = section_and_rng(native, web, replay, {"options": {"seed": 2}}, 9)
        self.assertEqual(end, 10)
        self.assertEqual(result["randomDifference"], ("random[0].afterSection", 1, 0))
        with self.assertRaisesRegex(ValueError, "out of order"):
            section_and_rng(native, web, replay, {"options": {"seed": 2}}, 8)

    def test_matching_visible_text_cannot_hide_geometry_difference(self):
        page = {"speaker": "speaker", "lines": ["first"], "boxes": [[10, 20, 120, 120]],
                "hitTargets": [[0, 0, 640, 480]]}
        native = {**SITE, "data": page}
        web = {**page, "boxes": [[10, 180, 120, 120]], "camera": [0, 0]}
        result = window_check(native, web, [0, 160])
        self.assertTrue(result["textMatches"])
        self.assertFalse(result["geometryMatches"])

    def test_report_displays_only_hash_verified_observations(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            path = directory / "observations.json"
            route = {"name": "victory", "status": "blocked", "reproduction": "rerun capture",
                     "firstMismatch": {"reason": "missing_visible_checkpoint"},
                     "observationsSha256": write(path, {"windows": 1})}
            self.assertEqual(compare_route(directory, route, {}, {}, {})["observations"], str(path))
            write(path, {"windows": 0})
            self.assertEqual(compare_route(directory, route, {}, {}, {})["firstMismatch"]["reason"],
                             "invalid_evidence")

    def test_complete_pair_uses_report_trace_contract(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            save = root / "autosave.json"
            save.write_text("{}")
            route_dir = root / "victory"
            page = {"speaker": "speaker", "lines": ["ready"], "boxes": [[10, 20, 120, 120]],
                    "hitTargets": [[0, 0, 640, 480]], "viewport": [640.0, 480.0]}
            saved_range = bytes(ITEM_BAG_ADDRESS - SAVE_RANGES[0]) + bytes([255]) * (3 * ITEM_BAG_SLOTS)
            memory = {"ranges": [b64encode(saved_range).decode("ascii")], "heap": "", "pages": {}}
            initial = memory_state({"randomSeed": 2}, memory)
            section = {**SITE, "kind": "section"}
            draw = {"before": 2, "after": 11, "bound": 100, "value": 3, "consumed": True}
            events = [section, {**SITE, "kind": "random", "data": draw},
                      {**SITE, "kind": "window", "data": page}]
            build = {"id": "1" * 64, "sourceRevision": "2" * 40, "inventoryDigest": "3" * 64}
            terminal = {"result": 2, "round": 2, "vmScene": 2, "site": SITE}
            commands = [{"round": 1, "command": command} for command in (
                {"kind": "select", "slot": 20},
                {"kind": "strategy", "id": 14, "cell": [4, 3]},
                {"kind": "item", "id": 15, "cell": [3, 7]},
            )]
            clicks = deepcopy(commands)
            clicks[0]["command"]["cell"] = [3, 6]
            tape = {"initialState": initial, "options": {"seed": 2}, "commands": commands}
            replay = {"tape": {"commands": clicks}, "clockReads": [{"supplied": 2}], "inputs": [{}],
                      "windows": [{**page, "ready": True, "input": 0, "location": SITE}],
                      "browser": "Chrome/test", "url": "http://localhost/"}
            battle = {"id": "S_067", "index": 135, "destination": "R_002", "events": [section],
                      "entry": {"state": {}, "memory": memory, "randomSeed": 2},
                      "random": [{**draw, "site": {**SITE, "pc": 107}, "eventIndex": 1}]}
            complete_pair(route_dir, "victory", build, {"predecessor": {"autosave.json": artifact(save)},
                          "godotArguments": []}, tape, events, replay, battle, {"id": "R_001"},
                          {"native": terminal, "chrome": terminal})
            route = {"name": "victory", "status": "complete", "reproduction": "rerun", "uncoveredBranches": []}
            row = {"id": "S_067", "index": 135}
            result = compare_route(route_dir, route, row, build, {"R_001": {}, "R_002": {}})
            self.assertEqual(result["status"], "matched", result)
            clicks[1]["command"]["cell"] = [4, 4]
            complete_pair(route_dir, "victory", build, {"predecessor": {"autosave.json": artifact(save)},
                          "godotArguments": []}, tape, events, replay, battle, {"id": "R_001"},
                          {"native": terminal, "chrome": terminal})
            mismatch = compare_route(route_dir, route, row, build, {"R_001": {}, "R_002": {}})
            self.assertEqual(mismatch["firstMismatch"]["reason"], "different_fixture")
            clicks[1]["command"]["cell"] = [4, 3]
            replay["windows"][0]["boxes"] = [[50, 40, 120, 120]]
            complete_pair(route_dir, "victory", build, {"predecessor": {"autosave.json": artifact(save)},
                          "godotArguments": []}, tape, events, replay, battle, {"id": "R_001"},
                          {"native": terminal, "chrome": terminal},
                          [{"approved": True, "nativeWindow": 0, "chromeInput": 0}])
            result = compare_route(route_dir, route, row, build, {"R_001": {}, "R_002": {}})
            self.assertEqual(result["status"], "matched", result)


if __name__ == "__main__":
    unittest.main()
