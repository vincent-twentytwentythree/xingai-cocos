"""Capture real player input from the supplied Godot project for local diagnostics."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from uuid import uuid4
import wave

if __package__:
    from .inventory import inventory
else:
    from inventory import inventory

ROOT = Path(__file__).resolve().parents[2]
ROUTES = {
    "accept": ("R_107", [0]),
    "decline": ("R_110", [1, 0, 0]),
    "decline-random": ("R_110", [1, 0, 0, 0, 0, 0, 0, 1]),
}
SCENARIO_REPLAYS = json.loads(Path(__file__).with_name("story-replays.json").read_text())
TRACE_OPTIONS = {name: "1" for name in ("WG_TRACE_OPS", "WG_TRACE_SEC", "WG_TRACE_TEXT")}
PROBE = Path(__file__).with_name("reference_player.gd")

PATCHES = {
    "main.gd": [
        ("\t_title_menu.visible = true\n\twhile true:",
         "\t_title_menu.visible = true\n\tXingaiCapture.title.call_deferred(_title_menu)\n\twhile true:"),
        ("\t\t\t0:\n\t\t\t\t_title_menu.visible = false",
         "\t\t\t0:\n\t\t\t\tXingaiCapture.record(\"title_selection\", {\"index\": i, \"action\": \"new_game\"})\n"
         "\t\t\t\t_title_menu.visible = false"),
        ("\t\tprint(\"== scenario %d: %s\" % [n, file])",
         "\t\tprint(\"== scenario %d: %s\" % [n, file])\n\t\tXingaiCapture.begin_scenario(file, n)"),
        ("\t\tif _abort_flow or stage == null:",
         "\t\tif XingaiCapture.complete:\n\t\t\treturn\n"
         "\t\tXingaiCapture.snapshot(\"scenario-exit\", {\"file\": file})\n"
         "\t\tif _abort_flow or stage == null:"),
    ],
    "story/story_stage.gd": [
        ("\tif not vm.load_script(file):\n\t\treturn",
         "\tif not vm.load_script(file):\n\t\treturn\n"
         "\tif XingaiCapture.script_loaded(file):\n\t\treturn"),
        ("\tvar r: int = await clicked_actor",
         "\tXingaiCapture.actor_wait.call_deferred(self)\n\tvar r: int = await clicked_actor"),
    ],
    "core/eex_vm.gd": [
        ("\tlast_section = k", "\tlast_section = k\n\tXingaiCapture.section(scene, k)"),
        ("\t\tif trace:\n\t\t\tprint(", "\t\tXingaiCapture.location[\"instruction\"] = pc\n"
         "\t\tif trace:\n\t\t\tprint("),
    ],
    "core/rules.gd": [
        ("\tif n < 2:\n\t\treturn 0\n\tvar s := (Mem.r32(SEED) *",
         "\tvar previous := Mem.r32(SEED)\n\tif n < 2:\n"
         "\t\tXingaiCapture.random_request(n, 0, previous, previous, false)\n"
         "\t\treturn 0\n\tvar s := (previous *"),
        ("\treturn ((s >> 16) & 0x7fff) % n", "\tvar value := ((s >> 16) & 0x7fff) % n\n"
         "\tXingaiCapture.random_request(n, value, previous, s, true)\n\treturn value"),
    ],
    "core/script_host.gd": [
        ("func ui_talk(pid: int, text: String, flags := 0x20) -> void:\n",
         "func ui_talk(pid: int, text: String, flags := 0x20) -> void:\n"
         "\tif not in_battle() and Windows66.pages(text, 3).is_empty():\n"
         "\t\tXingaiCapture.record(\"dialogue-speaker\", {\"speaker\": pid, \"style\": flags})\n"
         "\telse:\n"
         "\t\tXingaiCapture.wait_request(\"dialogue\", {\"speaker\": pid, \"text\": text, \"style\": flags})\n"),
        ("func ui_message(style: int, text: String) -> void:\n",
         "func ui_message(style: int, text: String) -> void:\n"
         "\tXingaiCapture.wait_request(\"message\", {\"text\": text, \"style\": style})\n"),
        ("\tvar i := await ui_choose(opts, pid)",
         "\tXingaiCapture.wait_request(\"choice\", {\"options\": opts, \"portrait\": pid, \"modal\": false, \"maximum\": 1})\n"
         "\tvar i := await ui_choose(opts, pid)"),
        ("\tchoice_result = i + 1\n", "\tchoice_result = i + 1\n"
         "\tXingaiCapture.snapshot(\"choice\", {\"row\": i, \"register\": choice_result, \"options\": opts})\n"),
        ("\tGame.record_item(iid)", "\tGame.record_item(iid)\n"
         "\tXingaiCapture.snapshot(\"grant\", {\"item\": iid, \"levelArgument\": lvl})"),
    ],
    "core/ext_command.gd": [
        ("\t\t\tMem.set_ev(4025, Rules.rand(field(n, 0)))",
         "\t\t\tMem.set_ev(4025, Rules.rand(field(n, 0)))\n\t\t\tXingaiCapture.random_committed()\n"
         "\t\t\tif XingaiCapture.complete:\n\t\t\t\tawait host.get_tree().process_frame"),
    ],
    "ui/video_layer.gd": [
        ("\t_player.play()\n", "\t_player.play()\n\tXingaiCapture.watch_movie(name, _player)\n"),
    ],
    "ui/choice_win66.gd": [
        ("\tvar r: int = await picked", "\tXingaiCapture.choice.call_deferred(self)\n\tvar r: int = await picked"),
    ],
    "ui/sys_dialog66.gd": [
        ("\tvar r: Variant = await done\n\treturn bool(r)",
         "\tXingaiCapture.system_dialog.call_deferred(self)\n\tvar r: Variant = await done\n\treturn bool(r)"),
    ],
    "ui/win66.gd": [
        ("var _clip := Rect2()", "var _clip := Rect2()\nvar capture_frame := Rect2()"),
        ("func frame_window(r: Rect2, dove := false) -> void:\n",
         "func frame_window(r: Rect2, dove := false) -> void:\n\tcapture_frame = r\n"),
        ("\tvar clicks := Game.clicks", "\tXingaiCapture.confirm_at.call_deferred(self, \"reveal_text\")\n"
         "\tvar clicks := Game.clicks"),
        ("\tif Text66.click_mode() or Text66.speed() >= 3:\n", "\tif Text66.click_mode() or Text66.speed() >= 3:\n"
         "\t\tXingaiCapture.confirm_at.call_deferred(self, \"advance_text\")\n"),
        ("\tvar t := 0.0\n\twhile t < rounds", "\tXingaiCapture.confirm_at.call_deferred(self, \"advance_text\")\n"
         "\tvar t := 0.0\n\twhile t < rounds"),
    ],
    "ui/game_ui.gd": [
        ("\tText66.trace(\"caption\", text)\n",
         "\tXingaiCapture.wait_request(\"caption\", {\"text\": text, \"x\": a1, \"y\": a2, \"style\": a3})\n"
         "\tText66.trace(\"caption\", text)\n"),
        ("\twhile Game.clicks == n and not Game.skip_held():",
         "\tXingaiCapture.confirm_at.call_deferred(_cap if is_instance_valid(_cap) else self, \"advance_popup\")\n"
         "\twhile Game.clicks == n and not Game.skip_held():"),
        ("\tvar t := 0.0\n\twhile t < rounds", "\tXingaiCapture.confirm_at.call_deferred(self, \"advance_text\")\n"
         "\tvar t := 0.0\n\twhile t < rounds"),
    ],
}

REPLAY_PATCHES = {
    "ui/game_ui.gd": [
        ("\tif a3 != 0:\n\t\t_cap.mouse_filter = Control.MOUSE_FILTER_STOP",
         "\tif a3 == 0:\n\t\tXingaiCapture.measure_window(_cap, Vector2.ZERO, true)\n"
         "\tif a3 != 0:\n\t\t_cap.mouse_filter = Control.MOUSE_FILTER_STOP"),
    ],
    "story/story_stage.gd": [
        ("\tMem.w32(0x4ae4c0, 1)\n\treturn true",
         "\tMem.w32(0x4ae4c0, 1)\n\tXingaiCapture.snapshot(\"sortie\")\n\treturn true"),
    ],
    "battle/battle_stage.gd": [
        ("\tif not vm.load_script(file):\n\t\treturn",
         "\tif not vm.load_script(file):\n\t\treturn\n"
         "\tif XingaiCapture.script_loaded(file):\n\t\treturn"),
    ],
    "core/script_host.gd": [
        ("\treturn not lst.is_empty()\n\n\n## 0x06",
         "\tXingaiCapture.sortie_result(lst, forced, maxn, param, maxn != count and param == 1)\n"
         "\treturn not lst.is_empty()\n\n\n## 0x06"),
    ],
    "core/ext_command.gd": [
        ("\tvar sel: Array = await host.ui_choice_modal(opts, a != 0, b)",
         "\tvar maximum := 1 if a == 0 else (mini(b, opts.size()) if b > 0 else opts.size())\n"
         "\tXingaiCapture.wait_request(\"choice\", {\"options\": opts, \"portrait\": null, \"modal\": true, \"maximum\": maximum})\n"
         "\tvar sel: Array = await host.ui_choice_modal(opts, a != 0, b)"),
        ("\t\t\tMem.set_ev(int(i), 1)\n\n\n# ----",
         "\t\t\tMem.set_ev(int(i), 1)\n"
         "\tXingaiCapture.snapshot(\"choice\", {\"selected\": sel, \"register\": host.choice_result})\n\n\n# ----"),
    ],
    "ui/sys_dialog66.gd": [
        ("\tvar r: Variant = await done\n\treturn r",
         "\tXingaiCapture.setup_options.call_deferred(self)\n\tvar r: Variant = await done\n\treturn r"),
    ],
}


def patch(path, replacements):
    code = path.read_text()
    for anchor, updated in replacements:
        if code.count(anchor) != 1:
            raise ValueError(f"Reference source changed at {path.name}: {anchor!r}")
        code = code.replace(anchor, updated, 1)
    path.write_text(code)


def checksum_tree(root, excluded=()):
    if not root.exists():
        return None
    result = sha256()
    for path in sorted(root.rglob("*")):
        key = path.relative_to(root)
        if any(part in excluded for part in key.parts):
            continue
        if path.is_symlink():
            data = os.readlink(path).encode()
        elif path.is_file():
            data = path.read_bytes()
        else:
            continue
        result.update(key.as_posix().encode() + b"\x00" + sha256(data).digest())
    return result.hexdigest()


def decode_output(raw):
    from compare import normalize_godot

    runtime = []
    diagnostic = []
    for line in raw.splitlines():
        if line.startswith("@@XINGAI_DIAGNOSTIC "):
            diagnostic.append(json.loads(line.removeprefix("@@XINGAI_DIAGNOSTIC ")))
        elif line.startswith(("== ", "[R_", "[S_", "  [", "round ", "@@XINGAI ")):
            runtime.append(line)
    return normalize_godot(runtime), diagnostic


def verify_player_trace(checkpoints, diagnostic, branch, profile, scenario=None):
    def events(kind):
        return [row["data"] for row in checkpoints if row["kind"] == kind]

    plan = SCENARIO_REPLAYS.get(scenario)
    destination, rows = ROUTES[plan.get("canonicalRoute", branch) if plan else branch]
    expected_entries = ["R_000", "R_001", "R_150", destination]
    if scenario:
        destination, extra_rows = plan["destination"], plan["choices"]
        if plan.get("canonicalRoute"):
            expected_entries[-1] = destination
            rows = extra_rows
        else:
            expected_entries.append(destination)
            rows = rows + extra_rows
    entries = [row for row in checkpoints if row["kind"] == "state"
               and row["data"]["checkpoint"] == "scenario-entry"]
    if [row["scenario"] for row in entries] != expected_entries:
        raise ValueError(f"Unexpected player route to {destination}")
    inputs = events("input")
    if [row["action"] for row in inputs[:2]] != ["new_game_hover", "new_game"]:
        raise ValueError("New Game input was not observed")
    if events("title_selection") != [{"action": "new_game", "index": 0}]:
        raise ValueError("New Game selection was not observed")
    choices = [row["row"] for row in inputs if row["action"] in ("choice", "setup-option")]
    choice_results = [row["details"]["register"] for row in events("state")
                      if row["checkpoint"] == "choice"]
    if choices != rows or choice_results != [row + 1 for row in rows]:
        raise ValueError(f"Unexpected choices or registers: {choices}, {choice_results}")
    if events("destination_entry") != [{"destination": destination, "scriptLoaded": True}]:
        raise ValueError("Destination script did not load")
    if scenario == "R_107":
        if sum(row["action"] == "sortie-open" for row in inputs) != 1:
            raise ValueError("Expected one camp toolbar click")
        if events("sortie-result") != [
            {"selected": [157], "forced": [157], "maximum": 1, "parameter": 1, "showedDialog": False}
        ]:
            raise ValueError(f"Unexpected camp sortie: {events('sortie-result')}")
    complete = events("capture_complete")
    if len(complete) != 1 or complete[0]["destination"] != destination:
        raise ValueError("Capture ended at the wrong destination")
    if not events("movie_finish") or events("movie_finish")[0] != {"name": "logo", "natural": True}:
        raise ValueError("Logo did not complete normally")
    randoms = [row for row in events("random") if row["consumed"]]
    if [row["ordinal"] for row in randoms] != list(range(1, len(randoms) + 1)):
        raise ValueError("Random draws are out of order")
    if branch == "decline-random":
        commits = [row["details"]["value"] for row in events("state") if row["checkpoint"] == "random-commit"]
        if len(randoms) < 2 or commits != [row["value"] for row in randoms]:
            raise ValueError("Missing random draws or mismatching script register")
    if events("forced_skip"):
        raise ValueError("Reference reported a forced skip")
    metrics = {row["data"]["label"]: row["data"] for row in diagnostic if row["kind"] == "audio_mix"}
    if not {"logo", "title", "title-hover"}.issubset(metrics):
        raise ValueError("Incomplete audio capture")
    if any(metrics[name]["peak"] <= 0 or metrics[name]["frames"] <= 0
           for name in ("logo", "title", "title-hover")):
        raise ValueError("Missing signal in archived audio output")
    environments = [row["data"] for row in diagnostic if row["kind"] == "environment"]
    if len(environments) != 1 or Path(environments[0]["profile"]).resolve() != profile.resolve():
        raise ValueError("Godot ran outside the isolated profile")
    if environments[0]["audio"].lower() == "dummy":
        raise ValueError("Godot used dummy audio")
    return entries[0]["data"]["state"], inputs


def verify_archives(output, checkpoints, diagnostic):
    frames = {entry["data"]["label"] for entry in diagnostic if entry["kind"] == "frame"}
    if not {"logo", "title", "title-hover"}.issubset(frames):
        raise ValueError("Missing title frames")
    for label in frames:
        if (output / f"{label}.png").read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError(f"Invalid archived frame: {label}")
    for entry in diagnostic:
        if entry["kind"] != "audio_mix":
            continue
        data = entry["data"]
        with wave.open(str(output / f"{data['label']}.wav")) as wav:
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()) != (
                2, 2, data["sampleRate"], data["frames"],
            ):
                raise ValueError(f"Audio archive differs from captured format: {data['label']}")
    for row in checkpoints:
        if row["kind"] == "state":
            state = row["data"]["state"]
            payload = (output / state["memoryDump"]).read_bytes()
            if sha256(payload).hexdigest() != state["memoryDigest"]:
                raise ValueError(f"State dump digest mismatch: {state['memoryDump']}")


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def git_state(source):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=source, text=True).strip()
    return {"revision": git("rev-parse", "HEAD"), "changes": git("status", "--porcelain")}


def run_player(work, output, branch, environment, profile, identity, scenario=None, entry_save=None):
    output.mkdir()
    options = {
        **environment, **TRACE_OPTIONS, "XINGAI_CAPTURE_OUTPUT": str(output),
        "XINGAI_CAPTURE_ROUTE": branch,
    }
    if scenario:
        plan = SCENARIO_REPLAYS[scenario]
        options.update(XINGAI_CAPTURE_SCENARIO=scenario, XINGAI_CAPTURE_DESTINATION=plan["destination"],
                       XINGAI_CAPTURE_CHOICES=json.dumps(plan["choices"]))
    if entry_save:
        options["XINGAI_CAPTURE_ENTRY_SAVE"] = entry_save
    log = output / "godot.log"
    with log.open("w") as stream:
        proc = subprocess.run(["./run_game.sh", "--max-fps", "60"], cwd=work, env=options,
                              stdout=stream, stderr=subprocess.STDOUT, timeout=180)
    raw = log.read_text()
    diagnostics = [line for line in raw.splitlines()
                   if re.search(r"(?:SCRIPT ERROR|ERROR:|@@XINGAI_DIAGNOSTIC .*failure)", line)]
    if proc.returncode != 0 or diagnostics:
        raise RuntimeError(f"Godot capture failed ({proc.returncode}) at {log}: "
                           + "\n".join(diagnostics[:8] or raw.splitlines()[-8:]))
    checkpoints, evidence = decode_output(raw)
    initial, inputs = verify_player_trace(checkpoints, evidence, branch, profile, scenario)
    verify_archives(output, checkpoints, evidence)
    envelope = {
        "version": 1, "sourceRevision": identity["revision"], "inventoryDigest": identity["digest"],
        "route": branch, "initialState": initial, "inputs": inputs, "checkpoints": checkpoints,
        "options": TRACE_OPTIONS, "forcedSkips": [],
    }
    write_json(output / "trace.json", envelope)
    write_json(output / "diagnostics.json", evidence)
    return envelope


def capture_player(source, output, scenario=None, entry_route=None):
    source = source.resolve(strict=True)
    output = output.resolve()
    if output.is_relative_to(source):
        raise ValueError("Reference output must be outside the source checkout")
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        raise FileExistsError(f"Choose a fresh capture directory: {output}")
    source_before = git_state(source)
    manifest = inventory(source / "game/assets")
    expected_digest = json.loads((ROOT / ".xingai/inventory.json").read_text())["digest"]
    if manifest["digest"] != expected_digest:
        raise ValueError("Inventory digest changed. Regenerate the inventory first.")
    project_checksum = checksum_tree(source / "game", excluded=(".godot",))
    profile_parent = Path.home() / "Library/Application Support/Godot/app_userdata"
    project_name = re.search(r'^config/name="([^"]+)"$', (source / "game/project.godot").read_text(), re.M)[1]
    player_profile = profile_parent / project_name
    player_checksum = checksum_tree(player_profile)
    clean = {key: value for key, value in os.environ.items() if not key.startswith(("WG_", "XINGAI_CAPTURE_"))}
    identity = {**source_before, "digest": expected_digest,
                "godot": subprocess.check_output(["godot", "--version"], text=True).strip()}

    with ExitStack() as stack:
        work = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="xingai-reference-")))
        shutil.copy2(source / "run_game.sh", work)
        shutil.copytree(source / "game", work / "game", ignore=shutil.ignore_patterns(".godot"))
        name = f"XingaiCapture-{uuid4().hex}"
        profile = profile_parent / name
        if profile.exists():
            raise FileExistsError(profile)
        stack.callback(shutil.rmtree, profile, ignore_errors=True)
        project = work / "game/project.godot"
        game_autoload = 'Game="*res://src/core/game.gd"'
        patch(project, [(f'config/name="{project_name}"', f'config/name="{name}"'),
                        (game_autoload, game_autoload + '\nXingaiCapture="*res://reference_player.gd"')])
        shutil.copy2(PROBE, work / "game/reference_player.gd")
        for key, replacements in PATCHES.items():
            patch(work / "game/src" / key, replacements)
        if scenario:
            for key, replacements in REPLAY_PATCHES.items():
                patch(work / "game/src" / key, replacements)

        spool = Path(tempfile.mkdtemp(prefix=".player-", dir=output.parent))
        print("Staging player capture in", spool, flush=True)
        import_log = spool / "import.log"
        with import_log.open("w") as stream:
            subprocess.run(["godot", "--headless", "--path", "game", "--import"], cwd=work,
                           env=clean, stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=140)
        import_errors = [line for line in import_log.read_text().splitlines()
                         if "ERROR:" in line and not line.startswith("WARNING:")]
        if import_errors:
            raise RuntimeError("Godot import failed:\n" + "\n".join(import_errors[:12]))

        summary = {}
        plan = SCENARIO_REPLAYS.get(scenario)
        routes = [(plan["route"], plan["destination"])] if plan else [
            (branch, destination) for branch, (destination, _) in ROUTES.items()
            if entry_route is None or branch == entry_route
        ]
        for branch, destination in routes:
            save = destination if entry_route else None
            first = run_player(work, spool / branch, branch, clean, profile, identity, scenario, save)
            shutil.rmtree(profile, ignore_errors=True)
            repeated = run_player(work, spool / f"{branch}-repeat", branch, clean, profile, identity, scenario, save)
            shutil.rmtree(profile, ignore_errors=True)
            if first != repeated:
                from compare import compare_traces
                raise ValueError(f"Repeated player path differs: {compare_traces(first, repeated)}")
            randoms = [row for row in first["checkpoints"] if row["kind"] == "random"]
            summary[branch] = {"destination": destination, "inputs": len(first["inputs"]),
                               "checkpoints": len(first["checkpoints"]),
                               "randomDraws": sum(row["data"]["consumed"] for row in randoms)}
            print(branch, summary[branch], flush=True)
        if (git_state(source) != source_before
                or checksum_tree(source / "game", excluded=(".godot",)) != project_checksum):
            raise RuntimeError("Source checkout changed during capture")
        if checksum_tree(player_profile) != player_checksum:
            raise RuntimeError("Original player profile changed during capture")
        entry_proof = {}
        if entry_route:
            folder = spool / entry_route
            entry_proof = {"source": source_before, "traceSha256": sha256((folder / "trace.json").read_bytes()).hexdigest(),
                           "nativeSave": {name: sha256((folder / name).read_bytes()).hexdigest()
                                          for name in ("autosave.json", "autosave.info.json")}}
        write_json(spool / "capture.json", {
            **identity, "sourceVerified": True, "playerProfileVerified": True, "routes": summary,
            "sourceFileDigest": project_checksum, "playerProfileDigest": player_checksum,
            **entry_proof,
        })
        spool.rename(output)
    print("Captured player opening routes in", output)
