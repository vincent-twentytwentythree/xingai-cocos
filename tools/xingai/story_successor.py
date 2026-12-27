"""Link the native story autosaves reached by a connected story or battle.

This verifies the next entry for cold replay. It does not award scenario credit.
"""

import argparse
import json
from pathlib import Path

from .battle_evidence import godot_boundary, normalized_boundary, trace
from .connected_battle_evidence import checked_battle_segments
from .connected_evidence import artifact, random_seed, read_chrome_save, read_godot_save, source
from .reference_player import write_json
from .sampling import STRIDES
from .report import BUILD, INVENTORY, document, require


def link(godot, chrome, *, allow_battle=False, seen=frozenset()):
    require(chrome.resolve() not in seen, "Cyclic battle replay chain")
    capture = document(godot / "capture.json")
    replay = document(chrome / "replay.json")
    sources = replay["sources"]
    tape_path = source(capture, "tape")
    tape = document(tape_path)
    stop = capture["stop"]
    visit = {key: stop[key] for key in ("file", "index")}
    require(capture["playerProfileVerified"] and source(sources, "reference") == tape_path
            and stop == tape["stop"] == {**visit, "reason": "destination-entry", "beforeStageStart": True}
            and (visit["file"].startswith("R_") or (allow_battle and visit["file"].startswith("S_")))
            and tape["result"]["result"] == 2
            and replay["terminal"] == tape["result"] and replay["outcome"]["successor"] == visit
            and replay["completedCommands"] == len(tape["commands"]) and replay["firstDifference"] is None
            and not replay.get("failure") and not replay["errors"], "Expected a connected victory replay")
    previous = source(sources, "predecessor")
    predecessor = document(previous)
    if predecessor.get("successorSave"):
        native_dir = source(predecessor["sources"], "reference").parent
        prior = link(native_dir, previous.parent, allow_battle=True, seen=seen | {chrome.resolve()})
        require(prior["visit"]["file"].startswith("S_") and prior["godot"]["save"] == capture["predecessor"]
                and prior["chrome"]["save"] == sources["seed"], "Battle chain used different entry saves")
        stages = [prior["visit"]["file"]]
    else:
        prior = document(source(predecessor["sources"], "entry"))
        stages = [row["file"] for row in predecessor["segments"]]
        require(predecessor["firstInputDifference"] is None, "Disconnected story inputs")
    require(prior["route"][-1] == stages[0] and stages[-1] == capture["entry"]["file"]
            and predecessor["build"] == replay["build"] and predecessor["firstDifference"] is None,
            "Disconnected battle predecessor")
    raw = godot / "trace-1.jsonl"
    require(artifact(raw)["sha256"] == capture["traceSha256"], "Native trace changed")
    _, state, memory = godot_boundary(trace(raw), raw, visit["file"], "entry")
    native = read_godot_save(godot, state, memory, visit)
    require(native == capture["successorNativeSave"], "Native successor save changed")
    entry = {key: capture["entry"][key] for key in ("file", "index")}
    checked, segments, automatic = checked_battle_segments(chrome, replay, entry, visit)
    battle, successor = checked[:2]
    observed = successor["entry"]
    boundary = normalized_boundary(state, memory)
    digest = boundary.pop("memoryDigest")
    require(successor["index"] == visit["index"] and successor["id"] == visit["file"]
            and random_seed(memory) == observed["randomSeed"]
            and all(observed["state"][key] == value for key, value in boundary.items()),
            f"{visit['file']} victory entry state or RNG differs")
    require(observed["memory"] == memory, f"{visit['file']} victory entry memory differs between Godot and Chrome")
    initial = document(source(sources["seed"], "autosave.json"))
    ordinal = json.loads(initial["payload"])["random"]["ordinal"] + len(battle["random"])
    kind = "battle" if visit["file"].startswith("S_") else "story"
    web = read_chrome_save(chrome, replay["successorSave"], observed, ordinal, visit, kind=kind)
    route = prior["route"] + stages[1:] + [visit["file"]]
    return {
        "version": 1, "route": route, "visitOrdinal": len(route) - 1, "visit": visit,
        "build": replay["build"], "tape": artifact(tape_path), "outcome": stop,
        "entry": {**observed["state"], "memoryDigest": digest, "randomSeed": observed["randomSeed"]},
        "firstWait": None,
        "godot": {"trace": artifact(raw), "capture": artifact(godot / "capture.json"), "save": native},
        "chrome": {"capture": artifact(chrome / "replay.json"), "segments": list(map(artifact, segments)),
                   "automaticStoryTransitions": automatic, "save": web},
    }


