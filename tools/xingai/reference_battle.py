"""Replay and compare deterministic Godot battles from compact player input tapes.

Run `python3 tools/xingai/reference_battle.py --output .xingai/evidence/main-s000`
for the normal level-3 route. A version 1 tape provides opening choice rows, one
select/move/Wait/Yes sequence per round, and the next round to capture at idle.
Version 2 identifies each opening choice by scenario and scene, lists individual
battle commands by round, and captures a declared result and natural successor.
The tape and the raw input events both use zero-based rows, slots and cells.

Each JSONL trace opens with field names. Apply unit rows by slot (a slot-only
row deletes it) and grid rows by row-major cell index. Deployment gives the
initial grid. Later checkpoints give memory and grid deltas. Battle state
events give unit deltas. Phases 0, 1 and 2 mean player, ally and enemy.
`player-input` denotes the live input wait. `player-ready` can also occur
in rounds with no player units.
"""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re

if __package__:
    from .reference_city import CITY_PATCHES, PLAYBACK, run
    from .reference_player import ROOT, SCENARIO_REPLAYS, write_json
    from .compare_battle_windows import trace, without_input_timing
else:
    from reference_city import CITY_PATCHES, PLAYBACK, run
    from reference_player import ROOT, SCENARIO_REPLAYS, write_json
    from compare_battle_windows import trace, without_input_timing

PROBE = Path(__file__).with_suffix(".gd")
MAIN_TAPE = {
    "version": 1, "scenario": "S_000", "seed": 2,
    "choices": SCENARIO_REPLAYS["R_150"]["choices"],
    "turns": [{"round": 2, "slot": 0, "from": [10, 6], "to": [9, 1]}],
    "stopAtRound": 3,
}

# Reuse the city observation hooks. Replace its scenario-derived seed injection
# with a fixed value at the normal player's Time-based seed expression.
HOOKS = {file: changes.copy() for file, changes in CITY_PATCHES.items()}
stage_hooks = HOOKS["battle/battle_stage.gd"]
stage_hooks[0] = (
    "\tRules.srand(_battle_seed())",
    "\tvar seed_value := _battle_seed()\n\tRules.srand(seed_value)\n"
    "\tXingaiCapture.note_seed(seed_value, id)",
)
stage_hooks.append((
    "\treturn Time.get_ticks_msec() & 0x7fffffff",
    "\treturn int(XingaiCapture.tape.seed)",
))
stage_hooks.append((
    "\trefresh_units()\n\t_in_checkpoint = false",
    "\trefresh_units()\n\t_in_checkpoint = false\n"
    "\tXingaiCapture.battle_event(self, \"script-checkpoint\")",
))
HOOKS["battle/result_panel.gd"] = [(
    "\tvar base := win.parts.size()",
    "\tXingaiCapture.result_window(Rect2(X, Y, W, H), u.slot, TextExpand.display_name(u.pid),\n"
    "\t\tp.level, str(Game.cls(p.cls).get(\"name\", \"\")))\n\tvar base := win.parts.size()",
)]

INSTRUCTION_HOOKS = [
    ("func check_conditions(sec: Dictionary) -> bool:\n\tfor ins in sec.get(\"conditions\", []):",
     "func check_conditions(sec: Dictionary, k: int) -> bool:\n"
     "\tvar conditions: Array = sec.get(\"conditions\", [])\n"
     "\tfor pc in conditions.size():\n\t\tvar ins: Dictionary = conditions[pc]\n"
     "\t\tXingaiCapture.battle_instruction(scene, k, \"section-condition\", pc, ins)"),
    ("await check_conditions(secs[k])", "await check_conditions(secs[k], k)"),
    ("\t\tmatch op:\n", "\t\tXingaiCapture.battle_instruction(sc, sec, \"body\", pc, ins)\n\t\tmatch op:\n"),
    ("\t\t\t\tvar cop := int(c[\"op\"])",
     "\t\t\t\tXingaiCapture.battle_instruction(sc, sec, \"if-condition\", pc, c)\n"
     "\t\t\t\tvar cop := int(c[\"op\"])"),
]

