"""Audit a completed native Godot battle against a connected Chrome replay."""

import argparse
from base64 import b64decode
from difflib import SequenceMatcher
from itertools import zip_longest
import json
import math
from pathlib import Path

from .sampling import STRIDES, add_sampling, message_hold
from .battle_evidence import only, verify_served_build
from .build_identity import file_hash, identify_build, served_script_files
from .compare.differences import difference
from .compare.traces import checkpoint
from .compare_battle_windows import (
    actual_click, centered_popup, click_camera, close, compare_pair, geometry_matches, trace, valid_vector,
)
from .connected_evidence import NATIVE_FILES, artifact, random_seed, read_chrome_save, source
from .duel_evidence import compare_duels
from .opening_evidence import SAVE_RANGES, envelope, memory_state, merge_record, normalized_events, write
from .reference_next_battle import TARGETED_ACTIONS, predecessor as native_predecessor
from .reference_story import native_save
from .report import BUILD, INVENTORY, ROOT, compare_route, document, named, open_batch, require
from .tactical_evidence import compare_tactical

SITE = ("scene", "section", "instruction")
RNG = ("bound", "before", "after", "value", "consumed")
WEB_COMMANDS = {"select-unit": "select", "attack-target": "target", "confirm-end-phase": "end-phase",
                "move": "move", "attack": "attack", "wait": "wait"}
GODOT_COMMANDS = {"select-unit": "select", "move-unit": "move", "attack-target": "target"}
TARGETED = tuple(TARGETED_ACTIONS)
ABILITY_MENUS = {f"{kind}-select" for kind in TARGETED}
ABILITY_TARGETS = {f"{kind}-target" for kind in TARGETED}
ABILITY_CLICKS = {f"choose-{kind}" for kind in TARGETED}
for ability in TARGETED:
    WEB_COMMANDS[ability] = ability
    WEB_COMMANDS[f"choose-{ability}"] = GODOT_COMMANDS[f"{ability}-select"] = f"{ability}-select"
    WEB_COMMANDS[f"{ability}-target"] = GODOT_COMMANDS[f"{ability}-target"] = f"{ability}-target"
LABELS = {"攻击": "attack", "待命": "wait", "是": "end-phase",
          "策略": "strategy", "道具": "item", "交换": "exchange", "围攻": "siege", "必杀": "skill"}


def site(row):
    return {key: row[key] for key in SITE}


def read_saved_paths(receipt):
    body, summary = [source(receipt, name) for name in NATIVE_FILES]
    require(summary.parent == body.parent and (body.name, summary.name) == NATIVE_FILES,
            "Save body and summary must share a directory")
    return body.parent


def save_receipt(visit, paths):
    body, summary = NATIVE_FILES
    return {**visit, "body": body, "bodySha256": paths[body]["sha256"],
            "summary": summary, "summarySha256": paths[summary]["sha256"]}


def picture_clock_receipt(events, tape, browser=None):
    batches = [row["data"] for row in events if row["kind"] == "picture-clock"]
    require(batches == tape.get("pictureClock", []), "Native picture clock differs from the trace")
    receipt = []
    last_time = {}
    previous = -1
    prior_phase = 0
    total_polls = 0
    poll_counts = {}

    def add(slots, counts):
        for slot, times in slots.items():
            require(slot in {str(i) for i in range(40)} and isinstance(times, list) and times,
                    "Invalid map picture clock slot")
            for timestamp in times:
                require(type(timestamp) is int and timestamp >= last_time.get(slot, 0),
                        "Map picture clock went backwards")
                last_time[slot] = timestamp
            counts[slot] = counts.get(slot, 0) + len(times)

    for batch in batches:
        index = batch["beforeCommand"]
        require(type(index) is int and previous < index <= len(tape["commands"])
                and (batch["slots"] or batch.get("polls")), "Invalid map picture command index")
        previous = index
        for poll, start, slots in batch.get("polls", []):
            require(type(poll) is int and poll > 0 and type(start) is bool and slots,
                    "Invalid picture poll")
            phase = 2 * poll + int(not start)
            require(phase > prior_phase, "Reordered picture poll")
            prior_phase = phase
            total_polls += 1
            add(slots, poll_counts)
        counts = {}
        add(batch["slots"], counts)
        receipt.append({"beforeCommand": index, "counts": counts})
    if total_polls:
        require(browser and browser.get("picturePollReceipt") == {"delivered": total_polls, "counts": poll_counts},
                "Map picture poll deliveries differ from the native trace")
    return receipt


def checked_native(folder, build):
    capture = document(folder / "capture.json")
    tape_path = source(capture, "tape")
    require(tape_path.resolve() == (folder / "tape.json").resolve(), "Capture used a different native tape")
    tape = document(tape_path)
    path = folder / "trace-1.jsonl"
    require(capture["source"] == {"revision": build["sourceRevision"], "changes": ""}
            and capture["playerProfileVerified"] is True and capture["matchingRuns"] >= 1
            and file_hash(path) == capture["traceSha256"], "Native source, profile or trace is unverified")
    events = trace(path)
    require(events and events[-1]["kind"] == "capture-stop"
            and not any(row["kind"] in ("forced_skip", "error") for row in events),
            "Native battle stopped early or recorded a fault")
    for label, kind in (("inputs", "input"), ("waits", "wait"), ("sections", "section"),
                        ("commands", "player-command"), ("decisions", "setup-decision")):
        rows = [row if label in ("inputs", "waits", "sections") else row["data"]
                for row in events if row["kind"] == kind]
        require(rows == tape[label] and capture.get(label, len(rows)) == len(rows),
                f"Native {label} tape differs from the trace")
    require(tape["entry"] == capture["entry"] and tape["stop"] == capture["stop"] == events[-1]["data"]
            and tape["stop"]["reason"] == "destination-entry" and tape["stop"]["beforeStageStart"] is True,
            "Expected a native battle with a recorded successor autosave")
    load = only(events, lambda row: row["kind"] == "native-load", "native title load")
    require(load["data"] == {"slot": -1, "bodySha256": capture["predecessor"]["autosave.json"]["sha256"]}
            and [row["data"]["action"] for row in tape["inputs"][:2]] == ["title-load", "continue-autosave"],
            "Native battle did not continue from the recorded predecessor autosave")
    prior_dir = read_saved_paths(capture["predecessor"])
    prior, paths, entry_save, visit, state = native_predecessor(prior_dir / "tape.json")
    require(prior["source"] == capture["source"] and prior["sourceFileDigest"] == capture["sourceFileDigest"]
            and all(artifact(path) == capture["predecessor"][name] for name, path in paths.items())
            and visit == tape["entry"] and state == tape["initialState"],
            "Native predecessor tape differs from the battle entry")
    return capture, tape, events, entry_save, document(prior_dir / "tape.json")


def native_boundary(folder, events, scenario, checkpoint):
    event = only(events, lambda row: row["kind"] == "campaign-state" and row["scenario"] == scenario
                 and row["data"]["checkpoint"] == checkpoint, f"native {scenario} {checkpoint}")
    state = event["data"]
    path = folder / "trace-1" / f"{scenario}-{checkpoint}.json"
    require(path.name == state["memoryDump"] and file_hash(path) == state["memoryDigest"],
            f"Native memory snapshot changed at {scenario} {checkpoint}")
    return event, document(path)


def segment_visit(segment):
    return {"file": segment["id"], "index": segment["index"]}


