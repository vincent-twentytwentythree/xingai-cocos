"""Capture the opening in a disposable copy and a unique Godot profile."""
import argparse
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

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".xingai/reference"
ROUTES = {
    "accept": ("", "R_107"),
    "decline": ("兵種大對決", "R_110"),
}


def compare(left, right):
    """Keep the instruction context even if the differing event is a side effect."""
    location = "boot"
    for index, (a, b) in enumerate(zip(left, right)):
        if a.startswith(("[R_", "[S_")):
            location = a.split("]", 1)[0] + "]"
        if a != b:
            raise ValueError(f"Event {index} at {location} differs: {a} != {b}")
    if len(left) != len(right):
        raise ValueError(f"Trace lengths differ at {location}: {len(left)} != {len(right)}")


def validate_route(events, destination):
    scenes = [e.split(": ")[-1] for e in events if e.startswith("== scenario ")]
    if scenes != ["R_000", "R_001", "R_150", destination]:
        raise ValueError(f"Unexpected route to {destination}: {scenes}")
    if not any(e.strip().startswith("[menu]") for e in events):
        raise ValueError("Opening choice was not reached")


def capture(source):
    source = source.resolve(strict=True)
    clean = {k: v for k, v in os.environ.items() if not k.startswith("WG_")}
    OUT.parent.mkdir(exist_ok=True)
    with ExitStack() as stack:
        scratch = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        work = scratch / "copy"
        work.mkdir()
        shutil.copy2(source / "run_game.sh", work)
        shutil.copytree(source / "game", work / "game", ignore=shutil.ignore_patterns(".godot"))
        project = work / "game/project.godot"
        name = "XingaiTest-" + uuid4().hex
        project.write_text(re.sub(r'^config/name=.*$', f'config/name="{name}"', project.read_text(), flags=re.M))
        if f'config/name="{name}"' not in project.read_text():
            raise ValueError("Could not isolate game profile")
        profile = Path.home() / "Library/Application Support/Godot/app_userdata" / name
        if profile.exists():
            raise FileExistsError(profile)
        stack.callback(shutil.rmtree, profile, ignore_errors=True)
        subprocess.run(["godot", "--headless", "--path", "game", "--import"], cwd=work,
                       env=clean, stdout=subprocess.DEVNULL, check=True, timeout=120)
        warnings = set()

        def run(args, **options):
            proc = subprocess.run(["./run_game.sh", *args], cwd=work, env={**clean, **options},
                                  capture_output=True, text=True, timeout=60, check=True)
            if "ERROR:" in proc.stderr or "SCRIPT ERROR" in proc.stderr:
                raise RuntimeError(proc.stderr[:1000])
            warnings.update(line for line in proc.stderr.splitlines() if "WARNING:" in line)
            return proc.stdout

        def trace(avoid):
            raw = run(["--headless", "--quit-after", "1500"], WG_START="0", WG_AUTO="1",
                      WG_STOP="3", WG_CHOOSE_AVOID=avoid, WG_TRACE_TEXT="1",
                      WG_TRACE_SEC="1", WG_TRACE_OPS="1")
            return raw[raw.index("== scenario 0:"):].splitlines()

        output = scratch / "reference"
        output.mkdir()
        for branch, (avoid, destination) in ROUTES.items():
            events = trace(avoid)
            validate_route(events, destination)
            compare(events, trace(avoid))
            (output / f"{branch}.json").write_text(json.dumps(events, ensure_ascii=False, indent=2))
            print(branch, len(events), destination)

        # Seed only the emblem display in the temporary copy after tracing.
        main = work / "game/src/main.gd"
        code = main.read_text()
        anchor = "var nb := SpecialFuncs.sv_read()"
        if code.count(anchor) != 1:
            raise RuntimeError("Reference title implementation changed")
        override = '\n\tfor i in 3:\n\t\tnb[i] = (int(OS.get_environment("TEST_MASK")) >> i) & 1'
        main.write_text(code.replace(anchor, anchor + override, 1))
        images = set()
        for mask in range(8):
            with tempfile.TemporaryDirectory() as frames:
                run(["--audio-driver", "Dummy", "--max-fps", "30", "--quit-after", "55"],
                    WG_NOVIDEO="1", WG_SHOTS=frames, WG_SHOT_EVERY="0.35", TEST_MASK=str(mask))
                frame = sorted(Path(frames).glob("*.png"))[-1]
                images.add(sha256(frame.read_bytes()).digest())
                shutil.copyfile(frame, output / f"title-{mask}.png")
        if len(images) != 8:
            raise RuntimeError("Expected eight distinct title frames")

        def version(*command):
            return subprocess.check_output(command, cwd=source, text=True).strip()

        metadata = dict(revision=version("git","rev-parse","HEAD"),
                        changes=version("git","status","--porcelain"),
                        godot=version("godot","--version"), locale=clean.get("LANG"),
                        warnings=sorted(warnings), routes=ROUTES,
                        frames="logo skipped, dummy audio, emblem mask applied in temporary copy")
        (output / "capture.json").write_text(json.dumps(metadata,ensure_ascii=False,indent=2))
        OUT.mkdir(exist_ok=True)
        for path in output.iterdir():
            shutil.copyfile(path, OUT / path.name)
        print("Captured eight title states in", OUT)


if __name__ == "__main__":
    from reference_player import SCENARIO_REPLAYS, capture_player

    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot")
    parser.add_argument("--player", action="store_true",
                        help="Capture both opening paths through real title and choice input")
    parser.add_argument("--output", type=Path, default=OUT / "player",
                        help="Fresh destination for player captures")
    parser.add_argument("--scenario", choices=SCENARIO_REPLAYS,
                        help="Replay a player scenario through its destination")
    parser.add_argument("--entry-route", choices=ROUTES,
                        help="Capture one opening route and archive its native destination-entry autosave")
    args = parser.parse_args()
    if args.entry_route and (not args.player or args.scenario):
        parser.error("--entry-route requires --player without --scenario")
    if args.player:
        capture_player(args.source, args.output, args.scenario, args.entry_route)
    elif args.scenario:
        parser.error("--scenario requires --player")
    else:
        capture(args.source)
