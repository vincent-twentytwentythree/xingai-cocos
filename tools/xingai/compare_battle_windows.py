"""Compare the ready windows of a complete, matching S_000 battle replay."""

import argparse
from collections import Counter
from difflib import SequenceMatcher
import json
import math
from pathlib import Path

SCENARIO = "S_000"
VIEWPORT = [640, 480]
CRITICAL_SITE = (1, 0, 2209)
ART_SIZES = {"mark": [24, 24], "portrait": [120, 120], "frame": [344, 84]}
TOLERANCE = 1


def site(row):
    return tuple(row[key] for key in ("scene", "section", "instruction"))


def positions(event):
    return {"site": site(event), **event["data"]}


def close(left, right):
    return len(left) == len(right) and all(
        abs(a - b) <= TOLERANCE for a, b in zip(left, right)
    )


def valid_vector(value, length):
    return isinstance(value, (list, tuple)) and len(value) == length and all(
        type(number) in (int, float) and math.isfinite(number) for number in value
    )


def status(box):
    if not valid_vector(box, 4) or box[2] <= 0 or box[3] <= 0:
        return "invalid"
    x, y, width, height = box
    if x >= VIEWPORT[0] or y >= VIEWPORT[1] or x + width <= 0 or y + height <= 0:
        return "outside"
    if x < 0 or y < 0 or x + width > VIEWPORT[0] or y + height > VIEWPORT[1]:
        return "clipped"
    return "inside"


def geometry_matches(left, right, field):
    return len(left[field]) == len(right[field]) and all(
        valid_vector(a, 4) and valid_vector(b, 4) and close(a, b)
        for a, b in zip(left[field], right[field])
    )


def trace(path):
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def without_input_timing(events, *, keep_request=False, field="dialogueTiming"):
    for row in events:
        details = row["data"].get("details", {}) if row["kind"] == "input" else {}
        if field in details:
            remaining = {key: value for key, value in details.items() if key != field}
            if keep_request:
                remaining[field] = {"requestedMs": details[field]["requestedMs"]}
            yield {**row, "data": {**row["data"], "details": remaining}}
        else:
            yield row


def relevant(events):
    return [
        row for row in events
        if row["scenario"] == SCENARIO and (
            row["kind"] in ("wait", "window", "grant", "section", "scenario-exit")
            or row["kind"] == "visible" and row["data"]["check"] == "battle-dialog"
            or row["kind"] == "input" and row["data"]["action"].startswith(("reveal_", "advance_"))
        )
    ]


def native_replay_geometry(baseline, observations, *, dialogue_hold_ms=None, message_hold_ms=None):
    """Require the same trace and report native positions affected by the changed input timing."""
    message = "Godot observation replay differs from the baseline window or input trace"
    if dialogue_hold_ms is None and message_hold_ms is None:
        if baseline != observations:
            raise ValueError(message)
        return []
    field = "messageTiming" if message_hold_ms is not None else "dialogueTiming"
    normalized = list(without_input_timing(observations, field=field))
    if len(baseline) != len(normalized):
        raise ValueError(message)
    changes = []
    for index, (original, current) in enumerate(zip(baseline, normalized)):
        if original == current:
            continue
        following = observations[index + 1] if index + 1 < len(observations) else {}
        if (original["kind"] != "window" or current["kind"] != "window" or following.get("kind") != "input"
                or following["scenario"] != current["scenario"] or site(following) != site(current)
                or field not in following["data"].get("details", {})):
            raise ValueError(message)
        rapid_boxes, reading_boxes = original["data"]["boxes"], current["data"]["boxes"]
        if ({**current, "data": {**current["data"], "boxes": rapid_boxes}} != original
                or len(rapid_boxes) != len(reading_boxes)
                or any(not valid_vector(a, 4) or not valid_vector(b, 4) or a[2:] != b[2:]
                       for a, b in zip(rapid_boxes, reading_boxes))):
            raise ValueError(message)
        changes.append({"site": site(current), "rapid": rapid_boxes, "reading": reading_boxes})
    return changes