def check_automatic_exit(segment, successor):
    destination = successor["index"]
    require(segment["destination"] == successor["id"] and segment["finish"] in ("scenario-end", "scenes-exhausted"),
            f"Unverified automatic destination after {segment['id']}")
    if segment["finish"] == "scenario-end":
        jumps = [event["data"]["arguments"] for event in segment["events"]
                 if event["kind"] == "instruction" and event["data"]["operation"] == "goto_scenario"]
        require(jumps and jumps[-1] == [(destination - 1) & 0xffff],
                f"Missing recorded automatic scenario jump in {segment['id']}")
    else:
        require(destination == ((segment["index"] + 1) & 0xffff),
                f"Unexpected automatic scenario sequence after {segment['id']}")
    exited, entered = segment["exit"], successor["entry"]
    prior = (destination - 1) & 0xffff
    require(exited["state"]["scenarioIndex"] == prior and entered["state"]["scenarioIndex"] == destination,
            f"Automatic entry scenario register differs after {segment['id']}")
    require({**exited, "memory": entered["memory"], "state": {**exited["state"], "scenarioIndex": destination}} == entered,
            f"Automatic entry state differs after {segment['id']}")
    before, after = exited["memory"], entered["memory"]
    require({**before, "ranges": after["ranges"]} == after
            and before["ranges"][1:] == after["ranges"][1:],
            f"Automatic entry memory differs after {segment['id']}")
    old, new = (b64decode(state["ranges"][0], validate=True) for state in (before, after))
    index = 0x4B0776 - SAVE_RANGES[0]  # CampaignState.scenario (GS + 6).
    require(len(old) >= index + 2 and old[index:index + 2] == prior.to_bytes(2, "little")
            and old[:index] + destination.to_bytes(2, "little") + old[index + 2:] == new,
            f"Automatic entry memory changed outside the scenario register after {segment['id']}")


def checked_battle_segments(folder, replay, visit, destination):
    """Verify every Chrome receipt and keep automatic story visits outside the paired route."""
    manifests = replay["segments"]
    require(len(manifests) >= 2 and
            [{"file": row["file"], "index": row["index"]} for row in manifests[:2]] == [visit, destination],
            "Expected the battle and its immediate paired successor")
    segments, paths = [], []
    for ordinal, manifest in enumerate(manifests):
        index = manifest["index"]
        require(type(index) is int and 0 <= index <= 0xffff, "Invalid Chrome scenario index")
        identifier = f"{'S' if index % 2 else 'R'}_{index // 2:03d}"
        filename = f"segment-{ordinal}-{identifier}.json"
        require(manifest["file"] == identifier and manifest["filename"] == filename,
                "Unexpected Chrome segment path or visit")
        path = folder / filename
        require(file_hash(path) == manifest["sha256"], f"Chrome segment changed: {filename}")
        segment = document(path)
        require(segment_visit(segment) == {"file": identifier, "index": index} and segment["faults"] == []
                and manifest.get("destination") == segment.get("destination")
                and manifest["entry"] == segment["entry"]["battle"]
                and manifest.get("exit") == segment.get("exit", {}).get("battle")
                and manifest["draws"] == sum(draw["consumed"] for draw in segment["random"])
                and manifest.get("instructions") == segment.get("instructionCount"),
                f"Chrome segment receipt differs: {filename}")
        segments.append(segment)
        paths.append(path)
    require(segments[0]["destination"] == destination["file"], "Battle led to a different successor")
    if destination["file"].startswith("S_"):
        successor = segments[1]
        battle_file = visit["file"] + ".eex"
        require(len(segments) == 2
                and not any(key in successor for key in ("lastSite", "finish", "destination", "tactical"))
                and all(successor[key] == [] for key in ("events", "waits", "replies", "sorties", "random"))
                and all(row.get("file") in (None, battle_file)
                        and (row.get("site") or {}).get("file") in (None, battle_file) for row in replay["inputs"]),
                "Chrome continued past the successor battle entry")

    automatic = []
    if len(segments) > 2:
        battle_file = visit["file"] + ".eex"
        inputs = replay["inputs"]
        require(inputs and inputs[-1].get("file") == battle_file and all(
            row.get("file") in (None, battle_file) and
            (row.get("site") or {}).get("file") in (None, battle_file) for row in inputs
        ), "Physical input during the automatic story tail or without a verified battle location")
        for ordinal, segment in enumerate(segments[1:], start=1):
            is_last = ordinal == len(segments) - 1
            require(segment["id"].startswith("R_") and segment["sorties"] == [],
                    "Automatic battle successor route must contain only story visits")
            waits, replies = segment["waits"], segment["replies"]
            require(0 <= len(waits) - len(replies) <= int(is_last) and all(
                wait["request"]["kind"] == "effect"
                and reply["reply"]["kind"] == "effect" and reply["reply"]["payload"] == {"kind": "done"}
                and all(wait[key] == reply[key] for key in ("after", "location", "request"))
                for wait, reply in zip(waits, replies)
            ), f"Input or unverified effect wait during automatic story {segment['id']}")
            if is_last:
                require(not segment.get("destination") and not segment.get("finish"),
                        "Automatic story destination is missing its next segment")
            else:
                successor = segments[ordinal + 1]
                check_automatic_exit(segment, successor)
                automatic.append({"from": segment_visit(segment), "to": segment_visit(successor)})
    return segments, paths, automatic


def check_battle_finish(battle, successor, native_exit):
    if battle["finish"] == "scenes-exhausted":
        return
    # Battle captures keep section events instead of millions of instruction rows.
    # For explicit ends, verify the terminal site and both scenario registers.
    site = battle.get("exitSite") or {}
    require(battle["finish"] == "scenario-end" and site.get("operation") == "end"
            and site.get("file") == battle["id"] + ".eex"
            and (site.get("scene"), site.get("section"), site.get("pc"))
            == tuple(native_exit[key] for key in SITE)
            and battle["exit"]["state"]["scenarioIndex"] == (successor["index"] - 1) & 0xffff
            and successor["entry"]["state"]["scenarioIndex"] == successor["index"],
            "Explicit battle exit differs from the native terminal site or successor")


