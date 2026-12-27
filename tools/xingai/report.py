"""Report versioned scenario evidence against an exported Xingai Web build."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re

from .build_identity import file_hash, identify_build, inputs
from .compare.differences import compare_traces, difference, report as mismatch_report
from .compare.traces import load_trace, read_json

ROOT = Path(__file__).resolve().parents[2]
INVENTORY = ROOT / ".xingai/inventory.json"
BUILD = ROOT / "build/xingai-web"
NAME = re.compile(r"[a-z][a-z0-9-]*")
OPENING_ROUTES = {
    "R_000": ("accept", "decline"), "R_001": ("accept", "decline"),
    "R_150": ("accept", "decline"), "R_107": ("accept",), "R_110": ("decline",),
}
FAULT = re.compile(
    r"unknown[ _-](?:handler|opcode|operation|extension)|missing[ _-]handler|"
    r"unhandled[ _-](?:opcode|operation|extension)|unsupported[ _-](?:opcode|operation|extension)|"
    r"unimplemented|forced[ _-]skip|flow-test|retry from autosave|"
    r"timeout|missing[ _-]resource|forced[ _-](?:victory|aftermath)", re.IGNORECASE,
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def named(value):
    return isinstance(value, str) and NAME.fullmatch(value)


def document(path):
    value = read_json(path)
    require(isinstance(value, dict), f"{path}: expected JSON object")
    return value


def open_batch(inventory, batch, scenario):
    rows = {row["id"]: row for row in inventory["scenarios"]}
    require(all(named(row.get("batch")) for row in rows.values()), "Invalid inventory batch assignment")
    if batch:
        selected = [row for row in rows.values() if row["batch"] == batch]
        require(selected, f"Unknown inventory batch {batch}")
    elif scenario:
        require(scenario in rows, f"Unknown inventory scenario {scenario}")
        selected = [rows[scenario]]
    else:
        selected = list(rows.values())
    return rows, sorted(selected, key=lambda row: row["index"])


def load_plan(path, rows):
    plan = {scenario: set(routes) for scenario, routes in OPENING_ROUTES.items()
            if scenario in rows and rows[scenario]["batch"] == "opening"}
    if path:
        for scenario, routes in document(path).items():
            require(scenario in rows, f"Unknown route-plan scenario {scenario}")
            require(isinstance(routes, list) and routes and all(named(route) for route in routes)
                    and len(set(routes)) == len(routes), f"{scenario}: expected unique required route names")
            plan.setdefault(scenario, set()).update(routes)
    return plan


def validate_exit(value, rows):
    require(isinstance(value, dict) and (
        (value.keys() == {"nextScenario"} and isinstance(value["nextScenario"], str)
         and value["nextScenario"] in rows)
        or (value.keys() == {"terminal"} and nonempty(value["terminal"]))
    ), "Exit must identify an inventory scenario or terminal state")


def validate_fixture(directory, scenario, rows):
    path = directory / "entry.json"
    fixture = document(path)
    predecessor = fixture.get("predecessor")
    state = fixture.get("initialState")
    require(isinstance(state, dict) and state, "Missing entry snapshot")
    require(isinstance(predecessor, dict) and nonempty(predecessor.get("capture")),
            "Missing predecessor capture")
    kind = predecessor.get("kind")
    if kind == "new_game":
        require(scenario == "R_000" and "scenario" not in predecessor and "sha256" not in predecessor,
                "New Game is only a predecessor for R_000")
    else:
        require(kind in ("scenario", "verified_save"), "Invalid predecessor kind")
        source = predecessor.get("scenario")
        require(isinstance(source, str) and source in rows, "Unknown predecessor scenario")
        path = directory / ("predecessor.json" if kind == "scenario" else "predecessor.save")
        require(path.stat().st_size > 0 and file_hash(path) == predecessor.get("sha256"),
                "Predecessor artifact is empty or has the wrong SHA-256")
        if kind == "scenario":
            outgoing = document(path)
            require(outgoing.get("scenario") == source and outgoing.get("destination") == scenario
                    and isinstance(outgoing.get("state"), dict) and outgoing["state"],
                    "Predecessor checkpoint must record its scenario, outgoing state and destination")
    return fixture


def validate_trace(trace, label, row, build, fixture, fixture_hash, rows):
    require(trace.get("inventoryDigest") == build["inventoryDigest"]
            and trace.get("sourceRevision") == build["sourceRevision"], f"{label}: stale trace source")
    if label == "replay":
        require(trace.get("buildId") == build["id"], "replay: stale or missing build identity")
    require(trace.get("entryFixtureSha256") == fixture_hash, f"{label}: missing or mismatched entry fixture SHA-256")
    require(difference(fixture["initialState"], trace.get("initialState")) is None,
            f"{label}: initial state does not match the entry fixture")
    tape = trace.get("inputs")
    require(isinstance(tape, list) and all(isinstance(item, dict) and item.get("ordinal") == index
            and type(item["ordinal"]) is int and nonempty(item.get("action")) for index, item in enumerate(tape)),
            f"{label}: missing or invalid ordered input tape")
    rng = trace.get("randomSource")
    require(isinstance(rng, dict) and nonempty(rng.get("algorithm")) and "initialState" in rng
            and rng["initialState"] is not None, f"{label}: missing random source and initial state")
    diagnostics = trace.get("runtimeFaults")
    require(isinstance(diagnostics, list), f"{label}: missing runtimeFaults declaration")
    require(not diagnostics, f"{label}: runtime fault: {diagnostics[0]}" if diagnostics else "")
    require(isinstance(trace.get("options"), dict) and isinstance(trace.get("forcedSkips"), list),
            f"{label}: missing run options or forced skip declaration")
    events = trace["checkpoints"]
    first, last = events[0], events[-1]
    scenario = row["id"]
    require(first["kind"] == "scenario" and first["scenario"] == scenario
            and type(first["data"].get("index")) is int and first["data"]["index"] == row["index"],
            f"{label}: missing scenario entry checkpoint for {scenario}")
    require(last["kind"] == "exit" and last["scenario"] == scenario, f"{label}: missing scenario exit checkpoint")
    validate_exit(last["data"], rows)
    required = {"section", "state", "visible"}
    seen = set()
    random_count = 0
    for index, event in enumerate(events):
        kind, data = event["kind"], event["data"]
        require(event["scenario"] == scenario, f"{label}: checkpoint {index} belongs to another scenario")
        require(kind != "scenario" or index == 0, f"{label}: repeated scenario entry at checkpoint {index}")
        require(kind != "exit" or index == len(events) - 1, f"{label}: early exit at checkpoint {index}")
        require(not FAULT.search(kind), f"{label}: checkpoint {index} reports {kind}")
        if kind in ("log", "diagnostic", "error", "instruction"):
            message = data.get("operation" if kind == "instruction" else "message")
            require(kind != "error" and (not isinstance(message, str) or not FAULT.search(message)),
                    f"{label}: checkpoint {index} reports {message}")
        if kind in required:
            require(data, f"{label}: empty {kind} checkpoint {index}")
            seen.add(kind)
        if kind == "section":
            require(event["scene"] is not None and event["section"] is not None,
                    f"{label}: section checkpoint {index} has no location")
        if kind == "state":
            require(nonempty(data.get("checkpoint")) and isinstance(data.get("state"), dict) and data["state"],
                    f"{label}: state checkpoint {index} has no observed state")
        if kind == "visible":
            viewport = data.get("viewport")
            require(nonempty(data.get("check")) and isinstance(data.get("observed"), dict) and data["observed"]
                    and isinstance(viewport, list) and len(viewport) == 2
                    and all(type(value) is int and value > 0 for value in viewport),
                    f"{label}: visible checkpoint {index} needs a check, viewport and observations")
        if kind == "random":
            require(type(data.get("ordinal")) is int and data["ordinal"] == random_count and "value" in data,
                    f"{label}: random checkpoint {index} needs an ordered draw")
            random_count += 1
    require(required <= seen, f"{label}: missing checkpoint kinds {', '.join(sorted(required - seen))}")
    require(type(trace.get("randomDrawCount")) is int and trace["randomDrawCount"] == random_count,
            f"{label}: missing ordered random checkpoints")
    return last["data"]


def compare_route(directory, route, row, build, rows, *, mode="full"):
    name = route["name"]
    result = {"route": name, "status": "blocked", "evidence": str(directory)}
    try:
        if route.get("testMode", "full") != "full":
            result["testMode"] = route["testMode"]
            require(mode == route["testMode"], "Sampled evidence needs a full replay")
        require(nonempty(route.get("reproduction")), "Route needs a reproduction command or input instructions")
        result["reproduction"] = route["reproduction"]
        if "observationsSha256" in route:
            observations = directory / "observations.json"
            require(file_hash(observations) == route["observationsSha256"], "Changed route observations")
            result["observations"] = str(observations)
        if route.get("status") == "blocked":
            mismatch = route.get("firstMismatch")
            require(isinstance(mismatch, dict) and nonempty(mismatch.get("reason")),
                    "Blocked route needs a first mismatch")
            return {**result, "firstMismatch": mismatch,
                    **({"uncoveredBranches": route["uncoveredBranches"]} if "uncoveredBranches" in route else {})}
        require(route.get("status") == "complete", "Expected complete or blocked route status")
        coverage = route.get("uncoveredBranches")
        require(isinstance(coverage, list) and all(nonempty(item) for item in coverage),
                "Missing uncovered branches list")
        fixture = validate_fixture(directory, row["id"], rows)
        fixture_hash = file_hash(directory / "entry.json")
        result["predecessor"] = fixture["predecessor"]
        result["entryFixture"] = str(directory / "entry.json")
        result["uncoveredBranches"] = coverage
        traces = {}
        for label in ("reference", "replay"):
            path = directory / f"{label}.json"
            trace = load_trace(path)
            require(trace["route"] == name, f"{label}: trace route does not match {name}")
            exit_state = validate_trace(trace, label, row, build, fixture, fixture_hash, rows)
            traces[label] = trace
            result[label] = {"trace": str(path), "exit": exit_state,
                             "checkpoints": len(trace["checkpoints"]), "inputs": len(trace["inputs"]),
                             "randomDraws": trace["randomDrawCount"], "randomSource": trace["randomSource"]}
        expected, actual = traces["reference"], traces["replay"]
        first = compare_traces(expected, actual, inventory_digest=build["inventoryDigest"],
                               source_revision=build["sourceRevision"], require_fixture=True)
        random_difference = difference(expected["randomSource"], actual["randomSource"], "randomSource")
        if random_difference and (not first or first["reason"] in (
                "different_checkpoint", "missing_checkpoint", "extra_checkpoint")):
            first = mismatch_report("different_fixture", random_difference)
        if first:
            result["firstMismatch"] = first
            result["status"] = "blocked" if first["reason"] in ("stale_trace", "forced_skip", "missing_fixture") else "different"
        else:
            result["status"] = "matched"
    except (OSError, ValueError) as error:
        result["firstMismatch"] = {"reason": "invalid_evidence", "detail": str(error)}
    return result


def scenario_report(directory, row, expected_routes, inventory, build, rows):
    scenario = row["id"]
    key = row["key"]
    digest = inventory["files"][key]["sha256"]
    record_path = directory / "record.json"
    result = {"id": scenario, "kind": row["kind"], "batch": row["batch"], "key": key,
              "sha256": digest, "inventoryDigest": inventory["digest"], "evidence": str(record_path),
              "status": "blocked", "routes": []}
    try:
        record = document(record_path)
        require(type(record.get("version")) is int and record["version"] == 1, "Expected evidence version 1")
        for field, value in {"id": scenario, "key": key, "sha256": digest, "buildId": build["id"],
                             "inventoryDigest": inventory["digest"]}.items():
            require(record.get(field) == value, f"Stale or invalid evidence {field}")
        routes = record.get("routes")
        require(isinstance(routes, list) and routes, "Missing route records")
        names = set()
        for route in routes:
            require(isinstance(route, dict) and named(route.get("name")), "Invalid route name")
            name = route["name"]
            require(name not in names, f"Duplicate route {name} for {scenario}")
            names.add(name)
        findings = [compare_route(directory / route["name"], route, row, build, rows) for route in routes]
        findings.extend({"route": name, "status": "blocked", "firstMismatch": {"reason": "missing_route"}}
                        for name in sorted(expected_routes - names))
        result["routes"] = findings
        first = next((finding["firstMismatch"] for finding in findings if finding["status"] != "matched"), None)
        if first is None:
            result["status"] = "matched"
        else:
            result["firstMismatch"] = first
            result["status"] = "blocked" if any(finding["status"] == "blocked" for finding in findings) else "different"
    except FileNotFoundError:
        result["firstMismatch"] = {"reason": "missing_record", "requiredRoutes": sorted(expected_routes)}
    except (OSError, ValueError) as error:
        result["firstMismatch"] = {"reason": "invalid_evidence", "detail": str(error)}
    return result


def status_counts(outcomes):
    counts = Counter(outcome["status"] for outcome in outcomes)
    return {"total": len(outcomes), **{status: counts[status] for status in ("matched", "blocked", "different")}}


def compare_batch(inventory_path, build_path, evidence_path=None, batch=None, scenario=None, plan_path=None,
                  identify=False):
    inventory = inputs.read_inventory(inventory_path)
    rows, selected = open_batch(inventory, batch, scenario)
    build = identify_build(build_path, inventory, selected)
    if identify:
        return {"status": "identified", "build": build}, 0
    evidence = evidence_path if evidence_path else ROOT / ".xingai/evidence" / build["id"]
    plan = load_plan(plan_path, rows)
    invalid = []
    batches = {row["batch"] for row in selected}
    claimed = set()
    if evidence.exists():
        candidate_batches = (evidence / name for name in sorted(batches)) if batch or scenario else sorted(evidence.iterdir())
        for parent in candidate_batches:
            if not parent.exists():
                continue
            if not parent.is_dir() or parent.name not in batches:
                invalid.append({"path": str(parent), "reason": "unknown_batch"})
                continue
            for item in sorted(parent.iterdir()):
                row = rows.get(item.name)
                if not item.is_dir() or not row or row["batch"] != parent.name:
                    invalid.append({"path": str(item), "reason": "unexpected_scenario_path"})
                    continue
                try:
                    path = item / "record.json"
                    if path.exists():
                        record_id = document(path).get("id")
                        if isinstance(record_id, str) and record_id in claimed:
                            invalid.append({"path": str(path), "reason": "duplicate_scenario_id", "id": record_id})
                        if isinstance(record_id, str):
                            claimed.add(record_id)
                        if record_id != item.name:
                            invalid.append({"path": str(path), "reason": "misplaced_scenario_id"})
                except (OSError, ValueError) as error:
                    invalid.append({"path": str(path), "reason": "invalid_record", "detail": str(error)})
    outcomes = [scenario_report(evidence / row["batch"] / row["id"], row, plan.get(row["id"], set()),
                                inventory, build, rows) for row in selected]
    by_kind = {}
    by_route = {}
    for outcome in outcomes:
        by_kind.setdefault(outcome["kind"], []).append(outcome)
        for route in outcome["routes"]:
            by_route.setdefault(route["route"], []).append(route)
    counts = status_counts(outcomes)
    matched = not invalid and counts["matched"] == len(selected)
    summary = {"status": "matched" if matched else "open", "build": build, "batch": batch, "scenario": scenario,
               "evidence": str(evidence), "counts": counts,
               "byKind": {kind: status_counts(group) for kind, group in sorted(by_kind.items())},
               "byRoute": {route: status_counts(group) for route, group in sorted(by_route.items())},
               "invalidEvidence": invalid, "scenarios": outcomes}
    return summary, int(not matched)


def add_arguments(parser):
    parser.add_argument("--build", type=Path, default=BUILD, help="Exported Creator Web directory")
    parser.add_argument("--evidence", type=Path, help="Override the build-specific evidence directory")
    parser.add_argument("--route-plan", type=Path, help="JSON mapping scenario IDs to additional required routes")


def emit_report(args, *, identify=False):
    try:
        result, code = compare_batch(args.inventory, args.build, args.evidence, args.batch,
                                     args.scenario, args.route_plan, identify)
    except (OSError, ValueError) as error:
        result, code = {"status": "invalid_input", "error": str(error)}, 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, default=INVENTORY)
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--batch", help="Select one inventory batch")
    scope.add_argument("--scenario", help="Select one inventory scenario")
    scope.add_argument("--identify-build", action="store_true", help="Print the build identity before capturing evidence")
    add_arguments(parser)
    args = parser.parse_args()
    return emit_report(args, identify=args.identify_build)


if __name__ == "__main__":
    raise SystemExit(main())
