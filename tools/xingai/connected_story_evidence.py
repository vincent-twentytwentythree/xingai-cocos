"""Pair a story visit from continuous native Godot and published Chrome replays."""

import argparse
from collections import Counter
import json
import shutil
from pathlib import Path

from .sampling import add_sampling
from .battle_evidence import SERVED_FILES, trace
from .build_identity import file_hash, identify_build, served_script_files
from .compare.traces import checkpoint, read_json
from .connected_battle_evidence import check_automatic_exit
from .connected_evidence import NATIVE_FILES, artifact, random_seed, read_chrome_save, source
from .opening_evidence import (
    SOURCE_ASSETS, browser_story_observations, envelope, location, memory_state,
    merge_record, normalized_events, reference_memory, reference_player_observations,
    state_at, trace_parts, visible, write,
)
from .reference_story import (
    automatic_destinations, check_automatic_native_exit, native_save, observed_training, read_manifest,
    equipment_results, verified_equipment,
)
from .report import BUILD, INVENTORY, ROOT, compare_route, document, named, open_batch, require


def visits(events):
    starts = [index for index, event in enumerate(events) if event["kind"] == "scenario"]
    return [events[start:end] for start, end in zip(starts, [*starts[1:], len(events)], strict=True)]


def comparable_tape(tape):
    """Preserve observed actions and outcomes independently of added trace measurements."""
    def observed(rows):
        return [{key: value for key, value in row.items() if key != "eventOrdinal"} for row in rows]

    return {
        **tape,
        **{key: observed(tape[key]) for key in ("inputs", "decisions", "waits", "sections", "choiceResults")},
        "trainingResults": observed(tape.get("trainingResults", [])),
        "intermediate": [{key: value for key, value in row.items() if key != "nativeSave"}
                         for row in tape["intermediate"]],
    }


def check_initial_wait(entry, tape, events, stop_at_entry):
    native = visits(events)
    expected = automatic_destinations(entry)
    if stop_at_entry:
        expected = expected[:1]
    count = tape.get("automaticBeforeFirstWait", 0)
    require(type(count) is int and count == len(expected) and count < len(native)
            and tape["route"][1:count + 1] == expected,
            "Native automatic wait prefix differs from the verified route")
    for ordinal, segment in enumerate(native[:count]):
        check_automatic_native_exit(segment, tape["route"][ordinal], expected[ordinal])
    first = next((row for row in native[count] if row["kind"] == "wait"), None)
    expected_wait = entry["firstWait"] if entry["firstWait"] is not None else tape["firstWait"]
    if first is None:
        require(stop_at_entry and count > 0 and len(native) == count + 1 and expected_wait is None,
                "Native replay did not reach its first story wait")
        return
    require(count < len(native) - 1 and expected_wait == {
        **({"visitOrdinal": count} if count else {}),
        **{key: first[key] for key in ("scene", "section", "instruction")},
        "payload": {"kind": first["data"]["kind"], **first["data"]["payload"]},
    }, "Initial wait differs from the original native load")


def automatic_chrome_visit(segment, successor, inputs):
    waits, replies = segment["waits"], segment["replies"]
    require(not inputs and not segment["sorties"] and not segment.get("actorClicks")
            and not any(window["ready"] for window in segment["windows"])
            and len(waits) == len(replies)
            and all(wait["request"]["kind"] == "effect" and wait["request"]["payload"]["kind"] != "caption"
                    and reply["reply"]["kind"] == "effect" and reply["reply"]["payload"] == {"kind": "done"}
                    and all(wait[key] == reply[key] for key in ("after", "location", "request"))
                    for wait, reply in zip(waits, replies, strict=True)),
            f"Chrome automatic story contains player input or an unverified wait: {segment['id']}")
    check_automatic_exit(segment, successor)


def automatic_story_visit(tape, ordinal, observed, segments, inputs):
    """A no-input jump can occur between two interactive chapters as well as at load."""
    prefix = tape.get("automaticBeforeFirstWait", 0)
    if ordinal < prefix:
        return True  # Both engines' prefix checks ran when the captures were loaded.
    if not ordinal or ordinal + 1 >= len(segments) or any(row["kind"] == "wait" for row in observed):
        return False
    route = tape["route"]
    check_automatic_native_exit(observed, route[ordinal], route[ordinal + 1])
    check_input_visits(inputs, route, prefix)
    automatic_chrome_visit(segments[ordinal], segments[ordinal + 1], [
        row for row in inputs if row.get("visitOrdinal") == ordinal
    ])
    return True