def checked_chrome(folder, prior_path, tape_path, build_path, build, rows, visit, destination):
    replay = document(folder / "replay.json")
    prior = document(prior_path)
    for capture in (prior, replay):
        require(capture["build"] == build and capture["errors"] == [] and not any(capture.get(key) for key in (
            "failure", "evidenceFailure", "servedFilesFailure")), "Chrome capture failed or used a different export")
    require(source(replay["sources"], "predecessor").resolve() == prior_path.resolve()
            and source(replay["sources"], "reference").resolve() == tape_path.resolve(),
            "Chrome used a different predecessor or battle tape")
    require(prior["firstDifference"] is None, "Chrome predecessor replay diverged")
    previous, entry = prior["segments"][-2:]
    seed = replay["sources"]["seed"]
    if prior.get("successorSave"):
        prior_file = source(prior["sources"], "reference")
        prior_tape = document(prior_file)
        native = document(tape_path.with_name("capture.json"))
        prior_visit = {key: prior_tape["entry"][key] for key in ("file", "index")}
        require(prior_file.resolve() == (read_saved_paths(native["predecessor"]) / "tape.json").resolve()
                and prior_tape["result"]["result"] == 2 and prior["terminal"] == prior_tape["result"]
                and prior["completedCommands"] == len(prior_tape["commands"])
                and prior["outcome"]["successor"] == visit and visit["file"].startswith("S_"),
                "Battle handoff does not match the native predecessor")
        checked, _, _ = checked_battle_segments(prior_path.parent, prior, prior_visit, visit)
        prior_location, observed = checked
        require(seed == {name: artifact(prior_path.parent / name) for name in NATIVE_FILES}
                and prior["successorSave"] == save_receipt(visit, seed), "Chrome battle handoff save differs")
    else:
        require(prior["firstInputDifference"] is None, "Chrome predecessor inputs diverged")
        prior_location = document(source({"previous": previous}, "previous"))
        observed = document(source({"entry": entry}, "entry"))
        require(seed == entry["entrySave"] and all(file_hash(source(prior["destinationAutosave"], name))
                == seed[name]["sha256"] for name in NATIVE_FILES), "Chrome seeded a different autosave")
    require(prior_location["id"] == previous["file"] and prior_location["index"] == previous["index"]
            and prior_location["destination"] == observed["id"] == visit["file"]
            and observed["index"] == entry["index"] == visit["index"], "Chrome predecessor led to a different visit")
    seed_dir = read_saved_paths(seed)
    seed_ordinal = json.loads(document(seed_dir / "autosave.json")["payload"])["random"]["ordinal"]
    require(type(seed_ordinal) is int and seed_ordinal >= 0, "Invalid predecessor RNG position")
    read_chrome_save(seed_dir, save_receipt(visit, seed), observed["entry"], seed_ordinal, visit, kind="battle")
    segments, _, automatic = checked_battle_segments(folder, replay, visit, destination)
    for segment in segments:
        require(rows[segment["id"]]["index"] == segment["index"],
                f"Chrome visit is absent from the build inventory: {segment['id']}")
    for capture, resources in (
        (prior, [rows[item["file"]] for item in prior["segments"][:-1]]),
        (replay, [rows[segment["id"]] for segment in segments]),
    ):
        # The predecessor capture predates the redundant boot-file receipt.
        view = {**capture, "servedHashes": capture.get("servedHashes", capture["servedFiles"])}
        verify_served_build(view, build_path, served_script_files(build_path, build["generation"], resources))
    battle, successor = segments[:2]
    require(battle["destination"] == destination["file"]
            and replay["captureSuccessorSave"] is True
            and replay["firstWait"] in battle["waits"]
            and all(battle["entry"][key] == observed["entry"][key] for key in ("state", "memory", "randomSeed")),
            "Chrome title load or successor transition differs from the captured checkpoints")
    return replay, battle, successor, prior_location, seed_ordinal, automatic


def section_and_rng(events, battle, replay, tape, seed_ordinal):
    sections, draws = [], []
    consumed = 0
    clock = only(events, lambda row: row["kind"] == "battle-seed", "battle clock sample")["data"]["seed"]
    require(replay["clockReads"] and [row["supplied"] for row in replay["clockReads"]] == [clock]
            and clock == replay["tape"]["seed"] == tape["options"]["seed"], "Battle clock seeds differ")
    for event in events:
        if event["kind"] == "section":
            sections.append(site(event))
        if event["kind"] == "random":
            draws.append({**site(event), **{key: event["data"][key] for key in RNG}, "afterSection": len(sections)})
            require(type(event["data"]["consumed"]) is bool, "Native RNG consumption is unobserved")
            consumed += event["data"]["consumed"]
            require(event["data"]["ordinal"] == consumed,
                    "Native RNG ordinals are out of order")
    web_draws = []
    ordinal = seed_ordinal
    rng_state = clock
    for draw in battle["random"]:
        require(type(draw["consumed"]) is bool and draw["ordinal"] == ordinal and draw["before"] == rng_state,
                "Chrome RNG stream is out of order or discontinuous")
        ordinal += draw["consumed"]
        rng_state = draw["after"]
        web_draws.append({"scene": draw["site"]["scene"], "section": draw["site"]["section"],
                          "instruction": draw["site"]["pc"], **{key: draw[key] for key in RNG},
                          "afterSection": draw["eventIndex"]})
    require(draws and rng_state == battle["exit"]["randomSeed"], "Missing battle RNG or incorrect exit seed")
    return {"sections": len(sections), "randomDraws": len(draws), "consumed": ordinal - seed_ordinal,
            "sectionsDifference": difference(sections, [site(row) for row in battle["events"]], "sections"),
            "randomDifference": difference(draws, web_draws, "random")}, ordinal


def ordered_commands(tape, browser, scenario):
    native, web = [], []
    require([row["data"]["details"]["ordinal"] for row in tape["inputs"]] == list(range(len(tape["inputs"])))
            and [row["ordinal"] for row in browser["inputs"]] == list(range(len(browser["inputs"])))
            and [row["action"] for row in browser["inputs"][:3]] == ["skip-intro", "title-load", "continue-autosave"],
            "Native or Chrome physical input order is invalid")
    native_tape = []
    pending = None
    for row in tape["inputs"]:
        action = row["data"]["action"]
        details = row["data"]["details"]
        kind = LABELS.get(details.get("label")) if action == "battle-command" else GODOT_COMMANDS.get(action)
        if not kind:
            continue
        if pending:
            name = pending["kind"]
            picking = "id" not in pending
            expected = f"{name}-select" if picking else f"{name}-target"
            require(kind == expected and details["round"] == pending["round"]
                    and details["slot"] == pending["slot"], "Invalid ability input order, slot or round")
            if picking:
                pending["id"] = details["id"]
                control = {"id": details["id"]}
            else:
                require(details["id"] == pending["id"], "Ability target used a different selection")
                control = {"cell": details["cell"]}
                native_tape.append({"command": {"kind": name, "id": pending["id"], **control},
                                    "round": details["round"]})
                pending = None
            native.append({"kind": kind, **control, "round": details["round"], **site(row)})
            continue
        if kind in TARGETED:
            pending = {"kind": kind, "round": details["round"], "slot": details["slot"]}
            native.append({"kind": kind, "round": details["round"], **site(row)})
            continue
        require(kind in ("select", "move", "target", "attack", "wait", "end-phase"),
                "Unexpected battle action without a supported command")
        command = {"kind": kind}
        if kind in ("select", "target"):
            command["slot"] = details["slot" if kind == "select" else "target"]
        if kind in ("select", "move", "target"):
            command["cell"] = details["cell"]
        native_tape.append({"command": command, "round": details["round"]})
        control = {key: value for key, value in command.items() if key != "slot" or kind == "select"}
        native.append({**control, "round": details["round"], **site(row)})
    require(pending is None, "Incomplete ability input sequence")
    require([{**row, "command": {key: val for key, val in row["command"].items()
             if key != "cell" or row["command"]["kind"] not in ("select", "target")}} for row in native_tape] == tape["commands"]
            and native_tape == browser["tape"]["commands"], "Chrome command plan differs from native physical inputs")
    for row in browser["inputs"]:
        kind = WEB_COMMANDS.get(row["action"])
        if not kind:
            continue
        require(row["file"] == f"{scenario}.eex", "Chrome command clicked outside the target battle")
        control = {"kind": kind, "round": int(row["round"])}
        if kind in ("select", "move", "target") or kind in ABILITY_TARGETS:
            control["cell"] = [int(value) for value in row["cell"].split(",")]
        if kind in ABILITY_MENUS:
            control["id"] = int(row["id"])
        if kind == "select":
            control["slot"] = int(row["slot"])
        where = row["site"]
        web.append({**control, "scene": where["scene"], "section": where["section"], "instruction": where["pc"]})
    require(browser["completedCommands"] == len(native_tape), "Chrome did not complete the command plan")
    return {"nativePhysicalInputs": len(tape["inputs"]), "chromePhysicalInputs": len(browser["inputs"]),
            "commands": len(native_tape), "difference": difference(native, web, "physicalCommands")}


