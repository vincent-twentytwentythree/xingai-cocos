"""Pair S_000 Godot and Chrome victory captures for the campaign evidence report."""

import argparse
from base64 import b64decode
from itertools import zip_longest
import json
from pathlib import Path

from .build_identity import file_hash, identify_build, inputs, served_script_files
from .compare import differences, traces
from .compare_battle_windows import (
    SCENARIO, VIEWPORT, click_camera, close, compare as compare_windows, geometry_matches, input_timings,
    native_replay_geometry, reference_windows, site, trace, valid_vector, without_input_timing,
)
from .opening_evidence import (
    RNG_ADDRESS, SAVE_RANGES, envelope, location, memory_differences, memory_state, merge_record, write,
)
from .report import BUILD, INVENTORY, ROOT, compare_route, document, open_batch, require, scenario_report, validate_fixture
from .tactical_evidence import compare_tactical

PREDECESSOR = "R_150"
ROUTE = "main"
COMMON_STATE = ("scenarioIndex", "gold", "party")
RNG_FIELDS = ("bound", "before", "after", "value")
SERVED_FILES = ("index.html", "assets/main/index.js")
MISSING_TACTICAL = {
    "reason": "missing_battle_state_trace",
    "detail": "Chrome did not capture event-aligned unit, grid, phase and action state.",
}
GODOT_MEASUREMENTS = {"battle-instructions", "battle-dialog-ready", "settled-dialogue", "window-camera"}
INSTRUCTION_BLOCKS = {"section-condition", "body", "if-condition"}
INSTRUCTION_FIELDS = ("scene", "section", "block", "instruction", "offset", "opcode")


def only(items, predicate, description):
    found = [item for item in items if predicate(item)]
    require(len(found) == 1, f"Expected one {description}, found {len(found)}")
    return found[0]


def point(kind, event, **data):
    return traces.checkpoint(kind, location(event), **data)


def first_difference(reference, replay, path, event=None):
    mismatch = differences.difference(reference, replay, path)
    return differences.report("battle_difference", mismatch, event=event) if mismatch else None


def checked_godot(directory, build, tape, *, require_recorded_digest=False,
                  dialogue_hold_ms=None, message_hold_ms=None):
    capture = document(directory / "capture.json")
    require(capture["source"] == {"revision": build["sourceRevision"], "changes": ""}
            and capture["playerProfileVerified"] is True,
            f"{directory}: original revision or player profile verification is invalid")
    require(document(directory / "tape.json") == tape, f"{directory}: original tape differs")
    path = directory / "trace-1.jsonl"
    events = trace(path)
    require(len(events) == capture["events"], f"{directory}: capture event count changed")
    digest = file_hash(path)
    recorded_digest = capture.get("traceSha256", None if require_recorded_digest else digest)
    second_trace = directory / "trace-2.jsonl"
    messages = message_hold_ms is not None
    hold_ms = message_hold_ms if messages else dialogue_hold_ms
    if hold_ms is None:
        require(capture["matchingRuns"] >= 2 and digest == recorded_digest == file_hash(second_trace),
                f"{directory}: two identical verified Godot replays are required")
    else:
        require(capture["matchingRuns"] == 2 and digest == recorded_digest
                and capture.get("traceRunSha256") == [digest, file_hash(second_trace)],
                f"{directory}: two verified Godot reading replays are required")
        repeated = trace(second_trace)
        for rows in (events, repeated):
            input_timings(reference_windows(rows), (row["data"].get("details", {}) for row in rows
                          if row["kind"] == "input"), hold_ms, godot=True, messages=messages)
        field = "messageTiming" if messages else "dialogueTiming"
        require(list(without_input_timing(events, keep_request=True, field=field))
                == list(without_input_timing(repeated, keep_request=True, field=field)),
                f"{directory}: the Godot reading replays differ beyond their timing samples")
    return capture, path, events


def verify_served_build(browser, build_path, required_resources):
    require(str(browser.get("browser", "")).startswith("Chrome/"), "Expected a real Chrome capture")
    served = browser.get("servedFiles", {})
    required = set(SERVED_FILES) | required_resources
    require(required <= served.keys(), "Chrome capture is missing loaded build resources: "
            + ", ".join(sorted(required - served.keys())))
    for name, digest in sorted(served.items()):
        path = build_path / name
        require(Path(name).as_posix() == name and not Path(name).is_absolute() and ".." not in Path(name).parts,
                f"Invalid served file path: {name}")
        require(digest == file_hash(path), f"Chrome served file differs from the selected build: {name}")
    require(all(browser.get("servedHashes", {}).get(name) == served[name] for name in SERVED_FILES),
            "Chrome boot files changed during the capture")


