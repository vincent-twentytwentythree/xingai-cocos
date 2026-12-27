"""Play an original Godot battle from a verified native stage-entry autosave.

By default, record the first player turn and stop before issuing any commands.
Use --play-rounds to pilot the battle, or --replay to reproduce a captured tape.
Adding --continue-rounds replays the recorded prefix and then resumes piloting.
"""
import argparse
from base64 import b64decode
import json
from pathlib import Path
import re

from . import reference_battle as battle
from . import reference_duel as duel
from .build_identity import file_hash
from .connected_evidence import NATIVE_FILES, artifact, random_seed, read_godot_save, source
from .opening_evidence import SAVE_RANGES, memory_state
from .reference_city import PLAYBACK, run
from .reference_player import REPLAY_PATCHES, write_json
from .reference_story import STORY_HOOKS, native_save
from .report import ROOT, document, require

PROBE = Path(__file__).with_suffix(".gd")
HOOKS = {name: changes.copy() for name, changes in battle.HOOKS.items()}
for name, changes in duel.HOOKS.items():
    HOOKS.setdefault(name, []).extend(changes)
HOOKS["main.gd"] = [*STORY_HOOKS["main.gd"][:2], (
    "\t\tXingaiCapture.begin_scenario(file, n)",
    "\t\tXingaiCapture.begin_scenario(file, n)\n"
    "\t\tif XingaiCapture.stage_checkpoint(file, n, _pending_load):\n\t\t\treturn",
)]
HOOKS["main.gd"].append((
    '\t\tagain = await ui.yes_no("再玩一次吗？")',
    '\t\tXingaiCapture.starting_game_over()\n\t\tagain = await ui.yes_no("再玩一次吗？")',
))
HOOKS["ui/sortie66.gd"] = STORY_HOOKS["ui/sortie66.gd"]
HOOKS["ui/game_ui.gd"] = [STORY_HOOKS["ui/game_ui.gd"][-1]]
HOOKS["core/ext_command.gd"] = REPLAY_PATCHES["core/ext_command.gd"]
HOOKS["core/script_host.gd"] = REPLAY_PATCHES["core/script_host.gd"]
# Capture the timer input before Godot evaluates animation state. Do not
# record or supply the frame it chose to the other engine.
HOOKS["battle/dt_picture.gd"] = [(
    "func _step(now: int) -> void:\n",
    "func _step(now: int) -> void:\n\tXingaiCapture.picture_tick(slot, now)\n",
)]
HOOKS["battle/battle_stage.gd"].extend([
    ("\t\tMem.journal_start()", "\t\tXingaiCapture.picture_poll(true)\n\t\tMem.journal_start()"),
    ("\t\tvar diff := Mem.journal_stop_diff()",
     "\t\tvar diff := Mem.journal_stop_diff()\n\t\tXingaiCapture.picture_poll(false)"),
])
HOOKS["ui/windows66.gd"] = [(
    "\twin.frame_window(Rect2(x, y, tiles * 0x30, 0x30), false)",
    "\twin.set_meta(\"capture_message2\", true)\n"
    "\twin.frame_window(Rect2(x, y, tiles * 0x30, 0x30), false)",
)]
HOOKS["battle/battle_input.gd"].extend([
    ("\tvar result := 0xff\n\twhile not st.battle_finished():",
     "\tvar result := 0xff\n"
     '\tif mode == 1 and XingaiCapture.pending_ability.get("kind") == "skill":\n'
     '\t\tXingaiCapture.ability_target.call_deferred(st, u, cells, mode, int(XingaiCapture.pending_ability.id), item_mode, area, ally)\n'
     "\telif mode == 1:\n\t\tXingaiCapture.attack_target.call_deferred(st, u, found, mode)\n"
     "\telse:\n\t\tXingaiCapture.ability_target.call_deferred(st, u, cells, mode, s, item_mode, area, ally)\n"
     "\twhile not st.battle_finished():"),
    ("\t\t\t2: await cmd_strategy(u)\n\t\t\t3: await cmd_item(u)",
     "\t\t\t2:\n\t\t\t\tawait cmd_strategy(u)\n\t\t\t\tXingaiCapture.ability_finished()\n"
     "\t\t\t3:\n\t\t\t\tawait cmd_item(u)\n\t\t\t\tXingaiCapture.ability_finished()"),
    ('\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "策略',
     '\tXingaiCapture.ability_list("strategy", u, strats)\n'
     '\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "策略'),
    ('\t\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "道具"',
     '\t\tXingaiCapture.ability_list("item", u, items.map(func(e: Array) -> int: return int(e[0])))\n'
     '\t\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "道具"'),
    ("\t\t\t5: await cmd_bisha(u)",
     "\t\t\t5:\n\t\t\t\tawait cmd_bisha(u)\n\t\t\t\tXingaiCapture.ability_finished()"),
    ('\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "必杀',
     '\tXingaiCapture.ability_list("skill", u, ids)\n'
     '\tvar i := await st.ui.menu.choose(labels, Vector2(-1, -1), true, "必杀'),
    ("\t\tawait st.actions.bisha_attack(u, st.units[t])",
     "\t\tvar skill_cell: Vector2i = st.units[t].pos\n"
     "\t\tawait st.actions.bisha_attack(u, st.units[t])\n"
     '\t\tXingaiCapture.ability_performed(st, u, "skill", k, skill_cell, true)'),
    ("\treturn await st.strategy.cast(s, u, cell)",
     "\tvar performed: bool = await st.strategy.cast(s, u, cell)\n"
     '\tXingaiCapture.ability_performed(st, u, "strategy", s, cell, performed)\n\treturn performed'),
    ("\t\t\tif await st.actions.use_item_at(u, iid, cell):",
     "\t\t\tvar performed_at: bool = await st.actions.use_item_at(u, iid, cell)\n"
     '\t\t\tXingaiCapture.ability_performed(st, u, "item", iid, cell, performed_at)\n\t\t\tif performed_at:'),
    ("\t\tif await st.actions.use_item(u, iid, tu):",
     "\t\tvar target_cell := tu.pos\n\t\tvar performed: bool = await st.actions.use_item(u, iid, tu)\n"
     '\t\tXingaiCapture.ability_performed(st, u, "item", iid, target_cell, performed)\n\t\tif performed:'),
])
HOOKS["battle/battle_hud.gd"] = [(
    "func goal_panel(text: String, limit: int) -> void:\n",
    "func goal_panel(text: String, limit: int) -> void:\n"
    "\tXingaiCapture.wait_request(\"objectives\", {\"text\": text, \"turnLimit\": limit})\n",
)]


