from copy import deepcopy
import unittest

from tools.xingai.compare_battle_windows import compare, compare_pair, input_timings, reference_windows


SITE = (0, 0, 108)
SCREEN = [0, 0, 640, 480]
ART = [[300, 270, 24, 24], [456, 145, 120, 120], [112, 169, 344, 84]]


def event(kind, data, location=SITE):
    return dict(zip(("scene", "section", "instruction"), location),
                kind=kind, data=data, scenario="S_000")


def reference_page(boxes):
    return {
        "boxes": boxes, "hitTargets": [SCREEN], "hit": 0, "viewport": SCREEN[2:],
        "lines": ["Sample dialogue"], "speaker": "Speaker", "camera": [0, 0],
        "input": {"action": "advance_text"},
    }


def metrics(bounds, text="", textured=False):
    return {"bounds": bounds, "visible": True, "text": text, "textured": textured}


def chrome_page():
    return {
        **reference_page(ART),
        "kind": "dialogue", "ready": True, "file": "S_000", "speakerId": 474,
        "location": dict(zip(("scene", "section", "instruction"), SITE)),
        "targets": [{"x": 320, "y": 240, "hit": 0}], "camera": [0, 480],
        "visibility": {
            "art": [metrics(box, textured=True) for box in ART],
            "text": [metrics([120, 195, 130, 20], "Sample dialogue")],
            "speaker": [metrics([120, 175, 60, 20], "Speaker")],
            "controls": [metrics(SCREEN)],
        },
        "input": {"file": "S_000.eex", "action": "dialogue", "x": 320, "y": 240,
                  "wait": {"kind": "dialogue", "state": "ready"}},
    }


def dialogue(boxes):
    return {"site": SITE, "kind": "dialogue", "pages": [reference_page(boxes)],
            "payload": {"speaker": 474}}