def centered_popup(page, *, allow_unmeasured_tiles=False):
    if page["speaker"] or len(page["lines"]) != 1 or not page["boxes"]:
        return False
    box, *tiles = page["boxes"]
    if not valid_vector(box, 4):
        return False
    x, y, width, height = box
    return (
        height == 48 and y == 192 and x + width / 2 == 320
        and width >= 96 and width % 48 == 0
        and (allow_unmeasured_tiles and not tiles or width == 48 * len(tiles)
             and all(tile == [x + index * 48, y, 48, 48] for index, tile in enumerate(tiles)))
    )


def reference_windows(events):
    """Recover window provenance from waits, clicks and the standalone goal hook."""
    windows = []
    wait = None
    camera = None
    reveal = False
    pending = None
    for event in events:
        if event["scenario"] != SCENARIO:
            continue
        kind = event["kind"]
        location = site(event)
        data = event["data"]
        if kind == "wait":
            if wait and not wait.get("measured"):
                raise ValueError(f"reference wait without a window at {wait['site']}")
            wait = positions(event)
        elif kind == "section":
            if wait and not wait.get("measured"):
                raise ValueError(f"reference wait without a window at {wait['site']}")
            wait = None
        elif kind == "window-camera":
            camera = positions(event)
        elif kind == "visible" and data["check"] == "battle-dialog":
            observed = data["observed"]
            wait = None
            pending = {
                "site": location, "kind": "objective", "source": "battle-dialog hook",
                "pages": [{"lines": observed["text"].split("\n"), "speaker": observed["speaker"],
                           "viewport": data["viewport"], "boxes": [observed["box"]],
                           "hitTargets": [], "hit": None}],
            }
            windows.append(pending)
        elif kind == "window":
            page = {
                **data, "camera": camera["camera"] if camera and camera["site"] == location else None,
            }
            camera = None
            source = "wait"
            payload = None
            if wait and wait["site"] == location and (not wait.get("measured") or reveal):
                window_kind = wait["kind"]
                payload = wait["payload"]
                wait["measured"] = True
                if location == CRITICAL_SITE and window_kind == "dialogue":
                    window_kind = "critical-dialogue"
                    source = "battle talk with inherited script site"
            elif centered_popup(page):
                window_kind = "strategy-popup"
                source = "standalone strategy popup with inherited wait label"
            else:
                window_kind = "unknown"
                source = "window without an attributable wait"
            pending = {"site": location, "kind": window_kind, "source": source,
                       "payload": payload, "pages": [page]}
            windows.append(pending)
            reveal = False
        elif kind == "battle-dialog-ready" and pending and pending["kind"] == "objective":
            pending["pages"][0].update({
                "camera": data["camera"], "readyText": data["text"],
                "textBounds": data["textBounds"], "hitTargets": data["hitTargets"], "hit": data["hit"],
            })
        elif kind == "input":
            action = data["action"]
            if action == "reveal_text":
                reveal = True
            elif pending is not None and (action.startswith("advance_") or action == "choice"):
                pending["pages"][-1]["input"] = data
                if pending["kind"] == "objective":
                    # The solid-window hook has the box and the probe click, but no hit rectangle.
                    reveal = False
                pending = None
        elif kind == "grant" and windows and windows[-1]["site"] == location:
            previous = windows[-1]
            if previous["kind"] == "message":
                previous["kind"] = "grant"
                previous["grant"] = data
    if wait and not wait.get("measured"):
        raise ValueError(f"reference wait without a window at {wait['site']}")
    return windows


def browser_windows(browser):
    windows = []
    last_input = -1
    for row in browser["windows"]:
        if row["file"] != SCENARIO or row["ready"] is not True:
            continue
        index = row["input"]
        if type(index) is not int or not last_input < index < len(browser["inputs"]):
            raise ValueError(f"invalid or repeated Chrome window input {index}")
        event = browser["inputs"][index]
        last_input = index
        kind = row["kind"]
        if event.get("wait", {}).get("battleGoal"):
            kind = "objective"
        elif kind == "dialogue" and site(row["location"]) == CRITICAL_SITE:
            kind = "critical-dialogue"
        location = site(row["location"])
        page = {**row, "input": event}
        if kind == "objective" and windows and key(windows[-1]) == (location, kind):
            windows[-1]["pages"].append(page)
        else:
            windows.append({"site": location, "kind": kind, "pages": [page]})
    return windows