def authored_waits(tape, battle, runtime=(), verified_duel_indices=()):
    native, web = [], []
    payload_keys = ("text", "speaker", "options", "persons", "mask")
    matched_runtime = {row["nativeWait"]: row for row in runtime}
    for ordinal, row in enumerate(tape["waits"]):
        kind, payload = (row["data"][key] for key in ("kind", "payload"))
        if kind in ("dialogue", "dialogue-three", "message", "choice", "objectives"):
            body = {key: payload[key] for key in payload_keys if key in payload}
            if body.get("speaker") == -1:
                body["speaker"] = None
            if kind == "objectives":
                body["text"] += f"\n回合限制：{payload['turnLimit']}回合"
                body["speaker"] = None
            native.append((ordinal, {**site(row), "kind": kind, **body}))
    for index, row in enumerate(battle["waits"]):
        if row["request"]["kind"] != "input" or index in verified_duel_indices:
            continue
        payload = row["request"]["payload"]
        kind = "message" if payload["kind"] == "grant" else payload["kind"]
        if kind == "dialogue" and payload.get("layout") == "battle-goal":
            kind = "objectives"
        web.append({**site(row["location"]), "kind": kind,
                    **{key: payload[key] for key in payload_keys if key in payload}})
    for wait, reply in zip(battle["waits"], battle["replies"], strict=True):
        require(all(wait[key] == reply[key] for key in ("after", "location", "request")),
                "Chrome wait and reply order differs")
    scripted = [(index, row) for index, (ordinal, row) in enumerate(native) if ordinal not in matched_runtime]
    first = next((index for index, ((_, left), right) in enumerate(zip(scripted, web)) if left != right),
                 min(len(scripted), len(web)))
    expected_index, expected = scripted[first] if first < len(scripted) else (len(native), None)
    mismatch = None if [row for _, row in scripted] == web else {
        "index": expected_index, "chromeIndex": first, "expected": expected,
        "actual": web[first] if first < len(web) else None,
    }
    matching = SequenceMatcher(None, [json.dumps(row, sort_keys=True) for _, row in scripted],
                               [json.dumps(row, sort_keys=True) for row in web], autojunk=False)
    differences = [
        {"native": [{"index": index, **row} for index, row in scripted[a:b]],
         "chrome": [{"index": index, **web[index]} for index in range(c, d)]}
        for operation, a, b, c, d in matching.get_opcodes() if operation != "equal"
    ]
    native_messages = [row for _, row in native if row["kind"] == "message"]
    web_messages = [row for row in web if row["kind"] == "message"]
    return {"native": len(native), "chrome": len(web), "firstMismatch": mismatch,
            "matchedRuntime": list(runtime), "differences": differences,
            "messages": len(native_messages), "messagesMatch": native_messages == web_messages}


def window_check(native, web, camera):
    expected = native["data"]
    return {**site(native), "textMatches": all(expected[key] == web[key] for key in ("speaker", "lines")),
            "geometryMatches": all(geometry_matches(expected, web, key) for key in ("boxes", "hitTargets")),
            "godotBoxes": expected["boxes"], "chromeBoxes": web["boxes"], "godotCamera": camera,
            "chromeCamera": web.get("camera")}


def native_ready_windows(events, scenario):
    windows = []
    wait = camera = pending = continuation = None
    wait_ordinal = -1
    commands = 0
    round_number, side = 1, "player"
    for row in events:
        kind, data = row["kind"], row.get("data")
        if kind == "wait":
            wait_ordinal += 1
        if row.get("scenario", scenario) != scenario:
            continue
        location = site(row)
        if continuation and (location != continuation[0] or kind not in ("input", "window-camera", "window")):
            continuation = None
        if kind == "wait":
            wait = (location, data, wait_ordinal)
        elif kind == "section":
            wait = None
        elif kind == "phase-start":
            round_number = data["round"]
            side = ("player", "ally", "enemy")[data["phase"]]
        elif kind == "window-camera":
            camera = (location, data)
        elif kind == "window":
            camera_measurement = camera[1] if camera and camera[0] == location else {}
            page = {**data, "camera": camera_measurement.get("camera"),
                    **({"openCamera": camera_measurement["openCamera"]} if "openCamera" in camera_measurement else {})}
            camera = None
            source = wait if wait and wait[0] == location and wait[1]["kind"] in (
                "dialogue", "dialogue-three", "message", "choice",
            ) else None
            if not source and continuation and page.get("speaker") == continuation[3]:
                source = continuation
            continuation = None
            label = source[1]["kind"] if source else "unknown"
            if not source and ("popupTiles" in page or centered_popup(page, allow_unmeasured_tiles=True)):
                label = "strategy-popup"
                if "popupTiles" in page:
                    page["boxes"] = page["boxes"][:1] + page["popupTiles"]
            pending = {"site": location, "kind": label, "pages": [page], "round": round_number,
                       "side": side, "afterCommands": commands, "windowIndex": len(windows)}
            if source:
                pending.update(payload=source[1]["payload"], waitOrdinal=source[2])
                wait = None
            windows.append(pending)
        elif kind == "input":
            action, details = data["action"], data["details"]
            if action != "reveal_text":
                continuation = None
            if action in GODOT_COMMANDS or action == "battle-command" and details.get("label") in LABELS:
                commands += 1
            if pending:
                expected = ("choice",) if pending["kind"] == "choice" else ("advance_text", "advance_popup")
                if pending["site"] == location and action in expected:
                    pending["pages"][0]["input"] = data
                    # A multi-page speech has one wait but a measured window and
                    # physical advance for each page, sometimes at a shared site.
                    if pending["kind"] == "dialogue" and action == "advance_text":
                        continuation = (location, {"kind": "dialogue", "payload": pending["payload"]},
                                        pending["waitOrdinal"], pending["pages"][0]["speaker"])
                pending = None
        elif kind == "grant" and windows:
            last = windows[-1]
            if last["site"] == location and last["kind"] == "message":
                last["kind"] = "grant"
    return windows


def ready_key(window):
    page = window["pages"][0]
    return (tuple(window["site"].values()), window["kind"], window["round"], window["afterCommands"],
            page["speaker"], tuple(page["lines"]))


def ready_timing(timing, requested, *, message=False):
    if timing is None:
        return requested is None
    if not isinstance(timing, dict):
        return False
    ready, pressed, held = (timing.get(key) for key in ("readyAtMs", "actionAtMs", "heldMs"))
    return (type(requested) is int and requested > 0
            and timing.get("requestedMs", requested) == requested
            and valid_vector([ready, pressed, held], 3) and ready >= 0 and held >= requested
            and math.isclose(pressed - ready, held, rel_tol=0, abs_tol=0.001)
            and valid_vector(timing.get("readyCamera"), 2)
            and (not message or valid_vector(timing.get("actionCamera"), 2)))


