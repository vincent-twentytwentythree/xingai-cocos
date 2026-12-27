"""Read versioned checkpoints and normalize the reference's original text events."""

import json
import re


SCENARIO = r"[RS]_\d{3}"
LOCATION_FIELDS = ("scenario", "scene", "section", "instruction")
SCENARIO_LOG = re.compile(rf"== scenario (\d+): ({SCENARIO})")
SECTION_LOG = re.compile(rf"\[sec ({SCENARIO}) (\d+)\.(\d+)\] ?(.*)")
INSTRUCTION_LOG = re.compile(rf"\[({SCENARIO}) (\d+)\.(\d+) #(\d+) d(\d+)\] (\w+) (.*)")
CHOICE_LOG = re.compile(r"\[menu\] (.*)")
TEXT_LOG = re.compile(r"\[([^\]]+)\] (.*)")
ROUND_LOG = re.compile(
    r"round (\d+) \(turn (\d+)/(\d+)\) t=\d+ ms: player side (\d+), enemy side (\d+), third (\d+)"
)
SKIP_LOG = re.compile(r"== (?:flow-test: (?:skipping|turn cap).*|retry from autosave.*)")


def reject_constant(value):
    raise ValueError(f"Non-JSON numeric value {value}")


def unique_fields(fields):
    result = {}
    for key, value in fields:
        if key in result:
            raise ValueError(f"Duplicate JSON field {key!r}")
        result[key] = value
    return result


DECODER = json.JSONDecoder(parse_constant=reject_constant, object_pairs_hook=unique_fields)


def checkpoint(kind, location, **data):
    return {"kind": kind, **dict(zip(LOCATION_FIELDS, location)), "data": data}


def check_checkpoint(event, number):
    fields = {"kind", "data", *LOCATION_FIELDS}
    if not isinstance(event, dict) or event.keys() != fields:
        raise ValueError(f"Checkpoint {number} must have kind, location and data")
    if not isinstance(event["kind"], str) or not event["kind"] or not isinstance(event["data"], dict):
        raise ValueError(f"Checkpoint {number} has an invalid kind or data object")
    scenario = event["scenario"]
    if scenario is not None and (not isinstance(scenario, str) or not re.fullmatch(SCENARIO, scenario)):
        raise ValueError(f"Checkpoint {number} has invalid scenario {scenario!r}")
    for field in LOCATION_FIELDS[1:]:
        value = event[field]
        if value is not None and (type(value) is not int or value < 0):
            raise ValueError(f"Checkpoint {number} has invalid {field} {value!r}")


