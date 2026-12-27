"""Cold-load a verified native Godot story entry and capture a stage entry or scripted ending."""

import argparse
from base64 import b64decode
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4

from .build_identity import file_hash
from .compare.traces import normalize_godot
from .connected_evidence import NATIVE_FILES, artifact, random_seed, source
from .opening_evidence import equipment_details, equipment_scroll_result, equipment_window, memory_state
from .reference_player import (
    PATCHES, PROBE, REPLAY_PATCHES, TRACE_OPTIONS, checksum_tree, git_state, patch, write_json,
)
from .report import ROOT, document, require

STORY_PROBE = Path(__file__).with_suffix(".gd")
NATIVE_SLOT = -1
PERSON_SIZE = 0x48  # The person table starts at the saved heap's first byte.
PERSON_EQUIPMENT = 0x2E
STORY_HOOKS = {
    "main.gd": [
        ("\t\t\t1:\n\t\t\t\t# 烽煙再起:", "\t\t\t1:\n\t\t\t\tXingaiCapture.record(\"title_selection\", "
         "{\"index\": i, \"action\": \"load\"})\n\t\t\t\t# 烽煙再起:"),
        ("\tvar extra: Variant = Game.load_game(i)\n", "\tvar extra: Variant = Game.load_game(i)\n"
         "\tXingaiCapture.native_load(i, Game.save_path(i))\n"),
        ("\t\tXingaiCapture.begin_scenario(file, n)", "\t\tXingaiCapture.begin_scenario(file, n)\n"
         "\t\tif XingaiCapture.stage_checkpoint(file, n, _pending_load):\n\t\t\treturn"),
    ],
    "ui/choice_menu.gd": [
        ("\tvar r: int = await chosen", "\tXingaiCapture.menu_wait.call_deferred(self)\n\tvar r: int = await chosen"),
    ],
    "ui/sortie66.gd": [
        ("\tvar res: Variant = await Dlg66.run_dialog(ui, d)",
         "\tXingaiCapture.select_roster.call_deferred(d)\n\tvar res: Variant = await Dlg66.run_dialog(ui, d)"),
    ],
    "ui/equip_dlg66.gd": [
        ("\td.build()\n\tawait Dlg66.run_dialog(ui, d)",
         "\td.build()\n\tXingaiCapture.equip_accessory.call_deferred(d)\n\tawait Dlg66.run_dialog(ui, d)"),
    ],
    "battle/training.gd": [
        ("\tawait t._run()\n\tt.queue_free()", "\tawait t._run()\n"
         "\tif t.scripted != 0:\n"
         "\t\tXingaiCapture.training_result(a, b, arg & 0xff, t.mode, Mem.ev(4084))\n\tt.queue_free()"),
        ("func _wait_command() -> void:\n\t_pressed = -1\n\tqueue_redraw()",
         "func _wait_command() -> void:\n\t_pressed = -1\n\tqueue_redraw()\n"
         "\tif scripted != 0:\n"
         "\t\tXingaiCapture.training_command.call_deferred(self, Mem.r8(DC + 0xa), Mem.r8(DC + 8),\n"
         "\t\t\tMem.r8(DC + 0xb) != 0, [\n"
         "\t\t\t\t{\"person\": Mem.r16(U0) & 0xfff, \"hp\": _uhp(U0), \"resource\": _usp(U0)},\n"
         "\t\t\t\t{\"person\": Mem.r16(U60) & 0xfff, \"hp\": _uhp(U60), \"resource\": _usp(U60)},\n"
         "\t\t\t])"),
    ],
    **{key: REPLAY_PATCHES[key] for key in (
        "core/ext_command.gd", "story/story_stage.gd", "ui/sys_dialog66.gd",
    )},
    "core/script_host.gd": [
        *REPLAY_PATCHES["core/script_host.gd"],
        ("\n\tGame.main.to_title()\n",
         "\n\tXingaiCapture.before_scripted_exit(Game.main)\n\tGame.main.to_title()\n"),
    ],
    "ui/game_ui.gd": [
        *REPLAY_PATCHES["ui/game_ui.gd"],
        ("\tawait Windows66.dialog3(self, persons, lit_mask, text)",
         "\tXingaiCapture.wait_request(\"dialogue-three\", {\"persons\": persons, \"mask\": lit_mask, \"text\": text})\n"
         "\tawait Windows66.dialog3(self, persons, lit_mask, text)"),
    ],
}
DECISIONS = {
    "choice": ("row",), "setup-option": ("row",), "confirm_dialog": ("row", "button"),
    "story-actor": ("person",), "sortie-open": (), "sortie-select": ("person", "candidate"), "sortie-confirm": (),
    "training-command": ("command", "label", "round"),
    "equipment-open": (), "equipment-next": ("person",), "equipment-previous": ("person",),
    "equipment-scroll": (), "equipment-equip": (), "equipment-close": (),
}