def native_advance(page, kind):
    event = page.get("input", {})
    details = event.get("details", {})
    logical = details.get("logical")
    hit = page["hit"]
    targets = page["hitTargets"]
    if kind == "choice":
        if event.get("action") != "choice" or hit != details.get("row"):
            return False
    elif event.get("action") not in ("advance_text", "advance_popup") or hit != 0:
        return False
    if (details.get("event") != "left_click" or not valid_vector(logical, 2)
            or type(hit) is not int or not 0 <= hit < len(targets) or not valid_vector(targets[hit], 4)):
        return False
    x, y, width, height = targets[hit]
    return x <= logical[0] < x + width and y <= logical[1] < y + height


def ready_audit(events, browser, scenario):
    native = native_ready_windows(events, scenario)
    chrome = []
    commands = 0
    chrome_windows = {row["input"]: row for row in browser["windows"] if row["ready"] is True}
    for index, click in enumerate(browser["inputs"]):
        row = chrome_windows.get(index)
        prompt = click.get("wait", {})
        if row and row["file"] == scenario and not prompt.get("battleGoal"):
            chrome.append({"site": site(row["location"]), "kind": row["kind"], "round": int(click["round"]),
                           "afterCommands": commands, "pages": [{**row, "input": click}]})
        if click["action"] in WEB_COMMANDS:
            commands += 1
    require(native and chrome, "No observed visible battle windows")
    native_message_hold = next(
        (data["details"]["messageTiming"].get("requestedMs") for row in events
         if row["scenario"] == scenario and row["kind"] == "input"
         and isinstance((data := row["data"])["details"].get("messageTiming"), dict)),
        None,
    )
    native_dialogue = next((window for window in native if window["kind"] == "dialogue"), None)
    chrome_dialogue = next((window for window in chrome if window["kind"] == "dialogue"), None)
    first_ready = None
    if native_dialogue and chrome_dialogue:
        page = native_dialogue["pages"][0]
        first_ready = window_check({**native_dialogue["site"], "data": page},
                                   chrome_dialogue["pages"][0], page["camera"])
    matcher = SequenceMatcher(None, list(map(ready_key, native)), list(map(ready_key, chrome)), autojunk=False)
    differences, exceptions, runtime = [], [], []
    for op, a, b, c, d in matcher.get_opcodes():
        if op != "equal":
            for reason, windows in (("missing_visible_checkpoint", native[a:b]),
                                    ("extra_visible_checkpoint", chrome[c:d])):
                for window in windows:
                    page = window["pages"][0]
                    physical = page.get("input", {})
                    differences.append({**window["site"], "reason": reason, "round": window["round"],
                                        "kind": window["kind"], "speaker": page["speaker"], "lines": page["lines"],
                                        "afterCommands": window["afterCommands"],
                                        "input": physical.get("details", physical).get("ordinal")})
            continue
        for left, right in zip(native[a:b], chrome[c:d], strict=True):
            raw, shown = left["pages"][0], right["pages"][0]
            click = shown["input"]
            issues, adjustments = compare_pair(left, right, scenario=scenario)
            if left["kind"] == "strategy-popup" and len(raw["boxes"]) < 2:
                issues.insert(0, {"reason": "missing_godot_strategy_popup_tiles", "category": "evidence"})
            runtime_message = left["kind"] == "message" and shown.get("battleMessage") is True
            inherited = (left["kind"] == "dialogue" or runtime_message) and click["phase"] == "running"
            if inherited and not (left["side"] == click["side"] and click["wait"].get("state") == "ready"):
                issues.append({"reason": "runtime_phase_or_readiness"})
            physical = native_advance(raw, left["kind"]) and actual_click(shown, left["kind"], scenario)
            if not physical:
                issues.append({"reason": "unverified_physical_advance"})
            details = raw.get("input", {}).get("details", {})
            timing = {}
            for field in ("messageTiming", "dialogueTiming"):
                message = field == "messageTiming"
                native_timing, web_timing = details.get(field), click.get(field)
                # Choices are selected by row. Neither player holds an advance button.
                if left["kind"] == "choice":
                    if native_timing is not None or web_timing is not None:
                        issues.append({"reason": "unexpected_choice_advance_timing", "field": field})
                    continue
                web_hold = browser.get("messageHoldMs") if message else browser.get("dialogueHoldMs")
                if not message and web_timing is not None:
                    web_hold = web_hold or browser.get("openingDialogueHoldMs")
                native_hold = native_message_hold if message else None
                # Sampled reruns can reuse a full native tape. Each engine must still
                # prove its own requested interval and the same camera at the click.
                shorter = (message and STRIDES.get(browser.get("testMode"), 1) > 1
                           and web_hold == message_hold(native_hold, browser["testMode"]))
                if native_timing is not None or web_timing is not None or web_hold or native_hold:
                    timing[field] = {"native": native_timing, "chrome": web_timing}
                    pan_hold = (native_timing or {}).get("panHoldMs")
                    if (not ready_timing(native_timing, native_hold, message=message)
                            or not ready_timing(web_timing, web_hold, message=message)
                            or pan_hold is not None and (pan_hold != 600 or not web_timing
                                or min(native_timing["heldMs"], web_timing["heldMs"]) < pan_hold)
                            or native_timing is not None and web_timing is not None
                            and native_hold != web_hold and not shorter):
                        issues.append({"reason": "invalid_ready_advance_timing", "timing": timing[field]})
                    elif native_timing and web_timing:
                        cameras = [click_camera(page, messages=message) for page in (raw, shown)]
                        if not all(valid_vector(camera, 2) for camera in cameras) or not close(*cameras):
                            issues.append({"reason": "click_camera_geometry", "godotCamera": cameras[0],
                                           "chromeCamera": cameras[1]})
            payload = left.get("payload", {})
            expected_text = payload.get("text", "").replace("\r\n", "\n")
            speaker = payload.get("speaker")
            rendered = "\n".join(shown["lines"])
            displayed = f"{shown['speaker']}\n\n{rendered}" if shown["speaker"] else rendered
            identity = (runtime_message and payload.get("style") == 2 and not shown["speaker"]
                        or left["kind"] == "dialogue" and speaker is not None and "speakerId" in shown
                        and shown["speakerId"] == (None if speaker == -1 else speaker))
            # A coloured bark has control codes in its payload, but only its
            # visible words in both engines' painted lines.
            source_text = shown.get("battleText", rendered).replace("\r\n", "\n")
            if (inherited and physical and "waitOrdinal" in left and identity
                    and expected_text == source_text and raw["lines"] == shown["lines"]
                    and click["wait"].get("text") == displayed
                    and geometry_matches(raw, shown, "hitTargets")
                    and not any(issue["reason"] in ("runtime_phase_or_readiness", "invalid_ready_advance_timing")
                                for issue in issues)):
                runtime.append({"nativeWait": left["waitOrdinal"], "nativeInput": details["ordinal"],
                                "chromeInput": click["ordinal"], **left["site"], "speaker": speaker,
                                "text": expected_text, "hitTargets": raw["hitTargets"], "round": left["round"],
                                "side": left["side"], "afterCommands": left["afterCommands"], **timing})
            point = {**left["site"], "kind": left["kind"], "round": left["round"],
                     "nativeWindow": left["windowIndex"], "chromeInput": click["ordinal"]}
            for adjustment in adjustments:
                exceptions.append({**point, **adjustment, "approved": not issues})
            if issues:
                differences.append({**point, "reason": issues[0]["reason"], "issues": issues,
                                    "godotBoxes": raw["boxes"], "chromeBoxes": shown["boxes"],
                                    "godotCamera": raw["camera"], "chromeCamera": shown.get("camera"),
                                    **({"godotOpenCamera": raw["openCamera"]} if "openCamera" in raw else {}),
                                    **({"chromeDialogueCameras": shown["dialogueCameras"]}
                                       if "dialogueCameras" in shown else {})})
    return {"nativeWindows": len(native), "chromeWindows": len(browser["windows"]),
            "chromeReadyWindows": len(chrome),
            "pairedReadyWindows": sum(block.size for block in matcher.get_matching_blocks()),
            "firstReadyDialogue": first_ready, "firstWindowGap": differences[0] if differences else None,
            "windowDifferences": differences, "visibilityExceptions": exceptions}, runtime