DIALOGUE_HOOKS = [
    (f"\tvar win := _open(ui)\n\t{following}",
     f'\tvar win := _open(ui)\n\twin.set_meta("capture_dialogue", true)\n\t{following}')
    for following in ("if not has_p:", "var mark: Vector2")
]

SUCCESSOR_SAVE_HOOK = (
    "\t\t_autosave_checkpoint(_pending_load, true)",
    "\t\t_autosave_checkpoint(_pending_load, true)\n"
    "\t\tXingaiCapture.capture_successor_save(file, n, _pending_load)",
)


def verify_tape(tape):
    if (tape["version"] not in (1, 2) or not re.fullmatch(r"S_\d{3}", tape["scenario"])
            or type(tape["seed"]) is not int or not 0 <= tape["seed"] <= 0x7fffffff):
        raise ValueError("Invalid battle tape header")
    if tape["version"] == 2:
        verify_route_tape(tape)
        return
    if not all(type(row) is int and row >= 0 for row in tape["choices"]):
        raise ValueError("Invalid opening choices")
    rounds = []
    for turn in tape["turns"]:
        rounds.append(turn["round"])
        if (not 0 <= turn["slot"] < 60
                or any(len(turn[key]) != 2 or not all(type(c) is int and c >= 0 for c in turn[key])
                       for key in ("from", "to"))):
            raise ValueError(f"Invalid move in battle tape: {turn}")
    if not rounds or rounds != list(range(rounds[0], tape["stopAtRound"])) or rounds[0] < 1:
        raise ValueError("Tape must specify one move, Wait and Yes for each recorded round")


