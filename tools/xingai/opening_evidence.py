"""Pair saved Godot and Chrome observations for the opening scenarios."""
import argparse
from base64 import b64decode
from collections import Counter, defaultdict, deque
from hashlib import sha256
import json
from math import floor, isfinite
from pathlib import Path

from .build_identity import file_hash, identify_build
from .compare.traces import checkpoint, read_json
from .report import open_batch, require


ROOT = Path(__file__).resolve().parents[2]
SOURCE_ASSETS = ROOT.parent / "xingai-godot/game/assets"
SAVE_RANGES = (0x48B000, 0x501000)
ITEM_BAG_ADDRESS = 0x4B0783
ITEM_BAG_SLOTS = 200
RNG_ADDRESS = 0x48ECD4
SCENARIOS = ("R_000", "R_001", "R_150")
ROUTES = ("accept", "decline")
STORY_REPLAYS = json.loads(Path(__file__).with_name("story-replays.json").read_text())
INTERMEDIATE = ("grant", "choice", "sortie", "random-commit")
CAMP_ACTIONS = ("sortie-open", "sortie-select", "sortie-confirm")
EQUIPMENT_ACTIONS = ("equipment-open", "equipment-next", "equipment-previous", "equipment-scroll",
                     "equipment-equip", "equipment-close")
EQUIPMENT_SCROLL_FIELDS = ("person", "direction", "top", "rowCount", "visibleRows")
TRAINING_FIELDS = ("command", "label", "round")