def ability_controls(tape, browser):
    """Pair the menu, selected control and board picker for each targeted command."""
    actions = [(i, row["command"]) for i, row in enumerate(tape["commands"])
               if row["command"]["kind"] in TARGETED]
    menus = [row["data"] for row in tape["waits"] if row["data"]["kind"] in ABILITY_MENUS]
    boards = [row["data"] for row in tape["waits"] if row["data"]["kind"] in ABILITY_TARGETS]
    picks = [row for row in browser.get("inputs", ()) if row["action"] in ABILITY_CLICKS]
    gaps = []

    def controls(menu):
        return [(row["id"], row["row"], row["label"].replace("　", " "), row["enabled"], row["box"])
                for row in menu["controls"]]

    for action, menu, board, web, picker, click in zip_longest(
            actions, menus, boards, browser.get("abilityMenus", ()), browser.get("abilityTargets", ()), picks):
        if any(row is None for row in (action, menu, board, web, picker, click)):
            gaps.append({"reason": "missing_ability_controls", "command": action and action[0]})
            continue
        index, command = action
        kind, selected, cell = (command[key] for key in ("kind", "id", "cell"))
        panel, targets = menu["payload"], board["payload"]
        slot = panel["slot"]
        causes = []
        if (menu["kind"] != kind + "-select" or board["kind"] != kind + "-target"
                or targets["slot"] != slot or targets["id"] != selected
                or any((row["index"], row["kind"], row["slot"]) != (index, kind, slot) for row in (web, picker))
                or any(targets[key] != picker[key] for key in ("id", "mode", "itemMode"))):
            causes.append("action")
        if (web["title"] != panel["title"].replace("　", " ") or web["box"] != panel["box"]
                or controls(web) != controls(panel)):
            causes.append("menu")
        chosen = web["chosen"]
        point = click.get("logical", [click.get("x"), click.get("y")])
        if (not chosen or chosen not in web["controls"] or chosen["id"] != selected or not chosen["enabled"]
                or click["id"] != selected or chosen["hit"] != point or not valid_vector(point, 2)):
            causes.append("click")
        else:
            x, y, w, h = chosen["box"]
            if not (x <= point[0] < x + w and y <= point[1] < y + h):
                causes.append("hit_bounds")
        left, top = picker["camera"]

        def visible(pos):
            x, y = pos
            return left - 48 < x * 48 < left + 640 and top - 48 < y * 48 < top + 480

        legal = targets["legalCells"]
        if (sorted(legal) != sorted(picker["legalCells"])
                or sorted(pos for pos in legal if visible(pos)) != sorted(picker["cells"])
                or cell not in picker["cells"]):
            causes.append("highlights")
        occupants = [row for row in targets["targets"] if visible(row["cell"])]
        target = next((row["slot"] for row in occupants if row["cell"] == cell), 254)
        if (sorted(occupants, key=lambda row: row["slot"]) != sorted(picker["occupants"], key=lambda row: row["slot"])
                or picker["chosen"] != {"cell": cell, "target": target}):
            causes.append("target")
        if causes:
            gaps.append({"reason": "ability_control_difference", "command": index, "fields": causes})
    return gaps


def visible_controls(events, tape, browser, battle, visibility):
    windows = browser["windows"]
    last = -1
    for row in windows:
        index = row["input"]
        require(type(index) is int and last < index < len(browser["inputs"]), "Chrome window inputs are out of order")
        click = browser["inputs"][index]
        where = click["site"]
        require(site(row["location"]) == site({**where, "instruction": where["pc"]})
                and row["viewport"] == browser["viewport"]
                and valid_vector([click["x"], click["y"]], 2)
                and any(x <= click["x"] < x + width and y <= click["y"] < y + height
                        for x, y, width, height in row["hitTargets"]),
                f"Chrome input {index} was outside the recorded window or script site")
        last = index
    menus = [row["data"]["payload"]["controls"] for row in tape["waits"]
             if row["data"]["kind"] == "command-menu"
             and any(item["label"] == "攻击" for item in row["data"]["payload"]["controls"])]
    native_movement = [row["data"]["payload"] for row in tape["waits"] if row["data"]["kind"] == "player-movement"]
    web_movement = [row["data"] for row in battle["tactical"]["events"] if row["kind"] == "player-movement"]
    move_by_command = [index for index, row in enumerate(tape["commands"]) if row["command"]["kind"] == "move"]
    menus_by_command = [index for index, row in enumerate(tape["commands"])
                        if row["command"]["kind"] in ("wait", "attack", *TARGETED)]
    movement = []
    control_gaps = ability_controls(tape, browser)
    for index, native, web, state in zip_longest(move_by_command, native_movement,
                                                 browser.get("movement", ()), web_movement):
        if index is None or any(row is None for row in (native, web, state)):
            control_gaps.append({"reason": "missing_movement_controls", "command": index,
                                 "nativeMeasured": native is not None, "chromeMeasured": web is not None,
                                 "chromeTacticalMeasured": state is not None})
            continue
        highlights = {tuple(map(int, cell.split(","))) for cell in web["visibleHighlights"]}
        allowed = {tuple(cell) for cell in native["legalDestinations"]}
        destination = tuple(tape["commands"][index]["command"]["cell"])
        if (web["index"] != index or native["slot"] != web["slot"] or state["slot"] != native["slot"]
                or {tuple(cell) for cell in state["legalDestinations"]} != allowed
                or highlights - allowed or destination not in highlights):
            movement.append(index)
    menu_differences = []
    for index, native, web in zip_longest(menus_by_command, menus, browser.get("actionMenus", ())):
        if index is None or native is None or web is None:
            control_gaps.append({"reason": "missing_action_menu_controls", "command": index,
                                 "nativeMeasured": native is not None, "chromeMeasured": web is not None})
            continue
        commands = sorted(LABELS[row["label"]] for row in native
                          if row["enabled"] and row["label"] in LABELS)
        if web["index"] != index or commands != web["actual"]:
            menu_differences.append(index)
    return {**visibility, "movementPrompts": len(move_by_command), "actionMenus": len(menus),
            "movementMismatches": movement, "actionMenuMismatches": menu_differences,
            "controlObservationGaps": control_gaps}


