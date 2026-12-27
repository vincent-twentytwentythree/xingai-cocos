"""Capture the supplied Godot S_107 city battle using its ordinary player controls.

A successful run writes capture.json and one JSON Lines file per replay. The
first record defines the fields in each unit row. Deployment contains the full
roster; later battle events contain changed rows only. A row with only a slot
clears that slot. The round is one-based and phase codes 0, 1 and 2 are player,
ally and enemy. Battle events store the cumulative RNG draw count and current state.
"""
import argparse
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4

if __package__:
    from .reference_player import PATCHES, PROBE, ROOT, checksum_tree, git_state, patch, write_json
else:
    from reference_player import PATCHES, PROBE, ROOT, checksum_tree, git_state, patch, write_json

CITY_PROBE = Path(__file__).with_suffix(".gd")
# Keep simulation steps fixed while avoiding a display-refresh limit in the offline replay.
PLAYBACK = ["--fixed-fps", "30", "--max-fps", "120", "--disable-vsync"]
CITY_PATCHES = {
    "core/script_host.gd": [
        ("\treturn not lst.is_empty()\n\n\n## 0x06",
         "\tXingaiCapture.record(\"sortie-result\", {\"selected\": lst, \"forced\": forced,"
         " \"maximum\": maxn, \"parameter\": param, \"showedDialog\": maxn != count and param == 1})\n"
         "\treturn not lst.is_empty()\n\n\n## 0x06"),
    ],
    "ui/sys_dialog66.gd": [
        ("\tvar r: Variant = await done\n\treturn r",
         "\tXingaiCapture.setup_options.call_deferred(self)\n\tvar r: Variant = await done\n\treturn r"),
    ],
    "ui/dialog_box.gd": [
        ("\tawait advanced", "\tXingaiCapture.battle_dialog.call_deferred(self)\n\tawait advanced"),
    ],
    "ui/choice_menu.gd": [
        ("\tvar r: int = await chosen",
         "\tXingaiCapture.command_menu.call_deferred(self)\n\tvar r: int = await chosen"),
    ],
    "battle/battle_input.gd": [
        ("\t\tidle = true\n\t\tvar r := await _click()",
         "\t\tidle = true\n\t\tXingaiCapture.player_idle.call_deferred(st)\n\t\tvar r := await _click()"),
        ("\tvar c := Vector2i(0xff, 0xff)\n\twhile why == -1",
         "\tvar c := Vector2i(0xff, 0xff)\n"
         "\tXingaiCapture.player_stay.call_deferred(st, u, reach, why)\n\twhile why == -1"),
        ("\t\t\t4: u.flags = u.flags | 6",
         "\t\t\t4:\n\t\t\t\tu.flags = u.flags | 6\n"
         "\t\t\t\tXingaiCapture.battle_event(st, \"player-wait\", {\"slot\": u.slot})"),
    ],
    "battle/battle_stage.gd": [
        ("\tRules.srand(_battle_seed())",
         "\tvar capture_seed := 1 + Game.scenario\n\tRules.srand(capture_seed)\n"
         "\tXingaiCapture.record(\"battle-seed\", {\"seed\": capture_seed, \"map\": id})"),
        ("\t\tawait battle_loop()", "\t\tXingaiCapture.battle_event(self, \"deployment\")\n\t\tawait battle_loop()\n"
         "\t\tXingaiCapture.battle_event(self, \"battle-loop-exit\", {\"result\": result, \"vmScene\": vm.scene})"),
        ("\t\tawait input.player_phase(resume)", "\t\tXingaiCapture.battle_event(self, \"player-ready\")\n"
         "\t\tawait input.player_phase(resume)\n\t\tXingaiCapture.battle_event(self, \"player-end\")"),
        ("\t\t\tphase = PH_ENEMY", "\t\t\tphase = PH_ENEMY\n\t\t\tXingaiCapture.battle_event(self, \"phase-start\")"),
        ("\t\t\tphase = PH_FRIEND", "\t\t\tphase = PH_FRIEND\n\t\t\tXingaiCapture.battle_event(self, \"phase-start\")"),
        ("\t\tvar lo := 0 if ph == 0 else 60",
         "\t\tXingaiCapture.battle_event(self, \"phase-ready\")\n\t\tvar lo := 0 if ph == 0 else 60"),
        ("\t\t\t\t\tawait ai.act(u)", "\t\t\t\t\tXingaiCapture.battle_event(self, \"ai-start\","
         " {\"slot\": u.slot, \"order\": k, \"pass\": pass_no})\n\t\t\t\t\tawait ai.act(u)"),
        ("\t\t\t\t\tawait post_action()", "\t\t\t\t\tawait post_action()\n"
         "\t\t\t\t\tXingaiCapture.battle_event(self, \"ai-end\", {\"slot\": u.slot})"),
        ("\n\t\tMem.w8(0x500c47, 2)", "\n\t\tMem.w8(0x500c47, 2)\n\t\tXingaiCapture.battle_event(self, \"phase-end\")"),
        ("\t\tphase = PH_PLAYER", "\t\tphase = PH_PLAYER\n\t\tXingaiCapture.battle_event(self, \"phase-start\")"),
        ("\tawait ResultPanel.show(self,", "\tXingaiCapture.battle_event(self, \"effect\", "
         "{\"slot\": u.slot, \"effectKind\": kind, \"hpLoss\": hp_loss, \"mpLoss\": mp_loss,"
         " \"expGain\": exp_gain, \"weaponExp\": wexp, \"armourExp\": aexp})\n\tawait ResultPanel.show(self,"),
        ("func remove_unit(u: BUnit, silent: bool, anim := false) -> void:\n",
         "func remove_unit(u: BUnit, silent: bool, anim := false) -> void:\n"
         "\tXingaiCapture.battle_event(self, \"remove-unit\", {\"slot\": u.slot})\n"),
        ("func _battle_end(bonus: int) -> void:\n", "func _battle_end(bonus: int) -> void:\n"
         "\tXingaiCapture.battle_event(self, \"battle-result\", {\"result\": result, \"bonus\": bonus, \"vmScene\": vm.scene})\n"),
    ],
    "battle/battle_actions.gd": [
        ("func move_unit(u: BUnit, path: Array[Vector2i]) -> bool:\n",
         "func move_unit(u: BUnit, path: Array[Vector2i]) -> bool:\n"
         "\tXingaiCapture.battle_event(st, \"walk\", {\"slot\": u.slot, \"path\": XingaiCapture.cells(path)})\n"),
        ("func attack(a: BUnit, t: BUnit, check_pre := true) -> void:\n",
         "func attack(a: BUnit, t: BUnit, check_pre := true) -> void:\n"
         "\tXingaiCapture.battle_event(st, \"attack\", {\"slot\": a.slot, \"target\": t.slot})\n"),
    ],
    "battle/battle_strategy.gd": [
        ("func _dispatch(s: int, caster: BUnit, preset: int) -> bool:\n",
         "func _dispatch(s: int, caster: BUnit, preset: int) -> bool:\n"
         "\tXingaiCapture.battle_event(st, \"cast\", {\"slot\": caster.slot,"
         " \"cell\": [_cell.x, _cell.y], \"presetTarget\": preset, \"strategy\": s})\n"),
    ],
}

