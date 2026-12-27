"""Regression coverage for repeated story visits and multi-page dialogue evidence."""

from base64 import b64encode
from pathlib import Path
import unittest

from tools.xingai.compare.traces import checkpoint
from tools.xingai.connected_evidence import artifact
from tools.xingai.connected_story_evidence import (
    automatic_chrome_visit, automatic_story_visit, check_initial_wait, check_input_visits, missing_window,
    terminal_observations, visits,
)
from tools.xingai.opening_evidence import (
    ITEM_BAG_ADDRESS, ITEM_BAG_SLOTS, SAVE_RANGES, browser_story_observations,
    camp_actor_window, reference_player_observations, rendered_bounds,
)
from tools.xingai.test_story_successor import ENTRY, NEXT, segment, snapshot


class ConnectedStoryEvidenceTests(unittest.TestCase):
    def test_terminal_requires_original_exit_site_and_real_title_controls(self):
        at = ("R_116", 2, 0, 380)
        events = [
            checkpoint("instruction", at, operation="op_6a"),
            checkpoint("state", at, checkpoint="scenario-exit", details={"beforeStageTeardown": True}),
            checkpoint("terminal-title", at, stageReleased=True, backgroundVisible=True, menuActive=True,
                       menuVisible=True, endingReached=True),
            checkpoint("capture_complete", at),
        ]
        receipt = {"exit": {**events[1], "eventOrdinal": 1}, "title": {**events[2], "eventOrdinal": 2}}
        tape = {"terminal": receipt, "destination": {"kind": "terminal-title", "file": at[0],
                                                     "index": 232, "operation": "op_6a"}}
        site = dict(zip(("file", "scene", "section", "pc"), at), operation="op_6a", opcode=106, scenarioIndex=232)
        frame = artifact(Path(__file__))
        capture = {"terminal": receipt, "terminalTitleFrame": frame}
        segment = {"id": at[0], "index": 232, "finish": {"kind": "title"}, "exit": {"state": {}},
                   "exitSite": site, "lastSite": site}
        title = {"phase": "title", "controls": ["settings"], "canvas": {"focused": True, "width": 640,
                 "height": 480}, "settings": {"button": [1, 1], "dialog": True, "cancel": [2, 2]}}
        browser = {"terminal": {"transition": segment["finish"], "exitSite": site,
                                "title": title, "screenshot": frame}}
        args = (capture, tape, events, browser, segment)
        self.assertIn("terminal", terminal_observations(*args))
        with self.assertRaisesRegex(ValueError, "successor"):
            terminal_observations(capture, tape, events, {**browser, "destinationAutosave": {"slot": 0}}, segment)
        site["pc"] -= 1
        with self.assertRaisesRegex(ValueError, "instruction"):
            terminal_observations(*args)
        site["pc"] += 1
        title["settings"].pop("cancel")
        with self.assertRaisesRegex(ValueError, "usable title"):
            terminal_observations(*args)

    def test_camp_actor_pairs_live_hit_geometry_and_idle_boundary(self):
        file = "R_004"
        site = (file, 7, None, None)
        location = {"file": file + ".eex", "scene": 7, "section": None, "instruction": None}
        point = [224, 176]
        actor = {"person": 1, "bounds": [200, 144, 48, 64], "hitBounds": [204, 148, 40, 56]}
        observed = {"viewport": [640, 480], "actor": actor}
        body = [checkpoint("instruction", (file, 7, 0, 173), operation="end"),
                checkpoint("section", (file, 7, 1, None))]
        native = [
            body[0],
            {**checkpoint("wait", site), "data": {"kind": "camp", "payload": {"control": "actor", "person": 1}}},
            checkpoint("window", site, viewport=[640.0, 480.0], actor=actor),
            checkpoint("input", site, action="story-actor", logical=point, person=1,
                       device="mouse", event="left_click"),
            body[1],
        ]
        expected, expected_tape, _ = reference_player_observations(
            None, native, {"consumables": {}}, {}, dialogue_pages=True)
        visible = next(row["data"] for row in expected if row["kind"] == "visible")
        self.assertTrue(all(type(value) is int for value in visible["viewport"]))
        with self.assertRaisesRegex(ValueError, "Invalid camp viewport"):
            camp_actor_window(site, {**observed, "viewport": [640.5, 480]}, point, 1)
        browser = {**observed, "logical": point, "location": location, "after": 1, "idleOrdinal": 3}
        segment = {"id": file, "random": [], "waits": [], "windows": [], "replies": [],
                   "sorties": [], "actorClicks": [browser]}
        selection = {"action": "story-actor", "file": file, "scene": 7, "logical": point, "person": 1,
                     "x": point[0], "y": point[1], "ready": True}
        actual, actual_tape, _ = browser_story_observations(segment, body, [selection], dialogue_pages=True)
        self.assertEqual(actual, expected)
        self.assertEqual(actual_tape, expected_tape)
        with self.assertRaisesRegex(ValueError, "wrong actor"):
            wrong_actor = {**browser, "actor": {**actor, "person": 5}}
            browser_story_observations({**segment, "actorClicks": [wrong_actor]}, body, [selection],
                                       dialogue_pages=True)
        with self.assertRaisesRegex(ValueError, "does not hit"):
            wrong_bounds = {**browser, "actor": {**actor, "hitBounds": [204, 148, 19, 56]}}
            browser_story_observations({**segment, "actorClicks": [wrong_bounds]}, body, [selection],
                                       dialogue_pages=True)
        with self.assertRaisesRegex(ValueError, "does not correspond"):
            browser_story_observations({**segment, "actorClicks": [browser, browser]}, body,
                                       [selection, selection], dialogue_pages=True)

    def test_system_dialog_pairs_measured_boxes_labels_and_clicked_button(self):
        file = "R_004"
        site = (file, 7, 1, 14)
        location = dict(zip(("file", "scene", "section", "instruction"), (file + ".eex", *site[1:]), strict=True))
        labels, lines = ["是", "否"], ["可以吗？"]
        instruction = checkpoint("instruction", site, operation="if")
        dialog = {"viewport": [640, 480], "boxes": [[229, 188, 181.5, 103.5]],
                  "hitTargets": [[239.75, 260.5, 75, 21], [324.75, 260.5, 75, 21]],
                  "speaker": "", "lines": lines, "hit": 0, "buttonLabels": labels}
        point = [277.25, 271]
        native = [instruction,
                  {**checkpoint("wait", site), "data": {
                      "kind": "system-dialog", "payload": {"options": labels, "text": lines},
                  }},
                  checkpoint("window", site, **dialog),
                  checkpoint("input", site, action="confirm_dialog", row=0, button=labels[0], logical=point,
                             device="mouse", event="left_click")]
        observed, expected_tape, _ = reference_player_observations(
            None, native, {"consumables": {}}, {}, dialogue_pages=True)
        cursor = {"after": 1, "location": location}
        wait = {**cursor, "request": {"kind": "input", "payload": {"kind": "yes-no", "text": lines[0]}}}
        reply = {**wait, "reply": {"payload": {"kind": "yes-no", "yes": True}}}
        window = {**cursor, **dialog, "ready": True, "kind": "yes-no"}
        selection = {"action": "confirm_dialog", "label": labels[0], "row": 0, "location": location,
                     "logical": point, "x": point[0], "y": point[1], "ready": True}
        segment = {"id": file, "random": [], "waits": [wait], "windows": [window],
                   "replies": [reply], "sorties": []}
        actual, tape, _ = browser_story_observations(segment, [instruction], [selection], dialogue_pages=True)
        self.assertEqual(actual, observed)
        self.assertEqual(tape, expected_tape)
        changed = {**window, "buttonLabels": [labels[0], "取消"]}
        actual, _, _ = browser_story_observations(
            {**segment, "windows": [changed]}, [instruction], [selection], dialogue_pages=True)
        self.assertNotEqual(actual, observed)
        with self.assertRaisesRegex(ValueError, "click did not hit"):
            browser_story_observations(segment, [instruction], [{**selection, "logical": [362, 271]}],
                                       dialogue_pages=True)
        with self.assertRaisesRegex(ValueError, "differs from its wait, click or reply"):
            wrong_reply = {**reply, "reply": {"payload": {"kind": "yes-no", "yes": False}}}
            browser_story_observations({**segment, "replies": [wrong_reply]}, [instruction], [selection],
                                       dialogue_pages=True)

    def test_verified_redirect_reaches_first_wait_in_the_next_visit(self):
        origin = {"file": "R_004", "index": 8}
        target = {"file": "R_062", "index": 124}
        battle = {"file": "S_004", "index": 9}
        entry = {"visit": origin, "firstWait": None, "chrome": {
            "automaticStoryTransitions": [{"from": origin, "to": target}],
        }}
        route = [origin, target, origin, battle]
        markers = [checkpoint("scenario", (visit["file"], None, None, None), index=visit["index"]) for visit in route]
        jump = checkpoint("instruction", ("R_004", 1, 0, 156), operation="goto_scenario", arguments=[123])
        exit_state = checkpoint("state", ("R_004", 1, 0, 157),
                                checkpoint="scenario-exit", state={"scenarioIndex": 123})
        wait = {**checkpoint("wait", ("R_062", 2, 0, 15)),
                "data": {"kind": "message", "payload": {"text": "连环计"}}}
        first = {"visitOrdinal": 1, "scene": 2, "section": 0, "instruction": 15,
                 "payload": {"kind": "message", "text": "连环计"}}
        tape = {"route": route, "automaticBeforeFirstWait": 1, "firstWait": first}
        events = [markers[0], jump, exit_state, markers[1], wait, *markers[2:]]
        check_initial_wait(entry, tape, events, False)
        check_initial_wait(entry, {**tape, "route": route[:2], "firstWait": None}, events[:4], True)
        with self.assertRaisesRegex(ValueError, "no-input exit"):
            check_initial_wait(entry, tape, [*events[:2], wait, *events[2:]], False)
        with self.assertRaisesRegex(ValueError, "verified scenario jump"):
            wrong_jump = {**jump, "data": {**jump["data"], "arguments": [122]}}
            check_initial_wait(entry, tape, [markers[0], wrong_jump, *events[2:]], False)
        with self.assertRaisesRegex(ValueError, "Initial wait differs"):
            check_initial_wait(entry, {**tape, "firstWait": {**first, "visitOrdinal": 0}}, events, False)

    def test_chrome_inputs_belong_to_interactive_visits_even_when_files_repeat(self):
        story = {"file": "R_004", "index": 8}
        route = [story, {"file": "R_062", "index": 124}, story, {"file": "S_004", "index": 9}]
        title = [{"action": action} for action in ("skip_intro", "title-load", "continue-autosave")]
        click = {"action": "advance_text", "file": "R_004", "visitOrdinal": 2,
                 "location": {"file": "R_004.eex", "index": 8}}
        actor = {"action": "story-actor", "file": "R_004", "visitOrdinal": 2, "scene": 7, "person": 1}
        check_input_visits([*title, click, actor], route, 1)
        for rejected in ({**click, "visitOrdinal": 0}, {**click, "location": None},
                         {**actor, "visitOrdinal": None}):
            with self.subTest(rejected=rejected), self.assertRaisesRegex(ValueError, "interactive story visit"):
                check_input_visits([*title, rejected], route, 1)

    def test_chrome_redirect_requires_an_exact_jump_without_player_interactions(self):
        redirect = {**segment(ENTRY), "viewport": [640, 480], "windows": [],
                    "destination": NEXT["file"], "finish": "scenario-end",
                    "exit": snapshot(NEXT["index"] - 1), "events": [
                        {"kind": "instruction", "data": {"operation": "goto_scenario",
                                                         "arguments": [NEXT["index"] - 1]}},
                    ]}
        successor = segment(NEXT)
        automatic_chrome_visit(redirect, successor, [])
        tape = {"route": [{"file": "R_001", "index": 2}, ENTRY, NEXT]}
        native = [*redirect["events"], {"kind": "state", "data": {
            "checkpoint": "scenario-exit", "state": {"scenarioIndex": NEXT["index"] - 1}}}]
        segments = [{}, redirect, successor]
        self.assertTrue(automatic_story_visit(tape, 1, native, segments, []))
        self.assertFalse(automatic_story_visit(tape, 1, [*native, {"kind": "wait"}], segments, []))
        with self.assertRaisesRegex(ValueError, "no-input exit"):
            automatic_story_visit(tape, 1, [*native, {"kind": "input"}], segments, [])
        with self.assertRaisesRegex(ValueError, "player input"):
            automatic_story_visit(tape, 1, native, [{}, {**redirect, "actorClicks": [1]}, successor], [])
        with self.assertRaisesRegex(ValueError, "player input"):
            automatic_chrome_visit(redirect, successor, [{"action": "advance_text"}])
        with self.assertRaisesRegex(ValueError, "player input"):
            automatic_chrome_visit({**redirect, "windows": [{"ready": True}]}, successor, [])
        with self.assertRaisesRegex(ValueError, "outside the scenario register"):
            automatic_chrome_visit(redirect, {**successor, "entry": snapshot(NEXT["index"], extra_byte=2)}, [])

    def test_camp_compare_uses_rendered_edges_and_preserves_single_pixel_shifts(self):
        native = [9.079298, 321.515075, 449.84140, 112.46035]
        chrome = [9.078125, 321.5, 449.84140, 112.46035]
        self.assertEqual(rendered_bounds(native), rendered_bounds(chrome))
        chrome[0] += 1
        self.assertNotEqual(rendered_bounds(native), rendered_bounds(chrome))

    def test_repeated_scenario_ids_are_separate_visits(self):
        files = ["R_001", "R_072", "R_001"]
        events = [row for file in files for row in (
            checkpoint("scenario", (file, None, None, None), index=int(file[2:])),
            checkpoint("instruction", (file, 1, 0, 2), operation="end"),
        )]
        self.assertEqual([[row["scenario"] for row in visit] for visit in visits(events)],
                         [[file, file] for file in files])

    def test_one_window_cannot_prove_two_waits_at_a_shared_site(self):
        site = ("R_072", 6, 0, 174)
        wait = {**checkpoint("wait", site), "data": {"kind": "dialogue", "payload": {}}}
        window = checkpoint("window", site)
        self.assertEqual(missing_window([wait, window, wait]), {
            "reason": "missing_godot_visible_checkpoint",
            "scenario": "R_072", "scene": 6, "section": 0, "instruction": 174,
            "detail": "Godot did not measure the visible dialogue wait.",
        })

    def test_pages_remain_ordered_between_waits_at_the_same_instruction(self):
        file = "R_072"
        site = (file, 6, 0, 174)
        location = {"file": file + ".eex", "scene": 6, "section": 0, "instruction": 174}
        cursor = {"location": location, "after": 1}
        waits = [{**cursor, "request": {"kind": "input", "payload": {"kind": "dialogue", "text": text}}}
                 for text in ("one\ntwo\nthree\nfour", "blank\n\r\n\r", "next\n")]
        observed = [["one", "two", "three"], ["four"], ["blank", ""], ["next"]]
        windows = [
            {**cursor, "kind": "dialogue", "ready": True, "viewport": [640, 480], "boxes": [], "hitTargets": [],
             "hit": 0, "speaker": "", "lines": lines}
            for lines in observed
        ]
        replies = [{**wait, "reply": {"payload": {"kind": "ack"}}} for wait in waits]
        segment = {"id": file, "random": [], "waits": waits, "windows": windows, "replies": replies, "sorties": []}
        body = [checkpoint("instruction", site, operation="dialog")]
        events, _, _ = browser_story_observations(segment, body, [], dialogue_pages=True)
        self.assertEqual([row["kind"] for row in events], [
            "instruction", "wait", "visible", "visible", "wait", "visible", "wait", "visible",
        ])
        self.assertEqual([row["data"]["observed"]["lines"] for row in events if row["kind"] == "visible"], observed)
        with self.assertRaisesRegex(ValueError, "Incomplete Chrome dialogue pages"):
            browser_story_observations({**segment, "windows": windows[:2]}, body, [], dialogue_pages=True)

    def test_three_portrait_dialogue_pairs_wait_and_measured_pages(self):
        site = ("R_093", 0, 0, 56)
        kind = "dialogue-three"
        fields = {"persons": [-1, 804, -1], "mask": 2, "text": "one\ntwo\nthree\nfour"}
        cursor = {"location": {"file": "R_093.eex", "scene": 0, "section": 0, "instruction": 56}, "after": 1}
        wait = {**cursor, "request": {"kind": "input", "payload": {"kind": kind, **fields}}}
        pages = [{"viewport": [640, 480], "boxes": [[224, 84, 192, 272], [20, 356, 600, 84]],
                  "hitTargets": [[0, 0, 640, 480]], "hit": 0, "speaker": "蔡琰", "lines": lines}
                 for lines in (["one", "two", "three"], ["four"])]
        instruction = checkpoint("instruction", site, operation="dialog3")
        native = [instruction, {**checkpoint("wait", site), "data": {"kind": kind, "payload": fields}}]
        for page in pages:
            native.append({**checkpoint("window", site), "data": page})
            native.append({**checkpoint("input", site), "data": {
                "device": "mouse", "event": "left_click", "action": "advance_text", "logical": [320, 240],
            }})
        expected, _, _ = reference_player_observations(Path("."), native, {"consumables": {}}, {}, dialogue_pages=True)
        replay = {"id": site[0], "random": [], "waits": [wait], "sorties": [],
                  "windows": [{**cursor, "kind": kind, "ready": True, **page} for page in pages],
                  "replies": [{**wait, "reply": {"payload": {"kind": "ack"}}}]}
        observed, _, _ = browser_story_observations(replay, [instruction], [], dialogue_pages=True)
        self.assertEqual(expected, observed)
        self.assertEqual([row["kind"] for row in observed], ["instruction", "wait", "visible", "visible"])
        replay["windows"][0]["boxes"] = []
        observed, _, _ = browser_story_observations(replay, [instruction], [], dialogue_pages=True)
        self.assertNotEqual(expected, observed)

    def test_training_commands_keep_windows_draws_and_result_at_the_fight(self):
        site = ("R_028", 3, 10, 21)
        location = {"file": "R_028.eex", "scene": 3, "section": 10, "instruction": 21}
        kind = "training-command"
        context = {"entry": "script", "mode": 1, "landscape": 1, "round": 1,
                   "fighters": [{"person": 0, "hp": 300, "resource": 40}, {"person": 77, "hp": 100, "resource": 10}]}
        outcome = {"player": 0, "opponent": 77, "landscape": 1, "mode": 1, "result": 1}
        draw = {"bound": 100, "value": 8, "before": 2, "after": 2207042835, "consumed": True}
        invocation = checkpoint("instruction", site, operation="duel_setup")
        native = [invocation]
        replay = {"id": "R_028", "random": [{**draw, "trainingWait": 1, "eventIndex": 1,
                                               "site": {"scene": 3, "section": 10, "pc": 21}}],
                  "waits": [], "replies": [], "windows": [], "sorties": [],
                  "trainingResults": [{"trainingWait": 1, "after": 1, "location": location, "data": outcome}]}
        inputs = []
        for command, label in (("start", "开始"), ("attack", "攻击")):
            controls = [{"command": command, "label": label, "enabled": True, "bounds": [429, 206, 72, 22]},
                        {"command": "item", "label": "道具", "enabled": False, "bounds": [429, 314, 72, 22]}]
            window = {"viewport": [640, 480], "hit": 0, "boxes": [[126, 57, 387, 366]],
                      "trainingControls": controls, "hitTargets": [row["bounds"] for row in controls]}
            click = {"action": kind, "command": command, "label": label, "logical": [465, 217], "round": 1}
            native.extend([
                {**checkpoint("wait", site), "data": {"kind": kind, "payload": {**context, "commands": [command]}}},
                {**checkpoint("window", site), "data": window},
                {**checkpoint("input", site), "data": {**click, "device": "mouse", "event": "left_click"}},
            ])
            request = {"location": location, "after": 1, "request": {
                "kind": "input", "payload": {"kind": kind, "state": context, "commands": [command]},
            }}
            replay["waits"].append(request)
            replay["replies"].append({**request, "reply": {"payload": {"kind": kind, "command": command}}})
            replay["windows"].append({**window, "kind": kind, "ready": True, "after": 1, "location": location})
            inputs.append({**click, "location": location, "ready": True, "x": 465, "y": 217})
        native.extend([checkpoint("random", site, **draw), checkpoint("training-result", site, **outcome)])
        authored, native_inputs, _ = reference_player_observations(
            Path("."), native, {"consumables": {}}, {}, dialogue_pages=True)
        actual, browser_inputs, _ = browser_story_observations(replay, [invocation], inputs, dialogue_pages=True)
        self.assertEqual(authored, actual)
        self.assertEqual(native_inputs, browser_inputs)
        self.assertEqual([row["kind"] for row in actual], [
            "instruction", "wait", "visible", "wait", "visible", "random", "training-result",
        ])
        inputs[1]["logical"] = [465, 400]
        with self.assertRaisesRegex(ValueError, "Training click differs"):
            browser_story_observations(replay, [invocation], inputs, dialogue_pages=True)

    def test_camp_uses_bound_clicks_and_observed_commit(self):
        file = "R_002"
        site = (file, 4, None, None)
        location = dict(zip(("file", "scene", "section", "instruction"), (file + ".eex", *site[1:]), strict=True))
        bounds = [10, 10, 30, 30]
        inputs, windows = [], []
        for action, person, selected in (("sortie-open", None, []), ("sortie-select", 5, [0]),
                                         ("sortie-confirm", None, [0, 5])):
            ordinal = len(inputs)
            target = {"action": action, "enabled": True, "bounds": bounds, "label": action}
            details = {} if person is None else {"person": person}
            roster = {} if action == "sortie-open" else {"selected": selected, "maximum": 2}
            targets = [{**target, **details}]
            if action == "sortie-select":
                targets.insert(0, {**target, "enabled": False, "person": 0})
            elif action == "sortie-confirm":
                candidates = [{"action": "sortie-select", "enabled": person != 0,
                               "bounds": bounds, "label": str(person), "person": person}
                              for person in (0, 5)]
                targets = [*candidates, *targets]
            windows.append({"after": 1, "location": location, "inputOrdinal": ordinal,
                            "viewport": [640, 480], "boxes": [bounds],
                            "camp": {"targets": targets, "hit": len(targets) - 1, "roster": roster}})
            inputs.append({"action": action, "ordinal": ordinal, "location": location, "ready": True,
                           "x": 25, "y": 25, "logical": [25, 25], **details})
        saved = bytes(ITEM_BAG_ADDRESS - SAVE_RANGES[0]) + b"\xff" * (3 * ITEM_BAG_SLOTS)
        commit = {"after": 1, "data": {"selected": [0, 5], "forced": [0], "maximum": 6,
                                      "showedDialog": True, "parameter": 1},
                  "snapshot": {"state": {}, "memory": {"ranges": [b64encode(saved).decode()]}}}
        segment = {"id": file, "random": [], "waits": [], "windows": [], "replies": [],
                   "sorties": [commit], "campWindows": windows}
        body = [checkpoint("instruction", (file, 3, 0, 44), operation="end")]
        events, tape, _ = browser_story_observations(segment, body, inputs, dialogue_pages=True)
        self.assertEqual([row["kind"] for row in events],
                         ["instruction", "wait", "visible", "wait", "visible", "visible", "sortie-result", "state"])
        self.assertEqual(events[3]["data"]["request"]["payload"], {"candidates": [0, 5], "forced": [0], "maximum": 2})
        self.assertEqual(tape[1]["person"], 5)
        with self.assertRaisesRegex(ValueError, "does not hit its enabled target"):
            bad_inputs = [{**inputs[0], "logical": [60, 25]}, *inputs[1:]]
            browser_story_observations(segment, body, bad_inputs, dialogue_pages=True)
        with self.assertRaisesRegex(ValueError, "did not commit a sortie"):
            browser_story_observations({**segment, "sorties": []}, body, inputs, dialogue_pages=True)
        windows[-1]["camp"]["roster"]["maximum"] = 6
        with self.assertRaisesRegex(ValueError, "Visible sortie roster differs"):
            browser_story_observations(segment, body, inputs, dialogue_pages=True)


if __name__ == "__main__":
    unittest.main()
