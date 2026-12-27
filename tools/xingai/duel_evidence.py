"""Compare painted pages and controls without comparing engine wall clocks."""

import math

from .compare.differences import difference, report

LOCATION = ("scenario", "scene", "section", "instruction")
PAGE_FIELDS = ("side", "speaker", "page", "mode", "speed", "lines")
S067_PAGES = tuple(("S_067", 1, 18, pc, 0) for pc in (5, 6, 9, 15, 20))
S067_CLOSES = (("S_067", 1, 18, 21),)
KEY_NAMES = {" ": "space", "spacebar": "space", "esc": "escape", "return": "enter"}


def coordinates(row):
    return tuple(row.get(field) for field in LOCATION)


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def vector(value, size):
    return isinstance(value, list) and len(value) == size and all(map(number, value))


def painted_geometry(row):
    shape = row.get("geometry")
    if not isinstance(shape, dict) or not all(vector(shape.get(key), 4) for key in ("body", "fill")):
        return False
    if any(value <= 0 for key in ("body", "fill") for value in shape[key][2:]):
        return False
    pieces = shape.get("pieces")
    origins = shape.get("textOrigins")
    return (isinstance(pieces, dict) and pieces.keys() == {"left", "right", "tail"}
            and all(vector(piece, 4) and all(value > 0 for value in piece[2:]) for piece in pieces.values())
            and isinstance(origins, list) and len(origins) == len(row["lines"])
            and all(vector(origin, 2) for origin in origins))


def stage_timing(row, *, page):
    start, end = (row.get(key) for key in ("startedAtMs", "finishedAtMs"))
    if not number(start) or not number(end) or end < start:
        return None
    measured = {"totalMs": end - start}
    nominal = row.get("nominalHoldMs")
    if "nominalHoldMs" in row:
        if not number(nominal) or nominal < 0:
            return None
        measured["nominalHoldMs"] = nominal
    if page:
        hold, first_paint, full_paint = (
            row.get(key) for key in ("holdStartedAtMs", "firstPaintAtMs", "fullTextPaintAtMs")
        )
        if (not all(map(number, (hold, first_paint, full_paint)))
                or not start <= hold <= end or not start <= first_paint <= full_paint <= end):
            return None
        measured.update(typingMs=hold - start, holdMs=end - hold,
                        firstPaintMs=first_paint - start, fullTextPaintMs=full_paint - start)
    else:
        measured["holdMs"] = measured["totalMs"]
    return measured


def controls(row, *, page):
    valid_phases = ("typing", "hold") if page else ("close",)
    inputs = row.get("inputs")
    if not isinstance(inputs, list):
        return None
    result = []
    previous = row["startedAtMs"]
    for action in inputs:
        if not isinstance(action, dict):
            return None
        phase, control, at = (action.get(field) for field in ("phase", "control", "atMs"))
        if (phase not in valid_phases or control not in ("left-click", "right-click", "key", "ui_accept", "ui_cancel")
                or not number(at) or not previous <= at <= row["finishedAtMs"]):
            return None
        if page and ((phase == "typing" and at > row["holdStartedAtMs"])
                     or (phase == "hold" and at < row["holdStartedAtMs"])):
            return None
        item = {"phase": phase, "control": control}
        if control == "key":
            key = action.get("key")
            if not isinstance(key, str) or not key:
                return None
            key = key.lower()
            item["key"] = KEY_NAMES.get(key, key)
        result.append(item)
        previous = at
    return result


def measurement(row, *, page):
    scenario, *site = coordinates(row)
    if not isinstance(scenario, str) or any(type(index) is not int or index < 0 for index in site):
        return None
    timing = stage_timing(row, page=page)
    if timing is None:
        return None
    inputs = controls(row, page=page)
    if inputs is None or row.get("holdEnd") not in ("input", "timer"):
        return None
    if row["holdEnd"] == "input" and not any(
        item["phase"] == ("hold" if page else "close") for item in inputs
    ):
        return None
    result = {"holdEnd": row["holdEnd"], "inputs": inputs}
    if page:
        lines = row.get("lines")
        if (not isinstance(lines, list) or not 1 <= len(lines) <= 3
                or not all(isinstance(line, str) for line in lines)
                or row.get("paintedLines") != lines or row.get("finalLines", lines) != lines
                or not painted_geometry(row) or row.get("typingEnd") not in ("input", "complete")
                or any(type(row.get(key)) is not int or row[key] < 0 for key in PAGE_FIELDS[:-1])
                or row["side"] not in (0, 1) or row["mode"] == 0
                or (row["typingEnd"] == "input") != any(item["phase"] == "typing" for item in inputs)):
            return None
        result.update({key: row[key] for key in PAGE_FIELDS})
        result.update(geometry=row["geometry"], typingEnd=row["typingEnd"])
    return result, timing