def verified_equipment(events, accessory, equip_people=()):
    inputs = [(index, row) for index, row in enumerate(events) if row["kind"] == "input"
              and row["data"]["action"].startswith("equipment-")]
    results = [(index, row) for index, row in enumerate(events) if row["kind"] == "equipment-result"]
    scroll_results = [index for index, row in enumerate(events) if row["kind"] == "equipment-scroll-result"]
    requests = [(0, accessory)] if accessory is not None else list(map(tuple, equip_people))
    if not requests:
        require(not inputs and not results and not scroll_results, "Unexpected native equipment interaction")
        return None
    actions = [row["data"]["action"] for _, row in inputs]
    equips = [position for position, action in enumerate(actions) if action == "equipment-equip"]
    traversing = ("equipment-next", "equipment-previous", "equipment-scroll") if accessory is None else ()
    require(actions[:1] == ["equipment-open"] and actions[-1:] == ["equipment-close"]
            and len(equips) == len(results) == len(requests) and equips[-1] == len(actions) - 2
            and all(action in (*traversing, "equipment-equip") for action in actions[1:-1]),
            "Native equipment did not complete the physical open, equip and close sequence")
    require(scroll_results == [index + 1 for index, row in inputs if row["data"]["action"] == "equipment-scroll"],
            "Native warehouse wheel did not have a corresponding result")
    camp = inputs[0][1]
    require(all((row["scenario"], row["scene"]) == (camp["scenario"], camp["scene"])
                for _, row in inputs + results)
            and next((index for index, row in enumerate(events)
                      if row["kind"] == "input" and row["data"]["action"] == "sortie-open"), -1) > inputs[-1][0],
            "Native equipment and sortie are out of order")
    committed = []
    selected = 0
    previous = 0
    for position, (event_index, result), (person, item) in zip(equips, results, requests, strict=True):
        for index, move in inputs[previous + 1:position]:
            person_after = move["data"]["person"]
            if move["data"]["action"] == "equipment-scroll":
                site = tuple(move[key] for key in ("scenario", "scene", "section", "instruction"))
                window, observed = events[index - 1], events[index + 1]
                require(person_after == selected and window["kind"] == "window"
                        and all(tuple(row[key] for key in ("scenario", "scene", "section", "instruction")) == site
                                for row in (window, observed)),
                        "Native warehouse wheel did not occur in the selected equipment dialog")
                equipment_window(site, window["data"], move["data"])
                equipment_scroll_result(site, move["data"], observed["data"])
                continue
            forward = move["data"]["action"] == "equipment-next"
            expected_order = person_after > selected if forward else person_after < selected
            require(expected_order, "Native equipment person selection did not match its direction")
            selected = person_after
        click_index, click = inputs[position]
        data = result["data"]
        require(click_index < event_index < inputs[position + 1][0]
                and data == equipment_details(click["data"])
                and data["person"] == person == selected and data["item"] == item
                and (accessory is not None or data.get("equipmentSlot") in (0, 1, 2)),
                "Native accessory equip differs from the requested camp preparation"
                if accessory is not None else "Native equipment differs from the requested camp preparation")
        committed.append({**result, "eventOrdinal": event_index})
        previous = position
    return committed[0] if accessory is not None else committed


def equipment_results(tape):
    legacy = tape.get("equipment")
    return [legacy] if legacy is not None else tape.get("equipmentResults", [])


def native_save(folder):
    body, summary = (document(folder / name) for name in NATIVE_FILES)
    require(body["version"] == 1 and body["extra"] == {}
            and isinstance(body["party"], list) and isinstance(body["mem"], dict)
            and type(body["play_time"]) in (int, float) and body["play_time"] >= 0
            and summary == {key: body[key] for key in ("version", "time", "scenario", "chapter_title")},
            "Invalid native stage-entry autosave")
    return body


def read_manifest(path):
    manifest = document(path)
    require(manifest["version"] == 1 and re.fullmatch(r"R_\d{3}", manifest["visit"]["file"])
            and manifest["route"][manifest["visitOrdinal"]] == manifest["visit"]["file"],
            "Expected a verified connected story entry")
    if manifest["firstWait"] is None:
        require(manifest["outcome"] == {"reason": "destination-entry", "beforeStageStart": True,
                                       **manifest["visit"]}, "Expected a probe stopped at the entry boundary")
    else:
        require(manifest["firstWait"]["payload"]["kind"] == "dialogue", "Expected a verified first dialogue")
    evidence = manifest["godot"]
    capture = document(source(evidence, "capture"))
    trace_file = source(evidence, "trace")
    trace_verified = (evidence["trace"]["sha256"] == capture["traceSha256"] if "traceSha256" in capture
                      else source(capture, "trace").resolve() == trace_file.resolve())
    require(capture["playerProfileVerified"] and trace_verified,
            "Invalid predecessor capture")
    return manifest, capture, {name: source(evidence["save"], name) for name in NATIVE_FILES}