def run(source, output, repeat, *, probe=CITY_PROBE, hooks=CITY_PATCHES, verifier=None,
        variables=None, keep_logs=False, repeat_rows=None, playback=PLAYBACK, playback_timeout=600,
        extra_probes=(), profile_files=None, expected_source=None):
    verifier = verifier or verify_trace
    source = source.resolve(strict=True)
    output = output.resolve()
    if output.is_relative_to(source):
        raise ValueError("Reference output must be outside the source checkout")
    output.mkdir(parents=True, exist_ok=False)
    source_state = git_state(source)
    source_digest = checksum_tree(source / "game", excluded=(".godot",))
    if expected_source is not None and expected_source != (source_state, source_digest):
        raise ValueError("Supplied Godot project differs from the verified predecessor")
    config = source / "game/project.godot"
    name = re.search(r'^config/name="([^"]+)"$', config.read_text(), re.M)[1]
    isolated_name = f"XingaiBattleCapture-{uuid4().hex}"
    mac = sys.platform == "darwin"
    if mac:
        profile_home = Path.home() / "Library/Application Support/Godot/app_userdata"
    else:
        profile_home = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "godot/app_userdata"
    player_profile = profile_home / name
    player_digest = checksum_tree(player_profile)
    clean = {key: value for key, value in os.environ.items()
             if not key.startswith(("WG_", "XINGAI_CAPTURE_"))}
    with tempfile.TemporaryDirectory(prefix="xingai-city-") as directory:
        work = Path(directory)
        project = work / "game"
        shutil.copytree(source / "game", project, ignore=shutil.ignore_patterns(".godot", "export"))
        autoload = 'Game="*res://src/core/game.gd"'
        patch(project / "project.godot", [(f'config/name="{name}"', f'config/name="{isolated_name}"'),
              (autoload, autoload + f'\nXingaiCapture="*res://{probe.name}"')])
        shutil.copy2(PROBE, project / "reference_player.gd")
        shutil.copy2(CITY_PROBE, project / CITY_PROBE.name)
        if probe != CITY_PROBE:
            shutil.copy2(probe, project / probe.name)
        for dependency in extra_probes:
            shutil.copy2(dependency, project / dependency.name)
        for hook_set in (PATCHES, hooks):
            for key, replacements in hook_set.items():
                patch(project / "src" / key, replacements)
        # These variables isolate user:// on Linux. macOS uses the unique project name.
        clean["XDG_DATA_HOME"] = str(work / "user-data")
        version = subprocess.check_output(["godot", "--version"], text=True).strip()
        profile = (profile_home if mac else work / "user-data/godot/app_userdata") / isolated_name
        try:
            run_godot(project, output / "import.log", clean, ["--headless", "--import"], 180)
            summary = {}
            for i in range(repeat):
                trace = output / f"trace-{i + 1}.jsonl"
                env = {**clean, **(variables or {}), "XINGAI_CAPTURE_OUTPUT": str(trace),
                       "XINGAI_CAPTURE_PROFILE": isolated_name}
                try:
                    if profile_files:
                        profile.mkdir(parents=True, exist_ok=True)
                        for name, path in profile_files.items():
                            with path.open("rb") as original, (profile / name).open("xb") as staged:
                                shutil.copyfileobj(original, staged)
                    run_godot(project, output / f"run-{i + 1}.log", env, playback, playback_timeout)
                    result = verifier(trace)
                finally:
                    if profile.exists():
                        shutil.rmtree(profile)
                    shutil.rmtree(work / "user-data", ignore_errors=True)
                first_trace = output / "trace-1.jsonl"
                if i and trace.read_bytes() != first_trace.read_bytes():
                    if repeat_rows is None or repeat_rows(trace) != repeat_rows(first_trace):
                        raise RuntimeError(f"Repeated battle trace diverged. Compare {trace} to trace-1.jsonl")
                summary = result
        finally:
            if profile.exists():
                shutil.rmtree(profile)
            if (git_state(source) != source_state
                    or checksum_tree(source / "game", excluded=(".godot",)) != source_digest):
                raise RuntimeError("Source checkout changed during capture")
            if checksum_tree(player_profile) != player_digest:
                raise RuntimeError("Original player profile changed during capture")
    trace_digest = sha256((output / "trace-1.jsonl").read_bytes()).hexdigest()
    run_digests = ({"traceRunSha256": [sha256((output / f"trace-{i + 1}.jsonl").read_bytes()).hexdigest()
                                      for i in range(repeat)]} if repeat_rows is not None else {})
    write_json(output / "capture.json", {"version": 1, "godot": version, "source": source_state,
               "sourceFileDigest": source_digest, "playerProfileVerified": True, "matchingRuns": repeat,
               "traceSha256": trace_digest, "godotArguments": playback, **run_digests, **summary})
    if not keep_logs:
        (output / "import.log").unlink()
        for i in range(repeat):
            (output / f"run-{i + 1}.log").unlink()
    print(json.dumps(summary, ensure_ascii=False), flush=True)