def battle_entry_state(state, memory):
    """Read the same saved fields as reference_player.gd snapshot for a battle-to-battle transition."""
    game, variables = (b64decode(data, validate=True) for data in memory["ranges"])
    gs = 0x4b0770 - SAVE_RANGES[0]
    flags = 0x492fc8 - SAVE_RANGES[0]
    bag = 0x493af0 - SAVE_RANGES[0]
    ev = 0x502000 - SAVE_RANGES[1]
    require(len(game) >= gs + 4 and len(variables) >= ev + 4072 * 4, "Incomplete saved battle ranges")
    return memory_state({
        **state, "randomSeed": random_seed(memory), "settings": list(game[gs:gs + 4]),
        "flags": {str(i): bool(game[flags + i // 8] & (128 >> (i % 8))) for i in (1709, 1710, 1749)},
        "eventVariables": {str(i): int.from_bytes(variables[ev + 4*i:ev + 4*i + 4], "little")
                           for i in (4025, 4027, 4051, 4071)},
        "consumables": {str(i): game[bag + i - 160] for i in range(160, 255) if game[bag + i - 160]},
    }, memory)


def battle_predecessor(path, capture):
    from .battle_evidence import godot_boundary, trace
    tape = document(path)
    stop = tape["stop"]
    destination = {k: stop[k] for k in ("file", "index", "beforeStageStart")}
    raw = path.parent / "trace-1.jsonl"
    require(capture["matchingRuns"] >= 1 and capture["source"]["changes"] == ""
            and file_hash(raw) == capture["traceSha256"] and tape["version"] == 1
            and tape["result"] == capture["result"] and tape["result"]["result"] == 2
            and capture["entry"] == tape["entry"] and stop == capture["stop"]
            and stop["reason"] == "destination-entry" and destination["beforeStageStart"] is True
            and re.fullmatch(r"S_\d{3}", destination["file"]), "Expected a verified native battle victory")
    events = trace(raw)
    require(events[-1]["kind"] == "capture-stop" and events[-1]["data"] == stop
            and not any(row["kind"] in ("forced_skip", "error") for row in events),
            "Native battle did not stop cleanly at the handoff")
    _, summary, memory = godot_boundary(events, raw, destination["file"], "entry")
    saved = read_godot_save(path.parent, summary, memory, destination)
    require(saved == capture["successorNativeSave"] and summary["scenarioIndex"] == destination["index"],
            "Native battle successor save changed")
    return (capture, {name: source(saved, name) for name in NATIVE_FILES}, native_save(path.parent),
            destination, battle_entry_state(summary, memory))


def predecessor(path):
    capture_path = path.with_name("capture.json")
    capture = document(capture_path)
    require(capture["version"] == 1 and capture["playerProfileVerified"],
            "Expected a verified native capture")
    require(source(capture, "tape") == path.resolve(), "The requested tape differs from the verified tape")
    if "successorNativeSave" in capture:
        return battle_predecessor(path, capture)
    require(capture["sourceVerified"], "Expected verified native story sources")
    saved_paths = {name: source(capture["nativeSave"], name) for name in NATIVE_FILES}
    require(all(file.parent == path.resolve().parent for file in saved_paths.values()),
            "Native autosave must accompany its verified tape")
    save = native_save(path.parent)
    tape = document(path)
    destination = tape["destination"]
    state = tape["destinationState"]
    require(tape["version"] == 1 and destination == capture["destination"]
            and re.fullmatch(r"S_\d{3}", destination["file"]) and destination["beforeStageStart"] is True
            and destination["index"] == save["scenario"] == state["scenarioIndex"]
            and save["party"] == state["party"] and random_seed(save["mem"]) == state["randomSeed"]
            and memory_state(state, save["mem"]) == state,
            "Tape destination does not match the native battle entry autosave")
    return capture, saved_paths, save, destination, state


TARGETED_ACTIONS = {"strategy": 144, "item": 256, "skill": 256}


def board_cell(value):
    return isinstance(value, list) and len(value) == 2 and all(type(x) is int and 0 <= x < 256 for x in value)


def proposed_inputs(plan, destination):
    """Only accept controls, not a proposed outcome or a replacement game state."""
    commands = plan["nativeCommands"]
    require(plan["entry"] == destination and type(plan["seed"]) is int and 0 <= plan["seed"] <= 0x7fffffff
            and isinstance(commands, list) and commands, "Plan has a different entry, invalid seed or no commands")
    choices = {}
    for item in plan["decisions"]:
        key = item["site"]
        require(re.fullmatch(r"\d+\.\d+\.\d+", key) and type(item["row"]) is int and item["row"] >= 0
                and choices.setdefault(key, item["row"]) == item["row"], "Invalid or conflicting planned choice")
    previous = 0
    all_player_slots = False
    for row in commands:
        command = row["command"]
        kind = command["kind"]
        require(type(row["round"]) is int and max(1, previous) <= row["round"] <= 255,
                "Invalid planned round")
        previous = row["round"]
        if kind in ("select", "target"):
            require(set(command) == {"kind", "slot"} and type(command["slot"]) is int
                    and 0 <= command["slot"] < 250, "Invalid planned slot")
            all_player_slots |= kind == "select" and command["slot"] >= 60
        elif kind == "move":
            require(set(command) == {"kind", "cell"} and board_cell(command["cell"]),
                    "Invalid planned destination")
        elif kind in TARGETED_ACTIONS:
            require(set(command) == {"kind", "id", "cell"} and type(command["id"]) is int
                    and 0 <= command["id"] < TARGETED_ACTIONS[kind] and board_cell(command["cell"]),
                    "Invalid planned ability or target cell")
        else:
            require(kind in ("attack", "wait", "end-phase") and set(command) == {"kind"},
                    "Unsupported planned command")
    return {"seed": plan["seed"], "choiceRows": choices, "playRounds": previous, "holdSlots": [],
            **({"allPlayerSlots": True} if all_player_slots else {})}


def verify_ability_actions(events):
    action_labels = {"策略": "strategy", "道具": "item", "必杀": "skill"}
    phases = {f"{kind}-{phase}" for kind in TARGETED_ACTIONS for phase in ("select", "target")}
    actions = []
    for event in events:
        kind, data = event["kind"], event["data"]
        if kind == "wait" and data["kind"] in phases:
            actions.append((f"{data['kind']}-wait", data["payload"]))
        elif kind == "input" and data["action"] in phases:
            actions.append((data["action"], data["details"]))
        elif kind == "input" and data["action"] == "battle-command" and data["details"]["label"] in action_labels:
            actions.append((action_labels[data["details"]["label"]], data["details"]))
        elif kind == "ability-result" or (kind == "player-command" and data["command"]["kind"] in TARGETED_ACTIONS):
            actions.append((kind, data))
    require(len(actions) % 7 == 0, "Missing native targeted action observations")
    for offset in range(0, len(actions), 7):
        group = actions[offset:offset + 7]
        kind = group[0][0]
        require(kind in TARGETED_ACTIONS and [name for name, _ in group] == [
            kind, f"{kind}-select-wait", f"{kind}-select", f"{kind}-target-wait", f"{kind}-target",
            "ability-result", "player-command"], "Native targeted action observations were out of order")
        opened, menu, picked, board, clicked, result, command = (data for _, data in group)
        action = command["command"]
        require(command == {"round": result["round"], "command": result["command"]}
                and action == {"kind": kind, "id": picked["id"], "cell": clicked["cell"]}
                and all(row["slot"] == result["slot"] for row in (opened, menu, picked, board, clicked))
                and all(row["event"] == "left_click" and row["round"] == result["round"]
                        for row in (opened, picked, clicked))
                and board["id"] == clicked["id"] == action["id"] and picked["title"] == menu["title"],
                "Native targeted action did not match its measured inputs and result")
        rows = [row for row in menu["controls"] if row["row"] == picked["row"]]
        require(len(rows) == 1 and rows[0]["enabled"] is True
                and (rows[0]["id"], rows[0]["label"]) == (picked["id"], picked["label"]),
                "Native targeted action selected no enabled menu row")
        x, y, w, h = rows[0]["box"]
        px, py = picked["logical"]
        require(x <= px < x + w and y <= py < y + h, "Native ability click missed its menu row")
        modes = {"strategy": {(2, 0), (3, 0), (4, 0)}, "item": {(2, 1), (4, 0), (4, 2)},
                 "skill": {(1, 0)}}[kind]
        require((board["mode"], board["itemMode"]) in modes, "Native ability used an unexpected target picker")
        targets = [row["slot"] for row in board["targets"] if row["cell"] == clicked["cell"]]
        if kind == "skill":
            require(targets and clicked["target"] < 254, "A targeted skill requires a unit")
        require(clicked["cell"] in board["legalCells"]
                and (targets == [clicked["target"]] if targets else clicked["target"] == 254),
                "Native targeted action clicked outside its measured targets")


def verify_run(trace, *, saved_paths, save, destination, state, options, replay, plan=None):
    events = [json.loads(line) for line in trace.read_text().splitlines()]
    output = trace.parent

    def rows(kind):
        return [event for event in events if event["kind"] == kind]

    def data(kind):
        return [event["data"] for event in rows(kind)]

    require(data("title_selection") == [{"index": 1, "action": "load"}]
            and [row["action"] for row in data("input")[:2]] == ["title-load", "continue-autosave"]
            and data("native-load") == [{"slot": -1, "bodySha256": file_hash(saved_paths[NATIVE_FILES[0]])}],
            "Launch did not follow the native title Continue path")
    entries = data("scenario-entry")
    require(rows("scenario-entry")[0]["scenario"] == destination["file"]
            and entries[0] == {"index": destination["index"], "party": state["party"], "gold": state["gold"]},
            "Native Continue reached a different stage")
    entry = data("campaign-state")[0]
    live = trace.with_suffix("") / entry["memoryDump"]
    require(entry["checkpoint"] == "scenario-entry" and file_hash(live) == entry["memoryDigest"]
            and document(live) == save["mem"] and entry["party"] == state["party"]
            and entry["gold"] == state["gold"] and entry["scenarioIndex"] == destination["index"],
            "Live battle entry differs from the verified destination state")
    require(events.index(rows("native-load")[0]) < events.index(rows("scenario-entry")[0])
            and not rows("forced_skip"), "Unverified stage entry or forced skip")
    loop_results = rows("battle-loop-exit")
    results = rows("game-over-result") or loop_results
    checkpoints = data("player-input")
    stopped = data("capture-stop")
    require(len(stopped) == 1, "Run did not stop at a supported wait or natural exit")
    stop_at = events.index(rows("capture-stop")[0])
    trailing = events[stop_at + 1:]
    require(not trailing or (stopped[0]["reason"] == "game-over"
            and all(row["kind"] in ("script-checkpoint", "phase-end", "battle-loop-exit") for row in trailing)),
            "Unexpected activity after the stopping checkpoint")
    successor = None
    if stopped[0]["reason"] == "destination-entry":
        require(len(entries) == 2 and len(loop_results) == 1, "Successor was not reached from the battle loop")
        successor_save = native_save(output)
        next_entry = data("campaign-state")[-1]
        captured = trace.with_suffix("") / next_entry["memoryDump"]
        require(next_entry["checkpoint"] == "scenario-entry" and file_hash(captured) == next_entry["memoryDigest"]
                and document(captured) == successor_save["mem"]
                and next_entry["scenarioIndex"] == successor_save["scenario"] == stopped[0]["index"]
                and next_entry["party"] == successor_save["party"]
                and rows("scenario-entry")[-1]["scenario"] == stopped[0]["file"],
                "Native successor save differs from the observed stage transition")
        successor = {name: artifact(output / name) for name in NATIVE_FILES}
    first_turn = None
    if checkpoints:
        require(len(data("deployment")) == len(data("grid-format")) == 1, "No complete deployment snapshot")
        width, height = (data("grid-format")[0][field] for field in ("width", "height"))
        require(width > 0 and height > 0 and
                len(data("deployment")[0]["grid"]) == width * height
                and data("deployment")[0]["units"]
                and checkpoints[0]["phase"] == 0
                and data("battle-seed")[0]["seed"] == options["seed"],
                "Deployment, battle seed or first player wait is incomplete")
        units, grid, memory = {}, {}, {}
        for event in events[:events.index(rows("player-input")[0]) + 1]:
            point = event["data"]
            memory.update(point.get("memory", {}))
            for unit in point.get("units", []):
                if len(unit) == 1:
                    units.pop(unit[0], None)
                else:
                    units[unit[0]] = unit
            for cell in point.get("grid", []):
                grid[cell[0]] = cell
        require(len(grid) == width * height and all(
            row["slot"] in units and units[row["slot"]][5:7] == row["cell"]
            and grid[row["cell"][1] * width + row["cell"][0]][2] == row["slot"]
            for row in checkpoints[0]["selectable"]), "First player roster differs from unit or grid state")
        first_turn = {**checkpoints[0], "units": [units[slot] for slot in sorted(units)],
                      "grid": [grid[index] for index in range(width * height)], "memory": memory}
    require(checkpoints or results or stopped[0]["reason"] == "game-over", "Battle never became playable")
    require([row["details"]["ordinal"] for row in data("input")] == list(range(len(data("input")))),
            "Inputs are missing or out of order")
    commands = data("player-command")
    decisions = data("setup-decision")
    verify_ability_actions(events)
    held = set(options.get("holdSlots", []))
    if held:
        positions = {}
        for event in events:
            point = event["data"]
            if event["kind"] == "player-movement":
                positions[point["slot"]] = point["from"]
            if event["kind"] == "input" and point["action"] == "move-unit":
                move = point["details"]
                if move["slot"] in held:
                    require(move["cell"] == positions[move["slot"]], "A held unit received a movement click")
    result = None
    if results:
        result_event = results[0]
        result = {key: result_event["data"][key] for key in ("result", "round", "vmScene")}
        result["site"] = {key: result_event[key] for key in ("scene", "section", "instruction")}
    if plan is not None:
        require(commands == plan["nativeCommands"] and
                [{"site": item["site"], "row": item["row"]} for item in decisions] == plan["decisions"],
                "Native playback consumed a different set of commands or choices")
    if replay is not None:
        require(replay["firstPlayerTurn"] == first_turn, "First replayed player turn diverged")
        if options["playRounds"] == replay["options"]["playRounds"]:
            require(replay["commands"] == commands and replay["decisions"] == decisions
                    and replay["result"] == result and replay["stop"] == stopped[0],
                    "Recorded decisions, commands, outcome or stopping point diverged")
        else:
            require(commands[:len(replay["commands"])] == replay["commands"]
                    and decisions[:len(replay["decisions"])] == replay["decisions"],
                    "The replay diverged before the recorded stopping point")
    predecessor_file = output / "predecessor.save"
    predecessor_file.write_bytes(saved_paths[NATIVE_FILES[0]].read_bytes())
    write_json(output / "entry.json", {
        "predecessor": {"kind": "verified_save", "scenario": destination["file"],
                        "capture": str(saved_paths[NATIVE_FILES[0]]), "sha256": file_hash(predecessor_file)},
        "initialState": state,
    })
    write_json(output / "tape.json", {
        "version": 1, "entry": destination, "initialState": state, "options": options,
        "decisions": decisions, "commands": commands, "stop": stopped[0],
        "inputs": rows("input"), "waits": rows("wait"), "sections": rows("section"),
        "format": data("format")[0], "gridFormat": next(iter(data("grid-format")), None),
        "firstPlayerTurn": first_turn,
        **({"pictureClock": data("picture-clock")} if rows("picture-clock") else {}),
        "result": result,
    })
    return {"entry": destination, "stop": stopped[0], "inputs": len(data("input")),
            "commands": len(commands), "waits": len(data("wait")), "tape": artifact(output / "tape.json"),
            "predecessor": {name: artifact(path) for name, path in saved_paths.items()},
            "result": result, "successorNativeSave": successor}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot")
    parser.add_argument("--entry", type=Path, required=True, help="Verified predecessor tape.json")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=2, help="Replacement for the battle's clock-based RNG seed")
    parser.add_argument("--play-rounds", type=int, default=0, help="Play this many rounds using native controls")
    parser.add_argument("--hold-slot", type=int, action="append", default=[], metavar="SLOT",
                        help="Keep this player unit in place while it waits or attacks")
    parser.add_argument("--plan", type=Path, help="Try proposed controls through the native UI and record the actual outcome")
    parser.add_argument("--replay", type=Path, help="Use recorded choices and battle commands from a prior run")
    parser.add_argument("--continue-rounds", type=int, default=0,
                        help="Extend a replay by this many player rounds")
    parser.add_argument("--choose", action="append", default=[], metavar="SCENE.SECTION.INSTRUCTION=ROW")
    parser.add_argument("--fast", action="store_true", help="Render fixed display steps without waiting for vsync")
    parser.add_argument("--message-hold-ms", type=int, help="Minimum wall time after each message is ready")
    args = parser.parse_args()
    if args.message_hold_ms is not None and args.message_hold_ms <= 0:
        parser.error("--message-hold-ms requires a positive integer")
    if not 0 <= args.seed <= 0x7fffffff or min(args.play_rounds, args.continue_rounds) < 0:
        parser.error("Seed and round count must be nonnegative. Seed must fit 31 bits.")
    if args.continue_rounds and not args.replay:
        parser.error("--continue-rounds requires --replay")
    if not all(0 <= slot < 60 for slot in args.hold_slot):
        parser.error("--hold-slot requires a player slot from 0 to 59")
    choices = {}
    for value in args.choose:
        match = re.fullmatch(r"(\d+\.\d+\.\d+)=(\d+)", value)
        if not match or match[1] in choices:
            parser.error(f"Invalid or duplicate choice: {value}")
        choices[match[1]] = int(match[2])
    prior, saved_paths, save, destination, state = predecessor(args.entry)
    options = {"seed": args.seed, "playRounds": args.play_rounds, "choiceRows": choices,
               "holdSlots": sorted(set(args.hold_slot))}
    plan = document(args.plan) if args.plan else None
    if plan is not None:
        require(not (args.replay or choices or args.play_rounds or args.hold_slot or args.continue_rounds),
                "Plan already specifies all choices and commands")
        options = proposed_inputs(plan, destination)
    replay = document(args.replay) if args.replay else None
    if replay is not None:
        require(replay["version"] == 1 and replay["entry"] == destination
                and replay["initialState"] == state, "Replay tape is for a different entry")
        require(not choices and not args.hold_slot, "Replay already provides its recorded choices and tactics")
        require(not args.continue_rounds or replay["stop"]["reason"] == "player-idle",
                "Replay can only continue from an idle player turn")
        options = {**replay["options"], "playRounds": replay["options"]["playRounds"] + args.continue_rounds}
    tape = {"version": 2, **options, "scenario": destination["file"], "index": destination["index"],
            "replay": replay is not None or plan is not None, "extend": bool(args.continue_rounds),
            "commands": plan["nativeCommands"] if plan else replay["commands"] if replay else []}
    playback = PLAYBACK if args.fast else ["--fixed-fps", "30", "--max-fps", "30"]
    if args.message_hold_ms and not args.fast:
        playback = ["--max-fps", "30", "--disable-vsync"]
    run(args.source, args.output, 1, probe=PROBE, extra_probes=(battle.PROBE, duel.PROBE), hooks=HOOKS,
        playback=playback,
        playback_timeout=9000 if args.message_hold_ms else 1800, keep_logs=True, profile_files=saved_paths,
        expected_source=(prior["source"], prior["sourceFileDigest"]),
        variables={"XINGAI_CAPTURE_TAPE": json.dumps(tape),
                   "XINGAI_CAPTURE_FIXED_HOLD": "1" if args.fast and args.message_hold_ms else "0",
                   "XINGAI_CAPTURE_MESSAGE_HOLD_MS": str(args.message_hold_ms or 0),
                   "XINGAI_CAPTURE_VISIBILITY": "1"},
        verifier=lambda trace: verify_run(trace, saved_paths=saved_paths, save=save,
                                          destination=destination, state=state, options=options, replay=replay, plan=plan))


if __name__ == "__main__":
    main()