def input_timings(windows, inputs, hold_ms, *, godot, messages=False):
    engine = "Godot" if godot else "Chrome"
    field = "messageTiming" if messages else "dialogueTiming"
    label = "message" if messages else "dialogue"
    dialogue_kinds = ("dialogue", "critical-dialogue")
    actions = {"objective": "dialogue", "strategy-popup": "strategy-popup", "message": "message", "grant": "grant"}
    action_ids = set()
    observations = []
    last_action = -1
    for window in windows:
        for page in window["pages"]:
            event = page.get("input", {})
            details = event.get("details", {}) if godot else event
            kind = window["kind"]
            eligible = kind in dialogue_kinds or messages and kind in actions
            timing = details.get(field)
            if timing is None and not (hold_ms is not None and eligible):
                continue
            where = f"{engine} {label} timing at {window['site']}"
            if not eligible or hold_ms is None or not isinstance(timing, dict):
                raise ValueError(f"{where}: missing or unexpected timed advance")
            if (godot or messages) and timing.get("requestedMs") != hold_ms:
                raise ValueError(f"{where}: requested hold does not match")
            if godot and event.get("action") not in (("advance_text", "advance_popup") if messages else ("advance_text",)):
                raise ValueError(f"{where}: advance or requested hold does not match")
            if not godot:
                action = "dialogue" if kind in dialogue_kinds else actions[kind]
                if (event.get("action") != action
                        or action in ("dialogue", "strategy-popup") and event.get("wait", {}).get("state") != "ready"):
                    raise ValueError(f"{where}: action was not ready {label}")
            ready, action, held = (timing.get(key) for key in ("readyAtMs", "actionAtMs", "heldMs"))
            if (not valid_vector([ready, action, held], 3) or not valid_vector(timing.get("readyCamera"), 2)
                    or not valid_vector(page.get("camera"), 2) or ready < 0 or ready < last_action
                    or held < hold_ms or not math.isclose(action - ready, held, rel_tol=0, abs_tol=0.001)):
                raise ValueError(f"{where}: invalid timestamps, camera or elapsed hold")
            if messages and not valid_vector(timing.get("actionCamera"), 2):
                raise ValueError(f"{where}: invalid click camera")
            ordinal = details.get("ordinal")
            if type(ordinal) is not int or ordinal in action_ids:
                raise ValueError(f"{where}: invalid or repeated input ordinal")
            action_ids.add(ordinal)
            observations.append(held)
            last_action = action
    timed_inputs = [event.get("ordinal") for event in inputs if field in event]
    if len(timed_inputs) != len(observations) or set(timed_inputs) != action_ids:
        raise ValueError(f"{engine} {label} timing has unmatched inputs")
    if hold_ms is not None and not observations:
        raise ValueError(f"{engine} {label} timing has no observations")
    if observations:
        return {"actions": len(observations), "minHeldMs": min(observations), "maxHeldMs": max(observations)}


def key(window):
    return window["site"], window["kind"]


def art_roles(page):
    roles = {}
    for role, size in ART_SIZES.items():
        matches = [box for box in page["boxes"] if valid_vector(box, 4) and close(box[2:], size)]
        if len(matches) == 1:
            roles[role] = matches[0]
    return roles


def translated_three_art(raw, web):
    """Recognize only the minimum upward translation of the clipped battle group."""
    original, moved = raw["boxes"], web["boxes"]
    if not (2 <= len(original) <= 4 and len(moved) == len(original)
            and original[-1] == [20, 452, 600, 84]):
        return None
    if any(not valid_vector(box, 4) or box[1:] != [180, 192, 272] for box in original[:-1]):
        return None
    if moved != [[x, y - 56, w, h] for x, y, w, h in original]:
        return None
    roles = [f"portrait{i}" for i in range(len(original) - 1)] + ["frame"]
    return dict(zip(roles, original)), dict(zip(roles, moved))