def check_input_visits(inputs, route, automatic):
    require(all(row.get("location") is None and row.get("visitOrdinal") is None for row in inputs[:3]),
            "Chrome title inputs have story locations")
    for row in inputs[3:]:
        ordinal = row.get("visitOrdinal")
        location = row.get("location")
        require(type(ordinal) is int and automatic <= ordinal < len(route) - 1
                and row.get("file") == route[ordinal]["file"]
                and (location is not None and location["file"] == route[ordinal]["file"] + ".eex"
                     and location.get("index", route[ordinal]["index"]) == route[ordinal]["index"]
                     or location is None and row["action"] == "story-actor"
                     and type(row.get("scene")) is int and type(row.get("person")) is int),
                "Chrome input does not belong to an interactive story visit")


def godot_capture(folder, entry_path, entry, predecessor):
    capture = document(folder / "capture.json")
    require(source({"entry": capture["inputManifest"]}, "entry").resolve() == entry_path.resolve()
            and capture["source"] == predecessor["source"]
            and capture["sourceFileDigest"] == predecessor["sourceFileDigest"]
            and capture["sourceVerified"] is True and capture["playerProfileVerified"] is True,
            "Godot replay did not verify the supplied source, profile and native entry manifest")
    events = trace(source(capture, "trace"))
    tape = document(source(capture, "tape"))
    require(tape["entry"] == entry["visit"] and tape["initialState"] == entry["entry"],
            "Godot replay has a different native entry")
    require([row["data"] for row in events if row["kind"] == "native-load"] == [
        {"slot": -1, "bodySha256": entry["godot"]["save"]["autosave.json"]["sha256"]}],
        "Godot trace did not load the verified original autosave")
    require(not any(row["kind"] in ("error", "forced_skip") for row in events)
            and events[-1]["kind"] == "capture_complete", "Godot recorded a fault, skip or incomplete replay")
    check_initial_wait(entry, tape, events, capture.get("stopAtEntry", False))
    if "visitStarts" in tape:
        require(tape["visitStarts"] == [index for index, row in enumerate(events)
                if row["kind"] == "state" and row["data"]["checkpoint"] == "scenario-entry"],
                "Godot tape visit boundaries differ from the observed trace")
    for label, kind in (("inputs", "input"), ("waits", "wait"), ("sections", "section")):
        require(tape[label] == [{**row, "eventOrdinal": index} for index, row in enumerate(events)
                               if row["kind"] == kind], f"Godot tape {label} differs from the observed trace")
    require(tape["choiceResults"] == [{**row, "eventOrdinal": index} for index, row in enumerate(events)
            if row["kind"] == "state" and row["data"]["checkpoint"] == "choice"],
            "Godot tape choice results differ from the observed trace")
    observed_training(events)
    require(tape.get("trainingResults", []) == [{**row, "eventOrdinal": index} for index, row in enumerate(events)
                                               if row["kind"] == "training-result"],
            "Godot tape training results differ from the observed trace")
    accessory = capture.get("requestedAccessory")
    committed = verified_equipment(events, accessory, capture.get("requestedEquipment", []))
    require(equipment_results(tape) == ([committed] if accessory is not None else committed or []),
            "Godot tape equipment result differs from the observed trace")
    return capture, tape, events


