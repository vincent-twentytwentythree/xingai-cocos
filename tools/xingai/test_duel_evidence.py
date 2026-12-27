from copy import deepcopy
import unittest

from tools.xingai.duel_evidence import compare_duels


def captures():
    scenario = "S_067"
    events = []
    browser = {"duels": {"pages": [], "closes": []}, "outcome": {"result": 2}}
    battle = {"id": scenario, "waits": [], "replies": []}
    for offset, instruction in enumerate((5, 6, 9, 15, 20, 21)):
        side = 1 - offset % 2
        location = {"scene": 1, "section": 18, "instruction": instruction}
        start = 2000 * (offset + 1)
        close = instruction == 21
        nominal = 3000 if close else 1200
        data = {"startedAtMs": start, "nominalHoldMs": nominal,
                "finishedAtMs": start + nominal, "holdEnd": "timer", "inputs": []}
        if not close:
            lines = [f"Line {offset}"]
            speaker = 3 if side else 134
            data.update(
                side=side, speaker=speaker, page=0, mode=1, speed=1, lines=lines,
                paintedLines=lines, holdStartedAtMs=start + 90,
                typingEnd="complete", firstPaintAtMs=start + 15, fullTextPaintAtMs=start + 90,
                geometry={"body": [152, 116, 292, 64], "fill": [168, 116, 261, 64],
                          "pieces": {"left": [152, 116, 16, 64], "right": [428, 116, 16, 64],
                                     "tail": [136, 140, 16, 16]}, "textOrigins": [[168, 121]]},
            )
            ordinary = {"after": offset, "location": {**location, "file": f"{scenario}.eex"},
                        "request": {"kind": "input", "payload": {"kind": "dialogue"}}}
            wait = {**ordinary, "request": {"kind": "input", "payload": {
                "kind": "dialogue", "layout": "scripted-duel", "speaker": speaker, "text": "\n".join(lines),
            }}}
            battle["waits"].extend((ordinary, wait))
            battle["replies"].extend((ordinary, {**wait, "reply": {"kind": "input", "payload": {"kind": "ack"}}}))
        events.append({"kind": "duel-close" if close else "duel-page", "scenario": scenario,
                       **location, "data": deepcopy(data)})
        browser["duels"]["closes" if close else "pages"].append({
            **data, "scenario": scenario, **location, "finishedAtMs": start + 160,
        })
    return events, browser, battle


class DuelEvidenceTest(unittest.TestCase):
    def test_preserves_wall_clock_measurements_and_binds_only_duel_wait_indices(self):
        events, browser, battle = captures()
        result = compare_duels(events, browser, battle)
        self.assertIsNone(result["firstMismatch"])
        self.assertEqual((result["pages"], result["closes"]), (5, 1))
        self.assertEqual(result["chromeWaitIndices"], [1, 3, 5, 7, 9])
        first = result["timing"]["pages"][0]
        self.assertEqual(first["godot"]["holdMs"], 1110)
        self.assertEqual(first["chrome"]["holdMs"], 70)
        self.assertEqual(first["chrome"]["nominalHoldMs"], 1200)

    def test_detects_divergence_without_hiding_remaining_measurements(self):
        for label, change, field in (
            ("geometry", lambda row: row["geometry"]["fill"].__setitem__(0, 169), "geometry.fill"),
            ("nominal", lambda row: row.update(nominalHoldMs=600), "nominalHoldMs"),
            ("control", lambda row: row.update(holdEnd="input", inputs=[
                {"phase": "hold", "control": "right-click", "atMs": row["holdStartedAtMs"]},
            ]), "holdEnd"),
        ):
            with self.subTest(label=label):
                events, browser, battle = captures()
                change(browser["duels"]["pages"][0])
                result = compare_duels(events, browser, battle)
                self.assertEqual(result["firstMismatch"]["reason"], "duel_difference")
                self.assertIn(field, result["firstMismatch"]["field"])
                self.assertEqual(len(result["timing"]["pages"]), 5)
                self.assertEqual(result["chromeWaitIndices"], [])

    def test_requires_completed_paint_and_acknowledgement(self):
        events, browser, battle = captures()
        browser["duels"]["pages"][1]["paintedLines"] = ["different"]
        self.assertEqual(compare_duels(events, browser)["firstMismatch"]["reason"], "invalid_duel_observation")
        events, browser, battle = captures()
        battle["replies"][3]["reply"]["payload"] = {"kind": "cancel"}
        self.assertEqual(compare_duels(events, browser, battle)["firstMismatch"]["reason"], "duel_wait_difference")

    def test_requires_complete_s067_capture_and_detects_duels_in_other_scenarios(self):
        events, browser, battle = captures()
        for missing in ("pages", "closes"):
            with self.subTest(missing=missing):
                altered = deepcopy(browser)
                altered["duels"][missing].pop()
                self.assertEqual(compare_duels(events, altered)["firstMismatch"]["reason"],
                                 "missing_duel_observation")
        generic = {"id": "S_002", "waits": [], "replies": []}
        self.assertIsNone(compare_duels([], {}, generic)["firstMismatch"])
        other_event = {**events[0], "scenario": "S_002"}
        self.assertEqual(compare_duels([other_event], {}, generic)["firstMismatch"]["reason"],
                         "missing_duel_observation")
        self.assertEqual(compare_duels([], {}, battle)["firstMismatch"]["reason"], "missing_duel_observation")