def automatic_destinations(manifest):
    destinations = []
    previous = manifest["visit"]
    for hop in manifest.get("chrome", {}).get("automaticStoryTransitions", []):
        target = hop["to"]
        require(manifest["firstWait"] is None and hop["from"] == previous
                and re.fullmatch(r"R_\d{3}", target["file"]) and type(target["index"]) is int
                and target["index"] == 2 * int(target["file"][2:]),
                "Invalid verified automatic story chain")
        destinations.append(target)
        previous = target
    return destinations


def check_automatic_native_exit(events, origin, target):
    exits = [row for row in events if row["kind"] == "state"
             and row["data"]["checkpoint"] == "scenario-exit"]
    require(not any(row["kind"] in ("wait", "input", "window", "sortie-result") for row in events)
            and len(exits) == 1
            and exits[0]["data"]["state"]["scenarioIndex"] == target["index"] - 1,
            f"Automatic story before {target['file']} did not record a no-input exit")
    jumps = [row["data"]["arguments"][0] for row in events if row["kind"] == "instruction"
             and row["data"]["operation"] == "goto_scenario"]
    require((not jumps and origin["index"] == target["index"] - 1) or
            jumps == [target["index"] - 1],
            f"Automatic story before {target['file']} did not execute the verified scenario jump")


def observed_training(events):
    def site(row):
        return tuple(row[field] for field in ("scenario", "scene", "section", "instruction"))

    last_instruction = None
    pending = None
    active = None
    commands = []
    results = []
    for index, row in enumerate(events):
        kind, data = row["kind"], row["data"]
        if kind == "instruction":
            require(active is None, "Training fight continued to another opcode before its result")
            last_instruction = row
        elif kind == "wait" and data["kind"] == "training-command":
            expected = "attack" if commands else "start"
            payload = data["payload"]
            require(pending is None and last_instruction is not None
                    and last_instruction["data"]["operation"] == "duel_setup"
                    and site(last_instruction) == site(row)
                    and payload["entry"] == "script" and payload["mode"] == 1
                    and payload["commands"] == [expected] and payload["round"] == max(1, len(commands))
                    and len(payload["fighters"]) == 2,
                    "Training wait does not match the active training instruction or round")
            player, opponent = (fighter["person"] for fighter in payload["fighters"])
            require(last_instruction["data"]["arguments"] == [player, opponent, payload["landscape"]],
                    "Training fighters or landscape differ from duel_setup")
            active = {"player": player, "opponent": opponent, "landscape": payload["landscape"], "mode": 1}
            pending = (index, expected, payload["round"])
        elif kind == "input" and data["action"] == "training-command":
            require(pending is not None and index == pending[0] + 2
                    and site(row) == site(events[pending[0]])
                    and data["command"] == pending[1] and data["round"] == pending[2],
                    "Training click does not correspond to its recorded wait")
            observed = events[index - 1]
            window = observed["data"]
            require(observed["kind"] == "window" and site(observed) == site(row)
                    and type(window["hit"]) is int and 0 <= window["hit"] < len(window["trainingControls"]),
                    "Training click has no measured control")
            control = window["trainingControls"][window["hit"]]
            x, y, width, height = control["bounds"]
            px, py = data["logical"]
            require(data["device"] == "mouse" and data["event"] == "left_click"
                    and control["command"] == data["command"] and control["label"] == data["label"]
                    and control["enabled"] is True and window["hitTargets"][window["hit"]] == control["bounds"]
                    and x <= px < x + width and y <= py < y + height,
                    "Training click did not hit the selected enabled control")
            commands.append(data["command"])
            pending = None
        elif kind == "training-result":
            require(pending is None and active is not None and len(commands) >= 2
                    and site(row) == site(last_instruction)
                    and type(data["result"]) is int and data["result"] in (0, 1, 2)
                    and data == {**active, "result": data["result"]},
                    "Training result does not match its completed fight")
            results.append(row)
            active = None
            commands = []
    require(active is None, "Native training fight did not reach its result")
    return results


