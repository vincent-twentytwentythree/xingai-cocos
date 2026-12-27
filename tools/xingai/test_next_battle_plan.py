"""Proposed moves never supply the observed outcome or battle state."""
from base64 import b64encode
from copy import deepcopy
import unittest

from tools.xingai.reference_next_battle import battle_entry_state, proposed_inputs, verify_ability_actions


class NativePlanTests(unittest.TestCase):
    def test_battle_successor_uses_saved_fields_in_the_same_format_as_a_story(self):
        game, variables = bytearray(0x30000), bytearray(0x6000)
        game[0x4b0770-0x48b000:0x4b0774-0x48b000] = bytes([9, 2, 0, 1])
        game[0x492fc8-0x48b000 + 1709//8] = 128 >> (1709 % 8)
        game[0x493af0-0x48b000 + 1] = 7
        offset = 0x1000 + 4051*4
        variables[offset:offset+4] = (302).to_bytes(4, "little")
        memory = {"ranges": [b64encode(data).decode() for data in (game, variables)]}
        state = battle_entry_state({"scenarioIndex": 125}, memory)
        self.assertEqual(state["settings"], [9, 2, 0, 1])
        self.assertEqual(state["flags"], {"1709": True, "1710": False, "1749": False})
        self.assertEqual(state["eventVariables"]["4051"], 302)
        self.assertEqual(state["consumables"], {"161": 7})
        with self.assertRaisesRegex(ValueError, "Incomplete saved battle"):
            battle_entry_state({}, {"ranges": ["", ""]})

    entry = {"beforeStageStart": True, "file": "S_002", "index": 5}

    def plan(self):
        return {
            "entry": self.entry, "seed": 2, "decisions": [{"site": "0.0.315", "row": 0}],
            "nativeCommands": [
                {"round": 1, "command": {"kind": "select", "slot": 29}},
                {"round": 1, "command": {"kind": "move", "cell": [15, 14]}},
                {"round": 1, "command": {"kind": "wait"}},
                {"round": 1, "command": {"kind": "end-phase"}},
            ],
        }

    def test_uses_controls_only(self):
        proposal = {**self.plan(), "result": 2, "successor": {"file": "R_003"}, "round": 9}
        self.assertEqual(proposed_inputs(proposal, self.entry), {
            "seed": 2, "choiceRows": {"0.0.315": 0}, "playRounds": 1, "holdSlots": []})

    def test_rejects_other_entries_and_conflicting_choices(self):
        plan = self.plan()
        with self.assertRaisesRegex(ValueError, "entry"):
            proposed_inputs(plan, {**self.entry, "file": "S_067"})
        plan["decisions"].append({"site": "0.0.315", "row": 1})
        with self.assertRaisesRegex(ValueError, "choice"):
            proposed_inputs(plan, self.entry)

    def test_rejects_invalid_moves_and_state_overrides(self):
        for invalid in ({"kind": "move", "cell": [0, -1]}, {"kind": "target", "slot": 250},
                        {"kind": "wait", "hp": 99}, {"kind": "skip"}, {"kind": "move", "cell": [True, 1]}):
            plan = self.plan()
            plan["nativeCommands"][1]["command"] = invalid
            with self.subTest(command=invalid), self.assertRaises(ValueError):
                proposed_inputs(plan, self.entry)

    def test_accepts_targeted_ability_commands(self):
        plan = self.plan()
        for kind, ident in (("strategy", 30), ("item", 201), ("item", 255), ("skill", 0)):
            plan["nativeCommands"][2]["command"] = {"kind": kind, "id": ident, "cell": [9, 15]}
            with self.subTest(kind=kind):
                self.assertEqual(proposed_inputs(plan, self.entry)["playRounds"], 1)

    def test_accepts_an_extra_move_after_wait_including_staying_on_the_cell(self):
        for extra_cell in ([15, 14], [16, 14]):
            plan = self.plan()
            plan["nativeCommands"].insert(3, {"round": 1, "command": {"kind": "move", "cell": extra_cell}})
            with self.subTest(cell=extra_cell):
                self.assertEqual(proposed_inputs(plan, self.entry)["playRounds"], 1)

    def test_extended_slot_selection_enables_the_manual_player_roster(self):
        plan = self.plan()
        plan["nativeCommands"][0]["command"]["slot"] = 75
        self.assertTrue(proposed_inputs(plan, self.entry)["allPlayerSlots"])
        plan["nativeCommands"][0]["command"]["kind"] = "target"
        self.assertNotIn("allPlayerSlots", proposed_inputs(plan, self.entry))

    def test_rejects_out_of_range_or_unobserved_ability_parameters(self):
        plan = self.plan()
        for invalid in (
            {"kind": "strategy", "id": 144, "cell": [9, 15]},
            {"kind": "strategy", "id": True, "cell": [9, 15]},
            {"kind": "item", "id": 256, "cell": [9, 15]},
            {"kind": "item", "id": 201},
            {"kind": "item", "id": 201, "cell": [256, 15]},
            {"kind": "item", "id": 201, "cell": [9, 15], "damage": 99},
        ):
            plan["nativeCommands"][2]["command"] = invalid
            with self.subTest(command=invalid), self.assertRaisesRegex(ValueError, "ability"):
                proposed_inputs(plan, self.entry)

    def observed_ability(self, kind="strategy", ident=30, target=60):
        command = {"kind": kind, "id": ident, "cell": [9, 15]}
        step = {"round": 1, "command": command}
        label = {"strategy": "策略", "item": "道具", "skill": "必杀"}[kind]
        mode, item_mode = {"strategy": (2, 0), "skill": (1, 0), "item": (4, 2) if target == 254 else (2, 1)}[kind]

        def event(kind, **data):
            return {"kind": kind, "data": data}

        def wait(phase, **payload):
            return {"kind": "wait", "data": {"kind": phase, "payload": {"slot": 29, **payload}}}

        def click(action, **details):
            return event("input", action=action, details={"slot": 29, "round": 1, "event": "left_click", **details})

        return [
            click("battle-command", label=label),
            wait(kind + "-select", title=label, controls=[
                {"id": ident, "row": 3, "label": "Example", "enabled": True, "box": [10, 20, 80, 24]},
            ]),
            click(kind + "-select", id=ident, row=3, label="Example", title=label, logical=[50, 32]),
            wait(kind + "-target", id=ident, mode=mode, itemMode=item_mode, legalCells=[[9, 15]],
                 targets=[] if target == 254 else [{"slot": target, "cell": [9, 15], "hp": 70}]),
            click(kind + "-target", id=ident, cell=[9, 15], target=target),
            event("ability-result", slot=29, **step),
            event("player-command", **step),
        ]

    def test_skill_zero_requires_a_unit_and_single_target_mode(self):
        events = self.observed_ability("skill", 0)
        verify_ability_actions(events)
        events[3]["data"]["payload"]["mode"] = 2
        with self.assertRaisesRegex(ValueError, "unexpected target picker"):
            verify_ability_actions(events)
        with self.assertRaisesRegex(ValueError, "requires a unit"):
            verify_ability_actions(self.observed_ability("skill", 0, 254))

    def test_pairs_observed_strategy_and_ground_item_with_committed_commands(self):
        verify_ability_actions(self.observed_ability() + self.observed_ability("item", 206, 254))

    def test_rejects_missing_result_wrong_target_and_invalid_menu_click(self):
        good = self.observed_ability()
        with self.assertRaisesRegex(ValueError, "Missing"):
            verify_ability_actions(good[:5] + good[6:])
        for index, key, value, reason in (
            (2, "logical", [100, 32], "missed"),
            (4, "target", 254, "measured targets"),
            (4, "event", "move", "measured inputs"),
        ):
            events = deepcopy(good)
            events[index]["data"]["details"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, reason):
                verify_ability_actions(events)