def chrome_dialogue_boxes(boxes, open_camera=None):
    """Represent native paint origins on Chrome's 1/64 CSS pixel layout grid.

    The raw captures and ready_audit retain the unmodified coordinates. Only
    the paint offset is quantized. Sizes and actionable rectangles remain exact.
    """
    def origin(position, axis):
        # Godot's float32 camera can leave a translated group one float step
        # below a whole pixel (e.g. 221.999984741211). Truncating that residue
        # directly would introduce a full CSS layout step of error.
        nearest = round(position)
        if abs(position - nearest) <= 2 ** -16 + 1e-12:
            return nearest
        # A float32 camera between 256 and 512 has a 1/32768 pixel step.
        # Only cancel that residue when the measured camera accounts for
        # it exactly and the unprojected coordinate is an integer.
        if valid_vector(open_camera, 2):
            camera = open_camera[axis]
            if (256 <= abs(camera) < 512 and abs(position - nearest) <= 2 ** -15 + 1e-12
                    and abs(position + camera - nearest - round(camera)) <= 1e-12):
                return nearest
        return math.trunc(position * 64) / 64

    return [[origin(x, 0), origin(y, 1), width, height]
            for x, y, width, height in boxes]


def complete_pair(route_dir, route, build, capture, tape, events, replay, battle, prior, outcome, exceptions=()):
    scenario = battle["id"]
    entry = tape["initialState"]
    original = source(capture["predecessor"], "autosave.json")
    route_dir.mkdir(parents=True, exist_ok=True)
    predecessor = route_dir / "predecessor.save"
    predecessor.write_bytes(original.read_bytes())
    fixture = write(route_dir / "entry.json", {"initialState": entry, "predecessor": {
        "kind": "verified_save", "scenario": prior["id"], "capture": str(original),
        "sha256": file_hash(predecessor),
    }})
    start = checkpoint("scenario", (scenario, None, None, None), index=battle["index"])
    approved_native = {item["nativeWindow"] for item in exceptions if item["approved"]}
    approved_chrome = {item["chromeInput"] for item in exceptions if item["approved"]}
    for godot, raw in ((True, events), (False, battle["events"])):
        timeline, random, visible = [], [], []

        def location(row):
            return scenario, *(row[key] for key in SITE)

        def section(row):
            point = checkpoint("section", location(row), selected=row["section"])
            timeline.append(point)

        def draw(where, row):
            if row["consumed"]:
                point = checkpoint("random", where, ordinal=len(random), **{key: row[key] for key in RNG})
                random.append(point)
                timeline.append(point)

        def window(where, data, approved, native_dialogue=False):
            observed = {key: data[key] for key in ("speaker", "lines", "hitTargets")}
            if approved:
                observed["geometry"] = "approved-readable-dialogue"
            else:
                observed["boxes"] = (chrome_dialogue_boxes(data["boxes"], data.get("openCamera")) if native_dialogue
                                     else data["boxes"])
            # Godot serializes Vector2 dimensions as floats. Preserve fractional
            # values for rejection by the evidence schema.
            viewport = [int(n) if isinstance(n, float) and n.is_integer() else n for n in data["viewport"]]
            visible.append(checkpoint("visible", where, check="ready-window", viewport=viewport,
                                      observed=observed))

        if godot:
            for event in raw:
                kind = event["kind"]
                if kind == "section":
                    section(event)
                if kind == "random":
                    draw(location(event), event["data"])
            for measured in native_ready_windows(raw, scenario):
                window(location(measured["site"]), measured["pages"][0],
                       measured["windowIndex"] in approved_native, measured["kind"] == "dialogue")
            seed = tape["options"]["seed"]
        else:
            consumed_sections = 0
            for row in battle["random"]:
                for event in raw[consumed_sections:row["eventIndex"]]:
                    section(event)
                consumed_sections = row["eventIndex"]
                where = row["site"]
                draw((scenario, where["scene"], where["section"], where["pc"]), row)
            for event in raw[consumed_sections:]:
                section(event)
            for row in replay["windows"]:
                if (row["ready"] and row.get("file", scenario) == scenario
                        and not replay["inputs"][row["input"]].get("wait", {}).get("battleGoal")):
                    window(location(row["location"]), row, row["input"] in approved_chrome)
            seed = replay["clockReads"][0]["supplied"]
        end = outcome["native" if godot else "chrome"]
        exit_site = location(end["site"])
        initial = entry if godot else memory_state(
            {**battle["entry"]["state"], "randomSeed": battle["entry"]["randomSeed"]}, battle["entry"]["memory"])
        checkpoints = normalized_events(start, timeline, exit_site, [initial, end], visible, battle["destination"])
        plan = tape["commands"] if godot else replay["tape"]["commands"]
        inputs = [{**row, "action": row["command"]["kind"], "ordinal": index} for index, row in enumerate(plan)]
        if not godot:
            # prepareCommands adds click coordinates to slot-based picks only.
            # Movement and ability cells belong to the original command.
            inputs = [{**row, "command": {key: value for key, value in row["command"].items()
                       if key != "cell" or row["action"] not in ("select", "target")}} for row in inputs]
        options = {"godotArguments": capture["godotArguments"]} if godot else {"browser": replay["browser"], "url": replay["url"]}
        write(route_dir / ("reference.json" if godot else "replay.json"), envelope(
            build, route, initial, checkpoints, fixture, seed, inputs, [], random,
            options=options, forcedSkips=[], **({} if godot else {"buildId": build["id"]})))