def chrome_capture(folder, entry_path, entry, tape, build_path, build, rows):
    capture = document(folder / "replay.json")
    sources = capture["sources"]
    require(source(sources, "entry").resolve() == entry_path.resolve()
            and sources["seed"] == entry["chrome"]["save"], "Chrome used a different native entry manifest")
    seed_paths = {name: source(sources["seed"], name) for name in NATIVE_FILES}
    require(comparable_tape(document(source(sources, "tape"))) == comparable_tape(tape),
            "Chrome used a different Godot observation tape")
    require(capture["build"] == build and capture["browser"].startswith("Chrome/")
            and not capture.get("failure") and capture["errors"] == [],
            "Chrome capture failed or belongs to a different Web export")
    served = capture["servedFiles"]
    played = tape["route"] if "terminal" in tape else tape["route"][:-1]
    required = set(SERVED_FILES) | served_script_files(
        build_path, build["generation"], [rows[visit["file"]] for visit in played])
    require(required <= served.keys(), "Chrome did not verify all loaded campaign and scenario files")
    for name, digest in served.items():
        path = Path(name)
        require(path.as_posix() == name and not path.is_absolute() and ".." not in path.parts
                and digest == file_hash(build_path / path), f"Chrome served file differs from the build: {name}")
    require([row["ordinal"] for row in capture["inputs"]] == list(range(len(capture["inputs"])))
            and capture["firstWait"] == (entry["firstWait"] or tape["firstWait"]),
            "Chrome title input order or first native wait differs")
    title = [row["action"] for row in capture["inputs"] if row.get("location") is None]
    require(title[:3] == ["skip_intro", "title-load", "continue-autosave"],
            "Chrome did not reach the first story through its title autosave menu")
    segments = [document(source({"segment": row}, "segment")) for row in capture["segments"]]
    expected_equipment = [{
        "location": {"file": equipment["scenario"] + ".eex", **{
            key: equipment[key] for key in ("scene", "section", "instruction")}},
        "data": equipment["data"],
    } for equipment in equipment_results(tape)]
    require([row for segment in segments for row in segment.get("equipmentResults", [])] == expected_equipment,
            "Chrome equipment result differs from the native tape")
    require([{"file": row["id"], "index": row["index"]} for row in segments] == tape["route"]
            and all(row["faults"] == [] for row in segments), "Chrome departed from the native route or recorded a fault")
    automatic = tape.get("automaticBeforeFirstWait", 0)
    if automatic:
        check_input_visits(capture["inputs"], tape["route"], automatic)
    for ordinal in range(automatic):
        automatic_chrome_visit(segments[ordinal], segments[ordinal + 1], [
            row for row in capture["inputs"] if row.get("visitOrdinal") == ordinal
        ])
    return capture, segments, seed_paths


def checked_entry(reference, chrome, tape, visits, segments, ordinal, rng_ordinal, entry):
    observed = visits[ordinal]
    state_event = state_at(observed, "scenario-entry")
    visit = tape["route"][ordinal]
    if ordinal == 0:
        saved = entry["godot"]["save"]
    elif ordinal == len(segments) - 1 and "terminal" not in tape:
        capture = document(reference / "capture.json")
        saved = capture["nativeSave"]
    else:
        saved = tape["intermediate"][ordinal - 1]["nativeSave"]
    body, summary = (source(saved, name) for name in NATIVE_FILES)
    require(summary.parent == body.parent, "Godot body and summary must belong to the same autosave")
    save = native_save(body.parent)
    state = state_event["data"]["state"]
    memory = reference_memory(reference, state_event)
    require(save["scenario"] == visit["index"] and save["party"] == state["party"] and save["mem"] == memory,
            f"Godot {visit['file']} native save differs from its observed entry")
    browser_saved = chrome["segments"][ordinal]["entrySave"]
    body, summary = (source(browser_saved, name) for name in NATIVE_FILES)
    require(summary.parent == body.parent, "Chrome body and summary must belong to the same autosave")
    receipt = {**visit, "body": body.name, "bodySha256": browser_saved[body.name]["sha256"],
               "summary": summary.name, "summarySha256": browser_saved[summary.name]["sha256"]}
    read_chrome_save(body.parent, receipt, segments[ordinal]["entry"], rng_ordinal, visit,
                     kind="battle" if visit["file"].startswith("S_") else "story")
    return state_event, saved, browser_saved


def matching_entry(reference, native, browser):
    observed = native["data"]["state"]
    return memory_state(observed, reference_memory(reference, native)) == memory_state(browser["state"], browser["memory"])