def scripted_exit(events, entry, title, diagnostics, output):
    stage = events[events.index(entry) + 1:]
    operations = [row for row in stage if row["kind"] == "instruction"
                  and row["data"]["operation"] == "op_6a"]
    file = entry["scenario"]
    index = entry["data"]["details"]["index"]
    require(len(stage) >= 4 and len(operations) == 1 and stage[-4] == operations[0]
            and stage[-2] == title and stage[-1]["kind"] == "capture_complete",
            "Terminal title must follow the final scripted exit")
    operation, exit_state, _, completion = stage[-4:]
    require(operation["data"]["arguments"] == [] and operation["scenario"] == file
            and all(all(row[key] == operation[key] for key in ("scenario", "scene", "section", "instruction"))
                    for row in (exit_state, title, completion)),
            "Terminal evidence does not match the scripted exit site")
    require(exit_state["kind"] == "state" and exit_state["data"]["checkpoint"] == "scenario-exit"
            and exit_state["data"]["details"] == {"file": file, "operation": "op_6a",
                    "endingReached": True, "beforeStageTeardown": True, "viewport": [640, 480]}
            and exit_state["data"]["state"]["scenarioIndex"] == index,
            "Native scripted exit did not record live final state")
    require(title["data"] == {"menuVisible": True, "menuActive": True, "backgroundVisible": True,
                              "stageReleased": True, "endingReached": True, "track": 18, "playing": True},
            "Native return to the title was not visible and active")
    require(not any((output / name).exists() for name in NATIVE_FILES),
            "A terminal capture cannot contain a successor autosave")
    image = output / "terminal-title.png"
    frames = [row["data"] for row in diagnostics if row["kind"] == "frame"
              and row["data"]["label"] == "terminal-title"]
    require(len(frames) == 1 and image.is_file(), "Native terminal title frame is missing")
    header = image.read_bytes()[:24]
    require(header[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"
            and [int.from_bytes(header[offset:offset + 4], "big") for offset in (16, 20)]
            == [frames[0]["width"], frames[0]["height"]],
            "Native terminal title frame is invalid")
    return {"kind": "terminal-title", "file": file, "index": index, "operation": "op_6a"}, exit_state


def verify_run(manifest, source_save, output, profile, stop_at_entry=False, camp_actors=(), sortie_roster=(),
               accessory=None, equip_people=()):
    raw = (output / "run.log").read_text()
    faults = [line for line in raw.splitlines() if re.search(
        r"SCRIPT ERROR|^ERROR:|^@@XINGAI_DIAGNOSTIC .*failure", line)]
    require(not faults, f"Godot replay at {output}: " + "\n".join(faults[:6]))
    events = normalize_godot([line for line in raw.splitlines() if line.lstrip().startswith(
        ("@@XINGAI ", "== ", "[sec ", "[R_", "[S_"))])
    diagnostics = [json.loads(line.removeprefix("@@XINGAI_DIAGNOSTIC ")) for line in raw.splitlines()
                   if line.startswith("@@XINGAI_DIAGNOSTIC ")]
    require([Path(row["data"]["profile"]).resolve() for row in diagnostics
             if row["kind"] == "environment"] == [profile.resolve()], "Wrong live Godot profile")

    def rows(kind):
        return [row for row in events if row["kind"] == kind]

    entries = [row for row in rows("state") if row["data"]["checkpoint"] == "scenario-entry"]
    intermediate = rows("intermediate-entry")
    titles = rows("terminal-title")
    destinations = rows("destination-entry")
    ending = bool(titles)
    require(len(titles) + len(destinations) == 1
            and len(entries) == len(intermediate) + (1 if ending else 2)
            and (not stop_at_entry or not (intermediate or ending)), "Expected one natural destination")
    if ending:
        destination, destination_row = scripted_exit(events, entries[-1], titles[0], diagnostics, output)
        intermediate_entries = entries[1:]
    else:
        destination = destinations[0]["data"]
        destination_row = entries[-1]
        intermediate_entries = entries[1:-1]
        require(destination == {"file": destination_row["scenario"],
                                "index": destination_row["data"]["details"]["index"], "beforeStageStart": True}
                and not any(event["kind"] in ("instruction", "input", "section")
                            for event in events[events.index(destination_row) + 1:])
                and events[-1]["kind"] == "capture_complete"
                and events[-1]["scenario"] == destination["file"], "Replay advanced past the successor checkpoint")
    require({"file": entries[0]["scenario"], "index": entries[0]["data"]["details"]["index"]} == manifest["visit"],
            "Loaded the wrong story entry")

    def state(row, save=None):
        observed = row["data"]["state"]
        dump = output / observed["memoryDump"]
        memory = document(dump)
        require(file_hash(dump) == observed["memoryDigest"], "Native state dump digest differs from the trace")
        if save is not None:
            require(memory == save["mem"] and observed["party"] == save["party"]
                    and observed["scenarioIndex"] == save["scenario"],
                    "Native autosave and observed entry state differ")
        return {**memory_state(observed, memory), "randomSeed": random_seed(memory)}

    initial = state(entries[0], source_save)
    require(initial == manifest["entry"], "Cold-loaded state differs from the verified entry")
    intermediate_saves = []
    for ordinal, (event, entry) in enumerate(zip(intermediate, intermediate_entries, strict=True), 1):
        folder = Path("entries") / f"{ordinal:02d}-{entry['scenario']}"
        require(event["data"] == {"file": entry["scenario"], "index": entry["data"]["details"]["index"],
                                  "folder": folder.as_posix()}, "Intermediate save has the wrong visit")
        intermediate_saves.append({**event["data"], "state": state(entry, native_save(output / folder)),
                                   "nativeSave": {name: artifact(output / folder / name) for name in NATIVE_FILES}})
    destination_save = None if ending else native_save(output)
    destination_state = state(destination_row, destination_save)
    waits = rows("wait")
    route = [{"file": row["scenario"], "index": row["data"]["details"]["index"]} for row in entries]
    automatic = automatic_destinations(manifest)
    traversed = automatic[:1] if stop_at_entry else automatic
    require(route[1:len(traversed) + 1] == traversed, "Native automatic story visits differ from the verified route")
    for ordinal, target in enumerate(traversed):
        stage = events[events.index(entries[ordinal]) + 1:events.index(entries[ordinal + 1])]
        check_automatic_native_exit(stage, route[ordinal], target)
    before_destination = events[events.index(entries[0]) + 1:events.index(destination_row)]
    first = next((row for row in before_destination if row["kind"] == "wait"), None)
    first_wait = None if first is None else {
        **({"visitOrdinal": len(traversed)} if traversed else {}),
        **{key: first[key] for key in ("scene", "section", "instruction")},
        "payload": {"kind": first["data"]["kind"], **first["data"]["payload"]},
    }
    automatic_only = stop_at_entry and bool(traversed)
    require((first is None and automatic_only) or
            (first is not None and first["scenario"] == route[len(traversed)]["file"]
             and events.index(first) > events.index(entries[len(traversed)])),
            "First story wait did not occur in the expected visit")
    require(manifest["firstWait"] is None or first_wait == manifest["firstWait"],
            "First story dialogue differs from the verified wait")
    native_loads = rows("native-load")
    require([row["data"] for row in native_loads] == [
        {"slot": NATIVE_SLOT, "bodySha256": manifest["godot"]["save"][NATIVE_FILES[0]]["sha256"]}],
        "Native title load did not read the verified autosave")
    require([row["data"] for row in rows("title_selection")] == [{"index": 1, "action": "load"}],
            "Title did not select the load button")
    inputs = rows("input")
    require([row["data"]["action"] for row in inputs[:2]] == ["title-load", "continue-autosave"]
            and [row["data"]["ordinal"] for row in inputs] == list(range(len(inputs))),
            "Title and story inputs are out of order")
    require(events.index(native_loads[0]) < events.index(entries[0]), "Entry did not follow the native load")
    if first is not None:
        require(any(row["kind"] == "section" and all(row[key] == first[key]
                    for key in ("scenario", "scene", "section"))
                    for row in events[events.index(entries[len(traversed)]) + 1:events.index(first)]),
                "First wait did not follow the section in its verified entry")
    sorties = [row["data"] for row in rows("sortie-result")]
    commands = [row["data"]["action"] for row in inputs]
    equipment = verified_equipment(events, accessory, equip_people)
    if equipment:
        commits = [equipment] if accessory is not None else equipment
        worn = {(row["data"]["person"], row["data"].get("equipmentSlot", 2)): row["data"]["item"]
                for row in commits}
        require(destination_save is not None, "Native equipment requires a destination autosave")
        heap = b64decode(destination_save["mem"]["heap"], validate=True)
        for (person, slot), item in worn.items():
            offset = person * PERSON_SIZE + PERSON_EQUIPMENT + 3 * slot
            require(heap[offset:offset + 1] == bytes([item]),
                    f"Person {person} did not retain item {item} in destination equipment slot {slot}")
    if camp_actors:
        require([row["data"]["person"] for row in inputs if row["data"]["action"] == "story-actor"]
                == list(camp_actors), "Native camp actor clicks differ from the requested sequence")
    roster = None
    if stop_at_entry or ending:
        require(not any(command.startswith("sortie-") for command in commands) and not sorties,
                "Entry-only or terminal capture invoked the sortie")
    elif not sorties and not any(command.startswith("sortie-") for command in commands):
        # Optional battles can be entered by a scripted jump without opening camp.
        stage = events[events.index(entries[-2]) + 1:events.index(entries[-1])]
        jumps = [row for row in stage if row["kind"] == "instruction"
                 and row["data"]["operation"] == "goto_scenario"]
        exits = [row for row in stage if row["kind"] == "state"
                 and row["data"]["checkpoint"] == "scenario-exit"]
        previous = destination["index"] - 1
        origin = entries[-2]["scenario"]
        # R_071 disables the sortie dialog and advances normally to S_071.
        selections = [row for row in stage if row["kind"] == "instruction"
                      and row["data"]["operation"] == "battle_select_units"]
        jump = len(jumps) == 1 and jumps[0]["data"]["arguments"] == [previous]
        scripted = (not jumps and selections and origin == "R_" + destination["file"][2:]
                    and entries[-2]["data"]["state"]["scenarioIndex"] == previous
                    and len(selections[-1]["data"]["arguments"]) == 12
                    and selections[-1]["data"]["arguments"][0] == 0)
        trigger = jumps[0] if jump else selections[-1] if scripted else None
        require(re.fullmatch(r"S_\d{3}", destination["file"]) and trigger and len(exits) == 1
                and trigger["scenario"] == exits[0]["scenario"] == origin
                and exits[0]["data"]["state"]["scenarioIndex"] == previous
                and stage.index(trigger) < stage.index(exits[0]),
                "Battle without camp requires a matching native scenario jump or disabled sortie and exit")
    else:
        require(commands.count("sortie-open") == 1 and len(sorties) == 1 and sorties[0]["selected"]
                and sorties[0]["parameter"] == 1, "Camp sortie was not committed")
        roster = sorties[0]
        selections = [row["data"]["person"] for row in inputs if row["data"]["action"] == "sortie-select"]
        require(roster["selected"] == roster["forced"] + selections
                and commands.count("sortie-confirm") == int(roster["showedDialog"]),
                "Sortie result differs from the native clicks")
    if sortie_roster:
        require(roster is not None and roster["selected"] == list(sortie_roster),
                "Native sortie differs from the requested roster")
    require(not rows("forced_skip"), "Reference used a forced skip")
    training_results = observed_training(events)
    chosen = [row["data"]["row"] for row in inputs if row["data"]["action"] in ("choice", "setup-option")]
    choice_states = [row for row in rows("state") if row["data"]["checkpoint"] == "choice"]
    committed = [row["data"]["details"] for row in choice_states]
    require([[row] for row in chosen] == [
        item["selected"] if "selected" in item else [item["row"]] for item in committed],
        "Story choice results differ from the native clicks")
    require((automatic_only and len(inputs) == 2 or not automatic_only and len(inputs) > 2)
            and events.index(inputs[-1]) < events.index(destination_row),
            "Story waits or inputs appeared after the destination checkpoint")

    order = {id(row): index for index, row in enumerate(events)}
    decisions = []
    for row in inputs:
        data = row["data"]
        action = data["action"]
        if action not in DECISIONS:
            continue
        decision = {key: row[key] for key in ("scenario", "scene", "section", "instruction")}
        decision.update(action=action, inputOrdinal=data["ordinal"], eventOrdinal=order[id(row)],
                        logical=data["logical"])
        decision.update({field: data[field] for field in DECISIONS[action]})
        if action in ("equipment-equip", "equipment-scroll"):
            decision.update(equipment_details(data))
        if action in ("choice", "setup-option"):
            decision["label"] = data["options"][data["row"]]
        decisions.append(decision)

    def indexed(events):
        return [{**row, "eventOrdinal": order[id(row)]} for row in events]

    terminal = {}
    if ending:
        exit_event, title_event = indexed([destination_row, titles[0]])
        terminal["terminal"] = {"exit": exit_event, "title": title_event}
    write_json(output / "tape.json", {
        "version": 1, "entry": manifest["visit"], "destination": destination,
        "route": route,
        "visitStarts": [order[id(row)] for row in entries],
        **({"automaticBeforeFirstWait": len(traversed)} if traversed else {}),
        "initialState": initial, "intermediate": intermediate_saves, "destinationState": destination_state,
        **terminal,
        **({"firstWait": first_wait} if manifest["firstWait"] is None else {}),
        "inputs": indexed(inputs),
        "decisions": decisions, "waits": indexed(waits), "sections": indexed(rows("section")),
        "sortie": roster, "choiceResults": indexed(choice_states),
        **({("equipment" if accessory is not None else "equipmentResults"): equipment} if equipment else {}),
        **({"trainingResults": indexed(training_results)} if training_results else {}),
    })
    with (output / "trace.jsonl").open("w") as stream:
        for row in events:
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")
    return {"entry": manifest["visit"], "destination": destination, "inputs": len(inputs),
            "decisions": len(decisions), "waits": len(waits), "sections": len(rows("section")),
            "intermediate": intermediate_saves,
            **({**terminal, "terminalTitleFrame": artifact(output / "terminal-title.png")} if ending
               else {"nativeSave": {name: artifact(output / name) for name in NATIVE_FILES}})}


def capture_story(source_root, manifest_path, output, choices, actor, stop_at_entry, fast, camp_actors=(),
                  auto_camp=False, sortie_roster=(), accessory=None, equip_people=()):
    require(not sortie_roster or (not stop_at_entry
                                  and all(type(person) is int and person >= 0 for person in sortie_roster)
                                  and len(set(sortie_roster)) == len(sortie_roster)),
            "A requested sortie needs distinct nonnegative person IDs and a sortie capture")
    require(accessory is None or (not stop_at_entry and type(accessory) is int and 0 <= accessory < 255),
            "A requested accessory needs an item ID and a sortie capture")
    require(not equip_people or (accessory is None and not stop_at_entry and all(
        type(person) is int and 0 <= person < 1024 and type(item) is int and 0 <= item < 255
        for person, item in equip_people)), "Requested equipment needs person and item IDs and a sortie capture")
    manifest, predecessor, save_files = read_manifest(manifest_path)
    source_root = source_root.resolve(strict=True)
    output = output.resolve()
    require(not output.is_relative_to(source_root), "Capture must be outside the supplied source")
    source_state = git_state(source_root)
    source_digest = checksum_tree(source_root / "game", excluded=(".godot",))
    require(predecessor["source"] == source_state and predecessor["sourceFileDigest"] == source_digest,
            "Supplied source differs from the verified predecessor")
    config = source_root / "game/project.godot"
    project_name = re.search(r'^config/name="([^"]+)"$', config.read_text(), re.M)[1]
    isolated = f"XingaiStoryCapture-{uuid4().hex}"
    if sys.platform == "darwin":
        original_data = Path.home() / "Library/Application Support/Godot/app_userdata"
    else:
        original_data = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "godot/app_userdata"
    original_profile = original_data / project_name
    original_digest = checksum_tree(original_profile)
    env = {key: value for key, value in os.environ.items() if not key.startswith(("WG_", "XINGAI_CAPTURE_"))}
    output.mkdir(parents=True, exist_ok=False)

    with ExitStack() as stack:
        work = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="xingai-story-")))
        project = work / "game"
        shutil.copytree(source_root / "game", project, ignore=shutil.ignore_patterns(".godot", "export"))
        env["XDG_DATA_HOME"] = str(work / "data")
        profile = (original_data if sys.platform == "darwin" else work / "data/godot/app_userdata") / isolated
        profile.mkdir(parents=True, exist_ok=False)
        stack.callback(shutil.rmtree, profile)
        for name, path in save_files.items():
            shutil.copy2(path, profile / name)
        staged_save = native_save(profile)
        autoload = 'Game="*res://src/core/game.gd"'
        patch(project / "project.godot", [
            (f'config/name="{project_name}"', f'config/name="{isolated}"'),
            (autoload, autoload + f'\nXingaiCapture="*res://{STORY_PROBE.name}"'),
        ])
        for probe in (PROBE, STORY_PROBE):
            shutil.copy2(probe, project / probe.name)
        for hooks in (PATCHES, STORY_HOOKS):
            for script, replacements in hooks.items():
                patch(project / "src" / script, replacements)
        print("Importing isolated story replay in", work, flush=True)
        with (output / "import.log").open("w") as log:
            subprocess.run(["godot", "--headless", "--path", project, "--import"], env=env,
                           stdout=log, stderr=subprocess.STDOUT, timeout=180, check=True)
        import_errors = [line for line in (output / "import.log").read_text().splitlines()
                         if "ERROR:" in line]
        require(not import_errors, "Godot import errors: " + "\n".join(import_errors[:8]))
        print("Playing native title, story and camp", flush=True)
        playback = (["--fixed-fps", "60", "--max-fps", "180", "--disable-vsync"]
                    if fast else ["--max-fps", "60"])
        with (output / "run.log").open("w") as log:
            result = subprocess.run(["godot", "--path", project, *playback], env={
                **env, **TRACE_OPTIONS,
                "XINGAI_CAPTURE_OUTPUT": str(output),
                "XINGAI_CAPTURE_VISIT": json.dumps(manifest["visit"]),
                "XINGAI_CAPTURE_FIRST_WAIT": json.dumps(manifest["firstWait"] or {}),
                "XINGAI_CAPTURE_AUTOMATIC": json.dumps(automatic_destinations(manifest)),
                "XINGAI_CAPTURE_CHOICES": json.dumps(choices), "XINGAI_CAPTURE_ACTOR": str(actor),
                "XINGAI_CAPTURE_ACTORS": json.dumps(camp_actors),
                "XINGAI_CAPTURE_SORTIE_ROSTER": json.dumps(sortie_roster),
                "XINGAI_CAPTURE_ACCESSORY": str(accessory) if accessory is not None else "",
                "XINGAI_CAPTURE_EQUIP_PEOPLE": json.dumps(equip_people),
                "XINGAI_CAPTURE_AUTO_CAMP": "1" if auto_camp else "0",
                "XINGAI_CAPTURE_STOP_AT_ENTRY": "1" if stop_at_entry else "0",
            }, stdout=log, stderr=subprocess.STDOUT, timeout=600)
        summary = verify_run(manifest, staged_save, output, profile, stop_at_entry, camp_actors, sortie_roster,
                             accessory, equip_people)
        require(result.returncode == 0, f"Godot replay exited with code {result.returncode}")
        require(checksum_tree(original_profile) == original_digest and git_state(source_root) == source_state
                and checksum_tree(source_root / "game", excluded=(".godot",)) == source_digest,
                "The supplied project or original profile changed during replay")
        write_json(output / "capture.json", {
            "version": 1, "inputManifest": artifact(manifest_path), "source": source_state,
            "sourceFileDigest": source_digest, "playerProfileVerified": True, "sourceVerified": True,
            "godotArguments": playback, "requestedChoices": choices, "campActor": actor,
            **({"campActors": camp_actors} if camp_actors else {}),
            **({"requestedSortieRoster": sortie_roster} if sortie_roster else {}),
            **({"requestedAccessory": accessory} if accessory is not None else {}),
            **({"requestedEquipment": equip_people} if equip_people else {}),
            **({"autoCamp": True} if auto_camp else {}),
            "stopAtEntry": stop_at_entry,
            "tape": artifact(output / "tape.json"),
            "trace": artifact(output / "trace.jsonl"), **summary,
        })
        print(f"Captured {summary['destination']['file']} after {summary['inputs']} inputs in {output}", flush=True)