def pair_battle(godot, chrome, previous, build_path, inventory_path, evidence, scenario,
                route, reproduction, uncovered, *, mode="full"):
    inventory = document(inventory_path)
    rows, selected = open_batch(inventory, None, scenario)
    row = rows[scenario]
    require(row["kind"] == "battle" and named(route) and reproduction, "Select a battle and a valid named route")
    build = identify_build(build_path, inventory, selected)
    capture, tape, events, entry_save, prior_tape = checked_native(godot, build)
    visit = {"file": scenario, "index": row["index"]}
    require(all(tape["entry"][key] == value for key, value in visit.items()), "Selected battle differs from native entry")
    destination = {key: tape["stop"][key] for key in ("file", "index")}
    require(rows[destination["file"]]["index"] == destination["index"], "Unknown battle successor")
    browser, battle, successor, prior, ordinal, automatic = checked_chrome(
        chrome, previous, godot / "tape.json", build_path, build, rows, visit, destination)
    require(browser.get("pictureClock", []) == picture_clock_receipt(events, tape, browser),
            "Map picture clock deliveries differ")
    require(browser.get("testMode", "full") == mode,
            "Battle capture and verification modes differ")
    require(document(previous).get("testMode", "full") in ("full", mode), "Sampled battle predecessor")
    require(mode == "full" or evidence.name == mode + "-evidence", "Use isolated sampled evidence")
    previous_visit = prior_tape["route"][-2] if "route" in prior_tape else prior_tape["entry"]
    require(previous_visit["file"] == prior["id"], "Native and Chrome predecessor visits differ")
    rng, end_ordinal = section_and_rng(events, battle, browser, tape, ordinal)
    successor_dir = read_saved_paths(capture["successorNativeSave"])
    require(successor_dir.resolve() == godot.resolve(), "Native successor save belongs to a different capture")
    next_save = native_save(successor_dir)
    chrome_next = read_chrome_save(chrome, browser["successorSave"], successor["entry"], end_ordinal,
                                   destination, kind=rows[destination["file"]]["kind"])
    boundaries = {}
    for label, name, checkpoint, web, saved in (
        ("entry", scenario, "scenario-entry", battle["entry"], entry_save),
        ("exit", scenario, "scenario-exit", battle["exit"], None),
        ("successor", destination["file"], "scenario-entry", successor["entry"], next_save),
    ):
        marker, memory = native_boundary(godot, events, name, checkpoint)
        if label == "exit":
            check_battle_finish(battle, successor, marker)
        native_state = marker["data"]
        if saved is not None:
            require(saved["mem"] == memory and saved["scenario"] == native_state["scenarioIndex"]
                    and saved["party"] == native_state["party"], f"Native {label} save differs from the observed state")
        projected = {key: native_state[key] for key in ("scenarioIndex", "party", "gold")}
        observed_state = memory_state({**web["state"], "randomSeed": web["randomSeed"]}, web["memory"])
        boundaries[label] = {"memoryMatches": memory == web["memory"],
                             "stateMatches": (observed_state == tape["initialState"] if label == "entry" else
                                              all(web["state"][key] == value for key, value in projected.items())),
                             "rngMatches": random_seed(memory) == web["randomSeed"]}
    terminal = only(events, lambda item: item["kind"] == "battle-loop-exit", "native battle outcome")
    result = {**{key: terminal["data"][key] for key in ("result", "round", "vmScene")}, "site": site(terminal)}
    require(terminal["scenario"] == scenario and result == tape["result"] == capture["result"]
            and result["result"] == 2, "Native battle did not record a victory")
    web_terminal = only(battle["tactical"]["events"], lambda item: item["kind"] == "battle-loop-exit",
                        "Chrome battle outcome")
    web_site = web_terminal["site"]
    web_result = {**{key: web_terminal["data"][key] for key in ("result", "round", "vmScene")},
                  "site": site({**web_site, "instruction": web_site["pc"]})}
    outcome = {"native": result, "chrome": web_result,
               "matches": result == web_result == browser["terminal"] and browser["outcome"] == {
                   "result": result["result"], "round": result["round"], "successor": destination}}
    inputs = ordered_commands(tape, browser, scenario)
    ready, runtime = ready_audit(events, browser, scenario)
    duels = compare_duels(events, browser, battle)
    waits = authored_waits(tape, battle, runtime, duels["chromeWaitIndices"])
    visibility = visible_controls(events, tape, browser, battle, ready)
    native_choice = [{**site(row), "row": row["data"]["details"]["row"]} for row in tape["inputs"]
                     if row["data"]["action"] == "choice"]
    web_choice = [{"scene": row["site"]["scene"], "section": row["site"]["section"],
                   "instruction": row["site"]["pc"], "row": row["row"]} for row in browser["inputs"]
                  if row["action"] == "choice"]
    inputs["choicesMatch"] = native_choice == web_choice and browser["choices"] == [row["row"] for row in web_choice]
    try:
        tactical = compare_tactical(events, battle["tactical"], scenario, connected=True,
                                    first_player_turn=browser.get("firstPlayerTurn"),
                                    system_menu=browser.get("systemMenu"), sampled_browser=browser if mode != "full" else None)
    except (KeyError, TypeError, ValueError) as error:
        tactical = {"firstMismatch": {"reason": "invalid_tactical_observations", "detail": str(error)}}
    gap = visibility["firstWindowGap"] or duels["firstMismatch"]
    if not gap and waits["firstMismatch"]:
        wait = waits["differences"][0]
        gap = {**site((wait["native"] or wait["chrome"])[0]), "reason": "ordered_wait_difference",
               "detail": "The Godot and Chrome input wait sequences differ."}
    if not gap:
        gap = tactical["firstMismatch"]
    if not gap:
        gap = tactical["firstPlayerTurnReceiptGap"]
    if not gap:
        gap = next((audit["firstGap"] for audit in tactical["playerMeasurements"].values() if audit["firstGap"]), None)
    if not gap:
        gap = tactical["automationPlanning"]["firstGap"]
    if not gap:
        gap = next((audit["firstGap"] for audit in tactical["presentation"].values() if audit["firstGap"]), None)
    if not gap and visibility["controlObservationGaps"]:
        gap = visibility["controlObservationGaps"][0]
    checks = {
        "boundary_difference": any(not all(state.values()) for state in boundaries.values()),
        "section_difference": rng["sectionsDifference"],
        "rng_difference": rng["randomDifference"],
        "input_difference": inputs["difference"] or not inputs["choicesMatch"],
        "movement_difference": visibility["movementMismatches"],
        "action_menu_difference": visibility["actionMenuMismatches"],
        "outcome_difference": not outcome["matches"],
        "browser_comparison_difference": browser["firstDifference"],
    }
    if not gap:
        failure = next((key for key, different in checks.items() if different), None)
        if failure:
            gap = {"reason": failure, "detail": "See the paired battle observations for the first difference."}
    directory = evidence / build["id"] / row["batch"] / scenario
    route_dir = directory / route
    observation_hash = write(route_dir / "observations.json", {
        "godotCapture": artifact(godot / "capture.json"), "godotTrace": artifact(godot / "trace-1.jsonl"),
        "chromeReplay": artifact(chrome / "replay.json"), "chromePredecessor": artifact(previous),
        "chromeSegments": [artifact(chrome / item["filename"]) for item in browser["segments"]],
        "automaticChromeStoryTransitions": automatic,
        "entryAutosaves": {"godot": capture["predecessor"], "chrome": browser["sources"]["seed"]},
        "successorAutosaves": {"godot": capture["successorNativeSave"], "chrome": chrome_next},
        "boundaries": boundaries, "rngAndSections": rng, "inputs": inputs, "authoredWaits": waits,
        "visibility": visibility, "duels": duels, "tactical": tactical, "outcome": outcome,
        "browserLiveComparisonCount": len(browser["comparisons"]),
        "browserFirstLiveDifference": browser["firstDifference"],
    })
    record = {"name": route, "reproduction": reproduction, "uncoveredBranches": uncovered,
              "observationsSha256": observation_hash}
    if mode != "full":
        record["testMode"] = mode
    if gap:
        record.update(status="blocked", firstMismatch={"scenario": scenario, **gap})
    else:
        complete_pair(route_dir, route, build, capture, tape, events, browser, battle, prior, outcome,
                      visibility["visibilityExceptions"])
        record["status"] = "complete"
    merge_record(directory / "record.json", {
        "version": 1, "id": scenario, "key": row["key"], "sha256": inventory["files"][row["key"]]["sha256"],
        "buildId": build["id"], "inventoryDigest": build["inventoryDigest"], "routes": [record],
    })
    return compare_route(route_dir, record, row, build, rows, mode=mode)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ("godot", "chrome", "predecessor"):
        parser.add_argument(f"--{label}", required=True, type=Path)
    parser.add_argument("--scenario", required=True)
    parser.add_argument("--route", default="victory")
    parser.add_argument("--reproduction", required=True)
    parser.add_argument("--uncovered-branch", action="append", default=[])
    parser.add_argument("--build", type=Path, default=BUILD)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    parser.add_argument("--evidence", type=Path, default=ROOT / ".xingai/evidence")
    add_sampling(parser)
    args = parser.parse_args()
    try:
        result = pair_battle(args.godot, args.chrome, args.predecessor, args.build, args.inventory,
                             args.evidence, args.scenario, args.route, args.reproduction, args.uncovered_branch,
                             mode=args.mode)
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(result["status"] != "matched")


if __name__ == "__main__":
    raise SystemExit(main())
