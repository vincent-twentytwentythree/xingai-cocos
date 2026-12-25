"""Regression checks for the M0 EEX analysis."""
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from analysis import (
    BACKGROUND_INDEX, EFFECT_INDEX, MAP_INDEX, ResourceIndex, checked_json,
    instruction_sites, observations, transition,
)


def op(opcode, *args, **metadata):
    return dict(op=opcode, args=list(args), **metadata)


def section(body, conditions=None, index=0):
    return dict(index=index, conditions=conditions or [], body=body)


def script(*sections):
    return dict(file="R_000.eex", kind="story", scenes=[dict(index=0, sections=list(sections))])


def write_json(path, value):
    data = json.dumps(value, ensure_ascii=False).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return dict(bytes=len(data), sha256=sha256(data).hexdigest())


class TransitionTests(unittest.TestCase):
    def test_indirect_scenario_number_remains_a_candidate(self):
        branch = op(0x11, 99)
        site = dict(block="body", guards=[dict(instruction=2, opcode=0x13)])
        result = transition(site, branch, script(), {100: "R_050", 300: "R_150"})
        self.assertEqual(result["status"], "dynamic")
        self.assertEqual(result["runtimeInputs"], ["EV[4051]"])
        self.assertEqual(result["candidateIfEV4051IsZero"], dict(index=100, id="R_050"))
        self.assertNotIn("target", result)
        wrapped = transition(site, op(0x11, 0xffff), script(), {0: "R_000"})
        self.assertEqual(wrapped["candidateIfEV4051IsZero"], dict(index=0, id="R_000"))
        gap = transition(site, branch, script(), {})
        self.assertEqual(gap["candidateIfEV4051IsZero"], dict(index=100, outcome="missing-file ending"))

    def test_nested_if_else_and_section_conditions_keep_separate_locations(self):
        body = [
            op(1, cond=op(0x13, 1), end=6),
            op(1, cond=op(0x72, 34, "", ext=dict(sub=34, nums=[])), end=5),
            op(0x11, 99),
            op(0x0D),
            op(0),
            op(0),
            op(1, cond=op(3), end=9),
            op(0x11, 19),
            op(0),
            op(0),
        ]
        model = script(section(body, [op(2), op(5), op(0)]), section([op(0)], index=1))
        sites = dict(((at["section"], at["block"], at["instruction"], at.get("conditionOperand", False)), at)
                     for at, _ in instruction_sites(model))
        condition = sites[0, "body", 1, True]
        self.assertEqual(condition["guards"], [dict(instruction=0, opcode=0x13)])
        inner = sites[0, "body", 2, False]
        self.assertEqual([guard["opcode"] for guard in inner["guards"]], [0x13, 0x72])
        self.assertEqual(inner["sectionChecks"], [1])
        self.assertEqual(inner["sectionSelection"], "last eligible section")
        self.assertEqual(sites[0, "body", 7, False]["guards"], [dict(instruction=6, opcode=3)])
        self.assertNotIn("guards", sites[0, "body", 9, False])

    def test_goto_uses_decoded_location_even_if_nonzero_displacement(self):
        address = dict(scene=0, section=1, index=0, off=22)
        jump = op(0x76, -137, target=address)
        model = script(section([jump]), section([op(0, off=22)], index=1))
        self.assertEqual(transition(dict(block="body"), jump, model, {})["target"], address)
        with self.assertRaisesRegex(ValueError, "Invalid goto target"):
            address["index"] = 10
            transition(dict(block="body"), jump, model, {})
        self.assertEqual(transition(dict(block="body"), op(0x76, -137), model, {})["status"], "unresolved")