def only_clipped_mark_adjusted(native, chrome):
    if set(native) != set(ART_SIZES) or set(chrome) != set(ART_SIZES):
        return False
    if status(native["mark"]) not in ("outside", "clipped"):
        return False
    x, y, w, h = native["mark"]
    nearest = [max(0, min(x, VIEWPORT[0] - w)), max(0, min(y, VIEWPORT[1] - h)), w, h]
    obstacles = [native["portrait"], native["frame"]]
    if any(overlaps(nearest, box) for box in obstacles):
        # The first free position along the clipped edge must be flush
        # with an obstacle. Never move the portrait or the dialogue text.
        candidates = []
        for left, top, width, height in obstacles:
            if y != nearest[1]:
                candidates.extend([[u, nearest[1], w, h] for u in (left - w, left + width)])
            if x != nearest[0]:
                candidates.extend([[nearest[0], v, w, h] for v in (top - h, top + height)])
        free = [box for box in candidates if status(box) == "inside"
                and not any(overlaps(box, art) for art in obstacles)]
        if not free:
            return False
        nearest = min(free, key=lambda box: (box[0] - x) ** 2 + (box[1] - y) ** 2)
        # Chrome exposes the positions of the three CSS boxes in 1/64 px
        # layout units. Require one consistent projection of the entire group.
        expected = {**native, "mark": nearest}
        projected = {key: [math.floor(x * 64) / 64, math.floor(y * 64) / 64, w, h]
                     for key, (x, y, w, h) in expected.items()}
        return chrome == expected or chrome == projected
    return close(chrome["mark"], nearest) and all(
        close(chrome[part], native[part]) for part in ("portrait", "frame")
    )


def undocked_pair_moved_inside(native, chrome):
    """A speaker without a deployed unit has no mark. Preserve the two-piece layout."""
    if native.keys() != {"portrait", "frame"} or chrome.keys() != native.keys():
        return False
    if not any(status(box) == "clipped" for box in native.values()):
        return False
    offset = []
    for axis in (0, 1):
        start = min(box[axis] for box in native.values())
        end = max(box[axis] + box[axis + 2] for box in native.values())
        offset.append(max(-start, min(0, VIEWPORT[axis] - end)))
    return all(close(chrome[part], [x + offset[0], y + offset[1], w, h])
               for part, (x, y, w, h) in native.items())


def measured_inside(metrics, *, textured=False):
    return bool(metrics) and all(
        status(item.get("bounds")) == "inside" and item.get("visible") is True
        and (not textured or item.get("textured") is True)
        for item in metrics
    )


def controls_inside(page, metrics, kind, scenario=SCENARIO):
    if measured_inside(metrics):
        return True
    # Older captures used opacity-sensitive DOM visibility on the full-viewport
    # advance surface. Confirm the intentional transparent control by its real hit.
    return (
        kind != "choice" and len(metrics) == 1 and "advanceSurface" not in metrics[0]
        and metrics[0]["bounds"] == [0, 0, *VIEWPORT] and actual_click(page, kind, scenario)
    )


