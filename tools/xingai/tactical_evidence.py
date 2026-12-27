"""Compare ordered tactical snapshots from Godot and Chrome."""

from collections import Counter
from itertools import zip_longest

from .compare import differences
from .opening_evidence import location
from .report import require
from .sampling import STRIDES

FIELDS = {"deployment", "phase-start", "phase-ready", "phase-end", "player-end",
          "player-input", "battle-loop-exit"}
EVENTS = FIELDS | {"script-checkpoint", "player-ready", "player-movement", "player-wait",
                   "ai-start", "ai-end", "walk", "attack", "cast", "effect", "remove-unit"}
UNIT_FIELDS = ("slot", "person", "kind", "ai", "state", "x", "y", "hp", "mp", "sp",
               "flags", "status", "buffs", "class", "level", "facing", "maxHp", "maxMp",
               "target", "order")
MEMORY_FIELDS = {"gold", "party", "weather", "turnLimit", "lastAction",
                 "playerPhaseActive", "eventSide", "aiPass"}
PROMPT_FIELDS = {"player-input": ("selectable",),
                 "player-movement": ("from", "reachedCells", "legalDestinations")}
PRESENTATION_FIELDS = {"player-input": ("camera", "objectives", "menuInput")}
PLANNING_FIELD = "automationDestinations"


def normalize(rows, dimensions, site, *, godot):
    """Expand the unit, field and memory deltas used by the headless comparator."""
    width, height = (dimensions[field] for field in ("width", "height"))
    require(all(type(value) is int and value > 0 for value in (width, height)),
            "Invalid tactical grid dimensions")
    units, grid, memory = {}, {}, {}
    deployed = False
    for row in rows:
        kind = row["kind"]
        data = dict(row["data"])
        changes = data.pop("units", None)
        if godot:
            require(data.pop("battleDraws") == data["rngDraws"], "Godot tactical RNG count differs")
        deployed |= kind == "deployment"
        early_removal = not deployed and kind == "remove-unit"
        if changes is not None:
            for change in changes:
                slot = change[0]
                if len(change) == 1:
                    require(slot in units, f"{kind}: unknown tactical unit removed")
                    del units[slot]
                else:
                    require(len(change) == len(UNIT_FIELDS), f"{kind}: invalid tactical unit row")
                    units[slot] = dict(zip(UNIT_FIELDS, change, strict=True))
        else:
            require(early_removal, f"{kind}: missing tactical unit delta")
        if early_removal:
            data = {field: data[field] for field in ("map", "round", "phase", "slot")}
        else:
            data["units"] = {str(slot): value for slot, value in units.items()}
        if kind in FIELDS:
            for change in data.pop("grid"):
                index, _, _ = change
                require(type(index) is int and 0 <= index < width * height, f"{kind}: invalid tactical grid cell")
                grid[index] = change
            memory.update(data["memory"])
            require(len(grid) == width * height and memory.keys() == MEMORY_FIELDS,
                    f"{kind}: incomplete tactical field state")
            data.update(dimensions=dimensions, grid=[grid[i] for i in range(width * height)],
                        memory=dict(memory))
        yield {"kind": kind, "site": site(row), "data": data}


def finding(left, right, index, mismatch, reason="battle_state_difference"):
    row = left or right
    first = differences.report(
        reason, mismatch,
        event=dict(zip(("scenario", "scene", "section", "instruction"), row["site"], strict=True)),
        index=index,
    )
    return {**first, "kind": row["kind"], "round": row["data"]["round"], "phase": row["data"]["phase"],
            "chromeSite": list(right["site"]) if right else None}


def kind_difference(left, right):
    return differences.difference(
        left["kind"] if left else differences.MISSING,
        right["kind"] if right else differences.MISSING, "kind",
    )


def prompt_values(rows, kind, field):
    """Identify repeated measurements by round, phase and prompt number within that phase."""
    occurrences = Counter()
    values = {}
    for index, row in enumerate(rows):
        if row["kind"] == kind:
            data = row["data"]
            phase = (data["round"], data["phase"])
            occurrences[phase] += 1
            values[(*phase, occurrences[phase])] = (index, row, data.get(field, differences.MISSING))
    return values