def checked_browser(directory, build_path, tape, required_resources):
    browser = document(directory / "main-battle.json")
    require(not browser.get("failure") and not browser.get("evidenceFailure") and browser.get("errors") == []
            and browser["tape"] == tape, "Chrome capture failed or used a different tape")
    verify_served_build(browser, build_path, required_resources)
    segments = []
    for manifest in browser["segments"]:
        filename = manifest["filename"]
        require(Path(filename).name == filename, "Invalid Chrome segment filename")
        segment = document(directory / filename)
        require(segment["id"] == manifest["file"] and segment["index"] == manifest["index"]
                and segment.get("destination") == manifest.get("destination")
                and segment["faults"] == [], f"{filename}: invalid Chrome segment or runtime fault")
        segments.append(segment)
    return browser, segments


def checked_instructions(rows, count, label, *, godot=False):
    require(type(count) is int and count > 0 and isinstance(rows, list) and len(rows) == count,
            f"{label}: missing or incomplete battle instruction trace")
    for row in rows:
        require(isinstance(row, list) and len(row) == len(INSTRUCTION_FIELDS)
                and isinstance(row[2], str) and row[2] in INSTRUCTION_BLOCKS
                and all(type(value) is int and value >= 0 for value in (*row[:2], row[3], row[5]))
                and ((type(row[4]) is int and row[4] >= 0) or (godot and (
                    row[4] is None or (type(row[4]) is float and row[4] >= 0 and row[4].is_integer())))),
                f"{label}: invalid battle instruction row")
    require(any(row[2] == "section-condition" for row in rows)
            and any(row[2] == "if-condition" for row in rows)
            and any(row[2] == "body" and row[0] == 0 for row in rows)
            and any(row[2] == "body" and row[0] >= 2 for row in rows),
            f"{label}: missing condition, opening or aftermath instructions")
    return rows


def compare_instructions(reference, chrome):
    for index, (expected, actual) in enumerate(zip_longest(reference, chrome)):
        if expected is not None and actual is not None:
            # Original JSON omits most byte offsets. Its executed block and PC still identify each opcode.
            if (expected[:4] == actual[:4] and expected[5] == actual[5]
                    and (expected[4] is None or expected[4] == actual[4])):
                continue

        def describe(row):
            return dict(zip(INSTRUCTION_FIELDS, row, strict=True)) if row is not None else None

        return {"reason": "battle_instruction_difference", "scenario": SCENARIO, "index": index,
                "expected": describe(expected), "actual": describe(actual)}
    return None


def verified_opening(evidence, inventory, rows, build):
    row = rows[PREDECESSOR]
    directory = evidence / row["batch"] / PREDECESSOR
    report = scenario_report(directory, row, {ROUTE}, inventory, build, rows)
    route = only(report["routes"], lambda item: item["route"] == ROUTE, "verified R_150 main route")
    require(route["status"] == "matched" and route["reference"]["exit"] == {"nextScenario": SCENARIO},
            "The same-build R_150 main route must match through S_000 entry")
    destination = evidence / rows[SCENARIO]["batch"] / SCENARIO / ROUTE
    fixture = validate_fixture(destination, SCENARIO, rows)
    predecessor = document(destination / "predecessor.json")
    memory = document(destination / "reference-entry-memory.json")
    entry = fixture["initialState"]
    outgoing = traces.load_trace(directory / ROUTE / "reference.json")["checkpoints"][-2]
    require(fixture["predecessor"]["scenario"] == PREDECESSOR
            and outgoing["kind"] == "state" and outgoing["data"]["checkpoint"] == "scenario-exit"
            and predecessor["state"] == outgoing["data"]["state"]
            and memory_state(entry, memory) == entry,
            "S_000 fixture is not tied to the verified R_150 exit and entry memory")
    return destination, fixture, predecessor, memory


def godot_boundary(events, path, scenario, stage):
    event = only(events, lambda row: row["kind"] == "campaign-state" and row["scenario"] == scenario
                 and row["data"]["checkpoint"] == f"scenario-{stage}", f"Godot {scenario} {stage}")
    observed = event["data"]
    path = path.with_suffix("") / observed["memoryDump"]
    require(path.name == observed["memoryDump"] and file_hash(path) == observed["memoryDigest"],
            f"{path}: changed Godot memory dump")
    return event, {key: observed[key] for key in COMMON_STATE}, document(path)


def normalized_boundary(state, memory):
    return memory_state({key: state[key] for key in COMMON_STATE}, memory)


def reference_input(row):
    data = row["data"]
    details = data["details"]
    return {"action": data["action"], "site": list(location(row)[1:]),
            **{key: value for key, value in details.items() if key != "ordinal"}}


def browser_input(row):
    return {key: value for key, value in row.items() if key != "ordinal"}