def overlaps(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def actual_click(page, kind, scenario=SCENARIO):
    event = page.get("input", {})
    prompt = event.get("wait", {})
    if event.get("file") != scenario + ".eex" or event.get("action") != page["kind"]:
        return False
    if prompt.get("kind") != page["kind"] or prompt.get("state") == "typing":
        return False
    if kind == "strategy-popup":
        invocation = event.get("site") or {}
        location = page["location"]
        if (invocation.get("file"), invocation.get("scene"),
                invocation.get("section"), invocation.get("pc")) != (location.get("file"), *site(location)):
            return False
    targets = page.get("targets", [])
    row = event.get("row", 0)
    return (
        (kind == "choice" or len(targets) == 1)
        and len(targets) == len(page["hitTargets"]) > 0
        and type(row) is int and 0 <= row < len(targets)
        and targets[row]["hit"] == row
        and close([event["x"], event["y"]], [targets[row]["x"], targets[row]["y"]])
    )


def flattened(window, field):
    return [value for page in window["pages"] for value in page[field]]


def compare_pair(reference, browser, *, scenario=SCENARIO):
    kind = reference["kind"]
    expected, observed = reference["pages"], browser["pages"]
    issues = []
    exceptions = []

    def issue(reason, *, evidence=False, **details):
        issues.append({"reason": reason, "category": "evidence" if evidence else "mismatch", **details})

    wanted_text, shown_text = (flattened(window, "lines") for window in (reference, browser))
    if not all(any(isinstance(line, str) and line.strip() for line in lines)
               for lines in (wanted_text, shown_text)):
        issue("missing_rendered_text")
    if wanted_text != shown_text:
        issue("rendered_text", expected=wanted_text, observed=shown_text)
    speakers = [[page["speaker"] for page in pages] for pages in (expected, observed)]
    if set(speakers[0]) != set(speakers[1]):
        issue("speaker", expected=speakers[0], observed=speakers[1])
    expected_id = (reference.get("payload") or {}).get("speaker")
    if expected_id == -1:
        expected_id = None  # Godot's no-speaker sentinel is null in the Web payload.
    if expected_id is not None and any(
        "speakerId" in page and page["speakerId"] != expected_id for page in observed
    ):
        issue("speaker_identity")
    if len(expected) != len(observed):
        issue("advance_count", expected=len(expected), observed=len(observed),
              referenceBoxes=[page["boxes"] for page in expected],
              chromeBoxes=[page["boxes"] for page in observed])
    for index, page in enumerate(observed):
        if page["viewport"] != VIEWPORT or not actual_click(page, kind, scenario):
            issue("chrome_advance_control", page=index)
        if any(status(box) != "inside" for box in page["hitTargets"]):
            issue("chrome_control_bounds", page=index)
    for index, page in enumerate(expected):
        action = page.get("input", {}).get("action")
        if kind == "choice":
            if page["hit"] != observed[0].get("input", {}).get("row"):
                issue("choice_row", page=index)
        elif action not in ("advance_text", "advance_popup"):
            issue("reference_advance_action", evidence=True, page=index)
        if page["viewport"] != VIEWPORT or (
            kind != "choice" and page["hit"] != 0 and (kind != "objective" or page["hit"] is not None)
        ):
            issue("reference_control", evidence=True, page=index)
        if "readyText" in page and page["readyText"].split("\n") != page["lines"]:
            issue("reference_objective_rendered_text", evidence=True, page=index)

    for index, (raw, web) in enumerate(zip(expected, observed)):
        visible = web.get("visibility")
        if not geometry_matches(raw, web, "hitTargets") and (kind != "objective" or raw["hitTargets"]):
            issue("control_geometry", page=index)
        if kind == "objective" and not raw["hitTargets"]:
            issue("reference_objective_hit_bounds", evidence=True, page=index)

        native_art, chrome_art = map(art_roles, (raw, web))
        three = translated_three_art(raw, web) if kind == "dialogue-three" else None
        if three:
            native_art, chrome_art = three
            if raw.get("camera") != web.get("camera"):
                issue("dialogue_three_camera", page=index)
        is_anchored = kind in ("dialogue", "critical-dialogue") and "mark" in native_art
        no_unit = (kind == "dialogue" and len(raw["boxes"]) == len(web["boxes"]) == 2
                   and undocked_pair_moved_inside(native_art, chrome_art))
        if not raw["boxes"] or not web["boxes"]:
            issue("missing_window_bounds", evidence=True, page=index)
        if any(status(box) != "inside" for box in web["boxes"]):
            issue("chrome_window_visibility", page=index)
        if is_anchored and (native_art.keys() != ART_SIZES.keys() or chrome_art.keys() != ART_SIZES.keys()):
            issue("missing_dialogue_art_bounds", page=index)
        if is_anchored and chrome_art.keys() == ART_SIZES.keys() and any(
            overlaps(chrome_art["mark"], chrome_art[role]) for role in ("frame", "portrait")
        ):
            issue("occluded_speaker_mark", page=index)
        if visible is None:
            issue("missing_chrome_visibility_measurements", evidence=True, page=index)
        elif not measured_inside(visible["text"]) or not controls_inside(web, visible["controls"], kind, scenario) or (
            web["speaker"] and not measured_inside(visible["speaker"])
        ):
            issue("chrome_text_or_controls_visibility", page=index)
        if visible is not None:
            if not geometry_matches(
                {"hitTargets": [item["bounds"] for item in visible["controls"]]}, web, "hitTargets"
            ):
                issue("chrome_control_measurements", evidence=True, page=index)
            for field, text in (("speaker", web["speaker"]), ("text", "".join(web["lines"]))):
                if all("text" in item for item in visible[field]) and (
                    "".join(item["text"] for item in visible[field]) != text
                ):
                    issue("chrome_glyph_measurements", evidence=True, page=index, field=field)
        if (is_anchored or no_unit or three) and visible is not None:
            if len(visible["art"]) != len(native_art) or not measured_inside(visible["art"], textured=True):
                issue("chrome_dialogue_art_visibility", page=index)
        if geometry_matches(raw, web, "boxes"):
            continue
        obscured = is_anchored and any(
            role in native_art and status(native_art[role]) in ("outside", "clipped")
            for role in ("portrait", "frame")
        )
        mark_only = is_anchored and only_clipped_mark_adjusted(native_art, chrome_art)
        if not (obscured or mark_only or no_unit or three):
            issue("window_geometry", page=index, expected=raw["boxes"], observed=web["boxes"])
            continue
        if visible is not None and not geometry_matches(
            {"boxes": sorted(item["bounds"] for item in visible["art"])},
            {"boxes": sorted(chrome_art.values())}, "boxes",
        ):
            issue("chrome_dialogue_art_measurements", evidence=True, page=index)
        delta = {
            "page": index,
            "reason": ("speaker mark moved to the nearest visible edge" if mark_only
                       else "original dialogue portrait or frame is clipped"),
            "referenceBounds": native_art, "chromeBounds": chrome_art,
            "referenceCamera": raw.get("camera"), "chromeCamera": web.get("camera"),
        }
        if not all(valid_vector(camera, 2) for camera in (raw.get("camera"), web.get("camera"))):
            issue("missing_visibility_exception_camera", evidence=True, page=index)
        if expected_id is not None and "speakerId" not in web:
            issue("missing_visibility_exception_speaker_identity", evidence=True, page=index)
        exceptions.append(delta)

    for exception in exceptions:
        exception["approved"] = not issues
    return issues, exceptions


def unmatched(window, reference):
    if reference and window["kind"] == "strategy-popup":
        return {"reason": "strategy_popup_presentation", "category": "mismatch",
                "detail": "Godot opened a strategy popup without a matching Chrome window."}
    if reference and window["kind"] == "critical-dialogue":
        return {"reason": "missing_critical_dialogue", "category": "mismatch"}
    return {"reason": "missing_chrome_window" if reference else "unexpected_chrome_window",
            "category": "mismatch"}


def click_camera(page, *, messages=False):
    if messages:
        event = page.get("input", {})
        return event.get("details", event).get("messageTiming", {}).get("actionCamera")
    return page.get("camera")


def compare(baseline, observations, browser, *, dialogue_hold_ms=None, message_hold_ms=None):
    messages = message_hold_ms is not None
    if ((messages and (dialogue_hold_ms is not None or type(message_hold_ms) is not int or message_hold_ms <= 0))
            or browser.get("messageHoldMs") != message_hold_ms):
        raise ValueError("Chrome message hold does not match the requested capture mode")
    if (dialogue_hold_ms is not None and (type(dialogue_hold_ms) is not int or dialogue_hold_ms <= 0)
            or browser.get("dialogueHoldMs") != dialogue_hold_ms):
        raise ValueError("Chrome dialogue hold does not match the requested capture mode")
    native_geometry = native_replay_geometry(relevant(baseline), relevant(observations),
                                             dialogue_hold_ms=dialogue_hold_ms, message_hold_ms=message_hold_ms)
    left, right = reference_windows(observations), browser_windows(browser)
    if not left or not right:
        raise ValueError("both captures must contain ready S_000 windows")
    timing_report = {}
    hold_ms = message_hold_ms if messages else dialogue_hold_ms
    if hold_ms is not None:
        godot_timing = input_timings(left, (row["data"].get("details", {}) for row in observations
                                           if row["kind"] == "input"), hold_ms, godot=True, messages=messages)
        chrome_timing = input_timings(right, browser["inputs"], hold_ms, godot=False, messages=messages)
        timing_report = {
            "messageTiming" if messages else "dialogueTiming":
                {"requestedMs": hold_ms, "godot": godot_timing, "chrome": chrome_timing},
            "nativeRapidPositionChanges": native_geometry,
        }
    blocks = SequenceMatcher(None, list(map(key, left)), list(map(key, right)), autojunk=False)
    records = []
    for operation, begin_left, end_left, begin_right, end_right in blocks.get_opcodes():
        if operation == "equal":
            for reference, web in zip(left[begin_left:end_left], right[begin_right:end_right]):
                issues, exceptions = compare_pair(reference, web)
                if hold_ms is not None:
                    for index, (raw, shown) in enumerate(zip(reference["pages"], web["pages"])):
                        cameras = {"expected": click_camera(raw, messages=messages),
                                   "observed": click_camera(shown, messages=messages)}
                        if not all(valid_vector(camera, 2) for camera in cameras.values()):
                            issues.append({"reason": "missing_click_camera", "category": "evidence",
                                           "page": index, **cameras})
                        elif not close(*cameras.values()):
                            issues.append({"reason": "click_camera_geometry", "category": "mismatch",
                                           "page": index, **cameras})
                    if issues:
                        for exception in exceptions:
                            exception["approved"] = False
                records.append({"site": reference["site"], "kind": reference["kind"],
                                "reference": reference, "chrome": web,
                                "issues": issues, "visibilityExceptions": exceptions})
        else:
            for reference, windows in ((True, left[begin_left:end_left]),
                                       (False, right[begin_right:end_right])):
                for window in windows:
                    records.append({"site": window["site"], "kind": window["kind"],
                                    "reference" if reference else "chrome": window,
                                    "issues": [unmatched(window, reference)]})
    findings = [{"site": row["site"], "kind": row["kind"], **issue}
                for row in records for issue in row["issues"]]
    counts = dict(Counter(issue["reason"] for issue in findings))
    return {
        "status": "diverged" if any(issue["category"] == "mismatch" for issue in findings)
                  else "blocked" if findings else "match",
        "referenceWindows": sum(len(window["pages"]) for window in left),
        "chromeWindows": sum(len(window["pages"]) for window in right),
        "paired": sum("reference" in row and "chrome" in row for row in records),
        "issueCounts": counts,
        "firstMismatch": next((issue for issue in findings if issue["category"] == "mismatch"), None),
        "firstEvidenceGap": next((issue for issue in findings if issue["category"] == "evidence"), None),
        **timing_report,
        "settledGodotDialogue": [positions(row) for row in observations
                                 if row["kind"] == "settled-dialogue" and row["scenario"] == SCENARIO],
        "windows": records,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True, help="Original route trace JSONL")
    parser.add_argument("--godot", type=Path, required=True, help="Godot visibility trace JSONL")
    parser.add_argument("--chrome", type=Path, required=True, help="Chrome main-battle.json")
    timing = parser.add_mutually_exclusive_group()
    timing.add_argument("--dialogue-hold-ms", type=int, help="Verify both probes used this dialogue reading hold")
    timing.add_argument("--message-hold-ms", type=int, help="Verify both probes held every ready battle text window")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        report = compare(trace(args.baseline), trace(args.godot),
                         json.loads(args.chrome.read_text(encoding="utf-8")),
                         dialogue_hold_ms=args.dialogue_hold_ms, message_hold_ms=args.message_hold_ms)
        report["sources"] = {key: str(getattr(args, key)) for key in ("baseline", "godot", "chrome")}
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    print(json.dumps({key: value for key, value in report.items()
                      if key not in ("windows", "settledGodotDialogue", "nativeRapidPositionChanges")}, ensure_ascii=False))
    return 0 if report["status"] == "match" else 1


if __name__ == "__main__":
    raise SystemExit(main())