class BattleWindowComparisonTests(unittest.TestCase):
    def test_message_hold_checks_every_ready_text_kind_and_the_click_camera(self):
        kinds = ("objective", "dialogue", "critical-dialogue", "strategy-popup", "message", "grant")
        for godot in (True, False):
            windows = []
            inputs = []
            for ordinal, kind in enumerate(kinds):
                ready = ordinal * 650
                details = {
                    "ordinal": ordinal,
                    "messageTiming": {"requestedMs": 600, "readyAtMs": ready, "actionAtMs": ready + 600,
                                      "heldMs": 600, "readyCamera": [0, 0], "actionCamera": [0, 20]},
                }
                if godot:
                    event = {"action": "advance_text", "details": details}
                else:
                    action = "dialogue" if ordinal < 3 else kind
                    event = {**details, "action": action, "wait": {"state": "ready"} if ordinal < 4 else {}}
                windows.append({"site": (*SITE[:2], SITE[2] + ordinal), "kind": kind,
                                "pages": [{"camera": [0, 20], "input": event}]})
                inputs.append(details if godot else event)
            with self.subTest(godot=godot):
                self.assertEqual(input_timings(windows, inputs, 600, godot=godot, messages=True)["actions"], len(kinds))
                for details in inputs:
                    timing = details.pop("messageTiming")
                    with self.assertRaisesRegex(ValueError, "missing or unexpected timed advance"):
                        input_timings(windows, inputs, 600, godot=godot, messages=True)
                    details["messageTiming"] = timing
                del inputs[3]["messageTiming"]["actionCamera"]
                with self.assertRaisesRegex(ValueError, "invalid click camera"):
                    input_timings(windows, inputs, 600, godot=godot, messages=True)

    def test_message_hold_compares_click_camera_separately_from_window_sample(self):
        action = {"action": "advance_text", "details": {"ordinal": 5}}
        baseline = [
            event("wait", {"kind": "dialogue", "payload": {"speaker": 474}}),
            event("window", reference_page(ART)),
            event("input", action),
        ]
        measured = deepcopy(baseline)
        measured.insert(1, event("window-camera", {"camera": [0, 0]}))
        timing = {"requestedMs": 600, "readyAtMs": 100, "actionAtMs": 700, "heldMs": 600,
                  "readyCamera": [0, 5], "actionCamera": [0, 0]}
        measured[-1]["data"]["details"]["messageTiming"] = timing
        page = {**chrome_page(), "camera": [0, 0]}
        browser = {"messageHoldMs": 600, "windows": [{**page, "input": 0}],
                   "inputs": [{**page["input"], "ordinal": 0, "messageTiming": {**timing, "actionCamera": [0, 3]}}]}
        report = compare(baseline, measured, browser, message_hold_ms=600)
        self.assertEqual(report["firstMismatch"]["reason"], "click_camera_geometry")
        self.assertEqual(report["firstMismatch"]["observed"], [0, 3])

    def test_reading_replay_requires_timing_on_both_engines_and_keeps_geometry_checks(self):
        dialog = reference_page(ART)
        action = {"action": "advance_text", "details": {"ordinal": 5}}
        baseline = [
            event("wait", {"kind": "dialogue", "payload": {"speaker": 474}}),
            event("window", dialog),
            event("input", action),
        ]
        measured = deepcopy(baseline)
        measured.insert(1, event("window-camera", {"camera": [0, 0]}))
        timing = {"readyAtMs": 100, "actionAtMs": 712, "heldMs": 612, "readyCamera": [0, 0]}
        measured[-1]["data"]["details"]["dialogueTiming"] = {**timing, "requestedMs": 600}
        measured[-2]["data"]["boxes"][0][0] += 20
        page = {**chrome_page(), "camera": [0, 0]}
        browser = {"dialogueHoldMs": 600, "windows": [{**page, "input": 0}],
                   "inputs": [{**page["input"], "ordinal": 0, "dialogueTiming": timing}]}
        report = compare(baseline, measured, browser, dialogue_hold_ms=600)
        self.assertEqual(report["dialogueTiming"]["godot"]["actions"], 1)
        self.assertEqual(len(report["nativeRapidPositionChanges"]), 1)
        self.assertEqual(report["issueCounts"], {"window_geometry": 1})
        changed_camera = deepcopy(browser)
        changed_camera["windows"][0]["camera"] = [0, 2]
        self.assertEqual(compare(baseline, measured, changed_camera, dialogue_hold_ms=600)["issueCounts"],
                         {"window_geometry": 1, "click_camera_geometry": 1})
        for field, value in (("heldMs", 599), ("actionAtMs", 800), ("readyCamera", None)):
            with self.subTest(field=field):
                altered = deepcopy(browser)
                altered["inputs"][0]["dialogueTiming"][field] = value
                with self.assertRaisesRegex(ValueError, "Chrome dialogue timing"):
                    compare(baseline, measured, altered, dialogue_hold_ms=600)
        with self.assertRaisesRegex(ValueError, "Chrome dialogue hold"):
            compare(baseline, measured, browser)
        altered = deepcopy(measured)
        altered[-1]["data"]["details"]["dialogueTiming"]["requestedMs"] = 610
        with self.assertRaisesRegex(ValueError, "Godot dialogue timing"):
            compare(baseline, altered, browser, dialogue_hold_ms=600)
        altered = deepcopy(measured)
        altered[-2]["data"]["boxes"][0][2] += 1
        with self.assertRaisesRegex(ValueError, "differs from the baseline"):
            compare(baseline, altered, browser, dialogue_hold_ms=600)

    def test_exception_requires_real_visible_art_text_speaker_and_hit(self):
        outside = [[x, y + 480, width, height] for x, y, width, height in ART]
        reference = dialogue(outside)
        chrome = {"pages": [chrome_page()]}
        issues, exceptions = compare_pair(reference, chrome)
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        self.assertEqual(exceptions[0]["referenceBounds"]["portrait"], outside[1])

        corruptions = {
            "rendered_text": lambda page: page.update(lines=["Altered dialogue"]),
            "speaker_identity": lambda page: page.update(speakerId=477),
            "chrome_advance_control": lambda page: page["targets"][0].update(hit=-1),
            "chrome_dialogue_art_visibility": lambda page: page["visibility"]["art"][0].update(textured=False),
            "chrome_text_or_controls_visibility": lambda page: page["visibility"]["text"][0].update(visible=False),
            "missing_visibility_exception_camera": lambda page: page.pop("camera"),
            "missing_chrome_visibility_measurements": lambda page: page.pop("visibility"),
        }
        for reason, corrupt in corruptions.items():
            with self.subTest(reason=reason):
                changed = deepcopy(chrome)
                corrupt(changed["pages"][0])
                issues, exceptions = compare_pair(reference, changed)
                self.assertIn(reason, [issue["reason"] for issue in issues])
                self.assertFalse(exceptions[0]["approved"])

    def test_visible_original_must_keep_geometry(self):
        page = deepcopy(chrome_page())
        page["boxes"][0][0] += 20
        issues, exceptions = compare_pair(dialogue(ART), {"pages": [page]})
        self.assertEqual([issue["reason"] for issue in issues], ["window_geometry"])
        self.assertEqual(exceptions, [])

    def test_three_portraits_and_frame_move_as_one_from_clipped_battle_origin(self):
        for xs in ([224], [92, 356], [26, 224, 422]):
            native = dialogue([[x, 180, 192, 272] for x in xs] + [[20, 452, 600, 84]])
            page = chrome_page()
            native["kind"] = page["kind"] = "dialogue-three"
            page["input"]["action"] = page["input"]["wait"]["kind"] = page["kind"]
            page["camera"] = [0, 0]
            page["boxes"] = [[x, 124, 192, 272] for x in xs] + [[20, 396, 600, 84]]
            page["visibility"]["art"] = [metrics(box, textured=True) for box in page["boxes"]]
            issues, exceptions = compare_pair(native, {"pages": [page]})
            self.assertEqual(issues, [])
            self.assertTrue(exceptions[0]["approved"])
            for field, index in (("boxes", 1), ("boxes", 2), ("hitTargets", 0)):
                invalid = deepcopy(page)
                invalid[field][0][index] -= 2
                issues, exceptions = compare_pair(native, {"pages": [invalid]})
                self.assertTrue(issues)
                self.assertFalse(any(item["approved"] for item in exceptions))
            for field in ("camera", "texture"):
                invalid = deepcopy(page)
                if field == "camera":
                    invalid["camera"][0] = 32
                else:
                    invalid["visibility"]["art"][0]["textured"] = False
                issues, exceptions = compare_pair(native, {"pages": [invalid]})
                self.assertTrue(issues)
                self.assertFalse(exceptions[0]["approved"])

    def test_undeployed_speaker_accepts_only_minimal_translation_of_both_pieces(self):
        reference = dialogue([[-8, 137, 120, 120], [112, 161, 344, 84]])
        page = chrome_page()
        page["boxes"] = [[0, 137, 120, 120], [120, 161, 344, 84]]
        page["visibility"]["art"] = [metrics(box, textured=True) for box in page["boxes"]]
        issues, exceptions = compare_pair(reference, {"pages": [page]})
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        page["boxes"][1][0] += 5
        issues, exceptions = compare_pair(reference, {"pages": [page]})
        self.assertIn("window_geometry", [item["reason"] for item in issues])
        self.assertFalse(exceptions)

    def test_wholly_offscreen_mark_may_move_without_shifting_a_readable_frame(self):
        original = dialogue([[300, -42, 24, 24], *ART[1:]])
        page = deepcopy(chrome_page())
        page["boxes"][0][1] = 0
        issues, exceptions = compare_pair(original, {"pages": [page]})
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        page["boxes"][1][1] += 24
        issues, exceptions = compare_pair(original, {"pages": [page]})
        self.assertTrue(issues)
        self.assertFalse(exceptions)

    def test_clamped_mark_must_use_nearest_unobstructed_point_on_edge(self):
        original = dialogue([[173, -42, 24, 24], [72, 9, 120, 120], [192, 33, 344, 84]])
        page = deepcopy(chrome_page())
        page["boxes"] = [[192, 0, 24, 24], [72, 9, 120, 120], [192, 33, 344, 84]]
        page["visibility"]["art"] = [metrics(box, textured=True) for box in page["boxes"]]
        issues, exceptions = compare_pair(original, {"pages": [page]})
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        for x in (173, 191, 193, 48):
            page["boxes"][0][0] = x
            issues, exceptions = compare_pair(original, {"pages": [page]})
            self.assertIn("window_geometry", [item["reason"] for item in issues])
            self.assertFalse(exceptions)

    def test_fractional_dock_uses_one_css_projection_for_mark_portrait_and_frame(self):
        original = dialogue([[480.851837, -35.777771, 24, 24], [467.851837, 15.222229, 120, 120],
                             [123.851837, 39.222229, 344, 84]])
        page = deepcopy(chrome_page())
        page["boxes"] = [[443.84375, 0, 24, 24], [467.84375, 15.21875, 120, 120],
                         [123.84375, 39.21875, 344, 84]]
        page["visibility"]["art"] = [metrics(box, textured=True) for box in page["boxes"]]
        issues, exceptions = compare_pair(original, {"pages": [page]})
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        for part in range(3):
            moved = deepcopy(page)
            moved["boxes"][part][0] += 1 / 64
            issues, exceptions = compare_pair(original, {"pages": [moved]})
            self.assertIn("window_geometry", [item["reason"] for item in issues])
            self.assertFalse(exceptions)

    def test_clipped_mark_may_only_move_to_the_nearest_edge(self):
        original = dialogue([[300, -18, 24, 24], *ART[1:]])
        page = deepcopy(chrome_page())
        page["boxes"][0][1] = 0
        issues, exceptions = compare_pair(original, {"pages": [page]})
        self.assertEqual(issues, [])
        self.assertTrue(exceptions[0]["approved"])
        for index in (0, 1, 2):
            changed = deepcopy(page)
            changed["boxes"][index][0] += 10
            issues, exceptions = compare_pair(original, {"pages": [changed]})
            self.assertIn("window_geometry", [item["reason"] for item in issues])
            self.assertFalse(exceptions)

    def test_transparent_advance_surface_still_requires_an_actual_hit(self):
        page = chrome_page()
        page["visibility"]["controls"][0]["visible"] = False
        issues, _ = compare_pair(dialogue(ART), {"pages": [page]})
        self.assertEqual(issues, [])
        page["targets"][0]["hit"] = -1
        issues, _ = compare_pair(dialogue(ART), {"pages": [page]})
        self.assertIn("chrome_advance_control", [issue["reason"] for issue in issues])

    def test_same_site_text_mismatch_is_paired_and_extra_occurrences_are_kept(self):
        dialog = reference_page(ART)
        native = [
            event("wait", {"kind": "dialogue", "payload": {"speaker": 474}}),
            event("window", dialog),
            event("input", {"action": "advance_text"}),
        ]
        page = chrome_page()
        page["lines"] = ["Altered dialogue"]
        clicked = page["input"]
        report = compare(native, native, {"windows": [{**page, "input": 0}, {**page, "input": 1}],
                                          "inputs": [clicked, clicked]})
        self.assertEqual(report["paired"], 1)
        self.assertEqual(report["firstMismatch"]["reason"], "rendered_text")
        self.assertEqual(report["issueCounts"]["unexpected_chrome_window"], 1)

    def test_popup_inherits_site_without_consuming_critical_dialogue(self):
        stale_site = (1, 0, 2209)
        boxes = [[248, 192, 144, 48], *[[x, 192, 48, 48] for x in (248, 296, 344)]]
        popup = {**reference_page(boxes), "speaker": "", "lines": ["A strategy"]}
        native = [
            event("wait", {"kind": "dialogue", "payload": {"speaker": 474}}, stale_site),
            event("window", reference_page(ART), stale_site),
            event("input", {"action": "advance_text"}, stale_site),
            event("window", popup, stale_site),
            event("input", {"action": "advance_text"}, stale_site),
        ]
        self.assertEqual([w["kind"] for w in reference_windows(native)],
                         ["critical-dialogue", "strategy-popup"])
        chrome = {
            **chrome_page(), "kind": "strategy-popup", "speaker": "", "lines": popup["lines"],
            "boxes": boxes,
            "location": dict(zip(("scene", "section", "instruction"), stale_site), file="S_000.eex"),
        }
        chrome["visibility"]["speaker"] = []
        chrome["visibility"]["text"] = [metrics([256, 208, 100, 16], "A strategy")]
        clicked = {**chrome["input"], "action": "strategy-popup",
                   "wait": {"kind": "strategy-popup", "state": "ready"},
                   "site": dict(zip(("scene", "section", "pc"), stale_site), file="S_000.eex")}
        capture = {"windows": [{**chrome, "input": 0}], "inputs": [clicked]}
        report = compare(native, native, capture)
        self.assertEqual(report["paired"], 1)
        self.assertEqual(report["issueCounts"], {"missing_critical_dialogue": 1})
        clicked["site"]["pc"] += 1
        self.assertEqual(compare(native, native, capture)["issueCounts"]["chrome_advance_control"], 1)

    def test_objective_requires_the_original_number_of_advances(self):
        box = [8, 261, 624, 211]
        native = event("visible", {"check": "battle-dialog", "viewport": [640, 480],
                                   "observed": {"text": "Goal\nLimit", "speaker": "", "box": box}})
        ready = event("battle-dialog-ready", {"camera": [0, 0], "text": "Goal\nLimit",
                                             "textBounds": box, "hitTargets": [SCREEN], "hit": 0})
        clicked = chrome_page()["input"]
        clicked["wait"]["battleGoal"] = True
        first, last = [dict(chrome_page(), lines=[text], speaker="", input=index)
                       for index, text in enumerate(("Goal", "Limit"))]
        advance = event("input", {"action": "advance_text"})
        report = compare([native, advance], [native, ready, advance],
                         {"windows": [first, last], "inputs": [clicked, clicked]})
        self.assertEqual(report["firstMismatch"]["reason"], "advance_count")
        self.assertNotIn("rendered_text", report["issueCounts"])

    def test_visibility_replay_cannot_replace_a_baseline_window(self):
        window = event("window", reference_page(ART))
        changed = event("window", {**reference_page(ART), "lines": ["Changed"]})
        with self.assertRaisesRegex(ValueError, "differs from the baseline"):
            compare([window], [changed], {"windows": [], "inputs": []})


if __name__ == "__main__":
    unittest.main()
