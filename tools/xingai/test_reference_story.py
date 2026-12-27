"""Verify that a story tape stays anchored to the native load and destination."""

from argparse import ArgumentTypeError
from base64 import b64encode
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.xingai.build_identity import file_hash
from tools.xingai.connected_evidence import NATIVE_FILES, artifact
from tools.xingai.opening_evidence import ITEM_BAG_ADDRESS, ITEM_BAG_SLOTS, RNG_ADDRESS, SAVE_RANGES, memory_state
from tools.xingai.opening_evidence import equipment_window
from tools.xingai.reference_story import choice_overrides, equip_person, read_manifest, verified_equipment, verify_run, write_json


class ChoiceOverrideTest(unittest.TestCase):
    def test_repeated_camp_questions_keep_visit_order(self):
        self.assertEqual(choice_overrides(["R_095:3.1.34=0,1,2", "3.3.13=1"]),
                         {"R_095:3.1.34": [0, 1, 2], "3.3.13": 1})
        for invalid in (["1.2.3=0,"], ["1.2.3=0,1", "1.2.3=2"], ["1.2.3=-1,1"]):
            with self.assertRaises(ValueError):
                choice_overrides(invalid)


class EquipmentEvidenceTest(unittest.TestCase):
    site = {"scenario": "R_007", "scene": 3, "section": None, "instruction": None}
    item = {"person": 0, "item": 118, "warehouseSlot": 2, "name": "英雄面具"}

    def input(self, action, **details):
        return {"kind": "input", **self.site, "data": {"action": action, **details}}

    def test_requires_the_observed_equipment_commit_before_sortie(self):
        events = [
            self.input("equipment-open"),
            self.input("equipment-equip", **self.item),
            {"kind": "equipment-result", **self.site, "data": self.item},
            self.input("equipment-close"),
            self.input("sortie-open"),
        ]
        self.assertEqual(verified_equipment(events, 118), {**events[2], "eventOrdinal": 2})
        with self.assertRaisesRegex(ValueError, "Unexpected native equipment"):
            verified_equipment(events, None)
        with self.assertRaisesRegex(ValueError, "differs from the requested"):
            verified_equipment(events, 144)
        with self.assertRaisesRegex(ValueError, "differs from the requested"):
            verified_equipment([*events[:2], events[3], events[2], events[4]], 118)

    def test_repeatable_requests_accept_multiple_categories_and_preserve_order(self):
        requests = [equip_person(argument) for argument in ["16:118", "12:118", "12:91"]]
        mask_a = {**self.item, "person": 16, "equipmentSlot": 2}
        mask_b = {**mask_a, "person": 12, "warehouseSlot": 7}
        armour = {**mask_b, "item": 91, "warehouseSlot": 8, "equipmentSlot": 1, "name": "漆黑道服"}
        events = [
            self.input("equipment-open"),
            self.input("equipment-next", person=16),
            self.input("equipment-equip", **mask_a),
            {"kind": "equipment-result", **self.site, "data": mask_a},
            self.input("equipment-previous", person=12),
            self.input("equipment-equip", **mask_b),
            {"kind": "equipment-result", **self.site, "data": mask_b},
            self.input("equipment-equip", **armour),
            {"kind": "equipment-result", **self.site, "data": armour},
            self.input("equipment-close"),
            self.input("sortie-open"),
        ]
        self.assertEqual(verified_equipment(events, None, requests),
                         [{**events[index], "eventOrdinal": index} for index in (3, 6, 8)])
        with self.assertRaisesRegex(ValueError, "differs from the requested"):
            verified_equipment(events, None, requests[::-1])
        with self.assertRaisesRegex(ValueError, "differs from the requested"):
            verified_equipment([*events[:4], *events[5:]], None, requests)
        with self.assertRaisesRegex(ValueError, "out of order"):
            verified_equipment([*events[:3], events[-1], *events[3:-1]], None, requests)
        for argument in ("12", "-1:118", "12:255", "1024:91"):
            with self.assertRaises(ArgumentTypeError):
                equip_person(argument)

    def test_measurement_preserves_bounds_and_rejects_a_missed_click(self):
        event = {"action": "equipment-equip", "logical": [100, 125], **self.item}
        data = {"viewport": [640, 480], "equipment": {
            "action": "equipment-equip", "bounds": [80, 120, 50, 15],
            "label": self.item["name"], "enabled": True, "details": self.item,
        }}
        site = tuple(self.site.values())
        self.assertEqual(equipment_window(site, data, event)["data"]["observed"]["bounds"], [80, 120, 50, 15])
        with self.assertRaisesRegex(ValueError, "does not hit"):
            equipment_window(site, data, {**event, "logical": [130, 125]})
        with self.assertRaisesRegex(ValueError, "does not hit"):
            equipment_window(site, data, {**event, "warehouseSlot": 7})

    def test_warehouse_wheel_requires_a_measured_target_and_changed_position(self):
        item = {**self.item, "equipmentSlot": 2}
        details = {"person": 0, "direction": 1, "top": 3, "rowCount": 23, "visibleRows": 17}
        wheel = self.input("equipment-scroll", logical=[100, 125], event="wheel", **details)
        window = {"kind": "window", **self.site, "data": {"viewport": [640, 480], "equipment": {
            "action": "equipment-scroll", "bounds": [15, 94, 295, 310],
            "label": "", "enabled": True, "details": details,
        }}}
        response = {"kind": "equipment-scroll-result", **self.site, "data": {"top": 6}}
        equipped = {"kind": "equipment-result", **self.site, "data": item}
        events = [self.input("equipment-open"), window, wheel, response,
                  self.input("equipment-equip", **item), equipped,
                  self.input("equipment-close"), self.input("sortie-open")]
        self.assertEqual(verified_equipment(events, None, [(0, 118)]),
                         [{**equipped, "eventOrdinal": 5}])
        with self.assertRaisesRegex(ValueError, "did not display"):
            verified_equipment([*events[:3], {**response, "data": {"top": 3}}, *events[4:]], None, [(0, 118)])
        with self.assertRaisesRegex(ValueError, "corresponding result"):
            verified_equipment([*events[:3], *events[4:]], None, [(0, 118)])
        with self.assertRaisesRegex(ValueError, "does not hit"):
            missed = self.input("equipment-scroll", logical=[1, 125], event="wheel", **details)
            verified_equipment([*events[:2], missed, *events[3:]], None, [(0, 118)])

    def test_bottom_warehouse_alignment_preserves_the_physical_hit_test(self):
        event = {"action": "equipment-equip", "logical": [100, 391], **self.item}
        data = {"viewport": [640, 480], "equipment": {
            "action": "equipment-equip", "bounds": [15, 386, 295, 18],
            "label": self.item["name"], "enabled": True, "details": self.item,
        }, "warehouse": {"top": 6, "rowCount": 23, "visibleRows": 17,
                         "scrollTop": 104, "rowHeight": 18, "clientHeight": 310}}
        site = tuple(self.site.values())
        actual = equipment_window(site, data, event)["data"]["observed"]
        self.assertEqual(actual["bounds"], [15, 382, 295, 18])
        with self.assertRaisesRegex(ValueError, "does not hit"):
            equipment_window(site, data, {**event, "logical": [100, 384]})
        with self.assertRaisesRegex(ValueError, "Invalid warehouse row position"):
            equipment_window(site, {**data, "warehouse": {**data["warehouse"], "scrollTop": 103}}, event)


class StoryEvidenceTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.output = Path(folder.name)
        self.profile = self.output / "isolated"
        self.log = self.output / "run.log"
        self.memory_path = self.output / "memory.json"
        saved = bytearray(ITEM_BAG_ADDRESS - SAVE_RANGES[0] + ITEM_BAG_SLOTS * 3)
        bag_offset = ITEM_BAG_ADDRESS - SAVE_RANGES[0]
        saved[bag_offset:] = b"\xff" * (ITEM_BAG_SLOTS * 3)
        seed_offset = RNG_ADDRESS - SAVE_RANGES[0]
        saved[seed_offset:seed_offset + 4] = (12).to_bytes(4, "little")
        memory = {"ranges": [b64encode(saved).decode(), ""], "heap": "", "pages": {}}
        write_json(self.memory_path, memory)
        self.state = {"party": [0, 1], "scenarioIndex": 2, "gold": 15000,
                      "memoryDump": self.memory_path.name, "memoryDigest": file_hash(self.memory_path)}
        self.source_save = {"party": [0, 1], "scenario": 2, "mem": memory, "play_time": 100}
        summary = {"version": 1, "time": "test", "chapter_title": "Test", "scenario": 3}
        write_json(self.output / "autosave.info.json", summary)
        write_json(self.output / "autosave.json", {**summary, **self.source_save, "scenario": 3, "extra": {}})
        self.manifest = {
            "visit": {"file": "R_001", "index": 2},
            "entry": {**memory_state(self.state, memory), "randomSeed": 12},
            "firstWait": {"scene": 1, "section": 0, "instruction": 48,
                          "payload": {"kind": "dialogue", "speaker": 157}},
            "godot": {"save": {"autosave.json": {"sha256": "verified-body"}}},
        }

    def test_story_entry_links_the_exact_verified_trace_from_the_preceding_story(self):
        trace = self.output / "previous-trace.jsonl"
        trace.write_text("{}\n")
        capture = self.output / "capture.json"
        write_json(capture, {"playerProfileVerified": True, "trace": artifact(trace)})
        receipt = self.output / "entry.json"
        write_json(receipt, {**self.manifest, "version": 1, "route": ["R_110", "R_001"], "visitOrdinal": 1,
                             "godot": {"trace": artifact(trace), "capture": artifact(capture),
                                       "save": {name: artifact(self.output / name) for name in NATIVE_FILES}}})
        self.assertEqual(read_manifest(receipt)[0]["visit"], self.manifest["visit"])
        different = self.output / "other-trace.jsonl"
        different.write_text(trace.read_text())
        write_json(capture, {"playerProfileVerified": True, "trace": artifact(different)})
        changed = json.loads(receipt.read_text())
        changed["godot"]["capture"] = artifact(capture)
        write_json(receipt, changed)
        with self.assertRaisesRegex(ValueError, "Invalid predecessor capture"):
            read_manifest(receipt)

    def emit(self, *, first_instruction=48, advance_destination=False, loaded_digest="verified-body",
             intermediate=False, training=False, bad_training_hit=False, training_result=True, direct=None,
             sortie_choices=(1,), terminal=False, selection=None):
        log = ["@@XINGAI_DIAGNOSTIC " + json.dumps(
            {"kind": "environment", "data": {"profile": str(self.profile)}})]

        def event(kind, data, scenario=None, scene=None, section=None, instruction=None):
            if kind == "input":
                data["logical"] = [320, 240]
            log.append("@@XINGAI " + json.dumps({
                "kind": kind, "data": data, "scenario": scenario, "scene": scene,
                "section": section, "instruction": instruction,
            }))

        event("input", {"ordinal": 0, "action": "title-load"})
        event("title_selection", {"index": 1, "action": "load"})
        event("input", {"ordinal": 1, "action": "continue-autosave"})
        event("native-load", {"slot": -1, "bodySha256": loaded_digest})
        event("state", {"checkpoint": "scenario-entry", "state": self.state, "details": {"index": 2}}, "R_001")
        log.append("  [sec R_001 1.0] start")
        event("wait", {"kind": "dialogue", "payload": {"speaker": 157}}, "R_001", 1, 0, first_instruction)
        event("input", {"ordinal": 2, "action": "advance_text"}, "R_001", 1, 0, first_instruction)
        if terminal:
            for name in NATIVE_FILES:
                (self.output / name).unlink()
            site = ("R_001", 1, 0, 49)
            log.append("[R_001 1.0 #49 d1] op_6a []")
            event("state", {"checkpoint": "scenario-exit", "state": {**self.state, "gold": 20000},
                            "details": {"file": "R_001", "operation": "op_6a", "endingReached": True,
                                        "beforeStageTeardown": True, "viewport": [640, 480]}}, *site)
            (self.output / "terminal-title.png").write_bytes(
                bytes.fromhex("89504e470d0a1a0a0000000d4948445200000280000001e0"))
            log.append('@@XINGAI_DIAGNOSTIC {"kind":"frame","data":'
                       '{"label":"terminal-title","width":640,"height":480}}')
            event("terminal-title", {"menuActive": True, "menuVisible": True, "backgroundVisible": True,
                                     "stageReleased": True, "endingReached": True, "track": 18, "playing": True}, *site)
            event("capture_complete", {"destination": "R_001"}, *site)
            self.log.write_text("\n".join(log))
            return
        camp = "R_001"
        if intermediate:
            camp = "R_072"
            folder = "entries/01-R_072"
            archive = self.output / folder
            archive.mkdir(parents=True)
            summary = {"version": 1, "time": "test", "chapter_title": "Test", "scenario": 144}
            write_json(archive / "autosave.info.json", summary)
            write_json(archive / "autosave.json", {**self.source_save, **summary, "extra": {}})
            event("state", {"checkpoint": "scenario-entry", "state": {**self.state, "scenarioIndex": 144},
                            "details": {"index": 144}}, camp)
            event("intermediate-entry", {"file": camp, "index": 144, "folder": folder}, camp)
        ordinal = 3
        if training:
            event("input", {"ordinal": ordinal, "action": "story-actor", "person": 34}, camp, 2)
            log.append(f"[{camp} 2.3 #21 d1] duel_setup [33, 34, 1]")
            for command, label in (("start", "开始"), ("attack", "攻击")):
                ordinal += 1
                event("wait", {"kind": "training-command", "payload": {
                    "entry": "script", "mode": 1, "landscape": 1, "round": 1,
                    "fighters": [{"person": 33, "hp": 130, "resource": 0},
                                 {"person": 34, "hp": 110, "resource": 0}],
                    "commands": [command],
                }}, camp, 2, 3, 21)
                bounds = [400 if bad_training_hit else 300, 230, 72, 22]
                event("window", {"hit": 0, "hitTargets": [bounds], "trainingControls": [
                    {"command": command, "label": label, "enabled": True, "bounds": bounds},
                ]}, camp, 2, 3, 21)
                event("input", {"ordinal": ordinal, "action": "training-command", "command": command,
                                "label": label, "round": 1, "device": "mouse", "event": "left_click"}, camp, 2, 3, 21)
            if training_result:
                event("training-result", {"player": 33, "opponent": 34, "landscape": 1,
                                          "mode": 1, "result": 0}, camp, 2, 3, 21)
            ordinal += 1
            event("input", {"ordinal": ordinal, "action": "story-actor", "person": 157}, camp, 2)
            ordinal += 1
        if direct is not None:
            if selection is not None:
                log.append(f"[{camp} 1.0 #48 d0] battle_select_units {[selection, 0] + [65535] * 10}")
            if direct >= 0:
                log.append(f"[{camp} 1.0 #49 d1] goto_scenario [{direct}.0]")
            event("state", {"checkpoint": "scenario-exit", "state": self.state}, camp)
        else:
            event("input", {"ordinal": ordinal, "action": "sortie-open"}, camp, 2)
            for index, person in enumerate(sortie_choices, 1):
                event("input", {"ordinal": ordinal + index, "action": "sortie-select", "person": person,
                                "candidate": person}, camp, 2)
            event("input", {"ordinal": ordinal + len(sortie_choices) + 1, "action": "sortie-confirm"}, camp, 2)
            event("sortie-result", {"selected": [0, *sortie_choices], "forced": [0], "maximum": 1 + len(sortie_choices),
                                    "parameter": 1, "showedDialog": True}, camp, 2)
        event("state", {"checkpoint": "scenario-entry", "state": {**self.state, "scenarioIndex": 3},
                        "details": {"index": 3}}, "S_001")
        event("destination-entry", {"file": "S_001", "index": 3, "beforeStageStart": True}, "S_001")
        if advance_destination:
            log.append("[S_001 0.0 #0 d1] comment []")
        event("capture_complete", {}, "S_001")
        self.log.write_text("\n".join(log))

    def verify(self, **options):
        return verify_run(self.manifest, self.source_save, self.output, self.profile, **options)

    def test_direct_battle_requires_native_jump(self):
        self.emit(direct=2)
        self.verify()
        self.assertIsNone(json.loads((self.output / "tape.json").read_text())["sortie"])
        for target in (-1, 4):
            self.emit(direct=target)
            with self.assertRaisesRegex(ValueError, "matching native scenario jump"):
                self.verify()

    def test_natural_battle_entry_requires_script_disabled_sortie(self):
        self.emit(direct=-1, selection=0)
        self.verify()
        for direct, selection in [(-1, 1), (19, 0)]:
            self.emit(direct=direct, selection=selection)
            with self.assertRaisesRegex(ValueError, "disabled sortie"):
                self.verify()

    def test_custom_sortie_must_match_committed_clicks_in_order(self):
        self.emit(sortie_choices=(22, 1))
        self.verify(sortie_roster=(0, 22, 1))
        tape = json.loads((self.output / "tape.json").read_text())
        self.assertEqual(tape["sortie"]["selected"], [0, 22, 1])
        with self.assertRaisesRegex(ValueError, "requested roster"):
            self.verify(sortie_roster=(0, 1, 22))
        self.emit(direct=2)
        with self.assertRaisesRegex(ValueError, "requested roster"):
            self.verify(sortie_roster=(0, 22, 1))

    def test_records_ordered_inputs_and_sections(self):
        self.emit()
        summary = self.verify()
        self.assertEqual(summary["destination"], {"file": "S_001", "index": 3, "beforeStageStart": True})
        self.assertEqual((summary["inputs"], summary["decisions"], summary["sections"]), (6, 3, 1))
        tape = json.loads((self.output / "tape.json").read_text())
        events = [json.loads(line) for line in (self.output / "trace.jsonl").read_text().splitlines()]
        self.assertEqual([events[index]["scenario"] for index in tape["visitStarts"]], ["R_001", "S_001"])
        self.assertLess(tape["visitStarts"][0], tape["waits"][0]["eventOrdinal"])
        self.assertLess(tape["waits"][0]["eventOrdinal"], tape["visitStarts"][1])

    def test_records_training_actions_result_and_ordered_camp_actors(self):
        self.emit(training=True)
        self.verify(camp_actors=[34, 157])
        tape = json.loads((self.output / "tape.json").read_text())
        start, attack = [row for row in tape["decisions"] if row["action"] == "training-command"]
        result, = tape["trainingResults"]
        self.assertEqual([start["command"], attack["command"]], ["start", "attack"])
        self.assertEqual([start["round"], attack["round"]], [1, 1])
        self.assertEqual([start["label"], attack["label"]], ["开始", "攻击"])
        self.assertLess(attack["eventOrdinal"], result["eventOrdinal"])
        self.assertEqual(result["data"], {"player": 33, "opponent": 34, "landscape": 1, "mode": 1, "result": 0})
        with self.assertRaisesRegex(ValueError, "actor clicks differ"):
            self.verify(camp_actors=[157, 34])

    def test_rejects_unmeasured_training_click_and_missing_result(self):
        self.emit(training=True, bad_training_hit=True)
        with self.assertRaisesRegex(ValueError, "did not hit"):
            self.verify()
        self.emit(training=True, training_result=False)
        with self.assertRaisesRegex(ValueError, "did not reach"):
            self.verify()

    def test_verifies_intermediate_native_save_before_continuing(self):
        self.emit(intermediate=True)
        receipt, = self.verify()["intermediate"]
        self.assertEqual((receipt["file"], receipt["index"]), ("R_072", 144))
        body = Path(receipt["nativeSave"]["autosave.json"]["path"])
        changed = json.loads(body.read_text())
        write_json(body, {**changed, "party": [1]})
        with self.assertRaisesRegex(ValueError, "autosave and observed entry state differ"):
            self.verify()

    def test_entry_only_predecessor_records_first_native_wait_for_chrome(self):
        self.manifest["firstWait"] = None
        self.emit(first_instruction=52)
        self.verify()
        tape = json.loads((self.output / "tape.json").read_text())
        self.assertEqual(tape["firstWait"], {"scene": 1, "section": 0, "instruction": 52,
                                            "payload": {"kind": "dialogue", "speaker": 157}})

    def test_rejects_changed_first_dialogue_location(self):
        self.emit(first_instruction=49)
        with self.assertRaisesRegex(ValueError, "First story dialogue"):
            self.verify()

    def test_rejects_a_different_native_load(self):
        self.emit(loaded_digest="wrong-body")
        with self.assertRaisesRegex(ValueError, "verified autosave"):
            self.verify()

    def test_rejects_advancement_past_the_destination_entry(self):
        self.emit(advance_destination=True)
        with self.assertRaisesRegex(ValueError, "advanced past"):
            self.verify()

    def test_records_final_state_and_visible_title_without_a_successor(self):
        self.emit(terminal=True)
        summary = self.verify()
        tape = json.loads((self.output / "tape.json").read_text())
        self.assertEqual(summary["destination"],
                         {"kind": "terminal-title", "file": "R_001", "index": 2, "operation": "op_6a"})
        self.assertEqual(tape["route"], [self.manifest["visit"]])
        self.assertEqual(tape["destinationState"]["gold"], 20000)
        self.assertLess(tape["terminal"]["exit"]["eventOrdinal"], tape["terminal"]["title"]["eventOrdinal"])
        self.assertEqual(summary["terminal"], tape["terminal"])
        self.assertNotIn("nativeSave", summary)

    def test_rejects_terminal_title_with_wrong_opcode_hidden_menu_or_successor_save(self):
        self.emit(terminal=True)
        good_log = self.log.read_text()
        for bad_log, message in (
                (good_log.replace("op_6a []", "next_scene []"), "final scripted exit"),
                (good_log.replace('"menuVisible": true', '"menuVisible": false'), "not visible and active")):
            self.log.write_text(bad_log)
            with self.assertRaisesRegex(ValueError, message):
                self.verify()
        self.log.write_text(good_log)
        (self.output / NATIVE_FILES[0]).touch()
        with self.assertRaisesRegex(ValueError, "cannot contain a successor autosave"):
            self.verify()