def run_godot(project, log, environment, options, timeout):
    print(f"Godot log: {log}", flush=True)
    with log.open("w") as stream:
        result = subprocess.run(["godot", "--path", str(project), *options], env=environment,
                                stdout=stream, stderr=subprocess.STDOUT, timeout=timeout)
    errors = [line for line in log.read_text().splitlines()
              if "SCRIPT ERROR" in line or line.startswith(("ERROR:", "CAPTURE FAILED"))]
    if result.returncode or errors:
        raise RuntimeError(f"Godot failed ({result.returncode}) in {log}\n" + "\n".join(errors[:8]))


def verify_trace(trace):
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    kinds = Counter(row["kind"] for row in rows)
    entries = [row["scenario"] for row in rows if row["kind"] == "scenario-entry"]
    if entries != ["R_000", "R_001", "R_150", "R_107", "S_107", "R_107"]:
        raise ValueError(f"Unexpected scenario route: {entries}")
    sortied = [row["data"] for row in rows if row["kind"] == "sortie-result"
               and row["scenario"] == "R_107" and row["data"]["parameter"] == 1]
    if len(sortied) != 1 or sortied[0]["selected"] != [157]:
        raise ValueError(f"Camp sortie did not retain the expected character: {sortied}")
    if [row["data"] for row in rows if row["kind"] == "battle-seed"] != [{"seed": 216, "map": 108}]:
        raise ValueError("The expected city map and RNG seed were not loaded")
    expected_choices = ["遊玩兵種大對決", "其他", "凌霄、月霄、春霄", "月霄先攻", "城內", "110級", "開啟集氣模式"]
    selected = [row["data"]["details"] for row in rows
                if row["kind"] == "input" and row["data"]["action"] in ("choice", "setup-option")]
    labels = [re.sub(r"\[C[0-9A-Fa-f]{2}([^\]]*)\]", r"\1", data["options"][data["row"]].split(".", 1)[-1])
              for data in selected]
    if labels[:7] != expected_choices or [data["row"] for data in selected[7:]] != [1, 1, 0]:
        raise ValueError(f"Unexpected city choices: {labels}")
    draw_counts = [row["data"]["rngDraws"] for row in rows if "rngDraws" in row["data"]]
    if not draw_counts or draw_counts != sorted(draw_counts) or draw_counts[-1] == 0:
        raise ValueError("Battle RNG draws are missing or out of order")
    if [row["data"] for row in rows if row["kind"] == "title_selection"] != [
        {"action": "new_game", "index": 0},
    ]:
        raise ValueError("New Game was not selected through the title")
    if not {"battle-seed", "deployment", "player-ready", "player-wait", "player-end",
            "ai-start", "ai-end", "phase-start", "phase-end", "battle-loop-exit"}.issubset(kinds):
        raise ValueError(f"Missing required battle events: {kinds}")
    outcome = [{key: value for key, value in row["data"].items() if key != "units"} for row in rows
               if row["kind"] == "battle-loop-exit"]
    if (len(outcome) != 1 or outcome[0]["result"] != 2 or outcome[0]["vmScene"] < 2
            or rows[-1]["kind"] != "aftermath-ready"):
        raise ValueError(f"Battle did not reach the victory aftermath: {outcome}")
    deployment = next(row["data"]["units"] for row in rows if row["kind"] == "deployment")
    player_phases = [row["data"]["round"] for row in rows if row["kind"] == "player-ready"]
    if not any(row["kind"] == "phase-end" and row["data"]["round"] == 1
               and row["data"]["phase"] == 1 for row in rows):
        raise ValueError("First ally phase did not finish")
    aftermath = next(row for row in reversed(rows) if row["kind"] == "scenario-entry")
    return {"events": len(rows), "eventCounts": dict(kinds), "result": outcome[0], "scenarios": entries,
            "aftermath": {"file": aftermath["scenario"], "scene": rows[-1]["scene"],
                          "gold": aftermath["data"]["gold"]},
            "selectedOptions": labels, "campSortie": sortied[0],
            "deployedUnits": sum(unit[4] == 2 for unit in deployment),
            "playerRounds": player_phases, "randomDraws": draw_counts[-1]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot",
                        help="Godot checkout containing game/project.godot")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeat", type=int, choices=(1, 2), default=2)
    args = parser.parse_args()
    run(args.source, args.output, args.repeat)
