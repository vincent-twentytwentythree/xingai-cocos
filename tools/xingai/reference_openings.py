"""Capture native openings and optional play checkpoints on a fresh debug start.

By default stop at the first text, choice, player input, or stage transition.
With --play use the game's deterministic autoplay through the first story input
wait, battle turn with a commandable unit, or scripted scenario exit.
With --moves continue from that turn using native player input for sampled units.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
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

ROOT = Path(__file__).resolve().parents[2]
PROBE = Path(__file__).with_suffix(".gd")
PARTY = ",".join(str(pid) for pid in range(12))
SCENARIO = re.compile(r"[RS]_\d{3}")
ENTRY = re.compile(r"== scenario \d+: ([RS]_\d{3})$")
BODY_OP = re.compile(r"^\[([RS]_\d{3}) (\d+)\.(\d+) #(\d+) d\d+\] (\w+)")
DONE = re.compile(r"^== file done: [RS]_\d{3} -> next scenario (\d+)$")
TEXT = re.compile(r"^  \[([^\]]*)\] (.*)$")
PROFILE_MARKER = "@@OPENING_PROFILE "
PROMPT_MARKER = "@@OPENING_PROMPT "
PLAY_MARKER = "@@OPENING_PLAY "

# These hooks run only in the disposable --play copy. The original branches,
# state updates, and choice results run normally until the observed boundary.
PLAY_HOOKS = {
    "main.gd": [
        ('\t\tprint("== scenario %d: %s" % [n, file])',
         '\t\tprint("== scenario %d: %s" % [n, file])\n'
         '\t\tget_node("/root/XingaiOpenings").play_event("initialSeed", Mem.r32(Rules.SEED))'),
    ],
    "story/story_stage.gd": [
        ('func _wait_for_click() -> int:\n',
         'func _wait_for_click() -> int:\n'
         '\tvar observer := get_node("/root/XingaiOpenings")\n'
         '\tobserver.story_ready(self)\n'
         '\tawait observer.halt\n'),
    ],
    "battle/battle_input.gd": [
        ('\tvar done := _player_units().is_empty()\n',
         '\tvar done := _player_units().is_empty()\n'
         '\tvar observer := st.get_node("/root/XingaiOpenings")\n'
         '\tif not done and not observer.begin_moves(st):\n'
         '\t\tobserver.battle_ready(st)\n'
         '\t\tawait observer.halt\n'),
        ('\t\t\tawait after_player_action(hover)\n\t\t\tif st.result != 0:\n\t\t\t\treturn\n'
         '\t\t\tawait st.checkpoint()\n',
         '\t\t\tawait after_player_action(hover)\n\t\t\tif st.result != 0:\n'
         '\t\t\t\tif observer.move_committed(st, hover):\n'
         '\t\t\t\t\tawait observer.halt\n'
         '\t\t\t\treturn\n'
         '\t\t\tawait st.checkpoint()\n'
         '\t\t\tif observer.move_committed(st, hover):\n'
         '\t\t\t\tawait observer.halt\n'),
    ],
    "battle/battle_stage.gd": [
        ('\tRules.srand(_battle_seed())',
         '\tRules.srand(_battle_seed())\n'
         '\tget_node("/root/XingaiOpenings").play_event("seed", Mem.r32(Rules.SEED))'),
    ],
    "battle/dt_picture.gd": [
        ('func _step(now: int) -> void:\n',
         'func _step(now: int) -> void:\n'
         '\tget_node("/root/XingaiOpenings").play_event("pictureClock", [slot, now, records.size()])\n'),
    ],
    "ui/windows66.gd": [
        ('\tif Game.autoplay:\n\t\treturn true\n\tif Game.demo:',
         '\tif Game.autoplay:\n\t\tif yes_no:\n'
         '\t\t\tui.get_node("/root/XingaiOpenings").play_event("yes-no", [0])\n'
         '\t\treturn true\n\tif Game.demo:'),
        ('\t\treturn pick\n',
         '\t\tui.get_node("/root/XingaiOpenings").play_event("choice", [pick])\n'
         '\t\treturn pick\n'),
        ('\t\treturn [0] if not labels.is_empty() else []\n',
         '\t\tvar picked := [0] if not labels.is_empty() else []\n'
         '\t\tui.get_node("/root/XingaiOpenings").play_event("choice-modal", picked)\n'
         '\t\treturn picked\n'),
    ],
    "ui/choice_menu.gd": [
        ('\t\treturn pick\n',
         '\t\tget_node("/root/XingaiOpenings").play_event("menu", [pick])\n'
         '\t\treturn pick\n'),
    ],
}


def scenario_id(index):
    return f"{'S' if index % 2 else 'R'}_{index // 2:03d}"


def opening(scenario, lines, profile, status, timeout, play=False, moves=False):
    ops = []
    error = None
    prompt = None
    entered = False
    observed_profile = False
    traced_text = None
    play_data = {"choices": [], "initialSeed": None, "seed": None}
    move_data = {"initialBoard": None, "moves": [], "moveBlocker": None}
    battle_seeds = []
    for line in lines:
        if line.startswith(PROFILE_MARKER):
            observed_profile = Path(line.removeprefix(PROFILE_MARKER)).resolve() == profile.resolve()
        elif line.startswith(("ERROR:", "SCRIPT ERROR:", "Parse Error:")):
            error = error or line
        elif match := ENTRY.match(line):
            if entered:
                prompt = {"kind": "transition", "next": match[1]}
                break
            entered = match[1] == scenario
        elif not entered:
            continue
        elif (match := BODY_OP.match(line)) and match[1] == scenario:
            ops.append([int(match[2]), int(match[3]), int(match[4]), match[5]])
            traced_text = None
        elif line.startswith(PROMPT_MARKER):
            prompt = json.loads(line.removeprefix(PROMPT_MARKER))
            if traced_text and prompt["kind"] in ("caption", "dialogue", "message"):
                tag, value = traced_text
                if tag in ("yes/no", "ok", "popup"):
                    prompt["kind"] = "message"
                elif ops and ops[-1][3] == "dialog3":
                    prompt["kind"] = "dialogue-three"
                prompt["text"] = value
            break
        elif play and line.startswith(PLAY_MARKER):
            kind, value = json.loads(line.removeprefix(PLAY_MARKER))
            if kind == "initialSeed":
                play_data[kind] = value
            elif kind == "seed":
                play_data[kind] = value
                battle_seeds.append(value)
            elif kind == "pictureClock":
                slot, now, frames = value
                play_data.setdefault(kind, []).append(
                    dict(afterOps=len(ops), slot=slot, now=now, frames=frames)
                )
            elif kind == "move":
                move_data["moves"].append(value)
            elif kind in ("initialBoard", "moveBlocker", "selectionExclusions", "staySlots"):
                move_data[kind] = value
            else:
                scene, section, pc = ops[-1][:3] if ops else (None, None, None)
                play_data["choices"].append(
                    dict(scene=scene, section=section, pc=pc, kind=kind, selected=value)
                )
        elif match := DONE.match(line):
            prompt = {"kind": "transition", "next": scenario_id(int(match[1]))}
            break
        elif line.startswith("== file done: back to the title"):
            prompt = {"kind": "transition", "next": "title"}
            break
        elif (match := TEXT.match(line)) and match[1] != "skip" and match[2].strip():
            traced_text = (match[1], match[2].strip())

    if timeout:
        error = error or f"Opening timed out after {timeout:g} seconds"
    elif not observed_profile:
        error = error or "The isolated Godot profile was not observed"
    elif not entered:
        error = error or "The starting scenario did not enter"
    elif status:
        error = error or f"Godot exited with status {status}"
    elif prompt is None:
        error = error or "Godot exited without an opening boundary"
    elif play and play_data["initialSeed"] is None:
        error = error or "The initial RNG state was not observed"
    elif play and any(seed != 1 + scenario_index(scenario) for seed in battle_seeds):
        error = error or "The battle did not use the deterministic autoplay seed"
    elif play and prompt["kind"] == "battle-player" and not battle_seeds:
        error = error or "The battle reseed was not observed"
    result = {"id": scenario, "ops": ops, "error": error, "prompt": prompt}
    if play:
        result.update(play_data)
    if moves:
        if move_data["initialBoard"] is None and not error:
            move_data["moveBlocker"] = "The scenario exited before a commandable player turn"
        elif prompt and prompt["kind"] == "transition" and not move_data["moveBlocker"]:
            move_data["moveBlocker"] = "The scenario exited during its sampled player turn"
        result.update(move_data)
    return result


def scenario_index(scenario):
    return 2 * int(scenario[2:]) + int(scenario.startswith("S"))


def run_opening(project, output, scenario, env, profile, timeout, play, moves, stay_slots):
    # Godot can persist user settings even on a debug start. Give every case an empty profile.
    if profile.exists():
        shutil.rmtree(profile)
    log = output / f"{scenario}.log"
    command = ["godot", "--headless", "--path", str(project), "--fixed-fps", "60"]
    case_env = {**env, "WG_START": str(scenario_index(scenario)), "WG_PARTY": PARTY, "WG_TRACE_OPS": "1",
                "WG_TRACE_TEXT": "1", "WG_ONEFILE": "1"}
    if play:
        case_env["WG_AUTO"] = "1"
    if moves:
        case_env["XINGAI_OPENINGS_MOVES"] = "1"
        if stay_slots:
            case_env["XINGAI_OPENINGS_STAY_SLOTS"] = ",".join(map(str, stay_slots))
    status = None
    expired = False
    with log.open("w") as stream:
        try:
            status = subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT,
                                    env=case_env, timeout=timeout, check=False).returncode
        except subprocess.TimeoutExpired:
            expired = True
    with log.open(errors="replace") as stream:
        lines = (line.rstrip("\r\n") for line in stream)
        result = opening(scenario, lines, profile, status, timeout if expired else None, play, moves)
    formatting = {"separators": (",", ":")} if play else {"indent": 2}
    (output / f"{scenario}.json").write_text(json.dumps(
        result, ensure_ascii=False, **formatting
    ) + "\n")
    return result["id"], result["error"]


def install_play_hooks(project):
    for script, replacements in PLAY_HOOKS.items():
        path = project / "src" / script
        body = path.read_text()
        for before, after in replacements:
            if body.count(before) != 1:
                raise ValueError(f"Reference source changed at {script}: {before!r}")
            body = body.replace(before, after, 1)
        path.write_text(body)


def capture_group(source, output, scenarios, worker, timeout, play, moves, stay_slots):
    with ExitStack() as stack:
        scratch = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="xingai-openings-")))
        project = scratch / "game"
        shutil.copytree(source, project, ignore=shutil.ignore_patterns(".godot"))
        name = f"XingaiOpenings-{uuid4().hex}"
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("WG_", "XINGAI_OPENINGS_"))}
        if sys.platform == "darwin":
            profile = Path.home() / "Library/Application Support" / name
        elif sys.platform.startswith("linux"):
            env["XDG_DATA_HOME"] = str(scratch / "user-data")
            env["XDG_CONFIG_HOME"] = str(scratch / "config")
            env["XDG_CACHE_HOME"] = str(scratch / "cache")
            profile = Path(env["XDG_DATA_HOME"]) / name
        else:
            raise RuntimeError("The isolated reference runner supports macOS and Linux")
        if profile.exists():
            raise FileExistsError(profile)
        stack.callback(shutil.rmtree, profile, ignore_errors=True)
        shutil.copy2(PROBE, project / PROBE.name)
        (project / "override.cfg").write_text(
            f'[application]\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="{name}"\n'
            f'\n[autoload]\nXingaiOpenings="*res://{PROBE.name}"\n'
        )
        if play:
            install_play_hooks(project)
        log = output / f"import-{worker}.log"
        with log.open("w") as stream:
            subprocess.run(["godot", "--headless", "--path", str(project), "--import"],
                           env=env, stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=180)
        return [run_opening(project, output, scenario, env, profile, timeout, play, moves, stay_slots)
                for scenario in scenarios]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot/game")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scenario", action="append")
    parser.add_argument("--play", action="store_true",
                        help="Use native autoplay through the first story wait, battle turn or file exit")
    parser.add_argument("--moves", action="store_true",
                        help="Replay one move and wait for every eighth commandable battle unit")
    parser.add_argument("--stay-slot", action="append", type=int, default=[],
                        help="For a single --moves scenario, retry a sampled slot by staying in place")
    parser.add_argument("--jobs", type=int, choices=(1, 2), default=2)
    parser.add_argument("--timeout", type=float, default=20)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    output = args.output.resolve()
    if output.is_relative_to(source.parent):
        parser.error("--output must be outside the reference checkout")
    available = sorted(path.stem for path in (source / "assets/scripts").glob("*.json")
                       if SCENARIO.fullmatch(path.stem) and (not args.moves or path.stem[0] == "S"))
    scenarios = list(dict.fromkeys(args.scenario or available))
    if not args.timeout > 0 or not scenarios or set(scenarios) - set(available):
        parser.error("Choose existing scenario IDs and a positive timeout")
    if args.stay_slot and (not args.moves or len(scenarios) != 1 or
                           any(slot not in range(250) for slot in args.stay_slot)):
        parser.error("--stay-slot needs one --moves scenario and a slot from 0 to 249")
    output.mkdir(parents=True, exist_ok=False)
    count = min(args.jobs, len(scenarios))
    with ThreadPoolExecutor(max_workers=count) as workers:
        batches = [workers.submit(capture_group, source, output, scenarios[i::count],
                                  i + 1, args.timeout, args.play or args.moves, args.moves, args.stay_slot)
                   for i in range(count)]
        results = [result for batch in batches for result in batch.result()]
    faults = [(scenario, error) for scenario, error in results if error]
    label = "move paths" if args.moves else "play paths" if args.play else "openings"
    print(f"Captured {len(results) - len(faults)} of {len(results)} {label} in {output}")
    for scenario, error in faults:
        print(f"{scenario} {error}", file=sys.stderr)
    return int(bool(faults))


if __name__ == "__main__":
    raise SystemExit(main())