def choice_overrides(arguments):
    choices = {}
    for choice in arguments:
        match = re.fullmatch(r"((?:R_\d{3}:)?\d+\.\d+\.\d+)=(\d+(?:,\d+)*)", choice)
        if match is None or match[1] in choices:
            raise ValueError(f"Invalid or duplicate choice override: {choice}")
        rows = [int(row) for row in match[2].split(",")]
        choices[match[1]] = rows[0] if len(rows) == 1 else rows
    return choices


def equip_person(argument):
    match = re.fullmatch(r"(\d+):(\d+)", argument)
    if not match:
        raise argparse.ArgumentTypeError("Expected PERSON:ITEM with numeric IDs")
    person, item = map(int, match.groups())
    if person >= 1024 or item >= 255:
        raise argparse.ArgumentTypeError("Person ID must be below 1024 and item ID below 255")
    return person, item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot")
    parser.add_argument("--entry", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--choose", action="append", default=[], metavar="[FILE:]SCENE.SECTION.INSTRUCTION=ROW",
                        help="Zero-based row or comma-separated rows for consecutive visits to the same choice.")
    camp = parser.add_mutually_exclusive_group()
    camp.add_argument("--auto-camp", action="store_true",
                      help="Choose visible people, decline stage skips and rotate default answers on story re-entry.")
    camp.add_argument("--camp-actor", type=int, default=-1,
                      help="Person to click in camp until the sortie toolbar becomes available.")
    camp.add_argument("--camp-actors", type=int, nargs="+", default=[], metavar="PERSON",
                      help="Click the supplied people in order at successive camp waits.")
    parser.add_argument("--stop-at-entry", action="store_true",
                        help="Capture the first successor without continuing to a camp sortie.")
    parser.add_argument("--sortie-roster", type=int, nargs="+", default=[], metavar="PERSON",
                        help="Choose this ordered roster, beginning with the forced people in their original order.")
    equipment = parser.add_mutually_exclusive_group()
    equipment.add_argument("--equip-accessory", type=int, metavar="ITEM",
                        help="Equip the first visible and usable warehouse copy of this accessory on Cao Cao before sortie.")
    equipment.add_argument("--equip-person", action="append", type=equip_person, default=[], metavar="PERSON:ITEM",
                           help="Equip a usable warehouse item on a person. Repeat in camp order.")
    parser.add_argument("--fast", action="store_true", help="Use fixed simulation frames for offline replay.")
    args = parser.parse_args()
    try:
        choices = choice_overrides(args.choose)
    except ValueError as error:
        parser.error(str(error))
    capture_story(args.source, args.entry, args.output, choices, args.camp_actor, args.stop_at_entry, args.fast,
                  args.camp_actors, args.auto_camp, args.sortie_roster, args.equip_accessory, args.equip_person)


if __name__ == "__main__":
    main()