def commands(rows, *, godot):
    result = []
    for row in rows:
        action = row["action"]
        round_number = row.get("round")
        if action == "select-unit":
            command = {"kind": "select", "slot": int(row["slot"])}
        elif action in ("move-unit", "move"):
            cell = row["cell"] if godot else map(int, row["cell"].split(","))
            command = {"kind": "move", "cell": dict(zip(("x", "y"), cell, strict=True))}
        elif (godot and action == "battle-command" and row["label"] == "待命") or action == "wait":
            command = {"kind": "wait"}
        elif (godot and action == "battle-command" and row["label"] == "是") or action == "confirm-end-phase":
            command = {"kind": "end-phase"}
        else:
            continue
        result.append({"round": int(round_number), "command": command})
    return result


def ordered(rows):
    return [{**row, "ordinal": index} for index, row in enumerate(rows)]


def click_in(point, bounds):
    return valid_vector(point, 2) and valid_vector(bounds, 4) and all(
        origin <= value < origin + size for value, origin, size in zip(point, bounds[:2], bounds[2:])
    )


def timed_inputs(raw, windows, *, godot, browser=None):
    """Project each physical input onto a checked command or a documented UI operation."""
    label = "reference" if godot else "chrome"
    pages = {}
    for window in windows["windows"]:
        for page in window.get(label, {}).get("pages", []):
            event = page.get("input", {})
            details = event.get("details", {}) if godot else event
            ordinal = details.get("ordinal")
            require(type(ordinal) is int and ordinal not in pages, f"{label}: missing or repeated window input")
            pages[ordinal] = (window["site"], window["kind"], page)
    typing = {}
    if not godot:
        for page in browser["windows"]:
            if page["file"] == SCENARIO and not page["ready"]:
                ordinal = page["input"]
                require(type(ordinal) is int and ordinal not in typing, "Chrome: repeated typing window input")
                typing[ordinal] = page

    result, physical_only = [], []
    for index, event in enumerate(raw):
        ordinal, action = event["ordinal"], event["action"]
        where = f"{label} input {ordinal} ({action})"
        following = raw[index + 1] if index + 1 < len(raw) else {}
        at = tuple(event["site"]) if godot else (
            (event["site"]["scene"], event["site"]["section"], event["site"]["pc"]) if "site" in event else None
        )
        point = event["logical"] if godot else [event.get("x"), event.get("y")]
        if action != "fast-forward":
            viewport = [0, 0, *(VIEWPORT if godot else browser["viewport"])]
            require(click_in(point, viewport), f"{where}: click outside the viewport")
            if godot:
                require(event["event"] == ("right_click" if action == "open-battle-menu" else "left_click"),
                        f"{where}: unexpected gesture")
            else:
                require(click_in(point, event["rect"]), f"{where}: click missed its measured control")

        page_entry = pages.pop(ordinal, None)
        if page_entry:
            page_site, kind, page = page_entry
            require(at == tuple(page_site), f"{where}: click site differs from the ready window")
            if godot:
                require(action in ("advance_text", "advance_popup", "choice") and
                        any(click_in(point, box) for box in page["hitTargets"]),
                        f"{where}: click did not advance its ready window")
            args = {"action": "choose" if kind == "choice" else "advance", "window": kind}
            if kind == "choice":
                selected = event.get("row")
                require(action == "choice" and type(selected) is int and 0 <= selected < len(page["hitTargets"]),
                        f"{where}: missing selected row")
                if godot:
                    require(page["hit"] == selected and click_in(point, page["hitTargets"][selected]),
                            f"{where}: click missed the selected row")
                args["row"] = selected
        elif action == "reveal_text" or (action == "dialogue" and event.get("wait", {}).get("state") == "typing"):
            ready = pages.get(following.get("ordinal"))
            require(ready and tuple(ready[0]) == at and ready[1] in ("dialogue", "critical-dialogue", "objective"),
                    f"{where}: reveal lacks its following ready advance")
            if godot:
                require(any(click_in(point, box) for box in ready[2]["hitTargets"]),
                        f"{where}: reveal missed the dialogue control")
            else:
                page = typing.pop(ordinal, None)
                require(page and page["kind"] == "dialogue" and site(page["location"]) == at
                        and page["viewport"] == VIEWPORT
                        and len(page["targets"]) == 1
                        and close(point, [page["targets"][0][axis] for axis in ("x", "y")]),
                        f"{where}: reveal lacks a measured typing control")
            args = {"action": "reveal", "window": ready[1]}
        elif godot and action == "open-battle-menu":
            require(following.get("action") == "battle-system-command" and following.get("site") == event["site"]
                    and following.get("round") == event["round"] and following.get("label") == "结束回合"
                    and valid_vector(event.get("cell"), 2),
                    f"{where}: unexpected context menu")
            physical_only.append({"ordinal": ordinal, "reason": "Godot opens the context menu for End Phase"})
            continue
        elif not godot and action == "fast-forward":
            require(event["key"] == "F" and str(event.get("round")) == "1"
                    and not physical_only
                    and any(state.get("fastForward") == "true" and state["after"] > ordinal
                            for state in browser["states"]), f"{where}: unverified speed setting")
            physical_only.append({"ordinal": ordinal, "reason": "Cocos fast-forward sets battle animation speed"})
            continue
        else:
            previous = raw[index - 1] if index else {}
            require(str(event.get("round", "")).isdigit(), f"{where}: unexpected action or missing round")
            round_number = int(event["round"])
            if action == "battle-system-command" or action == "end-phase":
                require((not godot or (event["label"] == "结束回合" and previous.get("action") == "open-battle-menu"))
                        and following.get("action") == ("battle-command" if godot else "confirm-end-phase")
                        and following.get("round") == event["round"],
                        f"{where}: End Phase request did not open confirmation")
                args = {"action": "request-end-phase"}
            else:
                command = commands([event], godot=godot)
                require(command, f"{where}: unexpected action or missing ready observation")
                command = command[0]["command"]
                args = {"action": command["kind"], **{key: value for key, value in command.items() if key != "kind"}}
                if action == "select-unit":
                    args["cell"] = list(event["cell"]) if godot else list(map(int, event["cell"].split(",")))
            args["round"] = round_number
        result.append({**args, "site": list(at)})
    require(not pages and not typing, f"{label}: window observations without an accounted input")
    if not godot:
        require(bool(physical_only) == any(state.get("fastForward") == "true" for state in browser["states"]),
                "Chrome: fast-forward state differs from the recorded speed input")
    return ordered(result), physical_only