def story_checkpoint(capture, tape, intermediate):
    route = tape["route"]
    if intermediate is None:
        visit = route[-1]
        require(capture["stopAtEntry"] is True and visit["file"].startswith("R_")
                and tape["destination"] == {**visit, "beforeStageStart": True},
                "Expected a replay stopped at the next story entry")
        return len(route) - 1, tape["destinationState"]
    require(0 < intermediate < len(route) - 1, "Expected a recorded intermediate visit")
    visit = route[intermediate]
    saved = tape["intermediate"][intermediate - 1]
    require(visit["file"].startswith("R_") and visit == {k: saved[k] for k in ("file", "index")}
            and saved["state"]["scenarioIndex"] == visit["index"], "Intermediate story identity differs")
    return intermediate, saved["state"]


def link_story(godot, chrome, predecessor_path, build, inventory, evidence, route_name, reproduction,
               intermediate=None):
    from .connected_story_evidence import checked_entry, matching_entry, pair_story, visits
    from .opening_evidence import memory_state, reference_memory
    from .reference_story import read_manifest

    predecessor, _, _ = read_manifest(predecessor_path)
    capture = document(godot / "capture.json")
    replay = document(chrome / "replay.json")
    tape_path = source(capture, "tape")
    tape = document(tape_path)
    target, state = story_checkpoint(capture, tape, intermediate)
    visit = tape["route"][target]
    require(replay["firstDifference"] is None and replay["firstInputDifference"] is None,
            "Expected a continuous matched story replay")
    mode = replay.get("testMode", "full")
    require(mode in STRIDES, "Unknown story recording mode")
    for ordinal, traversed in enumerate(tape["route"][:target]):
        status = pair_story(godot, chrome, predecessor_path, build, inventory, evidence,
                            traversed["file"], ordinal, f"{route_name}-{ordinal}", reproduction, [], mode=mode)
        require(status["status"] == "matched", f"Story predecessor differs: {status.get('firstMismatch')}")
    native_trace = source(capture, "trace")
    raw = trace(native_trace)
    segments = [document(source({"segment": row}, "segment")) for row in replay["segments"]]
    seed = document(source(replay["sources"]["seed"], "autosave.json"))
    initial_ordinal = json.loads(seed["payload"])["random"]["ordinal"]
    final_ordinal = initial_ordinal + sum(bool(draw["consumed"]) for segment in segments[:target]
                                         for draw in segment["random"])
    entry, native_save, web_save = checked_entry(
        godot, replay, tape, visits(raw), segments, target, final_ordinal, predecessor)
    observed = segments[target]["entry"]
    memory = reference_memory(godot, entry)
    expected = {**memory_state(entry["data"]["state"], memory), "randomSeed": random_seed(memory)}
    require(expected == state and matching_entry(godot, entry, observed),
            "Native story successor memory differs")
    route = [*predecessor["route"], *(row["file"] for row in tape["route"][1:target + 1])]
    return {"version": 1, "route": route, "visitOrdinal": len(route) - 1, "visit": visit,
            "build": replay["build"], "tape": artifact(tape_path),
            "outcome": {**visit, "reason": "destination-entry", "beforeStageStart": True},
            "entry": state, "firstWait": None,
            "godot": {"trace": artifact(native_trace), "capture": artifact(godot / "capture.json"), "save": native_save},
            "chrome": {"capture": artifact(chrome / "replay.json"),
                       "segments": [{key: row[key] for key in ("path", "sha256")}
                                    for row in replay["segments"][:target + 1]],
                       "save": web_save}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("godot", "chrome", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--story-entry", type=Path, help="Link from a verified connected story replay")
    parser.add_argument("--intermediate", type=int,
                        help="Use the paired autosaves at this intermediate story visit (zero-based)")
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    parser.add_argument("--evidence", type=Path, help="Where to write the strict story pairing")
    parser.add_argument("--route", default="story-successor")
    parser.add_argument("--reproduction", default="Cold-load the verified predecessor and replay its observed inputs.")
    args = parser.parse_args()
    require(not args.output.exists(), "Use a fresh manifest path")
    require(args.intermediate is None or args.story_entry, "--intermediate requires --story-entry")
    if args.story_entry:
        require(args.evidence is not None, "--story-entry requires --evidence")
        manifest = link_story(args.godot, args.chrome, args.story_entry, args.build, args.inventory,
                              args.evidence, args.route, args.reproduction, args.intermediate)
    else:
        manifest = link(args.godot, args.chrome)
    write_json(args.output, manifest)
    print(manifest["route"], manifest["entry"]["memoryDigest"])


if __name__ == "__main__":
    main()