def logical_duel_waits(battle):
    waits = []
    for index, row in enumerate(battle["waits"]):
        request = row["request"]
        if request["kind"] == "input" and request["payload"].get("layout") == "scripted-duel":
            reply = battle["replies"][index] if index < len(battle["replies"]) else {}
            same_wait = all(reply.get(key) == row[key] for key in ("after", "location", "request"))
            ack = reply.get("reply", {})
            location = row["location"]
            payload = request["payload"]
            shape = {key: location.get(key) for key in LOCATION[1:]}
            shape["scenario"] = location["file"].removesuffix(".eex")
            shape.update({key: payload.get(key) for key in ("speaker", "text")})
            shape["kind"] = payload.get("kind")
            shape["acknowledged"] = (same_wait and ack.get("kind") == "input"
                                     and ack.get("payload") == {"kind": "ack"})
            waits.append((index, shape))
    return waits


def compare_duels(events, browser, battle=None):
    """Return the first duel gap, timed measurements, and verified Chrome wait indices."""
    native = {"pages": [], "closes": []}
    for row in events:
        kind = row["kind"]
        if kind in ("duel-page", "duel-close"):
            key = "pages" if kind == "duel-page" else "closes"
            native[key].append({**row["data"], **dict(zip(LOCATION, coordinates(row), strict=True))})
    web = browser.get("duels")
    result = {"firstMismatch": None, "pages": 0, "closes": 0, "chromeWaitIndices": [],
              "timing": {"pages": [], "closes": []}}

    def gap(reason, change, *, row=None, index=None):
        if result["firstMismatch"] is None:
            result["firstMismatch"] = report(reason, change, event=row, index=index)
        return result

    try:
        waits = logical_duel_waits(battle) if battle is not None else []
    except (AttributeError, KeyError, TypeError):
        return gap("invalid_duel_waits", ("chrome.duelWaits", "capture wait and reply rows", None))
    scenario = battle["id"] if battle is not None else browser.get("tape", {}).get("scenario")
    if scenario is None:
        scenario = next((row["scenario"] for row in events if row.get("scenario") == "S_067"), None)
    expect_s067 = scenario == "S_067" and browser.get("outcome", {}).get("result", 2) == 2
    if web is None and not any(native.values()) and not waits and not expect_s067:
        return result
    if (not isinstance(web, dict) or any(not isinstance(web.get(key), list) for key in native)
            or any(not isinstance(row, dict) for key in native for row in web[key])):
        return gap("missing_duel_observation", ("chrome.duels", "pages and closes", web))

    for key, observed in native.items():
        if expect_s067:
            sites = S067_PAGES if key == "pages" else S067_CLOSES

            def anchors(rows):
                return [(*coordinates(row), row.get("page")) if key == "pages" else coordinates(row)
                        for row in rows]

            for engine, rows in (("godot", observed), ("chrome", web[key])):
                mismatch = difference(list(sites), anchors(rows), f"{engine}.{key}.sites")
                if mismatch:
                    return gap("missing_duel_observation", mismatch)
        if len(observed) != len(web[key]):
            return gap("missing_duel_observation", (f"duels.{key}.count", len(observed), len(web[key])))
        for index, (left, right) in enumerate(zip(observed, web[key], strict=True)):
            godot = measurement(left, page=key == "pages")
            chrome = measurement(right, page=key == "pages")
            if godot is None or chrome is None:
                label, row = ("godot", left) if godot is None else ("chrome", right)
                gap("invalid_duel_observation", (f"{label}.{key}[{index}]",
                    "complete paint, timing and control observation", row), row=row, index=index)
                continue
            expected, godot_timing = godot
            actual, chrome_timing = chrome
            result["timing"][key].append({
                **dict(zip(LOCATION, coordinates(left), strict=True)),
                **({"page": left["page"]} if key == "pages" else {}),
                "godot": godot_timing, "chrome": chrome_timing,
            })
            mismatch = (difference(coordinates(left), coordinates(right), f"duels.{key}.site")
                        or difference(expected, actual, f"duels.{key}"))
            if mismatch:
                gap("duel_difference", mismatch, row=left, index=index)
                continue
            if ("nominalHoldMs" in godot_timing and "nominalHoldMs" in chrome_timing
                    and godot_timing["nominalHoldMs"] != chrome_timing["nominalHoldMs"]):
                gap("duel_difference", (f"duels.{key}.nominalHoldMs", godot_timing["nominalHoldMs"],
                    chrome_timing["nominalHoldMs"]), row=left, index=index)
                continue
            result[key] += 1

    if battle is not None and result["firstMismatch"] is None:
        expected = [
            {**dict(zip(LOCATION, coordinates(page), strict=True)), "speaker": page["speaker"],
             "text": "\n".join(page["lines"]), "kind": "dialogue", "acknowledged": True}
            for page in web["pages"]
        ]
        mismatch = difference(expected, [row for _, row in waits], "chrome.duelWaits")
        if mismatch:
            return gap("duel_wait_difference", mismatch)
        result["chromeWaitIndices"] = [index for index, _ in waits]
    return result
