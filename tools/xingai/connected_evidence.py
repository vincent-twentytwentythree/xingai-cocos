"""Verify and link the native saves from the S_000 victory's second R_001 visit."""

import argparse
from base64 import b64decode
import json
from pathlib import Path
from struct import iter_unpack

from .battle_evidence import (
    checked_browser, compare_tactical, godot_boundary, normalized_boundary, only, trace,
)
from .build_identity import file_hash, identify_build, served_script_files
from .opening_evidence import RNG_ADDRESS, SAVE_RANGES, location
from .report import BUILD, INVENTORY, ROOT, document, open_batch, require

ROUTE = ["R_000", "R_001", "R_150", "S_000", "R_001"]
VISIT = {"file": "R_001", "index": 2}
SITE = ("R_001", 1, 0, 48)
SCENE, SECTION, INSTRUCTION = SITE[1:]
NATIVE_FILES = ("autosave.json", "autosave.info.json")


def artifact(path):
    return {"path": str(path.resolve()), "sha256": file_hash(path)}


def source(sources, name):
    expected = sources[name]
    path = ROOT / expected["path"]
    require(file_hash(path) == expected["sha256"], f"Changed matched source: {path}")
    return path


def first_dialogue(segment):
    first = next((row for row in segment["waits"] if row["request"]["kind"] == "input"), None)
    require(first is not None, "Chrome successor has no observed input wait")
    require(first["location"] == {
        "file": "R_001.eex", "index": VISIT["index"], "scene": SCENE,
        "section": SECTION, "instruction": INSTRUCTION,
    }, "Chrome successor first input is at a different script location")
    payload = first["request"]["payload"]
    require(payload["kind"] == "dialogue", "Chrome successor first input is not dialogue")
    return payload


def random_seed(memory):
    offset = RNG_ADDRESS - SAVE_RANGES[0]
    saved_range = b64decode(memory["ranges"][0], validate=True)
    require(len(saved_range) >= offset + 4, "Entry memory does not contain the RNG seed")
    return int.from_bytes(saved_range[offset:offset + 4], "little")


def read_godot_save(folder, state, memory, visit=VISIT):
    body, summary = (folder / name for name in NATIVE_FILES)
    save = document(body)
    require(save["extra"] == {} and save["scenario"] == visit["index"]
            and save["party"] == state["party"] and save["mem"] == memory
            and isinstance(save["inventory"], list) and isinstance(save["ivars"], dict)
            and type(save["play_time"]) in (int, float) and save["play_time"] >= 0,
            "Godot native save differs from the observed successor entry")
    require(document(summary) == {key: save[key] for key in ("version", "time", "scenario", "chapter_title")}
            and save["version"] == 1, "Godot native save summary or version is invalid")
    return {name: artifact(folder / name) for name in NATIVE_FILES}


def save_checksum(payload):
    # The native envelope calculates Adler-32 over UTF-16 code units.
    low, high = 1, 0
    for (code_unit,) in iter_unpack("<H", payload.encode("utf-16-le")):
        low = (low + code_unit) % 65521
        high = (high + low) % 65521
    return f"{(high << 16) | low:08x}"


def read_chrome_save(folder, receipt, observed, random_ordinal, visit=VISIT, *, kind="story"):
    body, summary = (folder / name for name in NATIVE_FILES)
    require(receipt == {**visit, "body": body.name, "bodySha256": file_hash(body),
                        "summary": summary.name, "summarySha256": file_hash(summary)},
            "Chrome native save hashes or visit do not match the browser capture")
    envelope = document(body)
    require(envelope["format"] == "xingai-campaign" and envelope["version"] == 1
            and save_checksum(envelope["payload"]) == envelope["checksum"],
            "Chrome native save envelope is invalid")
    save = json.loads(envelope["payload"])
    require(document(summary) == save["summary"] and save["summary"]["scenario"] == visit["index"]
            and save["summary"]["version"] == 1 and type(save["playTime"]) in (int, float)
            and save["playTime"] >= 0, "Chrome native save summary is invalid")
    checkpoint = save["checkpoint"]
    cursor = checkpoint["cursor"]
    require(checkpoint["stage"] == {"kind": "entry"} and checkpoint["kind"] == kind
            and cursor["id"] == visit["file"]
            and cursor["scene"] == 0 and cursor["lastIf"] == -1 and cursor["nextWaitId"] == 1
            and cursor["phase"] == {"kind": "select", "section": 0, "pc": 0, "selected": None}
            and cursor["workSinceBoundary"] == cursor["backJumpsSinceProgress"] == 0
            and "pending" not in cursor and "impure" not in cursor,
            "Chrome native save cursor is past stage entry")
    memory = save["memory"]
    pages = {str(page): encoded for page, encoded in memory["pages"]}
    comparable_memory = {"ranges": memory["ranges"], "heap": memory["heap"], "pages": pages}
    require(len(pages) == len(memory["pages"]) and comparable_memory == observed["memory"]
            and save["random"] == {"seed": observed["randomSeed"], "ordinal": random_ordinal}
            and random_seed(comparable_memory) == observed["randomSeed"],
            "Chrome native save memory or RNG differs from the observed successor entry")
    return {name: artifact(folder / name) for name in NATIVE_FILES}


