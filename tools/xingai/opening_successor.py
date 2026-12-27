"""Link native stage-entry autosaves from the verified title opening."""

import argparse
from pathlib import Path

from .build_identity import file_hash, identify_build, served_script_files
from .connected_evidence import NATIVE_FILES, artifact, random_seed, read_chrome_save, read_godot_save, source
from .opening_evidence import memory_state, reference_memory, state_at
from .reference_player import ROUTES, write_json
from .report import BUILD, INVENTORY, document, open_batch, require


def link(native, chrome, route, build_path, inventory_path):
    destination, choices = ROUTES[route]
    route_ids = ["R_000", "R_001", "R_150", destination]
    folder = native / route
    native_trace = folder / "trace.json"
    reference = document(native_trace)
    capture = document(native / "capture.json")
    web_capture = chrome / f"{route}.json"
    browser = document(web_capture)
    inventory = document(inventory_path)
    rows, _ = open_batch(inventory, None, destination)
    selected = [rows[file] for file in route_ids[:-1]]
    build = identify_build(build_path, inventory, selected)
    require(capture["playerProfileVerified"] and capture["sourceVerified"]
            and capture["traceSha256"] == file_hash(native_trace)
            and capture["source"]["revision"] == reference["sourceRevision"] == build["sourceRevision"]
            and reference["inventoryDigest"] == build["inventoryDigest"]
            and reference["route"] == browser["route"] == route
            and browser["build"] == build and browser["browser"].startswith("Chrome/")
            and browser["errors"] == [] and not browser.get("failure") and not reference["forcedSkips"],
            "Opening captures did not verify the source, profile, or Web export")
    served = browser["servedFiles"]
    require(served_script_files(build_path, build["generation"], selected) <= served.keys(),
            "Chrome did not verify all opening scripts")
    for name, digest in served.items():
        path = Path(name)
        require(path.as_posix() == name and not path.is_absolute() and ".." not in path.parts
                and file_hash(build_path / path) == digest, f"Chrome served file changed: {name}")
    paths = [chrome / f"{route}-{file}.json" for file in route_ids]
    segments = [document(path) for path in paths]
    events = reference["checkpoints"]
    require(browser["segments"] == [path.name for path in paths]
            and [row["scenario"] for row in events if row["kind"] == "scenario"] == route_ids
            and [row["id"] for row in segments] == route_ids
            and all(not row["faults"] for row in segments), "Unexpected title opening route")
    native_choices = [row["data"]["row"] for row in events
                      if row["kind"] == "input" and row["data"]["action"] == "choice"]
    web_choices = [row["row"] for row in browser["inputs"] if row["action"] == "choice"]
    require(native_choices == web_choices == choices
            and [row["action"] for row in browser["inputs"] if row["action"].startswith("new_game")]
            == ["new_game_hover", "new_game"]
            and events[-1]["kind"] == "capture_complete" and events[-1]["scenario"] == destination,
            "Opening title, real choices or destination did not match")
    for ordinal, (segment, scenario) in enumerate(zip(segments, route_ids, strict=True)):
        observed = [row for row in events if row["scenario"] == scenario]
        for boundary in ("entry", "exit") if ordinal < len(segments) - 1 else ("entry",):
            checkpoint = state_at(observed, f"scenario-{boundary}")
            memory = reference_memory(folder, checkpoint)
            state = checkpoint["data"]["state"]
            web = segment[boundary]
            require(memory_state(state, memory) == memory_state(web["state"], web["memory"]),
                    f"Opening {scenario} {boundary} differs between Godot and Chrome")
    observed = segments[-1]["entry"]
    visit = {"file": destination, "index": segments[-1]["index"]}
    outcome = {"reason": "destination-entry", "beforeStageStart": True, **visit}
    native_save = read_godot_save(folder, state, memory, visit)
    require({name: item["sha256"] for name, item in native_save.items()} == capture["nativeSave"],
            "Native autosave differs from the verified capture")
    saved = browser["destinationSave"]
    body, summary = (source(saved, name) for name in NATIVE_FILES)
    require(body.parent == summary.parent, "Chrome body and summary are from different entries")
    receipt = {**visit, "body": body.name, "bodySha256": saved[body.name]["sha256"],
               "summary": summary.name, "summarySha256": saved[summary.name]["sha256"]}
    ordinal = sum(row["data"]["consumed"] for row in events if row["kind"] == "random")
    require(random_seed(memory) == observed["randomSeed"], "Opening destination RNG seed differs")
    web_save = read_chrome_save(body.parent, receipt, observed, ordinal, visit)
    return {"version": 1, "route": route_ids, "visitOrdinal": len(route_ids) - 1, "visit": visit,
            "build": build, "outcome": outcome, "firstWait": None,
            "entry": {**memory_state(state, memory), "randomSeed": random_seed(memory)},
            "godot": {"trace": artifact(native_trace), "capture": artifact(native / "capture.json"), "save": native_save},
            "chrome": {"capture": artifact(web_capture), "segments": [artifact(path) for path in paths], "save": web_save}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("godot", "chrome", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--route", required=True, choices=("accept", "decline"))
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    args = parser.parse_args()
    require(not args.output.exists(), "Use a fresh manifest path")
    manifest = link(args.godot, args.chrome, args.route, args.build, args.inventory)
    write_json(args.output, manifest)
    print(" → ".join(manifest["route"]))


if __name__ == "__main__":
    main()