def first_turn_receipt(rows, receipt):
    """Bind the replay's first-turn HUD observations to its complete tactical snapshot."""
    first = next((row for row in rows if row["kind"] == "player-input"), None)
    if first is None or receipt is None:
        return None, None
    data = first["data"]
    anchor = {key: data[key] for key in ("map", "round", "phase", "result", "vmScene", "rngState",
                                        "rngDraws", "grid", "memory")}
    anchor["units"] = [[unit[key] for key in UNIT_FIELDS]
                       for unit in sorted(data["units"].values(), key=lambda unit: unit["slot"])]
    mismatch = next((delta for key, value in anchor.items()
                     if (delta := differences.difference(value, receipt.get(key, differences.MISSING), key))), None)
    if mismatch:
        return None, finding(None, first, rows.index(first), mismatch, "first_player_turn_receipt_difference")
    return first, None


def prompt_audit(reference, chrome, fields, *, receipt_fields=(), system_menu=None):
    audit = {}
    for kind, names in fields.items():
        for name in names:
            left = prompt_values(reference, kind, name)
            right = prompt_values(chrome, kind, name)
            source = "firstPlayerTurn" if name in receipt_fields else None
            if (name == "menuInput" and system_menu is not None and right
                    and next(iter(right.values()))[2] is differences.MISSING):
                source = "systemMenu"
            counts = Counter()
            first_gap = None
            for key in sorted(left.keys() | right.keys()):
                li, native, expected = left.get(key, (None, None, differences.MISSING))
                ri, web, actual = right.get(key, (None, None, differences.MISSING))
                counts["nativeMeasured"] += expected is not differences.MISSING
                counts["chromeMeasured"] += actual is not differences.MISSING
                if (name == "menuInput" and source == "systemMenu" and key == next(iter(right))
                        and expected is not differences.MISSING):
                    # Record the native gesture and validate the functional Chrome control.
                    controls = system_menu.get("commands")
                    if isinstance(controls, list):
                        counts["chromeMeasured"] += 1
                        counts["paired"] += 1
                        if "end-phase" not in controls:
                            counts["differences"] += 1
                            if first_gap is None:
                                first_gap = finding(native, web, li, (name, "end-phase", controls),
                                                    "menu_control_difference")
                        continue
                if expected is differences.MISSING or actual is differences.MISSING:
                    counts["missing"] += 1
                    mismatch = (name, expected, actual)
                    reason = "missing_prompt_measurement"
                else:
                    counts["paired"] += 1
                    mismatch = differences.difference(expected, actual, name)
                    counts["differences"] += mismatch is not None
                    reason = "prompt_measurement_difference"
                if mismatch and first_gap is None:
                    first_gap = finding(native, web, li if li is not None else ri, mismatch, reason)
            if left or right:
                audit[name] = {key: counts[key] for key in ("nativeMeasured", "chromeMeasured", "paired",
                                                            "missing", "differences")}
                audit[name]["firstGap"] = first_gap
                if source:
                    audit[name]["firstChromeSource"] = source
                if source == "systemMenu":
                    audit[name]["chromeCommands"] = system_menu.get("commands")
                    gesture = left.get(next(iter(right)), (None, None, differences.MISSING))[2]
                    if gesture is not differences.MISSING:
                        audit[name]["nativeGesture"] = gesture
    return audit


def planning_audit(reference, chrome):
    """Preserve the native automation's candidate subset as observed evidence."""
    prompts = {"native": [], "chrome": []}
    for label, rows in (("native", reference), ("chrome", chrome)):
        for index, row in enumerate(rows):
            data = row["data"]
            if row["kind"] == "player-movement" and PLANNING_FIELD in data:
                legal = data["legalDestinations"]
                destinations = data[PLANNING_FIELD]
                prompts[label].append({"index": index, "site": list(row["site"]), "round": data["round"],
                                       "slot": data["slot"], "destinations": destinations,
                                       "excludedLegalDestinations": [cell for cell in legal if cell not in destinations],
                                       "illegalDestinations": [cell for cell in destinations if cell not in legal]})
    first_gap = next((row for row in prompts["native"] if row["illegalDestinations"]), None)
    if first_gap or prompts["chrome"]:
        prompts["firstGap"] = {"reason": "invalid_automation_destinations",
                               "observation": first_gap or prompts["chrome"][0]}
    else:
        prompts["firstGap"] = None
    return prompts