class ResourceTests(unittest.TestCase):
    def setUp(self):
        source = Path(self.enterContext(TemporaryDirectory()))
        data = {
            BACKGROUND_INDEX: {
                "images": [dict(entry=40, file="040.jpg")],
                "buha": {"masks": [dict(entry=0, file="buha/000.png")]},
            },
            MAP_INDEX: {"maps": [dict(id=99, image="m099.jpg")]},
            EFFECT_INDEX: {"dt": {"anims": {"03": {"images": 2}}}},
        }
        files = {key: write_json(source / key, value) for key, value in data.items()}
        files.update(dict.fromkeys([
            "gfx/screens/04.jpg", "gfx/maps/m099.jpg", "gfx/backgrounds/040.jpg",
            "gfx/backgrounds/buha/000.png", "audio/bgm/18.mp3", "audio/se/se_m_36.wav",
            "gfx/effects/dt/03/img_00.png", "gfx/effects/map_patches/002.jpg",
            "gfx/units/mov/337.png",
        ]))
        self.resources = ResourceIndex(source, files)

    def test_audio_routing_and_no_asset_on_stop(self):
        self.assertEqual(self.resources.usages(op(0x24, 16), True)[0]["key"], "audio/bgm/18.mp3")
        self.assertEqual(self.resources.usages(op(0x24, 255), True), [])
        self.assertEqual(self.resources.usages(op(0x23, 136, 1), False)[0]["key"], "audio/se/se_m_36.wav")
        self.assertEqual(self.resources.usages(op(0x23, 136, 255), False), [])
        self.assertEqual(self.resources.usages(op(0x23, 230, 0), False)[0]["requestedKey"],
                         "audio/se/se_e_30.wav")

    def test_indexed_background_grid_map_and_substitutions(self):
        _, background, grid = self.resources.usages(op(0x27, 2, 0xffff, 0xffff, 0xffff, 0xffff), True)
        self.assertEqual(background["status"], "dynamic")
        self.assertEqual(background["candidateIfEV4027IsZero"]["key"], "gfx/backgrounds/040.jpg")
        self.assertEqual(grid["candidateIfEV4027IsZero"]["key"], "gfx/backgrounds/buha/000.png")
        _, battle = self.resources.usages(op(0x27, 3, 0xffff, 0xffff, 0xffff, 0xffff), False)
        self.assertEqual(battle["status"], "dynamic")
        self.assertEqual(battle["candidateIfEV4051IsZero"]["key"], "gfx/maps/m099.jpg")
        patch = self.resources.usages(op(0x58, 5, 0, 2, 1), False)[0]
        self.assertEqual(patch["key"], "gfx/effects/map_patches/002.jpg")
        self.assertEqual(patch["requestedKey"], "gfx/effects/map_patches/002.png")

    def test_battle_sprite_and_dt_use_actual_indices(self):
        sprite = self.resources.usages(op(0x75, 1, 34), False)[0]
        self.assertEqual(sprite["key"], "gfx/units/mov/337.png")
        fallback = self.resources.usages(op(0x75, 1, 32), False)[0]
        self.assertEqual(fallback["status"], "dynamic")
        dynamic = self.resources.usages(op(0x72, ext=dict(sub=12, nums=[0] * 9 + [dict(var=2)])), False)
        self.assertEqual(dynamic[-1]["status"], "dynamic")
        _, present, missing = self.resources.usages(op(0x72, ext=dict(sub=12, nums=[0] * 9 + [4])), False)
        self.assertEqual(present["key"], "gfx/effects/dt/03/img_00.png")
        self.assertEqual(missing["requestedKey"], "gfx/effects/dt/03/img_01.png")


class EvidenceTests(unittest.TestCase):
    def test_observed_edges_only_come_from_logged_entries(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        write_json(root / "capture.json", dict(revision="ref", godot="test"))
        for route, number, target, selected in (
            ("accept", 214, "R_107", "yes"), ("decline", 220, "R_110", "2 (avoiding yes)")
        ):
            write_json(root / f"{route}.json", [
                "== scenario 0: R_000", "== scenario 2: R_001", "== scenario 300: R_150",
                "[R_150 2.0 #15 d1] if []", f'  [menu] ["yes", "no"] -> {selected}',
                "[R_150 2.0 #33 d3] goto_scenario [13.0]",
                f"== scenario {number}: {target}",
            ])
        stages = {0: "R_000", 2: "R_001", 300: "R_150", 214: "R_107", 220: "R_110"}
        evidence, edges = observations(root, stages)
        self.assertEqual([(e["source"], e["target"]) for e in edges],
                         [("R_000", "R_001"), ("R_001", "R_150"), ("R_150", "R_107"), ("R_150", "R_110")])
        self.assertEqual(len(edges[0]["observations"]), 2)
        self.assertEqual(edges[-1]["observations"][0]["lastExecutedScenarioJump"]["instruction"], 33)
        self.assertEqual(evidence["routes"]["accept"]["choices"][0]["selectedOption"], 1)
        self.assertEqual(evidence["routes"]["decline"]["choices"][0]["selectedOption"], 2)

    def test_source_changes_after_inventory_are_detected(self):
        source = Path(self.enterContext(TemporaryDirectory()))
        path = source / "scripts/R_000.json"
        files = {"scripts/R_000.json": write_json(path, {"file": "R_000.eex"})}
        self.assertEqual(checked_json(source, files, "scripts/R_000.json")["file"], "R_000.eex")
        path.write_text('{"file": "R_001.eex"}')
        with self.assertRaisesRegex(ValueError, "Source no longer matches inventory"):
            checked_json(source, files, "scripts/R_000.json")


if __name__ == "__main__":
    unittest.main()