def random_events(draws, *, godot):
    result = []
    for draw in draws:
        data = draw["data"] if godot else draw
        require(type(data["consumed"]) is bool, "Missing RNG consumption observation")
        if not data["consumed"]:
            continue
        ordinal = len(result)
        require(data["ordinal"] == ordinal + int(godot), "RNG draws are missing or out of order")
        where = location(draw) if godot else (SCENARIO, draw["site"]["scene"], draw["site"]["section"],
                                              draw["site"]["pc"])
        result.append(traces.checkpoint("random", where, ordinal=ordinal,
                                        **{key: data[key] for key in RNG_FIELDS}))
    require(result, "Missing battle RNG observations")
    return result


def reference_random_sites(events):
    sections = 0
    sites = []
    for event in events:
        if event["kind"] == "section":
            sections += 1
        if event["kind"] == "random" and event["data"]["consumed"]:
            sites.append(sections)
    return sites


def section_rng_timeline(sections, draws, sites):
    require(len(draws) == len(sites) and sites == sorted(sites)
            and all(type(site) is int and 0 <= site <= len(sections) for site in sites),
            "RNG observation refers to a missing or out-of-order section")
    timeline = []
    start = 0
    for draw, site in zip(draws, sites, strict=True):
        timeline.extend(sections[start:site])
        timeline.append(draw)
        start = site
    timeline.extend(sections[start:])
    return timeline


def section_events(rows):
    return [traces.checkpoint("section", (SCENARIO, row["scene"], row["section"], row["instruction"]),
                              selected=row["section"]) for row in rows if row["kind"] == "section"]


def visible_events(report, label, *, timed=False):
    result = []
    messages = "messageTiming" in report
    for window in report["windows"]:
        if label not in window:
            continue
        pages = window[label]["pages"]
        fields = ("boxes", "lines", "speaker", "camera", "hitTargets")
        data = [{field: page[field] for field in fields if field in page} for page in pages]
        if messages:
            for page, observed in zip(pages, data, strict=True):
                observed["camera"] = click_camera(page, messages=True)
        if timed and label == "chrome" and "reference" in window:
            corrections = {item["page"]: item for item in window.get("visibilityExceptions", [])
                           if item["approved"]}
            for index, (native, web) in enumerate(zip(window["reference"]["pages"], data)):
                # Keep measured values in rawWindows. Use the original measurement as
                # the comparison value only within the checked tolerance or approval.
                for field in ("boxes", "hitTargets"):
                    if geometry_matches(native, web, field) or (field == "boxes" and index in corrections):
                        web[field] = native[field]
                native_camera = click_camera(native, messages=messages)
                if valid_vector(native_camera, 2) and valid_vector(web.get("camera"), 2) and close(
                    native_camera, web["camera"]
                ):
                    web["camera"] = native_camera
        result.append(traces.checkpoint("visible", (SCENARIO, *window["site"]),
                                        check=window["kind"], viewport=VIEWPORT, observed={"pages": data}))
    return result


def boundary_points(entry, exit, successor, windows, label, *, timed=False):
    event, state, _ = exit
    destination, successor_state, _ = successor
    return [
        *visible_events(windows, label, timed=timed),
        point("state", event, checkpoint="scenario-exit", state=state),
        point("state", event, checkpoint="successor-entry",
              state={"file": destination["scenario"], **successor_state}),
        point("exit", entry, nextScenario=destination["scenario"]),
    ]


def seed(memory):
    offset = RNG_ADDRESS - SAVE_RANGES[0]
    value = b64decode(memory["ranges"][0], validate=True)[offset:offset + 4]
    require(len(value) == 4, "Missing RNG state in original entry memory")
    return int.from_bytes(value, "little")