def compact(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = compact(value) + b"\n"
    path.write_bytes(encoded)
    return sha256(encoded).hexdigest()


def memory_state(state, memory):
    # Godot's historyCount reads the legacy Game.history array. The real history
    # bytes are in the saved ranges. Game.inventory is also a legacy array.
    # Read the same bag slots from both engines' saved ranges.
    offset = ITEM_BAG_ADDRESS - SAVE_RANGES[0]
    saved = b64decode(memory["ranges"][0], validate=True)
    bag = saved[offset:offset + 3 * ITEM_BAG_SLOTS]
    require(len(bag) == 3 * ITEM_BAG_SLOTS, "Save range does not contain the item bag")
    inventory = [{"id": item, "lvl": level, "exp": exp}
                 for item, level, exp in zip(bag[::3], bag[1::3], bag[2::3], strict=True)
                 if item != 0xFF]
    omitted = {"historyCount", "inventory", "memoryDump", "memoryDigest"}
    return {**{key: value for key, value in state.items() if key not in omitted},
            "inventory": inventory,
            "memoryDigest": sha256(compact(memory)).hexdigest()}


def byte_differences(reference, replay, base):
    reference, replay = b64decode(reference, validate=True), b64decode(replay, validate=True)
    result = []
    offset = 0
    common = min(len(reference), len(replay))
    while offset < common:
        if reference[offset] == replay[offset]:
            offset += 1
            continue
        start = offset
        while offset < common and reference[offset] != replay[offset]:
            offset += 1
        result.append({"address": hex(base + start),
                       "expected": reference[start:offset].hex(),
                       "actual": replay[start:offset].hex()})
    if len(reference) != len(replay):
        result.append({"address": hex(base + common),
                       "expectedLength": len(reference), "actualLength": len(replay)})
    return result


def memory_differences(reference, replay):
    return {
        "ranges": [entry for index, base in enumerate(SAVE_RANGES)
                   for entry in byte_differences(reference["ranges"][index],
                                                 replay["ranges"][index], base)],
        "heap": byte_differences(reference["heap"], replay["heap"], 0),
        "pages": {key: byte_differences(reference["pages"].get(key, ""),
                                        replay["pages"].get(key, ""), int(key) * 4096)
                  for key in reference["pages"].keys() | replay["pages"].keys()
                  if reference["pages"].get(key) != replay["pages"].get(key)},
    }


def state_at(events, name):
    matches = [event for event in events
               if event["kind"] == "state" and event["data"]["checkpoint"] == name]
    require(len(matches) == 1, f"Expected one Godot {name} checkpoint")
    return matches[0]


def reference_memory(folder, event):
    observed = event["data"]["state"]
    path = folder / observed["memoryDump"]
    require(file_hash(path) == observed["memoryDigest"], f"Godot dump changed: {path}")
    return read_json(path)


def location(event):
    return tuple(event[key] for key in ("scenario", "scene", "section", "instruction"))


def trace_parts(events):
    start = state_at(events, "scenario-entry")
    end = state_at(events, "scenario-exit")
    body = [event for event in events if event["kind"] in ("instruction", "section")]
    require(events[0]["kind"] == "scenario", "Godot segment has no scenario marker")
    require(body and events[-1] == end, "Godot segment has no observed exit")
    return start, body, end


def reference_interactions(events, viewport):
    waits = [event for event in events if event["kind"] in ("choice", "input", "text")
             or (event["kind"] == "state" and event["data"]["checkpoint"] in ("choice", "grant"))]
    # A visible check for these two silent files is sourced from the player's
    # text, grant, choice and input observations. Interactive files need their
    # own window and hit-target measurements.
    require(not waits, "Silent opening reference unexpectedly contains user interactions")
    return visible(events[0]["scenario"], viewport, len(waits), 0)


def visible(scenario, viewport, interactions, input_count):
    return checkpoint("visible", (scenario, None, None, None),
                      check="scenario-interactions", viewport=viewport,
                      observed={"playerInteractions": interactions, "scenarioInputs": input_count})


def browser_site(where):
    return (where["file"].removesuffix(".eex"), where["scene"], where["section"], where["instruction"])


def player_window(site, data):
    require(all(int(x) == x and x > 0 for x in data["viewport"]), f"Invalid logical viewport at {site}")
    return checkpoint("visible", site, check="player-window", viewport=[int(x) for x in data["viewport"]],
                      observed={key: data[key] for key in ("boxes", "hitTargets", "hit", "speaker", "lines")})


def system_dialog_window(site, data, point, row, label):
    panels, targets, labels = (data[key] for key in ("boxes", "hitTargets", "buttonLabels"))
    require(len(panels) == 1 and len(targets) == len(labels) and 1 <= len(labels) <= 2
            and type(row) is int and 0 <= row < len(targets)
            and data["hit"] == row and labels[row] == label
            and all(isinstance(text, str) and text for text in labels),
            f"System dialog controls differ from the chosen button at {site}")
    left, top, width, height = panels[0]
    px, py = point
    require(all(isfinite(value) for value in (*panels[0], px, py)) and width > 0 and height > 0,
            f"Invalid system dialog panel or click at {site}")
    hits = []
    for index, (x, y, w, h) in enumerate(targets):
        require(w > 0 and h > 0 and left <= x < x + w <= left + width
                and top <= y < y + h <= top + height,
                f"System dialog button is outside its panel at {site}")
        if x <= px < x + w and y <= py < y + h:
            hits.append(index)
    require(hits == [row], f"System dialog click did not hit its selected button at {site}")
    window = player_window(site, data)
    window["data"]["observed"]["buttonLabels"] = labels
    return window


def rendered_bounds(rect):
    # CSS layout uses fractional values quantized to 1/64 px. Godot uses
    # float32. Compare the painted edges, keeping raw bounds for hit tests.
    x, y, w, h = rect
    left, top, right, bottom = (floor(edge + 0.5) for edge in (x, y, x + w, y + h))
    return [left, top, right - left, bottom - top]


def camp_window(site, data, action, logical, person):
    width, height = data["viewport"]
    require(all(isfinite(value) and int(value) == value and value > 0 for value in (width, height)),
            f"Invalid camp viewport at {site}")
    camp = data["camp"]
    targets, hit = camp["targets"], camp["hit"]
    for x, y, w, h in [*data["boxes"], *(row["bounds"] for row in targets)]:
        require(all(isfinite(value) for value in (x, y, w, h)) and w > 0 and h > 0,
                f"Invalid camp geometry at {site}")
    require(0 <= hit < len(targets), f"Camp click missed at {site}")
    target = targets[hit]
    x, y, w, h = target["bounds"]
    require(action in CAMP_ACTIONS and target["action"] == action and target["enabled"] is True
            and target.get("person") == person and x <= logical[0] < x + w and y <= logical[1] < y + h,
            f"Camp input does not hit its enabled target at {site}")
    return checkpoint("visible", site, check="camp-window", viewport=[int(width), int(height)],
                      observed={**camp, "boxes": [rendered_bounds(box) for box in data["boxes"]],
                                "targets": [{**row, "bounds": rendered_bounds(row["bounds"])} for row in targets]})


def equipment_details(event):
    action = event["action"]
    if action == "equipment-scroll":
        return {key: event[key] for key in EQUIPMENT_SCROLL_FIELDS}
    if action == "equipment-equip":
        fields = ("person", "item", "warehouseSlot", "name")
        if "equipmentSlot" in event:
            fields += ("equipmentSlot",)
        return {key: event[key] for key in fields}
    if action in ("equipment-next", "equipment-previous"):
        return {"person": event["person"]}
    return {}


def equipment_window(site, data, event):
    viewport = data["viewport"]
    require(len(viewport) == 2 and all(isfinite(value) and value > 0 and int(value) == value for value in viewport),
            f"Invalid equipment viewport at {site}")
    target = data["equipment"]
    x, y, w, h = target["bounds"]
    px, py = event["logical"]
    require(all(isfinite(value) for value in (x, y, w, h, px, py)) and w > 0 and h > 0
            and x <= px < x + w and y <= py < y + h and target["enabled"] is True
            and target["action"] == event["action"] and event["action"] in EQUIPMENT_ACTIONS
            and target["details"] == equipment_details(event),
            f"Equipment input does not hit its enabled target at {site}")
    if "warehouse" in data:
        warehouse = data["warehouse"]
        top, count, visible = (warehouse[key] for key in ("top", "rowCount", "visibleRows"))
        scroll, height, client_height = (warehouse[key] for key in ("scrollTop", "rowHeight", "clientHeight"))
        require(event["action"] == "equipment-equip" and isfinite(scroll) and height == h == 18
                and visible == floor(client_height / height) and 0 < visible < count
                and top == count - visible and scroll == count * height - client_height
                and 0 < top * height - scroll < height,
                f"Invalid warehouse row position at {site}")
        # Browser overflow exposes a partial row above the last full page.
        # Keep its physical bounds for the hit test and compare the full-row alignment.
        y -= top * height - scroll
    return checkpoint("visible", site, check="equipment-window", viewport=list(map(int, viewport)),
                      observed={**target, "bounds": rendered_bounds((x, y, w, h))})


def equipment_scroll_result(site, event, result):
    details = equipment_details(event)
    direction, top, count, visible = (details[key] for key in ("direction", "top", "rowCount", "visibleRows"))
    require(event.get("event") == "wheel" and all(type(value) is int for value in (direction, top, count, visible))
            and direction in (-1, 1) and 0 < visible < count and 0 <= top <= count - visible,
            f"Invalid physical warehouse wheel input at {site}")
    expected = max(0, min(top + 3 * direction, count - visible))
    require(expected != top and result == {"top": expected},
            f"Warehouse wheel did not display the expected rows at {site}")
    return checkpoint("equipment-scroll-result", site, **result)


def camp_actor_window(site, data, logical, person):
    width, height = data["viewport"]
    require(all(type(value) in (int, float) and isfinite(value) and value == int(value)
                for value in (width, height)), f"Invalid camp viewport at {site}")
    actor = data["actor"]
    require(actor is not None and type(person) is int and actor["person"] == person,
            f"Camp click reached the wrong actor at {site}")
    x, y, w, h = actor["bounds"]
    tx, ty, tw, th = actor["hitBounds"]
    require(all(isfinite(value) for value in (width, height, x, y, w, h, tx, ty, tw, th, *logical))
            and 0 <= x <= tx < tx + tw <= x + w <= width
            and 0 <= y <= ty < ty + th <= y + h <= height
            and tx <= logical[0] < tx + tw and ty <= logical[1] < ty + th,
            f"Camp input does not hit its actor geometry at {site}")
    return checkpoint("visible", site, check="camp-actor", viewport=[int(width), int(height)], observed=actor)


def sortie_request(camp):
    return {"kind": "sortie", "payload": {
        "candidates": sorted(row["person"] for row in camp["targets"] if row["action"] == "sortie-select"),
        "forced": camp["roster"]["selected"], "maximum": camp["roster"]["maximum"],
    }}


def require_camp_commit(windows, result):
    selected = result["forced"].copy()
    actions = [camp["targets"][camp["hit"]]["action"] for camp in windows]
    expected = ["sortie-open"]
    if result["showedDialog"]:
        expected += ["sortie-select"] * (len(result["selected"]) - len(selected)) + ["sortie-confirm"]
    require(actions == expected, "Camp controls do not correspond to the committed sortie")
    candidates = None
    for camp in windows[1:]:
        visible = sortie_request(camp)["payload"]["candidates"]
        if candidates is None:
            candidates = visible
        require(visible == candidates and len(set(visible)) == len(visible)
                and all(person in visible for person in selected),
                "Visible sortie candidates changed during selection")
        # The campaign result retains the script's limit. Both pickers cap
        # their visible roster by the number of available candidates.
        maximum = min(result["maximum"], len(visible))
        require(camp["roster"] == {"selected": selected, "maximum": maximum},
                "Visible sortie roster differs from the selected officers")
        person = camp["targets"][camp["hit"]].get("person")
        if person is not None:
            require(person not in selected, "Sortie selection repeated an officer")
            selected = [*selected, person]
    if result["showedDialog"]:
        require(selected == result["selected"], "Sortie clicks differ from the committed roster")


def click(site, action, point, row=None):
    scenario, scene, section, instruction = site
    return {"scenario": scenario, "scene": scene, "section": section, "instruction": instruction,
            "action": action, "logical": point, **({"row": row} if row is not None else {})}


def training_window(site, data, selection, payload):
    controls = data["trainingControls"]
    width, height = data["viewport"]
    require(type(width) in (int, float) and type(height) in (int, float)
            and (width, height) == (640, 480), f"Invalid training viewport at {site}")
    require(bool(controls) and all(type(control["enabled"]) is bool and isinstance(control["command"], str)
                                  and isinstance(control["label"], str) for control in controls)
            and len({control["command"] for control in controls}) == len(controls)
            and data["hitTargets"] == [control["bounds"] for control in controls]
            and [control["command"] for control in controls if control["enabled"]] == payload["commands"],
            f"Training controls differ from the offered commands at {site}")
    for x, y, w, h in (*data["boxes"], *data["hitTargets"]):
        require(all(type(value) in (int, float) and isfinite(value) for value in (x, y, w, h))
                and 0 <= x < x + w <= width and 0 <= y < y + h <= height,
                f"Training window or button outside the viewport at {site}")
    hit = data["hit"]
    require(type(hit) is int and 0 <= hit < len(controls) and controls[hit]["enabled"],
            f"Training click did not hit an enabled button at {site}")
    control = controls[hit]
    x, y, w, h = control["bounds"]
    px, py = selection["logical"]
    require(selection["action"] == "training-command" and selection["command"] == control["command"]
            and selection["label"] == control["label"] and selection["round"] == payload["round"]
            and x <= px < x + w and y <= py < y + h,
            f"Training click differs from its measured command at {site}")
    return checkpoint("visible", site, check="training-window", viewport=[int(width), int(height)],
                      observed={"boxes": data["boxes"], "controls": controls, "hit": hit})


def intermediate_state(site, kind, state, memory, details):
    return checkpoint("state", site, checkpoint=kind, state=memory_state(state, memory), details=details)


def reference_player_observations(folder, segment, initial_state, item_categories, *, dialogue_pages=False,
                                  automatic=False):
    states = {location(event): event["data"] for event in segment
              if event["kind"] == "state" and event["data"]["checkpoint"] in ("grant", "choice")}
    counts = initial_state["consumables"].copy()
    events, inputs, memory = [], [], {}
    draws = 0
    framed_dialogue = False
    camp = []
    measured_input = None
    for index, event in enumerate(segment):
        kind, data, site = event["kind"], event["data"], location(event)
        if kind in ("section", "instruction"):
            events.append(event)
        elif kind == "wait":
            speaker = data["payload"].get("speaker")
            framed_dialogue = (data["kind"] == "dialogue"
                               and (speaker is None or not 0 <= speaker < 0x400))
            if framed_dialogue:
                data = {**data, "payload": {**data["payload"], "speaker": None}}
            if data["kind"] == "system-dialog":
                data = {"kind": "yes-no", "payload": {"text": "\n".join(data["payload"]["text"])}}
            granted = states.get(site)
            if granted and granted["checkpoint"] == "grant":
                item = granted["details"]["item"]
                count = granted["state"]["consumables"].get(str(item), 0)
                quantity = count - counts.get(str(item), 0) if item_categories[item & 0xFF] == 3 else 1
                data = {"kind": "grant", "payload": {
                    "item": item, "level": granted["details"]["levelArgument"],
                    "count": quantity, "text": data["payload"]["text"],
                }}
                counts[str(item)] = count
            events.append(checkpoint("wait", site, request=data))
        elif kind == "window":
            if "trainingControls" in data:
                require(0 < index < len(segment) - 1, f"Godot training window lacks a wait and click at {site}")
                previous, following = segment[index - 1], segment[index + 1]
                require(previous["kind"] == "wait" and previous["data"]["kind"] == "training-command"
                        and following["kind"] == "input" and location(previous) == location(following) == site,
                        f"Godot training window lacks a matching wait and click at {site}")
                events.append(training_window(site, data, following["data"], previous["data"]["payload"]))
                measured_input = following
                continue
            if "actor" in data:
                require(0 < index < len(segment) - 1, f"Godot camp actor window has no matching wait and click at {site}")
                previous, following = segment[index - 1], segment[index + 1]
                selection = following["data"]
                require(previous["kind"] == "wait" and location(previous) == site
                        and following["kind"] == "input" and location(following) == site
                        and selection["action"] == "story-actor"
                        and previous["data"] == {"kind": "camp", "payload": {
                            "control": "actor", "person": selection["person"],
                        }},
                        f"Godot camp actor window did not correspond to an actor wait and click at {site}")
                events.append(camp_actor_window(site, data, selection["logical"], selection["person"]))
                measured_input = following
                continue
            if "buttonLabels" in data:
                require(0 < index < len(segment) - 1, f"Godot system dialog is outside its wait and click at {site}")
                previous = segment[index - 1]
                following = segment[index + 1]
                selection = following["data"]
                require(following["kind"] == "input" and location(following) == site
                        and selection["action"] == "confirm_dialog"
                        and previous["kind"] == "wait" and location(previous) == site
                        and previous["data"] == {"kind": "system-dialog", "payload": {
                            "text": data["lines"], "options": data["buttonLabels"],
                        }},
                        f"Godot system dialog differs from its wait and click at {site}")
                events.append(system_dialog_window(site, data, selection["logical"], selection["row"],
                                                   selection["button"]))
                continue
            if "equipment" in data:
                following = segment[index + 1]
                require(following["kind"] == "input" and location(following) == site,
                        f"Godot equipment window did not precede its input at {site}")
                events.append(equipment_window(site, data, following["data"]))
                measured_input = following
                continue
            if "camp" in data:
                following = segment[index + 1]
                require(following["kind"] == "input" and location(following) == site,
                        f"Godot camp window did not precede a click at {site}")
                input_data = following["data"]
                events.append(camp_window(site, data, input_data["action"], input_data["logical"], input_data.get("person")))
                camp.append(data["camp"])
                measured_input = following
                continue
            if framed_dialogue:
                # Win66 draws the sand frame as separate texture tiles. Chrome
                # exposes the same UI surface as one CSS background rectangle.
                require(data["boxes"], f"Godot dialogue frame was not measured at {site}")
                frame, *tiles = data["boxes"]
                x, y, width, height = map(int, frame)
                expected = [[x + col, y + row, min(48, width - col), min(48, height - row)]
                            for row in range(0, height, 48) for col in range(0, width, 48)]
                require(frame == [x, y, width, height] and tiles == expected,
                        f"Godot dialogue tiles do not fill the measured frame at {site}")
                data = {**data, "boxes": [frame]}
            events.append(player_window(site, data))
        elif kind == "input":
            scrolling = data["action"] == "equipment-scroll"
            require(data["device"] == "mouse" and data["event"] == ("wheel" if scrolling else "left_click"),
                    f"Unexpected Godot opening input at {site}")
            if scrolling:
                following = segment[index + 1]
                require(event is measured_input and following["kind"] == "equipment-scroll-result"
                        and location(following) == site,
                        f"Godot warehouse wheel lacks a measured window or result at {site}")
                events.append(equipment_scroll_result(site, data, following["data"]))
            if dialogue_pages and data["action"] in (*CAMP_ACTIONS, *EQUIPMENT_ACTIONS, "story-actor"):
                require(event is measured_input, f"Godot camp click has no measured target at {site}")
            training = data["action"] == "training-command"
            if training:
                require(event is measured_input, f"Godot training click has no measured control at {site}")
            inputs.append({**click(site, data["action"], data["logical"], data.get("row")),
                           **equipment_details(data),
                           **({key: data[key] for key in TRAINING_FIELDS} if training else {}),
                           **({"person": data["person"]} if dialogue_pages and "person" in data else {})})
        elif kind == "random" and data["consumed"]:
            events.append(random_event(site, data, draws))
            draws += 1
        elif kind == "sortie-result":
            if dialogue_pages:
                require_camp_commit(camp, data)
                camp = []
            events.append(event)
        elif kind in ("training-result", "equipment-result"):
            events.append(event)
        elif kind == "state" and data["checkpoint"] in INTERMEDIATE:
            label = data["checkpoint"]
            details = data["details"]
            if label == "choice":
                details = {"selected": details.get("selected", [details.get("row")]),
                           "register": details["register"]}
            elif label == "grant":
                details = {"item": details["item"], "level": details["levelArgument"]}
            dump = reference_memory(folder, event)
            memory[(label, site)] = dump
            events.append(intermediate_state(site, label, data["state"], dump, details))
    require(not camp, "Godot camp clicks did not commit a sortie")
    waiting = Counter(location(event) for event in segment if event["kind"] == "wait")
    waiting.update(location(event) for event in segment if event["kind"] == "wait"
                   and event["data"]["payload"].get("modal"))
    windows = Counter(location(event) for event in segment if event["kind"] == "window")
    passive = Counter(location(event) for event in segment if event["kind"] == "window"
                      and event["data"].get("passive"))
    expected_passive = Counter(location(event) for event in segment if event["kind"] == "wait"
                               and event["data"]["kind"] == "caption"
                               and event["data"]["payload"]["style"] == 0)
    clicks = Counter(location(event) for event in segment if event["kind"] == "input"
                     and event["data"]["action"] != "reveal_text")
    if automatic:
        require(not (waiting or windows or inputs or any(row["kind"] == "sortie-result" for row in segment)),
                "Godot automatic story contains a player interaction")
        return events, inputs, memory
    if dialogue_pages:
        # A dialogue request can display multiple pages. Each page has its own
        # confirmation. Timed effects can also receive clicks without a player window.
        clicks = Counter({site: count for site, count in clicks.items() if site in waiting})
        require(not (waiting - windows), "Godot story wait has no window")
        waiting = clicks + passive
    require(waiting and waiting == windows and passive == expected_passive and waiting == clicks + passive,
            "Godot opening wait, window or confirmation is missing")
    return events, inputs, memory


def browser_player_observations(replay, body, inputs):
    def player_wait(event):
        request = event["request"]
        return request["kind"] == "input" or request["payload"]["kind"] == "caption"

    waits = {}
    for observation in replay["waits"]:
        if player_wait(observation):
            site = browser_site(observation["location"])
            waits.setdefault(site, []).append(observation)
    windows = {}
    for observation in replay["windows"]:
        if observation["ready"]:
            site = browser_site(observation["location"])
            windows.setdefault(site, []).append(observation)
    replies = {}
    for observation in replay["replies"]:
        if player_wait(observation):
            site = browser_site(observation["location"])
            kind = observation["request"]["payload"]["kind"]
            expected = "done" if kind == "caption" else "choice" if kind == "choice" else "ack"
            require(observation["reply"]["payload"]["kind"] == expected, f"Unexpected Chrome reply at {site}")
            replies.setdefault(site, []).append(observation)
    require(waits and waits.keys() == windows.keys() == replies.keys(),
            "Chrome opening wait, window or reply is missing")
    for site in waits:
        require(len(waits[site]) == len(windows[site]) == len(replies[site]),
                f"Chrome opening wait, window and reply counts differ at {site}")
    events, memory = [], {}
    for event in body:
        events.append(event)
        site = location(event)
        for observation in waits.pop(site, []):
            payload = observation["request"]["payload"]
            events.append(checkpoint("wait", site, request={"kind": payload["kind"], "payload": {
                key: value for key, value in payload.items() if key != "kind"
            }}))
        for observation in windows.pop(site, []):
            events.append(player_window(site, observation))
        for observation in replies.pop(site, []):
            payload = observation["request"]["payload"]
            kind = payload["kind"]
            if kind not in ("grant", "choice"):
                continue
            snapshot = observation["snapshot"]
            details = ({"selected": observation["reply"]["payload"]["selected"],
                        "register": snapshot["choiceRegister"]} if kind == "choice"
                       else {"item": payload["item"], "level": payload["level"]})
            dump = snapshot["memory"]
            memory[(kind, site)] = dump
            events.append(intermediate_state(site, kind, snapshot["state"], dump, details))
    require(not (waits or windows or replies), "Chrome contains player observations outside sampled opcode sites")
    require(any(event["kind"] == "visible" for event in events), "Chrome player window capture is missing")
    tape = []
    for event in inputs:
        kind = event["action"]
        action = ("reveal_text" if not event["ready"] else "choice" if kind == "choice"
                  else "advance_popup" if kind == "caption" else "advance_text")
        tape.append(click(browser_site(event["location"]), action, [event["x"], event["y"]], event.get("row")))
    return events, tape, memory


def random_event(site, data, ordinal):
    return checkpoint("random", site, ordinal=ordinal,
                      **{key: data[key] for key in ("bound", "value", "before", "after")})


def browser_story_observations(replay, body, inputs, *, dialogue_pages=False):
    observations = {}
    memory = {}
    scenario = replay["id"]

    def append(after, event):
        require(0 < after <= len(body), f"Chrome observation outside sampled sites: {event}")
        observations.setdefault(after, []).append(event)

    training_random = defaultdict(list)
    for ordinal, draw in enumerate(draw for draw in replay["random"] if draw["consumed"]):
        site = draw["site"]
        event = random_event((scenario, site["scene"], site["section"], site["pc"]), draw, ordinal)
        if "trainingWait" in draw:
            training_random[draw["trainingWait"]].append((draw["eventIndex"], event))
        else:
            append(draw["eventIndex"], event)
    waits = [(index, wait) for index, wait in enumerate(replay["waits"])
             if wait["request"]["kind"] == "input" or wait["request"]["payload"]["kind"] == "caption"]
    replies = [reply for reply in replay["replies"]
               if reply["request"]["kind"] == "input" or reply["request"]["payload"]["kind"] == "caption"]
    require(len(waits) == len(replies), "Chrome story wait/reply counts differ")
    dialog_inputs = deque(row for row in inputs if row["action"] == "confirm_dialog")
    training_inputs = deque(row for row in inputs if row["action"] == "training-command")
    training_results = deque(replay.get("trainingResults", ()))
    windows = defaultdict(deque)
    sortie_windows = []
    for window in replay["windows"]:
        if not window["ready"]:
            continue
        if window["kind"] == "sortie-open":
            sortie_windows.append(window)
        else:
            windows[window["after"]].append(window)
    for (wait_index, wait), reply in zip(waits, replies, strict=True):
        site = browser_site(wait["location"])
        after = wait["after"]
        require(after == reply["after"] and site == browser_site(reply["location"])
                and wait["request"] == reply["request"],
                f"Chrome story reply does not correspond to the wait at {site}")
        payload = wait["request"]["payload"]
        kind = payload["kind"]
        if kind == "training-command":
            state = payload["state"]
            training = {key: state[key] for key in ("entry", "mode", "landscape", "round")}
            training["fighters"] = [{key: fighter[key] for key in ("person", "hp", "resource")}
                                    for fighter in state["fighters"]]
            training["commands"] = payload["commands"]
            require(training_inputs and windows[after], f"Missing Chrome training input or window at {site}")
            selection = training_inputs.popleft()
            window = windows[after].popleft()
            require(window["kind"] == kind and browser_site(window["location"]) == browser_site(selection["location"]) == site
                    and reply["reply"]["payload"] == {"kind": kind, "command": selection["command"]},
                    f"Chrome training window, click or reply differs from the wait at {site}")
            append(after, checkpoint("wait", site, request={"kind": kind, "payload": training}))
            append(after, training_window(site, window, selection, training))
            for drawn_after, event in training_random.pop(wait_index, ()):
                require(drawn_after == after and location(event) == site, f"Chrome training draw outside wait at {site}")
                append(after, event)
            if training_results and training_results[0]["trainingWait"] == wait_index:
                result = training_results.popleft()
                require(result["after"] == after and browser_site(result["location"]) == site,
                        f"Chrome training result outside its final command at {site}")
                append(after, checkpoint("training-result", site, **result["data"]))
            continue
        expected = "done" if kind == "caption" else kind if kind in ("choice", "yes-no") else "ack"
        require(reply["reply"]["payload"]["kind"] == expected, f"Unexpected Chrome reply at {site}")
        count = 2 if payload.get("modal") else 1
        if dialogue_pages and kind in ("dialogue", "dialogue-three"):
            line_count = len(payload["text"].replace("\r", "").removesuffix("\n").split("\n"))
            measured = 0
            count = 0
            for page in windows[after]:
                measured += len(page["lines"])
                count += 1
                if measured >= line_count:
                    break
            require(measured == line_count and count > 0, f"Incomplete Chrome dialogue pages at {site}")
        require(len(windows[after]) >= count, f"Incomplete Chrome story window at {site}")
        append(after, checkpoint("wait", site, request={"kind": kind, "payload": {
            key: value for key, value in payload.items() if key != "kind"
        }}))
        for _ in range(count):
            window = windows[after].popleft()
            require(site == browser_site(window["location"]),
                    f"Chrome window does not correspond to the wait at {site}")
            require(bool(window.get("passive")) == (kind == "caption" and payload["style"] == 0),
                    f"Unexpected Chrome auto-advancing caption measurement at {site}")
            if kind == "yes-no":
                selection = dialog_inputs.popleft() if dialog_inputs else None
                require(selection is not None and browser_site(selection["location"]) == site
                        and window["lines"] == payload["text"].split("\n")
                        and reply["reply"]["payload"]["yes"] is (selection["row"] == 0),
                        f"Chrome system dialog differs from its wait, click or reply at {site}")
                append(after, system_dialog_window(site, window, selection["logical"], selection["row"],
                                                   selection["label"]))
            else:
                append(after, player_window(site, window))
        if kind not in ("grant", "choice"):
            continue
        snapshot = reply["snapshot"]
        details = ({"selected": reply["reply"]["payload"]["selected"],
                    "register": snapshot["choiceRegister"]} if kind == "choice"
                   else {"item": payload["item"], "level": payload["level"]})
        memory[(kind, site)] = snapshot["memory"]
        append(after, intermediate_state(site, kind, snapshot["state"], snapshot["memory"], details))
    require(not any(windows.values()), "Chrome contains windows without a corresponding wait")
    require(not dialog_inputs, "Chrome system dialog clicks have no corresponding wait")
    require(not (training_inputs or training_random or training_results),
            "Chrome training clicks, draws or results have no corresponding wait")

    actor_clicks = replay.get("actorClicks", [])
    actor_inputs = [row for row in inputs if row["action"] == "story-actor"]
    require(len(actor_clicks) == len(actor_inputs), "Chrome camp actor click has no matching measured control")
    last_idle = 0
    for observation, event in zip(actor_clicks, actor_inputs, strict=True):
        site = browser_site(observation["location"])
        require(site == (event["file"], event["scene"], None, None)
                and observation["idleOrdinal"] > last_idle and observation["logical"] == event["logical"],
                f"Chrome camp actor observation does not correspond to the click at {site}")
        last_idle = observation["idleOrdinal"]
        append(observation["after"], checkpoint("wait", site, request={
            "kind": "camp", "payload": {"control": "actor", "person": event["person"]},
        }))
        append(observation["after"], camp_actor_window(site, observation, event["logical"], event["person"]))

    equipment_inputs = [row for row in inputs if row["action"] in EQUIPMENT_ACTIONS]
    equipment_windows = replay.get("equipmentWindows", [])
    equipment_results = replay.get("equipmentResults", [])
    actions = [row["action"] for row in equipment_inputs]
    require(len(equipment_windows) == len(equipment_inputs)
            and len(equipment_results) == actions.count("equipment-equip")
            and (not actions or (actions[:1] == ["equipment-open"] and actions[-1:] == ["equipment-close"]
                                 and actions[-2:-1] == ["equipment-equip"]
                                 and all(action in EQUIPMENT_ACTIONS[1:-1] for action in actions[1:-1]))),
            "Chrome equipment input lacks a measured control or result")
    results = iter(equipment_results)
    for window, event in zip(equipment_windows, equipment_inputs, strict=True):
        site = browser_site(window["location"])
        require(event["ordinal"] == window["inputOrdinal"] and site == browser_site(event["location"]),
                f"Chrome equipment observation does not correspond to the input at {site}")
        append(window["after"], equipment_window(site, window, event))
        if event["action"] == "equipment-equip":
            result = next(results)
            require(browser_site(result["location"]) == site and result["data"] == equipment_details(event),
                    f"Chrome equipped a different warehouse item at {site}")
            append(window["after"], checkpoint("equipment-result", site, **result["data"]))
        if event["action"] == "equipment-scroll":
            append(window["after"], equipment_scroll_result(site, event, window.get("scrollResult")))

    camp_windows = replay.get("campWindows", [])
    camp_inputs = [row for row in inputs if row["action"] in CAMP_ACTIONS]
    if camp_windows or dialogue_pages:
        require(len(camp_windows) == len(camp_inputs) and not sortie_windows,
                "Chrome camp click did not have a matching measured control")
        observations_by_after = defaultdict(list)
        for window, event in zip(camp_windows, camp_inputs, strict=True):
            site = browser_site(window["location"])
            require(event["ordinal"] == window["inputOrdinal"] and site == browser_site(event["location"]),
                    f"Chrome camp observation does not correspond to the click at {site}")
            observations_by_after[window["after"]].append((window, event))
        require(list(observations_by_after) == [row["after"] for row in replay["sorties"]],
                "Chrome camp click did not commit a sortie at the observed opcode boundary")
        for sortie in replay["sorties"]:
            rows = observations_by_after[sortie["after"]]
            windows, _ = zip(*rows, strict=True)
            site = browser_site(windows[0]["location"])
            require_camp_commit([window["camp"] for window in windows], sortie["data"])
            for rank, (window, event) in enumerate(rows):
                require(browser_site(window["location"]) == site, "Chrome camp site moved within a sortie")
                if rank == 0:
                    label = window["camp"]["targets"][window["camp"]["hit"]]["label"]
                    append(window["after"], checkpoint("wait", site, request={
                        "kind": "camp", "payload": {"control": "sortie", "label": label},
                    }))
                elif rank == 1:
                    append(window["after"], checkpoint("wait", site, request=sortie_request(window["camp"])))
                append(window["after"], camp_window(site, window, event["action"], event["logical"], event.get("person")))
            append(sortie["after"], checkpoint("sortie-result", site, **sortie["data"]))
            snapshot = sortie["snapshot"]
            memory[("sortie", site)] = snapshot["memory"]
            append(sortie["after"], intermediate_state(site, "sortie", snapshot["state"], snapshot["memory"], {}))

    for window, sortie in zip(sortie_windows, replay["sorties"] if not camp_windows else (), strict=True):
        site = browser_site(window["location"])
        require(window["after"] == sortie["after"], f"Chrome sortie was not committed at {site}")
        append(window["after"], checkpoint("wait", site, request={
            "kind": "sortie-open", "payload": {"label": window["label"]}
        }))
        append(window["after"], player_window(site, window))
        append(sortie["after"], checkpoint("sortie-result", site, **sortie["data"]))
        snapshot = sortie["snapshot"]
        memory[("sortie", site)] = snapshot["memory"]
        append(sortie["after"], intermediate_state(site, "sortie", snapshot["state"], snapshot["memory"], {}))

    tape = []
    for event in inputs:
        kind = event["action"]
        action = ("reveal_text" if not event.get("ready", kind == "story-actor") else "advance_popup" if kind == "caption"
                  else "advance_text" if kind in ("message", "grant", "dialogue") else kind)
        logical = event.get("logical", [event["x"], event["y"]])
        site = ((event["file"], event["scene"], None, None) if kind == "story-actor"
                else browser_site(event["location"]))
        tape.append({**click(site, action, logical, event.get("row")),
                     **equipment_details(event),
                     **({key: event[key] for key in TRAINING_FIELDS} if kind == "training-command" else {}),
                     **({"person": event["person"]} if "person" in event else {})})
    events = [item for index, instruction in enumerate(body, 1)
              for item in (instruction, *observations.get(index, ()))]
    return events, tape, memory


def normalized_events(marker, instructions, exit_site, states, visibility, destination, draws=()):
    entry_site = location(marker)
    return [marker, checkpoint("state", entry_site, checkpoint="scenario-entry", state=states[0]),
            *instructions, *draws, checkpoint("state", exit_site, checkpoint="scenario-exit", state=states[1]),
            *visibility, checkpoint("exit", entry_site, nextScenario=destination)]


def envelope(source, route, state, checkpoints, entry_hash, seed, inputs, faults, draws=(), **fields):
    return {"version": 1, "sourceRevision": source["sourceRevision"],
            "inventoryDigest": source["inventoryDigest"], "route": route,
            "entryFixtureSha256": entry_hash, "initialState": state,
            "inputs": inputs, "randomSource": {"algorithm": "msvc-lcg", "initialState": seed},
            "randomDrawCount": len(draws), "runtimeFaults": faults,
            "checkpoints": checkpoints, **fields}


def pair(folder, reference, browser, replay, route_dir, viewport, item_categories, story_replay=False):
    scenario = replay["id"]
    route = browser["route"]
    events = reference["checkpoints"]
    start_at = next(i for i, event in enumerate(events)
                    if event["kind"] == "scenario" and event["scenario"] == scenario)
    end_at = next(i for i, event in enumerate(events[start_at + 1:], start_at + 1)
                  if event["kind"] == "scenario")
    segment = events[start_at:end_at]
    next_scenario = events[end_at]["scenario"]
    start, body, end = trace_parts(segment)
    ref_memory = [reference_memory(folder, event) for event in (start, end)]
    ref_states = [memory_state(event["data"]["state"], dump)
                  for event, dump in zip((start, end), ref_memory)]
    replay_memory = [replay[key]["memory"] for key in ("entry", "exit")]
    replay_states = [memory_state(replay[key]["state"], dump)
                     for key, dump in zip(("entry", "exit"), replay_memory)]
    ref_loc = (scenario, None, None, None)

    trace_path = folder.resolve() / "trace.json"
    if trace_path.is_relative_to(ROOT):
        trace_path = trace_path.relative_to(ROOT)
    if scenario == "R_000":
        title = next(i for i, event in enumerate(events[:start_at]) if event["kind"] == "title_selection"
                     and event["data"]["action"] == "new_game")
        predecessor = {"kind": "new_game", "capture": f"{trace_path}#checkpoints/{title}"}
    else:
        previous = events[start_at - 1]
        require(previous["kind"] == "state" and previous["data"]["checkpoint"] == "scenario-exit",
                "Expected observed Godot predecessor exit")
        outgoing = {"scenario": previous["scenario"], "destination": scenario,
                    "state": memory_state(previous["data"]["state"], reference_memory(folder, previous))}
        predecessor = {"kind": "scenario", "scenario": previous["scenario"],
                       "capture": f"{trace_path}#checkpoints/{start_at - 1}",
                       "sha256": write(route_dir / "predecessor.json", outgoing)}
    entry_hash = write(route_dir / "entry.json",
                       {"predecessor": predecessor, "initialState": ref_states[0]})

    replay_body = [{"scenario": scenario, **event} for event in replay["events"]]
    replay_last = location(replay_body[-1])
    inputs = [event for event in browser["inputs"] if event["file"] == scenario]
    ref_faults = [event["data"] for event in segment if event["kind"] in ("error", "forced_skip")]
    faults = browser["errors"] + replay["faults"]
    ref_inputs, ref_intermediate, replay_intermediate = [], {}, {}
    if scenario == "R_150" or story_replay:
        require(any(event["kind"] == "destination_entry" and event["scenario"] == next_scenario
                    for event in events[end_at:]), "Godot did not load the destination script")
        body, ref_inputs, ref_intermediate = reference_player_observations(
            folder, segment, ref_states[0], item_categories)
        normalize_browser = browser_story_observations if story_replay else browser_player_observations
        replay_body, inputs, replay_intermediate = normalize_browser(replay, replay_body, inputs)
        reference_visible, replay_visible = [], []
    else:
        reference_visible = [reference_interactions(segment, viewport)]
        replay_visible = [visible(scenario, replay["viewport"],
                                  max(len(replay["waits"]), len(replay["surfaces"])), len(inputs))]
    ref_inputs = [{**event, "ordinal": ordinal} for ordinal, event in enumerate(ref_inputs)]
    inputs = [{**event, "ordinal": ordinal} for ordinal, event in enumerate(inputs)]
    reference_draws = [event for event in body if event["kind"] == "random"]
    if story_replay:
        draws = [event for event in replay_body if event["kind"] == "random"]
        end_draws = []
    else:
        require(not any(event["kind"] == "random" for event in segment),
                f"{scenario}: opening reference unexpectedly draws RNG")
        draws = [random_event((scenario, draw["site"]["scene"], draw["site"]["section"], draw["site"]["pc"]),
                              draw, ordinal)
                 for ordinal, draw in enumerate(draw for draw in replay["random"] if draw["consumed"])]
        end_draws = draws
    offset = RNG_ADDRESS - SAVE_RANGES[0]
    reference_seed = int.from_bytes(b64decode(ref_memory[0]["ranges"][0])[offset:offset + 4], "little")

    # Godot logs its true opcode sites up to exit. Chrome's terminal cursor
    # has no instruction so use the last independently observed opcode.
    reference_events = normalized_events(segment[0], body, location(end), ref_states,
                                         reference_visible, next_scenario)
    replay_events = normalized_events(checkpoint("scenario", ref_loc, index=replay["index"]),
                                      replay_body, replay_last, replay_states,
                                      replay_visible, replay["destination"], end_draws)
    write(route_dir / "reference.json",
          envelope(reference, route, ref_states[0], reference_events, entry_hash, reference_seed, ref_inputs, ref_faults,
                   reference_draws,
                   options=reference["options"], forcedSkips=reference["forcedSkips"]))
    write(route_dir / "replay.json",
          envelope(browser["build"], route, replay_states[0], replay_events, entry_hash,
                   replay["entry"]["randomSeed"], inputs, faults, draws,
                   buildId=browser["build"]["id"], options={"browser": browser["browser"], "url": browser["url"]},
                   forcedSkips=[]))
    for stage, expected, actual in zip(("entry", "exit"), ref_memory, replay_memory):
        write(route_dir / f"reference-{stage}-memory.json", expected)
        write(route_dir / f"replay-{stage}-memory.json", actual)
        write(route_dir / f"{stage}-memory-differences.json", memory_differences(expected, actual))
    for label, site in ref_intermediate.keys() | replay_intermediate.keys():
        stage = f"{site[1]}-{site[2]}-{site[3]}-{label}"
        expected = ref_intermediate.get((label, site))
        actual = replay_intermediate.get((label, site))
        if expected is not None:
            write(route_dir / f"reference-{stage}-memory.json", expected)
        if actual is not None:
            write(route_dir / f"replay-{stage}-memory.json", actual)
        if expected is not None and actual is not None:
            write(route_dir / f"{stage}-memory-differences.json", memory_differences(expected, actual))


def write_destination_fixture(folder, reference, successor, directory, scenario, destination):
    events = reference["checkpoints"]
    index = next(i for i, event in enumerate(events)
                 if event["kind"] == "scenario" and event["scenario"] == destination)
    previous, entry = events[index - 1], events[index + 1]
    require(previous["kind"] == "state" and previous["scenario"] == scenario
            and previous["data"]["checkpoint"] == "scenario-exit",
            f"Missing observed {scenario} exit into {destination}")
    require(entry["kind"] == "state" and entry["scenario"] == destination
            and entry["data"]["checkpoint"] == "scenario-entry",
            f"Missing observed {destination} entry")
    trace = folder.resolve() / "trace.json"
    if trace.is_relative_to(ROOT):
        trace = trace.relative_to(ROOT)
    outgoing = {"scenario": scenario, "destination": destination,
                "state": memory_state(previous["data"]["state"], reference_memory(folder, previous))}
    memory = reference_memory(folder, entry)
    initial = memory_state(entry["data"]["state"], memory)
    predecessor = {"kind": "scenario", "scenario": scenario, "capture": f"{trace}#checkpoints/{index - 1}",
                   "sha256": write(directory / "predecessor.json", outgoing)}
    write(directory / "entry.json", {"predecessor": predecessor, "initialState": initial})
    write(directory / "reference-entry-memory.json", memory)
    replay_memory = successor["entry"]["memory"]
    write(directory / "replay-entry-memory.json", replay_memory)
    write(directory / "entry-memory-differences.json", memory_differences(memory, replay_memory))
    require(initial == memory_state(successor["entry"]["state"], replay_memory),
            f"Godot and Chrome entered {destination} with different state")


def merge_record(path, record):
    if path.exists():
        previous = read_json(path)
        identity = {key: value for key, value in record.items() if key != "routes"}
        require(all(previous.get(key) == value for key, value in identity.items()),
                f"{path}: cannot merge different scenario or build identities")
        routes = {route["name"]: route for route in previous["routes"]}
        routes.update((route["name"], route) for route in record["routes"])
        record = {**record, "routes": list(routes.values())}
    write(path, record)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, default=ROOT / "build/xingai-web")
    parser.add_argument("--scenario", choices=STORY_REPLAYS, help="Pair the selected player replay")
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--canonical-reference", type=Path, default=ROOT / ".xingai/reference/player")
    parser.add_argument("--chrome", type=Path)
    parser.add_argument("--evidence", type=Path, default=ROOT / ".xingai/evidence")
    args = parser.parse_args()
    plan = STORY_REPLAYS.get(args.scenario)
    scenarios = (args.scenario,) if plan else SCENARIOS
    routes = (plan["route"],) if plan else ROUTES
    label = args.scenario.lower().replace("_", "") if plan else "r150"
    if plan and "canonicalRoute" in plan:
        label += f"-{plan['route']}"
    reference_dir = args.reference or ROOT / f".xingai/t28/godot-{label}{'-paired' if plan else ''}"
    chrome_dir = args.chrome or ROOT / f".xingai/t28/chrome-{label}-paired"
    inventory = read_json(ROOT / ".xingai/inventory.json")
    item_categories = {item["id"]: item["category_code"] for item in read_json(SOURCE_ASSETS / "data/items.json")}
    rows, _ = open_batch(inventory, "opening", None)
    build = identify_build(args.build, inventory, [rows[scenario] for scenario in scenarios])
    # The Godot capture's physical viewport is 960x720. Normalize against
    # the original project's configured logical viewport.
    project = ROOT.parent / "xingai-godot/game/project.godot"
    window = dict(line.split("=", 1) for line in project.read_text().splitlines()
                  if line.startswith("window/size/viewport_"))
    viewport = [int(window[f"window/size/viewport_{axis}"]) for axis in ("width", "height")]
    destinations = {}
    urls = {}
    for route in routes:
        folder = reference_dir / route
        reference = read_json(folder / "trace.json")
        canonical_route = plan.get("canonicalRoute", route) if plan else route
        canonical = read_json(args.canonical_reference / canonical_route / "trace.json")
        augmented = {**reference, "checkpoints": [event for event in reference["checkpoints"]
                                                  if event["kind"] not in ("wait", "window")]}
        if plan:
            def before_target(trace):
                events = trace["checkpoints"]
                limit = next(index for index, event in enumerate(events)
                             if event["kind"] == "scenario" and event["scenario"] == args.scenario)
                return events[:limit]
            require(before_target(augmented) == before_target(canonical),
                    f"{route}: Godot predecessor differs from the canonical trace")
        else:
            require(augmented == canonical, f"{route}: augmented Godot capture differs from the canonical trace")
        browser = read_json(chrome_dir / f"{route}.json")
        require(not browser.get("failure"), f"{route}: Chrome capture failed")
        urls[route] = browser["url"]
        require(browser["build"] == build, f"{route}: Chrome capture belongs to a different Web export")
        require((reference["sourceRevision"], reference["inventoryDigest"], reference["route"])
                == (build["sourceRevision"], build["inventoryDigest"], route), f"{route}: stale reference")
        for scenario in scenarios:
            row = rows[scenario]
            directory = args.evidence / build["id"] / row["batch"] / scenario
            destinations[scenario] = directory
            replay = read_json(chrome_dir / f"{route}-{scenario}.json")
            if plan:
                captured = browser["segments"]
                position = captured.index(f"{route}-{scenario}.json")
                successor = read_json(chrome_dir / captured[position + 1])
                require(replay["destination"] == plan["destination"]
                        and successor["id"] == plan["destination"],
                        f"{route}: Chrome did not enter {plan['destination']}")
            pair(folder, reference, browser, replay, directory / route, viewport, item_categories, story_replay=bool(plan))
            if plan and "canonicalRoute" in plan:
                destination = plan["destination"]
                destination_dir = args.evidence / build["id"] / rows[destination]["batch"] / destination / route
                write_destination_fixture(folder, reference, successor, destination_dir, scenario, destination)

    for scenario, directory in destinations.items():
        key = rows[scenario]["key"]
        merge_record(directory / "record.json", {
            "version": 1, "id": scenario, "key": key, "sha256": inventory["files"][key]["sha256"],
            "buildId": build["id"], "inventoryDigest": inventory["digest"],
            "routes": [
                {"name": route, "status": "complete",
                 "uncoveredBranches": plan["uncoveredBranches"] if plan else [],
                 "reproduction": f"From an isolated title at {urls[route]}, select New Game and advance the "
                                 "opening windows with the mouse. " + (plan.get("instructions") or
                                     f"Accept training, advance to camp, click 出征, and choose rows "
                                     f"{', '.join(str(row + 1) for row in plan['choices'])} to enter "
                                     f"{plan['destination']}." if plan else
                                     "Choose row 1 (play) to enter R_107." if route == "accept"
                                     else "Choose rows 2, 1, 1 (decline, attack item, preview) to enter R_110.")}
                for route in routes
            ],
        })
    print(build["id"])


if __name__ == "__main__":
    main()
