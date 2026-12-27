"""Exercise connected popup and choice geometry without launching an engine."""

from copy import deepcopy
import unittest

from tools.xingai.connected_battle_evidence import ready_audit


SITE = {"scene": 1, "section": 31, "instruction": 1}
FILE = "S_067"
VIEWPORT = [640, 480]
SCREEN = [0, 0, *VIEWPORT]


def event(kind, data):
    return {**SITE, "scenario": FILE, "kind": kind, "data": data}


def window_receipts(kind, native, chrome_boxes, targets, point, row=0, wait=None):
    action = "choice" if kind == "choice" else "advance_text"
    events = [event("phase-start", {"round": 18, "phase": 0})]
    if wait:
        events.append(event("wait", wait))
    events.extend([
        event("window-camera", {"camera": [0, 0]}),
        event("window", native),
        event("input", {"action": action,
                        "details": {"ordinal": 0, "logical": point, "row": row, "event": "left_click"}}),
    ])
    click = {"file": FILE + ".eex", "action": kind, "ordinal": 0, "round": 18, "phase": "waiting",
             "x": point[0], "y": point[1], "row": row, "wait": {"kind": kind, "state": "ready"},
             "site": {**SITE, "file": FILE + ".eex", "pc": SITE["instruction"]}}
    shown = {**native, "file": FILE, "kind": kind, "ready": True, "location": {**SITE, "file": click["file"]},
             "camera": [0, 0], "boxes": chrome_boxes, "targets": targets, "input": 0,
             "visibility": {"art": [], "speaker": [], "text": [{"bounds": [280, 204, 60, 16], "visible": True}],
                            "controls": [{"bounds": bounds, "visible": True} for bounds in native["hitTargets"]]}}
    return events, {"windows": [shown], "inputs": [click]}