def battle_envelope(build, route, entry_event, entry_state, entry_hash, initial_rng, inputs, timeline, draws,
                    tail, *, options, **extra):
    checkpoints = [entry_event, point("state", entry_event, checkpoint="scenario-entry", state=entry_state),
                   *timeline, *tail]
    return envelope(build, route, entry_state, checkpoints, entry_hash, initial_rng, ordered(inputs), [], draws,
                    options=options, forcedSkips=[], **extra)


def player_turns(events, browser):
    expected = [{"round": row["data"]["round"], "phase": row["data"]["phase"], "map": row["data"]["map"]}
                for row in events if row["kind"] == "player-input"]
    actual = [{"round": int(row["round"]), "phase": {"player": 0, "ally": 1, "enemy": 2}[row["side"]],
               "map": int(row["map"])}
              for row in browser["states"] if row["name"].startswith("player-round-")]
    require(expected and actual, "Missing observed player input turns")
    return expected, actual


def compare_capture(reference_dir, measured_dir, chrome_dir, build_path, inventory_path, evidence_root,
                    *, dialogue_hold_ms=None, message_hold_ms=None):
    messages = message_hold_ms is not None
    if messages and dialogue_hold_ms is not None:
        raise ValueError("Choose one input timing schedule")
    hold_ms = message_hold_ms if messages else dialogue_hold_ms
    timed = hold_ms is not None
    route_name = f"main-messages-{hold_ms}ms" if messages else f"main-timed-{hold_ms}ms" if timed else ROUTE
    schedule = {"message_hold_ms": message_hold_ms} if messages else {"dialogue_hold_ms": dialogue_hold_ms}
    inventory = inputs.read_inventory(inventory_path)
    rows, _ = open_batch(inventory, None, SCENARIO)
    tape = document(reference_dir / "tape.json")
    require(tape["version"] == 2 and tape["scenario"] == SCENARIO, "Expected an S_000 version 2 battle tape")
    successor = tape["expected"]["successor"]
    destination = successor["file"]
    route_ids = ["R_000", "R_001", PREDECESSOR, SCENARIO, destination]
    selected = [rows[name] for name in dict.fromkeys(route_ids)]
    build = identify_build(build_path, inventory, selected)
    required_resources = served_script_files(build_path, build["generation"], selected)
    base, ref_path, ref = checked_godot(reference_dir, build, tape)
    measured, window_path, window_rows = checked_godot(measured_dir, build, tape, require_recorded_digest=True,
                                                      **schedule)
    require(base["sourceFileDigest"] == measured["sourceFileDigest"], "Original source trees differ")
    native_replay_geometry(ref, [event for event in window_rows if event["kind"] not in GODOT_MEASUREMENTS],
                           **schedule)
    browser, segments = checked_browser(chrome_dir, build_path, tape, required_resources)
    windows = compare_windows(ref, window_rows, browser, **schedule)

    web_ids = [segment["id"] for segment in segments]
    reference_route = [event for event in ref if event["kind"] == "scenario-entry"]
    ref_ids = [row["scenario"] for row in reference_route]
    require(ref_ids == web_ids == route_ids, f"Unexpected scenario route. Godot {ref_ids}, Chrome {web_ids}")
    require([row["data"]["index"] for row in reference_route] == [segment["index"] for segment in segments]
            == [rows[name]["index"] for name in route_ids], "Observed scenario indices differ from the inventory")
    prior, battle, following = segments[-3:]
    require(prior["destination"] == SCENARIO and battle["destination"] == destination
            and following["index"] == successor["index"], "Chrome did not transition into the declared successor")
    require(ref[-1]["kind"] == "aftermath-ready" and ref[-1]["scenario"] == destination
            and browser["aftermath"]["window"]["file"] == destination,
            "Missing observed first successor input")
    ref_segment = [event for event in ref if event["scenario"] == SCENARIO]
    require(not any(item["kind"] in ("error", "forced_skip") for item in (*ref, *window_rows)),
            "Original replay reports a runtime fault or forced skip")
    ref_instructions = checked_instructions(
        [row for event in window_rows if event["kind"] == "battle-instructions" and event["scenario"] == SCENARIO
         for row in event["data"]["rows"]], measured.get("battleInstructions"), "Godot", godot=True)
    chrome_instructions = checked_instructions(
        battle.get("instructions"), browser["segments"][-2].get("instructions"), "Chrome")
    require(battle.get("instructionCount") == len(chrome_instructions), "Chrome instruction totals differ")
    instruction_difference = compare_instructions(ref_instructions, chrome_instructions)
    reference_choices = [{"file": row["scenario"], "scene": row["scene"], "kind": "choice",
                          "selected": [row["data"]["details"]["row"]]}
                         for row in ref if row["kind"] == "input"
                         and row["data"]["action"] in ("choice", "setup-option")]
    replay_choices = [{"file": row["file"].removesuffix(".eex"), "scene": row["site"]["scene"], "kind": "choice",
                       "selected": [row["row"]]} for row in browser["inputs"] if row["action"] == "choice"]
    require(reference_choices == replay_choices == tape["choices"], "Observed predecessor choice tape differs")

    original_input_rows = [row for row in (window_rows if timed else ref) if row["kind"] == "input"]
    require(all(type(row["data"]["details"]["ordinal"]) is int and row["data"]["details"]["ordinal"] == index
                for index, row in enumerate(original_input_rows)), "Missing or unordered Godot input")
    reference_inputs = [reference_input(row) for row in original_input_rows if row["scenario"] == SCENARIO]
    require(all(type(row["ordinal"]) is int and row["ordinal"] == index
                for index, row in enumerate(browser["inputs"])),
            "Missing or unordered Chrome input")
    raw_browser = [row for row in browser["inputs"] if row.get("file") == f"{SCENARIO}.eex"]
    replay_inputs = [browser_input(row) for row in raw_browser]
    ref_commands = commands(reference_inputs, godot=True)
    replay_commands = commands(replay_inputs, godot=False)
    raw_reference_events = [row for row in original_input_rows if row["scenario"] == SCENARIO]
    raw_reference = [{**row, "ordinal": event["data"]["details"]["ordinal"]}
                     for row, event in zip(reference_inputs, raw_reference_events)]
    physical = {}
    if timed:
        reference_inputs, physical["reference"] = timed_inputs(raw_reference, windows, godot=True)
        replay_inputs, physical["chrome"] = timed_inputs(raw_browser, windows, godot=False, browser=browser)
    ref_seed = only(ref_segment, lambda row: row["kind"] == "battle-seed", "Godot battle seed")["data"]["seed"]
    seeds = [row["supplied"] for row in browser["clockReads"]]
    require(seeds == [ref_seed] == [tape["seed"]], "Observed battle reset seeds differ")
    ref_draws = random_events([row for row in ref_segment if row["kind"] == "random"], godot=True)
    replay_draws = random_events(battle["random"], godot=False)
    require(len(ref_draws) == ref[-1]["data"]["rngDraws"] == base["battleDraws"],
            "Godot random draw count differs from the capture summary")
    require(len(replay_draws) == browser["segments"][-2]["draws"], "Chrome random draw count differs from the capture summary")
    ref_sections = section_events(ref_segment)
    replay_sections = section_events(battle["events"])
    require(ref_sections and replay_sections, "Missing observed selected sections")
    ref_timeline = section_rng_timeline(ref_sections, ref_draws, reference_random_sites(ref_segment))
    replay_timeline = section_rng_timeline(replay_sections, replay_draws,
                                           [row["eventIndex"] for row in battle["random"] if row["consumed"]])
    ref_outcome = only(ref_segment, lambda row: row["kind"] == "battle-loop-exit", "Godot battle result")
    ref_result = {key: ref_outcome["data"][key] for key in ("result", "round")}
    expected_outcome = {**ref_result, "successor": {"file": ref[-1]["scenario"], "index": reference_route[-1]["data"]["index"]}}
    actual_outcome = {**battle["exit"]["battle"], "successor": {"file": following["id"], "index": following["index"]}}
    require(actual_outcome == browser["outcome"], "Chrome captured outcome differs from the browser summary")

    evidence = evidence_root / build["id"]
    route_dir, fixture, predecessor, fixture_memory = verified_opening(evidence, inventory, rows, build)
    fixture_entry = route_dir / "entry.json"
    entry_hash = file_hash(fixture_entry)
    if timed:
        fixture_dir = route_dir
        route_dir = route_dir.with_name(route_name)
    require(memory_state(prior["exit"]["state"], prior["exit"]["memory"]) == predecessor["state"],
            "Battle browser run entered from a different R_150 outgoing state")
    pairs = {}
    for label, scenario, stage, web in (("entry", SCENARIO, "entry", battle["entry"]),
                                        ("exit", SCENARIO, "exit", battle["exit"]),
                                        ("successor-entry", destination, "entry", following["entry"])):
        at, original, original_memory = godot_boundary(ref, ref_path, scenario, stage)
        _, measured_state, measured_memory = godot_boundary(window_rows, window_path, scenario, stage)
        require(original == measured_state and original_memory == measured_memory,
                f"Godot window replay {label} differs from the baseline")
        pairs[label] = (
            (at, normalized_boundary(original, original_memory), original_memory),
            (at, normalized_boundary(web["state"], web["memory"]), web["memory"]),
        )
    ref_entry, web_entry = pairs["entry"]
    initial = fixture["initialState"]
    require(ref_entry[2] == fixture_memory
            and ref_entry[1] == normalized_boundary(initial, fixture_memory),
            "Godot battle entry differs from the verified opening fixture")
    web_initial = memory_state(battle["entry"]["state"], battle["entry"]["memory"])
    pairs["entry"] = ((ref_entry[0], initial, ref_entry[2]), (web_entry[0], web_initial, web_entry[2]))

    expected_turns, actual_turns = player_turns(ref_segment, browser)
    tactical = compare_tactical(ref, battle["tactical"], SCENARIO) if "tactical" in battle else None
    measured_differences = {
        "commands": first_difference(ref_commands, replay_commands, "commands"),
        "referenceTape": first_difference(tape["commands"], ref_commands, "commands"),
        "chromeTape": first_difference(tape["commands"], replay_commands, "commands"),
        "sections": first_difference(ref_sections, replay_sections, "sections"),
        "instructions": instruction_difference,
        "rng": first_difference(ref_draws, replay_draws, "random"),
        "sectionRngOrder": differences.compare_traces({"checkpoints": ref_timeline}, {"checkpoints": replay_timeline}),
        "playerTurns": first_difference(expected_turns, actual_turns, "playerTurns"),
        "tacticalState": tactical["firstMismatch"] if tactical else None,
        "outcome": first_difference(expected_outcome, actual_outcome, "outcome", ref_outcome),
        "expectedOutcome": first_difference(tape["expected"], expected_outcome, "outcome", ref_outcome),
    }
    if timed:
        measured_differences["orderedInputs"] = first_difference(reference_inputs, replay_inputs, "inputs")
    boundary_report = {}
    for label, ((event, ref_state, ref_memory), (_, web_state, web_memory)) in pairs.items():
        delta = memory_differences(ref_memory, web_memory)
        report = first_difference(ref_state, web_state, "state", event)
        if timed and not report and any(delta.values()):
            first_group, first_bytes = next((key, data) for key, data in delta.items() if data)
            first_byte = next(iter(first_bytes.values()))[0] if isinstance(first_bytes, dict) else first_bytes[0]
            report = {"reason": "battle_memory_difference", "boundary": label, "group": first_group,
                      **first_byte}
        boundary_report[label] = {"firstMismatch": report, "referenceState": ref_state, "chromeState": web_state,
                                  "firstSavedRangeDifference": next(iter(delta["ranges"]), None),
                                  "memoryDifferences": {key: len(value) for key, value in delta.items()}}
        for engine, memory in (("reference", ref_memory), ("replay", web_memory)):
            write(route_dir / f"battle-{engine}-{label}-memory.json", memory)
        write(route_dir / f"battle-{label}-memory-differences.json", delta)

    marker = point("scenario", reference_route[-2], index=reference_route[-2]["data"]["index"])
    web_marker = traces.checkpoint("scenario", (SCENARIO, None, None, None), index=battle["index"])
    for index, label, entry_event, state, inputs_, timeline, draws, rng, options, extra in (
        (0, "reference", marker, initial, reference_inputs, ref_timeline, ref_draws, seed(ref_entry[2]),
         {"godot": measured["godot"], "godotArguments": measured["godotArguments"], "battleSeed": ref_seed}, {}),
        (1, "chrome", web_marker, web_initial, replay_inputs, replay_timeline, replay_draws,
         battle["entry"]["randomSeed"], {"browser": browser["browser"], "url": browser["url"], "battleSeed": seeds[0]},
         {"buildId": build["id"]}),
    ):
        end = pairs["exit"][index]
        if index == 1:
            where = battle["exitSite"]
            end = (traces.checkpoint("state", (SCENARIO, where["scene"], where["section"], where["pc"])), *end[1:])
        tail = boundary_points(entry_event, end, pairs["successor-entry"][index], windows, label, timed=timed)
        filename = "reference.json" if index == 0 else "replay.json"
        if timed:
            options["messageHoldMs" if messages else "dialogueHoldMs"] = hold_ms
            options["fastForward"] = label == "chrome" and bool(physical[label])
            extra.update(rawInputs=raw_reference_events if index == 0 else raw_browser, physicalInputs=physical[label],
                         rawWindows=[{"site": window["site"], "kind": window["kind"], **window[label],
                                      "visibilityExceptions": window.get("visibilityExceptions", [])}
                                     for window in windows["windows"] if label in window])
            if index == 1:
                extra["rawRevealWindows"] = [page for page in browser["windows"]
                                             if page["file"] == SCENARIO and not page["ready"]]
        write(route_dir / filename, battle_envelope(build, route_name, entry_event, state, entry_hash, rng, inputs_,
                                                    timeline, draws, tail, options=options, **extra))

    sources = {label: {"path": str(path), "sha256": file_hash(path)} for label, path in (
        ("reference", ref_path), ("windows", window_path), ("chrome", chrome_dir / "main-battle.json"),
        ("entry", fixture_entry),
        *((item["filename"], chrome_dir / item["filename"]) for item in browser["segments"]),
    )}
    if timed:
        sources["windowsRepeat"] = {"path": str(measured_dir / "trace-2.jsonl"),
                                    "sha256": measured["traceRunSha256"][1]}
        for name in ("entry.json", "predecessor.json", "reference-entry-memory.json"):
            (route_dir / name).write_bytes((fixture_dir / name).read_bytes())
    windows["sources"] = sources
    write(route_dir / "window-comparison.json", windows)
    gaps = [] if tactical else [MISSING_TACTICAL]
    first_gap = windows["firstEvidenceGap"] or next(iter(gaps), None)
    first_mismatch = (boundary_report["entry"]["firstMismatch"] or windows["firstMismatch"]
                      or next((value for value in measured_differences.values() if value), None)
                      or boundary_report["exit"]["firstMismatch"] or boundary_report["successor-entry"]["firstMismatch"])
    row = rows[SCENARIO]
    route_record = {
        "name": route_name, "status": "complete",
        "reproduction": f"Run the version 2 battle tape {reference_dir / 'tape.json'} through New Game. "
                        "Play the recorded opening choices, select and move Cao Cao, then use Wait and end phases "
                        f"through round {actual_outcome['round']}."
                        + (f" Hold every ready battle text window for {hold_ms} ms before clicking." if messages
                           else f" Use a {hold_ms} ms hold on both battle dialogue advance probes." if timed else ""),
        "uncoveredBranches": ["Other commands and battle outcomes"],
    }
    if timed:
        strict = compare_route(route_dir, route_record, row, build, rows)
        if strict["status"] == "blocked" and not first_gap:
            first_gap = strict["firstMismatch"]
        elif strict["status"] == "different" and not first_mismatch:
            first_mismatch = strict["firstMismatch"]
    status = "different" if first_mismatch else "blocked" if first_gap else "match"
    summary = {
        "status": status, "scenario": SCENARIO, "route": route_name, "build": build, "sources": sources,
        "evidence": str(route_dir), "firstMismatch": first_mismatch, "firstEvidenceGap": first_gap,
        "instrumentationGaps": gaps, "boundaries": boundary_report, "observedRoute": route_ids,
        "tacticalState": tactical,
        "instructions": {"reference": len(ref_instructions), "chrome": len(chrome_instructions)},
        "sections": {"reference": len(ref_sections), "chrome": len(replay_sections)},
        "randomDraws": {"reference": len(ref_draws), "chrome": len(replay_draws)},
        "commands": {"reference": ref_commands, "chrome": replay_commands},
        "playerTurns": {"reference": expected_turns, "chrome": actual_turns},
        "outcomes": {"reference": expected_outcome, "chrome": actual_outcome},
        "differences": measured_differences, "windows": {key: value for key, value in windows.items()
                                                         if key not in ("sources", "windows", "settledGodotDialogue")},
    }
    if timed:
        summary["inputAlignment"] = {
            "reference": {"physical": len(raw_reference), "semantic": len(reference_inputs),
                          "uiOnly": physical["reference"]},
            "chrome": {"physical": len(raw_browser), "semantic": len(replay_inputs),
                       "uiOnly": physical["chrome"]},
        }
        summary["strictTraceComparison"] = strict
    write(route_dir / "battle-comparison.json", summary)
    if status != "match":
        route_record.update(status="blocked", firstMismatch={**(first_mismatch or first_gap),
                            "comparison": str(route_dir / "battle-comparison.json"), "firstEvidenceGap": first_gap})
    merge_record(route_dir.parent / "record.json", {
        "version": 1, "id": SCENARIO, "key": row["key"], "sha256": inventory["files"][row["key"]]["sha256"],
        "inventoryDigest": inventory["digest"], "buildId": build["id"],
        "routes": [route_record],
    })
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True, help="Repeated Godot battle capture directory")
    parser.add_argument("--godot-windows", type=Path, required=True, help="Godot visibility capture directory")
    parser.add_argument("--chrome", type=Path, required=True, help="Chrome main-battle capture directory")
    timing = parser.add_mutually_exclusive_group()
    timing.add_argument("--dialogue-hold-ms", type=int, help="Verify a separate timed dialogue capture")
    timing.add_argument("--message-hold-ms", type=int, help="Verify a separate capture holding every ready battle text window")
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    parser.add_argument("--evidence", type=Path, default=ROOT / ".xingai/evidence", help="Parent of build-specific evidence")
    args = parser.parse_args()
    try:
        summary = compare_capture(args.reference, args.godot_windows, args.chrome, args.build, args.inventory,
                                  args.evidence, dialogue_hold_ms=args.dialogue_hold_ms,
                                  message_hold_ms=args.message_hold_ms)
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    print(json.dumps({key: summary[key] for key in ("status", "evidence", "firstMismatch", "firstEvidenceGap")},
                     ensure_ascii=False, indent=2))
    return int(summary["status"] != "match")


if __name__ == "__main__":
    raise SystemExit(main())