def verify(godot, chrome, focus, build_path, inventory_path):
    receipt = focus / "pair-S_000-messages.json"
    pair = document(receipt)
    require(pair["status"] == "match", "The predecessor pair must be matched")
    matched_path = Path(pair["evidence"]) / "battle-comparison.json"
    matched = document(matched_path)
    require(matched["status"] == "match" and matched["observedRoute"] == ROUTE,
            "Matched predecessor did not reach the second R_001 visit")
    sources = matched["sources"]
    base_trace = source(sources, "reference")
    base_browser = document(source(sources, "chrome"))
    tape = document(godot / "tape.json")
    require(tape == base_browser["tape"] == document(base_trace.parent / "tape.json")
            and tape["expected"]["successor"] == VISIT, "Successor capture used a different tape")

    inventory = document(inventory_path)
    rows, _ = open_batch(inventory, None, "S_000")
    selected = [rows[name] for name in dict.fromkeys(ROUTE)]
    build = identify_build(build_path, inventory, selected)
    require(build == matched["build"], "Chrome build differs from the matched predecessor")
    required_resources = served_script_files(build_path, build["generation"], selected)
    browser, segments = checked_browser(chrome, build_path, tape, required_resources)
    require([segment["id"] for segment in segments] == ROUTE and browser["outcome"] == tape["expected"],
            "Chrome successor capture differs from the matched route or outcome")

    raw_trace = godot / "trace-1.jsonl"
    capture = document(godot / "capture.json")
    original = document(base_trace.parent / "capture.json")
    events = trace(raw_trace)
    require(capture["traceSha256"] == file_hash(raw_trace) and capture["playerProfileVerified"]
            and capture["source"] == original["source"]
            and capture["sourceFileDigest"] == original["sourceFileDigest"],
            "Godot successor capture lacks source and profile verification")
    first_wait = only(events, lambda row: row["kind"] == "wait" and row["scenario"] == "R_001",
                      "Godot successor input wait")
    require(location(first_wait) == SITE and location(events[-1]) == SITE
            and events[-1]["kind"] == "aftermath-ready"
            and [row for row in events if row is not first_wait] == trace(base_trace),
            "Godot successor or its predecessor trace differs from the matched visit")
    dialogue = first_dialogue(segments[-1])
    old_tail = source(sources, "segment-4-R_001.json")
    old_successor = document(old_tail)
    require(dialogue == first_dialogue(old_successor) == {
        "kind": first_wait["data"]["kind"], **first_wait["data"]["payload"],
    }, "First actual successor dialogue differs between captures")
    window = browser["aftermath"]["window"]
    require(window["location"] == {
        "file": "R_001.eex", "index": VISIT["index"], "scene": SCENE,
        "section": SECTION, "instruction": INSTRUCTION,
    } and window["kind"] == "dialogue" and any(target["hit"] >= 0 for target in window["targets"]),
            "Chrome did not present the successor dialogue as its first playable input")

    previous, following = segments[-2:]
    old_battle = source(sources, "segment-3-S_000.json")
    prior = document(old_battle)
    require(all(previous[key] == prior[key] for key in ("entry", "exit", "instructions", "random")),
            "Chrome predecessor entry, exit, instructions, or RNG differs")
    require(compare_tactical(events, previous["tactical"], "S_000")["firstMismatch"] is None,
            "Chrome successor capture diverged in the predecessor battle")
    _, state, memory = godot_boundary(events, raw_trace, "R_001", "entry")
    observed = following["entry"]
    require(memory == observed["memory"] and random_seed(memory) == observed["randomSeed"]
            and observed == old_successor["entry"]
            and normalized_boundary(state, memory) == matched["boundaries"]["successor-entry"]["referenceState"],
            "Continuous successor entry state differs from the matched visit")
    return {
        "version": 1, "route": ROUTE, "visitOrdinal": len(ROUTE) - 1, "visit": VISIT,
        "build": build, "tape": artifact(godot / "tape.json"), "outcome": tape["expected"],
        "matchedPredecessor": {"comparison": artifact(matched_path), "godotTrace": artifact(base_trace),
                               "chromeSegment": artifact(old_battle), "chromeSuccessor": artifact(old_tail)},
        "entry": {**observed["state"], "randomSeed": observed["randomSeed"],
                  "memoryDigest": normalized_boundary(state, memory)["memoryDigest"]},
        "firstWait": {"scene": SCENE, "section": SECTION, "instruction": INSTRUCTION, "payload": dialogue},
        "godot": {"trace": artifact(raw_trace), "capture": artifact(godot / "capture.json"),
                  "save": read_godot_save(raw_trace.with_suffix(""), state, memory)},
        "chrome": {"capture": artifact(chrome / "main-battle.json"),
                   "segments": [artifact(chrome / row["filename"]) for row in browser["segments"]],
                   "save": read_chrome_save(chrome, browser["successorSave"], observed,
                                            previous["random"][-1]["ordinal"] + 1)},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--godot", type=Path, required=True)
    parser.add_argument("--chrome", type=Path, required=True)
    parser.add_argument("--focus", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    args = parser.parse_args()
    result = verify(args.godot, args.chrome, args.focus, args.build, args.inventory)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, indent=2, ensure_ascii=False)
        output.write("\n")
    print(f"Verified native successor checkpoints and first dialogue in {args.output}")


if __name__ == "__main__":
    main()