def verify_route_tape(tape):
    def natural(value):
        return type(value) is int and value >= 0

    for choice in tape["choices"]:
        if (choice["kind"] != "choice" or not re.fullmatch(r"R_\d{3}", choice["file"])
                or not natural(choice["scene"]) or len(choice["selected"]) != 1
                or not natural(choice["selected"][0])):
            raise ValueError(f"Invalid route choice: {choice}")
    round_commands = {}
    for entry in tape["commands"]:
        turn, command = entry["round"], entry["command"]
        if not natural(turn) or not turn:
            raise ValueError(f"Invalid command round: {entry}")
        kind = command["kind"]
        if kind == "select":
            if not natural(command["slot"]) or command["slot"] >= 60:
                raise ValueError(f"Invalid slot: {entry}")
        elif kind == "move":
            if not all(natural(command["cell"][axis]) for axis in ("x", "y")):
                raise ValueError(f"Invalid destination: {entry}")
        elif kind not in ("wait", "end-phase"):
            raise ValueError(f"Unsupported route command: {entry}")
        round_commands.setdefault(turn, []).append(kind)
    rounds = [entry["round"] for entry in tape["commands"]]
    if not rounds or rounds != sorted(rounds):
        raise ValueError("Route requires commands ordered by round")
    for turn, commands in round_commands.items():
        if commands[-1:] != ["end-phase"] or commands[:-1] != ["select", "move", "wait"] * ((len(commands) - 1) // 3):
            raise ValueError(f"Round {turn} requires select/move/Wait sequences followed by end-phase")
    expected = tape["expected"]
    successor = expected["successor"]
    if (expected["result"] != 2 or expected["round"] != rounds[-1]
            or not re.fullmatch(r"R_\d{3}", successor["file"]) or not natural(successor["index"])):
        raise ValueError("Route must declare a victory and natural story successor")


def verify_trace(trace, tape, *, visibility_evidence=False):
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    if tape["version"] == 2:
        return verify_route_trace(trace, rows, tape, visibility_evidence=visibility_evidence)
    kinds = Counter(row["kind"] for row in rows)

    def events(kind):
        return [row["data"] for row in rows if row["kind"] == kind]

    entries = [row["scenario"] for row in rows if row["kind"] == "scenario-entry"]
    if tape == MAIN_TAPE and entries != ["R_000", "R_001", "R_150", "S_000"]:
        raise ValueError(f"Unexpected main scenario route: {entries}")
    if not entries or entries[-1] != tape["scenario"]:
        raise ValueError(f"Expected {tape['scenario']} as last scenario, got {entries}")
    if events("title_selection") != [{"action": "new_game", "index": 0}]:
        raise ValueError("New Game was not selected through the title")
    inputs = events("input")
    if [event["details"]["row"] for event in inputs
            if event["action"] in ("choice", "setup-option")] != tape["choices"]:
        raise ValueError("Actual opening choices differ from the tape")
    seeds = events("battle-seed")
    if len(seeds) != 1 or seeds[0]["seed"] != tape["seed"]:
        raise ValueError(f"Unexpected battle seeds: {seeds}")
    if tape == MAIN_TAPE and seeds[0]["map"] != 0:
        raise ValueError("The main route did not load map 0")
    checkpoints = events("player-input")
    rounds = [turn["round"] for turn in tape["turns"]] + [tape["stopAtRound"]]
    if [point["round"] for point in checkpoints] != rounds or any(point["phase"] != 0 for point in checkpoints):
        raise ValueError("Player input checkpoints do not match the tape")
    moves = [event["details"] for event in inputs if event["action"] == "move-unit"]
    if [(move["slot"], move["cell"]) for move in moves] != [(t["slot"], t["to"]) for t in tape["turns"]]:
        raise ValueError("Actual movement clicks differ from the tape")
    commands = [event["details"]["label"] for event in inputs if event["action"] == "battle-command"]
    if commands != ["待命", "是"] * len(tape["turns"]):
        raise ValueError(f"Expected Wait and end-turn confirmation, got {commands}")
    expected_waits = [(turn["round"], turn["slot"]) for turn in tape["turns"]]
    if [(point["round"], point["slot"]) for point in events("player-wait")] != expected_waits:
        raise ValueError("Runtime Wait results differ from the tape")
    for phase_kind in ("phase-ready", "phase-end"):
        boundaries = [(point["round"], point["phase"]) for point in events(phase_kind)]
        if any((turn["round"], phase) not in boundaries for turn in tape["turns"] for phase in (1, 2)):
            raise ValueError(f"{phase_kind} is missing an ally or enemy phase boundary")
    state = {}
    grid = {}
    turns = {turn["round"]: turn for turn in tape["turns"]}
    for point in rows:
        data = point["data"]
        for unit in data.get("units", []):
            if len(unit) == 1:
                state.pop(unit[0], None)
            else:
                state[unit[0]] = unit
        for cell in data.get("grid", []):
            grid[cell[0]] = cell
        if point["kind"] == "player-wait":
            turn = turns[data["round"]]
            unit = state[turn["slot"]]
            if unit[5:7] != turn["to"] or unit[10] & 6 != 6:
                raise ValueError(f"Round {turn['round']} did not commit the move and Wait")
        if point["kind"] == "player-input" and data["round"] in turns:
            turn = turns[data["round"]]
            unit = state[turn["slot"]]
            if unit[5:7] != turn["from"] or unit[4] != 2 or unit[3] != 7:
                raise ValueError(f"Round {turn['round']} started without the expected selectable unit")
            if tape == MAIN_TAPE and unit[14] != 3:
                raise ValueError("The main route did not start at level 3")
    grid_format, = events("grid-format")
    if len(grid) != grid_format["width"] * grid_format["height"]:
        raise ValueError("Trace does not contain the full terrain and occupancy grid")
    if tape == MAIN_TAPE:
        width = grid_format["width"]
        for slot, target in ((0, [9, 1]), (60, [9, 11]), (61, [10, 11])):
            x, y = target
            if state[slot][5:7] != target or grid[y * width + x][2] != slot:
                raise ValueError(f"Round 3 has an unexpected position or grid placement for slot {slot}")
    draws = [event for event in events("random") if event["consumed"]]
    if ([value["ordinal"] for value in draws] != list(range(1, len(draws) + 1))
            or len(draws) != checkpoints[-1]["rngDraws"] or not checkpoints[-1]["battleDraws"]):
        raise ValueError("Missing or unordered RNG draws")
    stop = rows[-1]
    if (stop["kind"] != "capture-stop"
            or stop["data"] != {"round": tape["stopAtRound"], "phase": 0, "result": 0}):
        raise ValueError("Capture did not stop at the next actual player input")
    return {"events": len(rows), "eventCounts": dict(kinds), "scenarios": entries,
            "playerRounds": rounds, "battleDraws": checkpoints[-1]["battleDraws"],
            "checkpoint": stop["data"], "seed": seeds[0]["seed"], "map": seeds[0]["map"]}


def verify_route_trace(trace, rows, tape, *, visibility_evidence=False):
    def events(kind):
        return [row for row in rows if row["kind"] == kind]

    def data(kind):
        return [row["data"] for row in events(kind)]

    scenario = tape["scenario"]
    expected = tape["expected"]
    successor = expected["successor"]
    entries = events("scenario-entry")
    files = [row["scenario"] for row in entries]
    if (files[-2:] != [scenario, successor["file"]]
            or entries[-1]["data"]["index"] != successor["index"]
            or not events("script-loaded") or events("script-loaded")[-1]["scenario"] != successor["file"]
            or rows[-1]["kind"] != "aftermath-ready"
            or rows[-1]["scenario"] != successor["file"]):
        raise ValueError(f"Expected a naturally loaded successor, got {files}")
    if data("title_selection") != [{"action": "new_game", "index": 0}]:
        raise ValueError("New Game was not selected through the title")
    inputs = events("input")
    choices = [{"file": row["scenario"], "scene": row["scene"], "kind": "choice",
                "selected": [row["data"]["details"]["row"]]}
               for row in inputs if row["data"]["action"] in ("choice", "setup-option")]
    if choices != tape["choices"]:
        raise ValueError(f"Actual opening choices differ from the tape: {choices}")
    commands = []
    selected = None
    for row in inputs:
        if row["scenario"] != scenario:
            continue
        action, detail = row["data"]["action"], row["data"]["details"]
        if action == "select-unit":
            selected = detail["slot"]
            command = {"kind": "select", "slot": selected}
        elif action == "move-unit":
            if detail["slot"] != selected:
                raise ValueError("Movement used a different slot from selection")
            command = {"kind": "move", "cell": dict(zip(("x", "y"), detail["cell"], strict=True))}
        elif action == "battle-command":
            command = {"kind": {"待命": "wait", "是": "end-phase"}[detail["label"]]}
        else:
            continue
        commands.append({"round": detail["round"], "command": command})
    if commands != tape["commands"]:
        raise ValueError(f"Actual battle commands differ from the tape: {commands}")
    expected_waits = []
    for command in commands:
        if command["command"]["kind"] == "select":
            selected = command["command"]["slot"]
        if command["command"]["kind"] == "wait":
            expected_waits.append((command["round"], selected))
    if [(point["round"], point["slot"]) for point in data("player-wait")] != expected_waits:
        raise ValueError("Runtime Wait results differ from the tape")
    player_rounds = list(dict.fromkeys(point["round"] for point in data("player-input")))
    if player_rounds != list(dict.fromkeys(command["round"] for command in commands)):
        raise ValueError(f"Unexpected player input rounds: {player_rounds}")
    seeds = data("battle-seed")
    if len(seeds) != 1 or seeds[0]["seed"] != tape["seed"]:
        raise ValueError(f"Unexpected battle seed: {seeds}")
    outcome, = data("battle-loop-exit")
    if outcome["result"] != expected["result"] or outcome["round"] != expected["round"]:
        raise ValueError(f"Battle outcome differs from the tape: {outcome}")
    if outcome["vmScene"] < 2 or not any(row["scenario"] == scenario and row["scene"] >= 2
                                         for row in events("section")):
        raise ValueError("The battle did not execute its aftermath section")
    draws = [draw for draw in data("random") if draw["consumed"]]
    if ([draw["ordinal"] for draw in draws] != list(range(1, len(draws) + 1))
            or len(draws) != rows[-1]["data"]["rngDraws"] or not outcome["battleDraws"]):
        raise ValueError("Missing or unordered RNG draws")
    grid, = data("grid-format")
    deployment, = data("deployment")
    if len(deployment["grid"]) != grid["width"] * grid["height"]:
        raise ValueError("Trace does not contain the complete deployment grid")
    checks = {point["check"] for point in data("visible")}
    if (not events("section") or not {"player-controls", "command-menu", "result-window"} <= checks
            or any(event["section"] is None or event["instruction"] is None
                   for event in events("script-checkpoint"))):
        raise ValueError("Missing section, instruction or visible battle checks")
    if scenario == "S_000":
        if files != ["R_000", "R_001", "R_150", scenario, successor["file"]] or seeds[0]["map"] != 0:
            raise ValueError(f"Unexpected normal main route: {files}, {seeds}")
        state = {}
        for row in rows:
            for unit in row["data"].get("units", []):
                if len(unit) == 1:
                    state.pop(unit[0], None)
                else:
                    state[unit[0]] = unit
            if row["kind"] == "player-input":
                if state[0][14] != 3 or state[0][5:7] != [10, 6]:
                    raise ValueError("The main route did not start with level-3 Cao Cao at (10, 6)")
                break
    checkpoints = [(row["scenario"], row["data"]["checkpoint"]) for row in events("campaign-state")]
    if checkpoints != [(scenario, "scenario-entry"), (scenario, "scenario-exit"),
                       (successor["file"], "scenario-entry")]:
        raise ValueError(f"Missing campaign state at a route boundary: {checkpoints}")
    for row in events("campaign-state"):
        observed = row["data"]
        memory = trace.with_suffix("") / observed["memoryDump"]
        if sha256(memory.read_bytes()).hexdigest() != observed["memoryDigest"]:
            raise ValueError(f"Unverified memory dump: {memory}")
    instruction_count = sum(len(row["data"]["rows"]) for row in events("battle-instructions"))
    if visibility_evidence and (not instruction_count or
                               any(row["scenario"] != scenario for row in events("battle-instructions"))):
        raise ValueError("Missing instruction trace for the measured battle")
    return {**({"battleInstructions": instruction_count} if visibility_evidence else {}),
            "events": len(rows), "eventCounts": dict(Counter(row["kind"] for row in rows)),
            "scenarios": files, "playerRounds": player_rounds, "battleDraws": outcome["battleDraws"],
            "seed": seeds[0]["seed"], "map": seeds[0]["map"], "result": expected["result"],
            "round": expected["round"], "successor": successor}


def write_successor_fixture(output, tape):
    trace = output / "trace-1.jsonl"
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    scenario, destination = tape["scenario"], tape["expected"]["successor"]["file"]
    directory = output / "successor"
    directory.mkdir()
    states = {}
    for index, row in enumerate(rows):
        if row["kind"] != "campaign-state":
            continue
        observed = row["data"].copy()
        dump = trace.with_suffix("") / observed.pop("memoryDump")
        checkpoint = observed.pop("checkpoint")
        states[row["scenario"], checkpoint] = (index, observed)
        (directory / f"{row['scenario']}-{checkpoint}-memory.json").write_bytes(dump.read_bytes())
    index, outgoing = states[scenario, "scenario-exit"]
    _, initial = states[destination, "scenario-entry"]
    predecessor = directory / "predecessor.json"
    write_json(predecessor, {"scenario": scenario, "destination": destination, "state": outgoing})
    capture = trace.resolve()
    if capture.is_relative_to(ROOT):
        capture = capture.relative_to(ROOT)
    write_json(directory / "entry.json", {
        "predecessor": {"kind": "scenario", "scenario": scenario, "capture": f"{capture}#checkpoints/{index}",
                        "sha256": sha256(predecessor.read_bytes()).hexdigest()},
        "initialState": initial,
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--tape", type=Path, help="Use a custom tape. Defaults to the normal S_000 route.")
    parser.add_argument("--repeat", type=int, choices=(1, 2), default=2)
    parser.add_argument("--capture-successor-save", action="store_true",
                        help="Copy the native successor entry autosave from the isolated profile.")
    parser.add_argument("--visibility-evidence", action="store_true",
                        help="Capture ordered battle instructions, settled dialogue and visible aftermath for a version 2 tape.")
    timing = parser.add_mutually_exclusive_group()
    timing.add_argument("--dialogue-hold-ms", type=int,
                        help="Wait this many wall-clock milliseconds before each ready battle dialogue advance.")
    timing.add_argument("--message-hold-ms", type=int,
                        help="Wait this many wall-clock milliseconds before every ready battle text advance.")
    args = parser.parse_args()
    tape = json.loads(args.tape.read_text()) if args.tape else MAIN_TAPE
    verify_tape(tape)
    if args.capture_successor_save and tape["version"] != 2:
        parser.error("--capture-successor-save requires a version 2 tape")
    if args.visibility_evidence and tape["version"] != 2:
        parser.error("--visibility-evidence requires a version 2 tape")
    if args.dialogue_hold_ms is not None and (args.dialogue_hold_ms <= 0 or not args.visibility_evidence):
        parser.error("--dialogue-hold-ms requires a positive integer and --visibility-evidence")
    if args.message_hold_ms is not None and (args.message_hold_ms <= 0 or not args.visibility_evidence):
        parser.error("--message-hold-ms requires a positive integer and --visibility-evidence")
    hooks = HOOKS
    if args.capture_successor_save:
        hooks = {**hooks, "main.gd": [*hooks.get("main.gd", []), SUCCESSOR_SAVE_HOOK]}
    if args.visibility_evidence:
        vm = "core/eex_vm.gd"
        hooks = {**hooks, vm: [*hooks.get(vm, []), *INSTRUCTION_HOOKS]}
    if args.dialogue_hold_ms or args.message_hold_ms:
        hooks = {**hooks, "ui/windows66.gd": DIALOGUE_HOOKS}
    field = "messageTiming" if args.message_hold_ms else "dialogueTiming"
    run(args.source, args.output, args.repeat, probe=PROBE, hooks=hooks,
        verifier=lambda trace: verify_trace(trace, tape, visibility_evidence=args.visibility_evidence),
        variables={"XINGAI_CAPTURE_TAPE": json.dumps(tape),
                   "XINGAI_CAPTURE_VISIBILITY": str(int(args.visibility_evidence)),
                   "XINGAI_CAPTURE_SUCCESSOR_SAVE": str(int(args.capture_successor_save)),
                   "XINGAI_CAPTURE_DIALOGUE_HOLD_MS": str(args.dialogue_hold_ms or 0),
                   "XINGAI_CAPTURE_MESSAGE_HOLD_MS": str(args.message_hold_ms or 0)},
        keep_logs=True,
        repeat_rows=(lambda path: list(without_input_timing(trace(path), keep_request=True, field=field)))
        if args.dialogue_hold_ms or args.message_hold_ms else None,
        playback=["--max-fps", "30", "--disable-vsync"] if args.message_hold_ms else PLAYBACK,
        playback_timeout=1800 if args.message_hold_ms else 600)
    write_json(args.output / "tape.json", tape)
    if tape["version"] == 2:
        write_successor_fixture(args.output, tape)


if __name__ == "__main__":
    main()