def complete_pair(reference, segment, observed, inputs, entry_hash, build, route, capture, browser, destination,
                  *, automatic=False):
    scenario = segment["id"]
    start, _, end = trace_parts(observed)
    ref_states = [memory_state(row["data"]["state"], reference_memory(reference, row)) for row in (start, end)]
    web_states = [memory_state(segment[key]["state"], segment[key]["memory"]) for key in ("entry", "exit")]
    item_categories = {item["id"]: item["category_code"] for item in read_json(SOURCE_ASSETS / "data/items.json")}
    body, native_inputs, _ = reference_player_observations(
        reference, observed, ref_states[0], item_categories, dialogue_pages=True, automatic=automatic)
    web_body, web_inputs, _ = browser_story_observations(
        segment, [{"scenario": scenario, **row} for row in segment["events"]], inputs, dialogue_pages=True)
    native_visibility, web_visibility = [], []
    if automatic:
        native_viewport = end["data"]["details"]["viewport"]
        require(not inputs and not native_inputs and not web_inputs
                and not any(row["kind"] == "wait" for row in body + web_body)
                and native_viewport == segment["viewport"],
                f"Missing matched no-input evidence for automatic story {scenario}")
        native_visibility.append(visible(scenario, native_viewport, 0, 0))
        web_visibility.append(visible(scenario, segment["viewport"], 0, 0))
    native = normalized_events(observed[0], body, location(end), ref_states, native_visibility, destination)
    replay = normalized_events(
        checkpoint("scenario", (scenario, None, None, None), index=segment["index"]), web_body,
        location(web_body[-1]), web_states, web_visibility, segment.get("destination"))
    if isinstance(destination, dict):
        require(destination == {"terminal": "title"} and segment.get("finish") == {"kind": "title"},
                "Terminal transition differs")
        native[-1]["data"] = destination
        replay[-1]["data"] = {"terminal": segment["finish"]["kind"]}

    def tape(rows):
        return [{**row, "ordinal": index} for index, row in enumerate(rows)]

    return (
        envelope(build, route, ref_states[0], native, entry_hash, random_seed(reference_memory(reference, start)),
                 tape(native_inputs), [], [row for row in body if row["kind"] == "random"],
                 options={"godotArguments": capture["godotArguments"]}, forcedSkips=[]),
        envelope(build, route, web_states[0], replay, entry_hash, segment["entry"]["randomSeed"],
                 tape(web_inputs), [], [row for row in web_body if row["kind"] == "random"],
                 buildId=build["id"], options={"browser": browser["browser"], "url": browser["url"]},
                 forcedSkips=[]),
    )


def missing_window(events):
    windows = Counter(location(row) for row in events if row["kind"] == "window")
    for row in events:
        if row["kind"] != "wait":
            continue
        site = location(row)
        count = 2 if row["data"]["payload"].get("modal") else 1
        if windows[site] < count:
            return {**dict(zip(("scenario", "scene", "section", "instruction"), site, strict=True)),
                    "reason": "missing_godot_visible_checkpoint",
                    "detail": f"Godot did not measure the visible {row['data']['kind']} wait."}
        windows[site] -= count
    return None


def terminal_observations(capture, tape, events, browser, segment):
    """Bind the final exit to the observed instruction, rendered titles and matching visits."""
    target = {"kind": "terminal-title", "file": segment["id"], "index": segment["index"], "operation": "op_6a"}
    require(tape["destination"] == target and capture.get("terminal") == tape["terminal"]
            and "nativeSave" not in capture and not browser.get("destinationAutosave"),
            "Expected terminal title without a successor autosave")
    operation, exit_event, title, complete = events[-4:]
    require(operation["kind"] == "instruction" and operation["data"]["operation"] == target["operation"]
            and operation["scenario"] == target["file"] and complete["kind"] == "capture_complete"
            and exit_event["kind"] == "state" and exit_event["data"]["checkpoint"] == "scenario-exit"
            and title["kind"] == "terminal-title"
            and all(location(item) == location(operation) for item in (exit_event, title, complete)),
            "Missing native scripted title transition")
    for key, event, offset in (("exit", exit_event, 3), ("title", title, 2)):
        require(tape["terminal"][key] == {**event, "eventOrdinal": len(events) - offset},
                "Terminal receipt differs from the native trace")
    require(all(title["data"].get(field) is True for field in
                ("stageReleased", "backgroundVisible", "menuActive", "menuVisible", "endingReached"))
            and exit_event["data"]["details"].get("beforeStageTeardown") is True,
            "Native title or pre-teardown state is missing")
    web = browser["terminal"]
    site = web["exitSite"]
    require((site["file"].removesuffix(".eex"), site["scene"], site["section"], site["pc"]) == location(operation)
            and site["scenarioIndex"] == segment["index"] and site["opcode"] == 0x6a
            and site["operation"] == "op_6a" and site == segment["lastSite"],
            "Chrome did not exit at the observed Godot instruction")
    frame = web["title"]
    require(segment.get("finish") == web["transition"] == {"kind": "title"}
            and segment["exitSite"] == site and segment.get("exit") and "destination" not in segment
            and frame.get("phase") == "title" and frame.get("controls")
            and frame["canvas"]["focused"] and min(frame["canvas"][axis] for axis in ("width", "height")) > 0
            and all(frame["settings"].get(key) for key in ("button", "dialog", "cancel")),
            "Chrome did not reach a usable title through the final instruction")
    source(capture, "terminalTitleFrame")
    source(web, "screenshot")
    return {"terminal": {"godot": capture["terminalTitleFrame"], "chrome": web}}