def sampled_inspections(events, browser):
    eligible = [index for index, row in enumerate(events) if row["kind"] == "player-input"]
    stride = STRIDES[browser["testMode"]]
    expected = eligible[::stride]
    require(browser.get("idleInspectionSampling") == {
        "eligible": len(eligible), "sampled": len(expected), "eligibleEvents": eligible,
    } and [item["event"] for item in browser.get("idleInspections", [])] == expected,
            "Missing or unexpected sampled idle inspection")
    return set(eligible) - set(expected)


def compare_tactical(reference, chrome, scenario, *, connected=False, first_player_turn=None, system_menu=None,
                     sampled_browser=None):
    formats = [row["data"] for row in reference if row["kind"] == "format"]
    require(len(formats) == 1 and formats[0]["version"] == 2
            and formats[0]["unitFields"] == list(UNIT_FIELDS)
            and formats[0]["gridFields"] == ["cellIndex", "terrain", "occupant"]
            and formats[0]["emptyOccupant"] == 255, "Invalid Godot tactical trace format")
    dimensions = [row["data"] for row in reference
                  if row["scenario"] == scenario and row["kind"] == "grid-format"]
    require(len(dimensions) == 1, "Missing Godot tactical grid format")
    expected = [row for row in reference if row["scenario"] == scenario and row["kind"] in EVENTS]
    actual = chrome["events"]
    require(chrome["version"] == 2 and actual and all(row["kind"] in EVENTS for row in actual),
            "Missing or unrecognized Chrome tactical trace")
    require(expected, "Missing Godot tactical trace")

    def chrome_site(row):
        site = row.get("site") or {}
        return (scenario, site.get("scene"), site.get("section"), site.get("pc"))

    reference_states = list(normalize(expected, dimensions[0], location, godot=True))
    chrome_states = list(normalize(actual, chrome["dimensions"], chrome_site, godot=False))
    result = {"reference": dict(Counter(row["kind"] for row in expected)),
              "chrome": dict(Counter(row["kind"] for row in actual))}
    if connected:
        first_turn, receipt_gap = first_turn_receipt(chrome_states, first_player_turn)
        receipt_fields = []
        if first_turn:
            for field in ("selectable", "camera", "objectives"):
                if field not in first_player_turn:
                    continue
                value = first_player_turn[field]
                if field not in first_turn["data"]:
                    first_turn["data"][field] = value
                    receipt_fields.append(field)
                elif receipt_gap is None:
                    mismatch = differences.difference(first_turn["data"][field], value, field)
                    if mismatch:
                        receipt_gap = finding(None, first_turn, chrome_states.index(first_turn), mismatch,
                                              "first_player_turn_receipt_difference")
        result["firstPlayerTurnReceiptGap"] = receipt_gap
        result["playerMeasurements"] = prompt_audit(reference_states, chrome_states, PROMPT_FIELDS,
                                                     receipt_fields=receipt_fields)
        omitted = set()
        if sampled_browser is not None:
            omitted = sampled_inspections(actual, sampled_browser)
            result["idleInspectionSampling"] = sampled_browser["idleInspectionSampling"]

        def measured(states):
            # Only the optional menu inspection is sampled. Compare every tactical state below.
            return [row for i, row in enumerate(states) if i not in omitted]

        result["presentation"] = prompt_audit(measured(reference_states), measured(chrome_states), PRESENTATION_FIELDS,
                                               receipt_fields=receipt_fields,
                                               system_menu=system_menu if first_turn else None)
        result["automationPlanning"] = planning_audit(reference_states, chrome_states)
        combat = ([row for row in states if row["kind"] != "player-input"]
                  for states in (reference_states, chrome_states))
        result["firstCombatOrderMismatch"] = next(
            (finding(left, right, index, mismatch, "combat_order_difference")
             for index, (left, right) in enumerate(zip_longest(*combat))
             if (mismatch := kind_difference(left, right))), None)
        for row in (*reference_states, *chrome_states):
            for field in PRESENTATION_FIELDS.get(row["kind"], ()):
                row["data"].pop(field, None)
            if row["kind"] == "player-movement":
                row["data"].pop(PLANNING_FIELD, None)

    first = None
    for index, (left, right) in enumerate(zip_longest(reference_states, chrome_states)):
        mismatch = kind_difference(left, right) or differences.difference(left["data"], right["data"])
        if mismatch:
            first = finding(left, right, index, mismatch)
            break
    return {**result, "firstMismatch": first}