def normalize_godot(lines, *, path_roots=()):
    """Translate in log order. Remove elapsed time and known diagnostic path prefixes."""
    events = []
    location = (None, None, None, None)
    for number, raw in enumerate(lines, 1):
        if not isinstance(raw, str):
            raise ValueError(f"Godot log line {number} must be a string")
        line = raw.rstrip("\r\n").lstrip()
        if not line or line.startswith("Godot Engine v"):
            continue
        if line.startswith("@@XINGAI "):
            event = DECODER.decode(line.removeprefix("@@XINGAI "))
            check_checkpoint(event, number)
        elif match := SCENARIO_LOG.fullmatch(line):
            location = (match[2], None, None, None)
            event = checkpoint("scenario", location, index=int(match[1]))
        elif match := SECTION_LOG.fullmatch(line):
            location = (match[1], int(match[2]), int(match[3]), None)
            title = match[4].strip()
            phase = re.search(r"(?:^| )turn (\d+) phase (\d+)$", title) if match[1].startswith("S_") else None
            event = checkpoint("section", location, title=title[:phase.start()] if phase else title)
            if phase:
                event["data"].update(turn=int(phase[1]), phase=int(phase[2]))
        elif match := INSTRUCTION_LOG.fullmatch(line):
            location = (match[1], int(match[2]), int(match[3]), int(match[4]))
            # Godot prints instruction argument arrays with C-style apostrophe
            # escapes. Preserve paired backslashes and strict checkpoint JSON.
            arguments = re.sub(r"\\\\|\\'", lambda m: "'" if m[0] == "\\'" else m[0], match[7])
            args = DECODER.decode(arguments)
            if not isinstance(args, list):
                raise ValueError(f"Instruction at Godot log line {number} has non-array arguments")
            event = checkpoint("instruction", location, operation=match[6], depth=int(match[5]))
            if match[6] == "set_flag" and len(args) == 2:
                event["data"].update(flag=args[0], flagValue=args[1])
            else:
                event["data"]["arguments"] = args
        elif match := CHOICE_LOG.fullmatch(line):
            items, end = DECODER.raw_decode(match[1])
            tail = match[1][end:]
            if not isinstance(items, list) or not tail.startswith(" -> "):
                raise ValueError(f"Invalid choice at Godot log line {number}")
            event = checkpoint("choice", location, items=items, selection=tail.removeprefix(" -> "))
        elif match := ROUND_LOG.fullmatch(line):
            round_no, turn, limit, player, enemy, third = map(int, match.groups())
            event = checkpoint("battle_round", location, round=round_no, turn=turn, limit=limit,
                               player=player, enemy=enemy, third=third)
        elif SKIP_LOG.fullmatch(line):
            event = checkpoint("forced_skip", location, reason=line)
        elif match := TEXT_LOG.fullmatch(line):
            event = checkpoint("text", location, speaker=match[1], text=match[2])
        else:
            for root in path_roots:
                if root:
                    line = line.replace(str(root).rstrip("/") + "/", "<local>/")
            event = checkpoint("log", location, message=line)
        events.append(event)
    return events


def read_json(path):
    return DECODER.decode(path.read_text(encoding="utf-8").lstrip())


def load_trace(path, *, legacy_capture=None, route=None):
    """Read the envelope or a legacy JSON array with its optional capture metadata."""
    document = read_json(path)
    if isinstance(document, list):
        if not route:
            raise ValueError(f"Select --route for legacy trace {path}")
        capture = read_json(legacy_capture) if legacy_capture else {}
        if not isinstance(capture, dict):
            raise ValueError(f"Invalid legacy capture metadata at {legacy_capture}")
        document = {
            "version": 1,
            "sourceRevision": capture.get("revision"),
            "inventoryDigest": capture.get("inventoryDigest"),
            "route": route,
            "initialState": None,
            "inputs": None,
            "options": capture.get("options", {}),
            "forcedSkips": capture.get("forcedSkips", []),
            "checkpoints": normalize_godot(document),
        }
    if not isinstance(document, dict) or type(document.get("version")) is not int or document["version"] != 1:
        raise ValueError(f"{path}: expected trace format version 1")
    if not isinstance(document.get("route"), str) or not document["route"]:
        raise ValueError(f"{path}: expected a route name")
    for field, pattern in {"sourceRevision": r"[0-9a-f]{40}(?:[0-9a-f]{24})?",
                           "inventoryDigest": r"[0-9a-f]{64}"}.items():
        value = document.get(field)
        if value is not None and (not isinstance(value, str) or not re.fullmatch(pattern, value)):
            raise ValueError(f"{path}: invalid {field}")
    for field, expected_type in {"initialState": dict, "inputs": list, "options": dict}.items():
        if document.get(field) is not None and not isinstance(document[field], expected_type):
            raise ValueError(f"{path}: invalid {field}")
    skips = document.get("forcedSkips", [])
    if not isinstance(skips, list) or any(not isinstance(item, str) or not item for item in skips):
        raise ValueError(f"{path}: expected a list of forced skip reasons")
    if not isinstance(document.get("checkpoints"), list) or not document["checkpoints"]:
        raise ValueError(f"{path}: expected nonempty checkpoints")
    for number, event in enumerate(document["checkpoints"]):
        check_checkpoint(event, number)
    return document