def pair_story(reference, chrome, entry_path, build_path, inventory_path, evidence, scenario, ordinal, route,
               reproduction, uncovered, *, mode="full"):
    inventory = document(inventory_path)
    rows, selected = open_batch(inventory, None, scenario)
    build = identify_build(build_path, inventory, selected)
    row = rows[scenario]
    require(row["kind"] == "story" and named(route) and reproduction, "Select a story and valid named route")
    entry, predecessor, _ = read_manifest(entry_path)
    capture, tape, events = godot_capture(reference, entry_path, entry, predecessor)
    require(capture["source"]["revision"] == build["sourceRevision"]
            and entry["build"]["inventoryDigest"] == build["inventoryDigest"], "Godot source or entry inventory is stale")
    browser, segments, seed = chrome_capture(chrome, entry_path, entry, tape, build_path, build, rows)
    require(browser.get("testMode", "full") in ("full", mode), "Sampled story needs a full replay")
    require(mode == "full" or evidence.name == mode + "-evidence", "Use isolated sampled evidence")
    native_visits = visits(events)
    require([{"file": visit[0]["scenario"], "index": visit[0]["data"]["index"]}
             for visit in native_visits] == tape["route"], "Godot trace visits differ from the replay tape")
    terminal = "terminal" in tape and ordinal == len(segments) - 1
    require(0 <= ordinal < len(segments) and (terminal or ordinal + 1 < len(segments))
            and tape["route"][ordinal]["file"] == scenario,
            "Select a complete story visit with a successor entry or recorded ending")
    segment = segments[ordinal]
    native_segment = native_visits[ordinal]
    if terminal:
        outcome = terminal_observations(capture, tape, events, browser, segment)
        destination = {"terminal": "title"}
        native_segment = native_segment[:-2]  # Title and capture completion were validated separately.
    else:
        destination = native_visits[ordinal + 1][0]["scenario"]
        require(segment["destination"] == destination and segment["finish"] in ("scenario-end", "scenes-exhausted"),
                "Chrome did not exit the target into the observed Godot entry")
    require(not any(event["scenario"] != scenario for event in native_segment), "Godot target contains a different visit")
    if ordinal:
        previous = segments[ordinal - 1]
        predecessor_exit = state_at(native_visits[ordinal - 1], "scenario-exit")
        require(previous["destination"] == scenario and previous["finish"] in ("scenario-end", "scenes-exhausted")
                and matching_entry(reference, predecessor_exit, previous["exit"]),
                "Godot and Chrome have different predecessor exit states")
    else:
        require(entry["visitOrdinal"] > 0 and entry["route"][entry["visitOrdinal"]] == scenario,
                "Native save does not identify a predecessor")
    seed_ordinal = json.loads(document(seed["autosave.json"])["payload"])["random"]["ordinal"]
    draw_counts = [sum(bool(draw["consumed"]) for draw in item["random"]) for item in segments[:ordinal + 1]]
    entry_state, godot_save, chrome_save = checked_entry(
        reference, browser, tape, native_visits, segments, ordinal, seed_ordinal + sum(draw_counts[:-1]), entry)
    if not terminal:
        successor_state, godot_next, chrome_next = checked_entry(
            reference, browser, tape, native_visits, segments, ordinal + 1, seed_ordinal + sum(draw_counts), entry)
        require(matching_entry(reference, successor_state, segments[ordinal + 1]["entry"]),
                "Godot and Chrome successor states differ")
        outcome = {"successorAutosaves": {"godot": godot_next, "chrome": chrome_next}}
    observed = entry_state["data"]["state"]
    initial = memory_state(observed, reference_memory(reference, entry_state))
    directory = evidence / build["id"] / row["batch"] / scenario
    route_dir = directory / route
    native_trace = source(capture, "trace")
    if ordinal:
        outgoing = {"scenario": previous["id"], "destination": scenario, "state": memory_state(
            predecessor_exit["data"]["state"], reference_memory(reference, predecessor_exit))}
        origin = {"kind": "scenario", "scenario": previous["id"],
                  "capture": f"{native_trace}#line={events.index(predecessor_exit) + 1}",
                  "sha256": write(route_dir / "predecessor.json", outgoing)}
    else:
        route_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source(godot_save, "autosave.json"), route_dir / "predecessor.save")
        origin = {"kind": "verified_save", "scenario": entry["route"][entry["visitOrdinal"] - 1],
                  "capture": str(source(entry["godot"], "trace")), "sha256": godot_save["autosave.json"]["sha256"]}
    entry_hash = write(route_dir / "entry.json", {"predecessor": origin, "initialState": initial})
    observations_hash = write(route_dir / "observations.json", {
        "nativeLoad": artifact(entry_path), "godotCapture": artifact(reference / "capture.json"),
        "godotTrace": capture["trace"], "chromeReplay": artifact(chrome / "replay.json"),
        "visits": browser["segments"][max(0, ordinal - 1):ordinal + 2],
        "entryAutosaves": {"godot": godot_save, "chrome": chrome_save},
        **outcome,
    })
    record = {"name": route, "reproduction": reproduction, "uncoveredBranches": uncovered,
              "observationsSha256": observations_hash}
    if mode != "full":
        record["testMode"] = mode
    gap = missing_window(native_segment)
    if gap:
        record.update(status="blocked", firstMismatch=gap)
    else:
        try:
            inputs = [item for item in browser["inputs"] if item.get("visitOrdinal") == ordinal]
            native, replay = complete_pair(
                reference, segment, native_segment, inputs, entry_hash, build, route, capture, browser, destination,
                automatic=automatic_story_visit(tape, ordinal, native_segment, segments, browser["inputs"]))
        except (KeyError, ValueError) as error:
            record.update(status="blocked", firstMismatch={"reason": "invalid_story_observations", "detail": str(error)})
        else:
            write(route_dir / "reference.json", native)
            write(route_dir / "replay.json", replay)
            record["status"] = "complete"
    merge_record(directory / "record.json", {
        "version": 1, "id": scenario, "key": row["key"], "sha256": inventory["files"][row["key"]]["sha256"],
        "buildId": build["id"], "inventoryDigest": build["inventoryDigest"], "routes": [record],
    })
    return compare_route(route_dir, record, row, build, rows, mode=mode)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--entry", required=True, type=Path)
    parser.add_argument("--godot", required=True, type=Path)
    parser.add_argument("--chrome", required=True, type=Path)
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--visit", required=True, type=int, help="Zero-based visit in the continuous route")
    parser.add_argument("--route", required=True)
    parser.add_argument("--reproduction", required=True)
    parser.add_argument("--uncovered-branch", action="append", default=[])
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    parser.add_argument("--evidence", type=Path, default=ROOT / ".xingai/evidence")
    add_sampling(parser)
    args = parser.parse_args()
    try:
        result = pair_story(args.godot, args.chrome, args.entry, args.build, args.inventory, args.evidence,
                            args.scenario, args.visit, args.route, args.reproduction, args.uncovered_branch,
                            mode=args.mode)
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(result["status"] != "matched")


if __name__ == "__main__":
    raise SystemExit(main())