class ConnectedVisibleWindowsTests(unittest.TestCase):
    def test_reports_opening_cameras_without_accepting_different_dialogue_geometry(self):
        boxes = [[497, 30, 24, 24], [92, 81, 120, 120], [212, 105, 344, 84]]
        text = "再近一點！！！"
        native = {"speaker": "王朗", "lines": [text], "viewport": VIEWPORT,
                  "boxes": boxes, "hitTargets": [SCREEN], "hit": 0}
        shifted = [[x - 20, y, w, h] for x, y, w, h in boxes]
        events, browser = window_receipts(
            "dialogue", native, shifted, [{"x": 320, "y": 240, "hit": 0}], [320, 240],
            wait={"kind": "dialogue", "payload": {"text": text, "speaker": 829}},
        )
        events[2]["data"] = {"camera": [232, 0], "openCamera": [52, 0]}
        shown = browser["windows"][0]
        shown.update(camera=[232, 0], speakerId=829,
                     dialogueCameras={"beforeScroll": {"x": 36, "y": 0}, "destination": {"x": 232, "y": 0}})
        shown["visibility"]["art"] = [{"bounds": rec, "visible": True, "textured": True} for rec in shifted]
        shown["visibility"]["speaker"] = [{"bounds": [280, 190, 40, 16], "visible": True}]

        gap = ready_audit(events, browser, FILE)[0]["firstWindowGap"]

        self.assertEqual(gap["reason"], "window_geometry")
        self.assertEqual(gap["godotCamera"], gap["chromeCamera"])
        self.assertEqual(gap["godotOpenCamera"], [52, 0])
        self.assertEqual(gap["chromeDialogueCameras"], shown["dialogueCameras"])

    def test_measured_popup_tiles_match_but_old_or_shifted_tiles_do_not(self):
        frame = [272, 192, 96, 48]
        tiles = [[272, 192, 48, 48], [320, 192, 48, 48]]
        native = {"speaker": "", "lines": ["火陣"], "viewport": VIEWPORT,
                  "boxes": [frame], "popupTiles": tiles, "hitTargets": [SCREEN], "hit": 0}
        events, browser = window_receipts("strategy-popup", native, [frame, *tiles],
                                          [{"x": 320, "y": 240, "hit": 0}], [320, 240])
        audit, _ = ready_audit(events, browser, FILE)
        self.assertEqual(audit["pairedReadyWindows"], 1)
        self.assertIsNone(audit["firstWindowGap"])
        shifted = deepcopy(events)
        shifted[2]["data"]["popupTiles"][1][0] += 2
        self.assertEqual(ready_audit(shifted, browser, FILE)[0]["firstWindowGap"]["reason"], "window_geometry")
        old = deepcopy(events)
        del old[2]["data"]["popupTiles"]
        self.assertEqual(ready_audit(old, browser, FILE)[0]["firstWindowGap"]["reason"],
                         "missing_godot_strategy_popup_tiles")

    def test_choice_requires_measured_row_and_a_click_inside_that_row(self):
        frame = [240, 226, 288, 64]
        rows = [[240, 229, 288, 18], [240, 248, 288, 18]]
        native = {"speaker": "", "lines": ["1.撤退", "2.继续战斗"], "viewport": VIEWPORT,
                  "boxes": [frame], "hitTargets": rows, "hit": 1}
        events, browser = window_receipts(
            "choice", native, [frame], [{"x": 384, "y": 238, "hit": 0}, {"x": 384, "y": 257, "hit": 1}],
            [384, 257], row=1, wait={"kind": "choice", "payload": {"options": ["撤退", "继续战斗"]}},
        )
        browser["messageHoldMs"] = 600
        audit, _ = ready_audit(events, browser, FILE)
        self.assertEqual(audit["pairedReadyWindows"], 1)
        self.assertIsNone(audit["firstWindowGap"])
        incorrect_click = deepcopy(events)
        incorrect_click[-1]["data"]["details"]["logical"] = [384, 238]
        self.assertEqual(ready_audit(incorrect_click, browser, FILE)[0]["firstWindowGap"]["reason"],
                         "unverified_physical_advance")
        missing_window = events[:2] + events[4:]
        audit, _ = ready_audit(
            [event("window", {**native, "boxes": [[0, 0, 1, 1]]}), *missing_window], browser, FILE
        )
        self.assertEqual(audit["pairedReadyWindows"], 0)
        self.assertTrue(any(gap["reason"] == "extra_visible_checkpoint" and gap["kind"] == "choice"
                            for gap in audit["windowDifferences"]))

    def test_runtime_level_up_requires_the_measured_message_and_its_actual_input(self):
        frame = [272, 192, 96, 48]
        text = "乐进升为4级"
        native = {"speaker": "", "lines": [text], "viewport": VIEWPORT, "boxes": [frame],
                  "hitTargets": [SCREEN], "hit": 0}
        events, browser = window_receipts(
            "message", native, [frame], [{"x": 320, "y": 240, "hit": 0}], [320, 240],
            wait={"kind": "message", "payload": {"text": text, "style": 2}},
        )
        click = browser["inputs"][0]
        click.update(phase="running", side="player")
        click["wait"]["text"] = text
        browser["windows"][0]["battleMessage"] = True
        self.assertEqual(ready_audit(events, browser, FILE)[1][0]["text"], text)
        click["wait"]["text"] = "Other message"
        self.assertEqual(ready_audit(events, browser, FILE)[1], [])

    def test_tiles_do_not_expand_an_authored_script_message(self):
        frame = [272, 192, 96, 48]
        native = {"speaker": "", "lines": ["戰利品"], "viewport": VIEWPORT, "boxes": [frame],
                  "popupTiles": [[272, 192, 48, 48], [320, 192, 48, 48]], "hitTargets": [SCREEN], "hit": 0}
        events, browser = window_receipts(
            "message", native, [frame], [{"x": 320, "y": 240, "hit": 0}], [320, 240],
            wait={"kind": "message", "payload": {"text": "戰利品", "style": 2}},
        )
        self.assertIsNone(ready_audit(events, browser, FILE)[0]["firstWindowGap"])


if __name__ == "__main__":
    unittest.main()
