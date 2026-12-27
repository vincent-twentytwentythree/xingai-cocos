"""Generate the 249-file test list from published evidence and named replay runs."""

import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path

from .connected_evidence import source
from .report import ROOT, document, file_hash, require
from .sampling import STRIDES

LIST = ROOT / "docs/SCENARIO_TESTS.json"


def relative(path):
    return Path(path).resolve().relative_to(ROOT).as_posix()


@lru_cache(maxsize=128)
def capture_details(path):
    replay = document(path)
    mode = replay.get("testMode", "full")
    require(mode in STRIDES, "Unknown recording mode")
    data = {"recording": relative(path), "sha256": file_hash(path), "build": replay["build"]["id"], "mode": mode}
    if "completedCommands" in replay:
        data.update(commands=replay["completedCommands"], messageHoldMs=replay.get("messageHoldMs"),
                    idleChecks=len(replay.get("idleInspections", [])))
        if "nativePanHolds" in replay:
            data["preservedPanHolds"] = sum(ms > (replay.get("messageHoldMs") or 0)
                                            for ms in replay["nativePanHolds"])
        if "webPanHolds" in replay:
            data["extraWebPanHolds"] = len(replay["webPanHolds"])
        if "idleInspectionSampling" in replay:
            data["eligibleIdleChecks"] = replay["idleInspectionSampling"]["eligible"]
    elif "verification" in replay:
        data["verification"] = replay["verification"]
    return data


def attempt(receipt, report, build=None):
    mode = report.get("testMode", "full")
    require(mode in STRIDES, "Unknown report mode")
    result = {"route": report["route"], "status": report["status"], "evidence": relative(receipt)}
    if report.get("observations"):
        obs = document(Path(report["observations"]))
        if "chromeReplay" in obs:
            capture = capture_details(source(obs, "chromeReplay"))
            require(capture["mode"] in ("full", mode), "Wrong replay mode")
            require(not build or capture["build"] == build, "Stale published replay")
            result.update(capture)
    result.update(mode=mode, build=result.get("build", build))
    require(result["build"], "Missing test build")
    if report.get("firstMismatch"):
        result["reason"] = report["firstMismatch"].get("reason", "difference")
    return result


def add_run(rows, folder):
    # Only ingest strict receipts. A plan, a native win or an incomplete browser
    # capture does not establish a comparison.
    receipts = [*folder.glob("group-*/*/[RS]_???-*.json"),
                *folder.glob("chapter-*/*-strict*.stdout.log"),
                *folder.glob("*-verified.json"), *folder.glob("*-strict.json")]
    registered = set()
    for path in sorted(receipts):
        if not path.stat().st_size:
            continue
        report = document(path)
        if not isinstance(report, dict) or not report.get("observations"):
            continue
        scenario = Path(report["evidence"]).parent.name
        require(scenario in rows, f"Unknown scenario in {path}")
        item = attempt(path, report)
        rows[scenario]["tests"].append(item)
        registered.add(item.get("recording"))
    # A real browser divergence can stop the runner before the pairer starts.
    # Keep that recording available for retry, without claiming a passed test.
    candidates = [*folder.glob("group-*/battle-*/chrome/replay.json"),
                  *folder.glob("chapter-*/battle-chrome/replay.json"), folder / "battle/replay.json"]
    for path in candidates:
        if not path.is_file() or relative(path) in registered:
            continue
        replay = document(path)
        failure = replay.get("firstDifference") or replay.get("failure") or replay.get("errors")
        if not failure and not (replay.get("diagnosticStop")
                                or (replay.get("outcome") or {}).get("result") == 3):
            continue
        tape = document(source(replay["sources"], "reference"))
        scenario = tape["entry"]["file"]
        result = {**capture_details(path), "evidence": relative(path),
                  "route": folder.name, "status": "blocked", "reason": failure}
        stop = tape.get("stop", {}).get("reason")
        if stop in ("game-over", "player-idle"):
            result["diagnostic"] = True
            if not failure:
                require(result["commands"] == len(tape["commands"]), "Diagnostic command count changed")
                if stop == "game-over":
                    require(tape["result"] == replay["terminal"] and replay["outcome"]["result"] == 3,
                            "Diagnostic defeat changed")
                    result["status"] = "defeat replay"
                else:
                    require(replay["diagnosticStop"]["round"] == tape["stop"]["round"],
                            "Diagnostic stopping round changed")
                    result["status"] = "partial replay"
        rows[scenario]["tests"].append(result)
    def stopped_battle(directory, scenario, mode, route):
        trace = directory / "battle-godot" / "trace-1.jsonl"
        if not trace.is_file() or (directory / "battle-godot" / "capture.json").exists():
            return
        with trace.open() as stream:
            events = (json.loads(line) for line in stream if line.endswith("\n"))
            counts = Counter(event["kind"] for event in events if event.get("scenario") == scenario)
        if counts["input"]:
            rows[scenario]["tests"].append({
                "mode": mode, "evidence": relative(trace), "build": None, "route": route,
                "status": "battle incomplete", "nativeInputs": counts["input"],
                "nativeCommands": counts["player-command"],
            })

    attempt_path = folder / "native-attempt.json"
    if attempt_path.is_file():
        native = document(attempt_path)
        require(native["testMode"] in STRIDES, "Unknown native attempt mode")
        stopped_battle(folder, native["scenario"], native["testMode"], folder.name)
    summary_path = folder / "summary.json"
    if summary_path.is_file():
        summary = document(summary_path)
        for number, chapter in enumerate(summary.get("chapters", []), 1):
            plans = chapter.get("pilotAttempts", [])
            gap = summary.get("firstGap") or {}
            if number == len(summary["chapters"]) and gap.get("phase") == "battle-reference":
                stopped_battle(folder / f"chapter-{number:02d}", chapter["battle"]["file"],
                               summary.get("testMode", "full"), f"{folder.name}-{number}")
            if number == len(summary["chapters"]) and gap.get("phase") == "story-reference":
                log = folder / f"chapter-{number:02d}" / "story-godot" / "run.log"
                if log.is_file():
                    inputs = Counter()
                    with log.open() as stream:
                        for line in stream:
                            if line.startswith("@@XINGAI ") and line.endswith("\n"):
                                event = json.loads(line[len("@@XINGAI "):])
                                if event.get("kind") == "input" and event.get("scenario") in rows:
                                    inputs[event["scenario"]] += 1
                    for scenario, count in inputs.items():
                        rows[scenario]["tests"].append({
                            "mode": summary.get("testMode", "full"), "evidence": relative(log),
                            "build": None, "route": f"{folder.name}-{number}", "status": "story incomplete",
                            "nativeInputs": count,
                        })
            defeated = bool(plans) and all(plan["result"] == 3 for plan in plans)
            if (number == len(summary["chapters"]) and "battle" in chapter
                    and str(gap.get("phase", "")).startswith("pilot") and not defeated):
                rows[chapter["battle"]["file"]]["tests"].append({
                    "mode": summary.get("testMode", "full"), "evidence": relative(summary_path),
                    "build": None, "route": f"{folder.name}-{number}", "status": "pilot incomplete",
                    "reason": gap.get("detail", "").replace(str(ROOT) + "/", ""),
                })
                continue
            if not defeated:
                continue
            # A defeated proposal is not a paired battle. Keep its work item
            # visible without putting the losing controls in the retry queue.
            scenario = chapter["battle"]["file"]
            rows[scenario]["tests"].append({
                "mode": summary.get("testMode", "full"), "evidence": relative(summary_path),
                "build": None, "route": f"{folder.name}-{number}", "status": "pilot loss",
                "attempts": len(plans),
            })


def finalize(rows):
    plans = {}
    for row in rows.values():
        tests = row["tests"]
        matched = [t for t in tests if t["status"] == "matched"]
        best = next((mode for mode in STRIDES if any(t["mode"] == mode for t in matched)), None)
        row["coverage"] = best or ("blocked" if tests else "untested")
        if best == "full":
            continue
        selected = next((t for t in reversed(matched or tests)
                         if t.get("recording") and not t.get("diagnostic")), None)
        if selected:
            path = selected["recording"]
            plans.setdefault(path, {"recording": path, "sha256": selected["sha256"],
                                    "scenarios": []})["scenarios"].append(row["id"])
    return list(plans.values())


def sample_label(test):
    if "nativeInputs" in test:
        return f" · {test['nativeInputs']} native inputs"
    controls = f" · {test['commands']:,} commands" if "commands" in test else ""
    if "eligibleIdleChecks" in test:
        return controls + f" · {test['idleChecks']}/{test['eligibleIdleChecks']} idle checks"
    counts = test.get("verification", {})
    if "dialogueReadbacks" in counts and "dialogueClicks" in counts:
        return f" · {counts['dialogueReadbacks']}/{counts['dialogueClicks']} dialogue reads"
    return controls


def eighth_battles(rows):
    return {test["recording"]: test["commands"] for row in rows for test in row["tests"]
            if test["mode"] == "eighth" and test["status"] == "matched"
            and "commands" in test and test.get("recording")}


def render(register):
    rows = register["scenarios"]
    battles = eighth_battles(rows)
    totals = Counter(row["coverage"] for row in rows)
    passed = Counter(mode for row in rows for mode in STRIDES
                     if any(t["mode"] == mode and t["status"] == "matched" for t in row["tests"]))
    lines = ["# Scenario test list", "",
             f"Campaign baseline build `{register['publishedBuild'][:8]}` has {register['publishedMatched']} full passes. "
             "The table also includes separate test builds. A pass applies to the recorded path on the linked build.",
             "", "Strongest connected campaign check per scenario, counting each file once", "",
             " · ".join(f"{name.title()} {totals[name]}" for name in (*STRIDES, "blocked", "untested")), "",
             "See [Chrome opening passes and screenshots](SCENARIO_SMOKE.md) for the separate crash and blank-screen checks. "
             "Blocked and untested here refer only to connected play.", "",
             "Including repeat checks, " + ", ".join(f"{passed[m]} passed {m}" for m in STRIDES) + ".", "",
             f"The {len(battles)} passing one-eighth battle recordings verified {sum(battles.values()):,} commands. "
             "This total counts each recording once and excludes the [independent first-turn inputs](SCENARIO_MOVES.md).", "",
             "Each cell links to a result by build. Counts show battle commands, idle inspections per eligible prompt or "
             "dialogue readbacks per click for the linked recording. A story recording can span multiple files. "
             "Pilot losses are planning attempts without a paired battle. "
             "Defeat and partial replays record the inputs tried in both games. They remain blocked "
             "and are excluded from the full victory queue. "
             "The [machine-readable list](SCENARIO_TESTS.json) retains the routes, build IDs, measurements, "
             "and recordings for full replays. Untested means there is no paired result in this list.", "",
             "Full runs check all eligible prompts. Half, quarter and eighth runs inspect the first idle prompt and then "
             "every second, fourth or eighth prompt, respectively. They batch story dialogue readbacks in groups "
             "of two, four or eight and sample optional screenshots. Battle holds default to 600, 300, 150 or 75 ms. "
             "When the board is panning the normal 600 ms wait lets the camera settle before the next window. "
             "A replay can reuse an existing native tape with its recorded timing. All modes keep the gameplay "
             "commands, decisions, text, state, random draws, outcome and successor checks. "
             "A sampled result never grants a full pass.", "",
             "The [opening checks](SCENARIO_OPENINGS.md) and [play to the first turn or camp](SCENARIO_STARTS.md), along with [sampled tactical inputs](SCENARIO_MOVES.md), use a fresh development party for each file. "
             "They are excluded from all campaign counts and the replay queue.", "",
             "## Continue full verification", "",
             "Start the published game with `npm run play`. From a second terminal in the project root run", "",
             "```sh", "out=.xingai/evidence/full-$(date +%Y%m%d-%H%M%S)",
             "python3 -m tools.xingai.replay_regression --resume-list docs/SCENARIO_TESTS.json " +
             "--build build/xingai-web --url http://127.0.0.1:18765/ --output \"$out\" --evidence \"$out/full-evidence\" --jobs 3",
             "python3 -m tools.xingai.scenario_tests --add \"$out\"", "```", "",
             "Use the build and port containing the fixes being tested. The queue replays recorded routes "
             "that still need a full pass, including their required predecessors. Add `--scenario S_071` "
             "to limit the replay to one scenario’s group. Entries without a recording first need a playable route. "
             "Refresh the published count with `python3 -m tools.xingai.report > .xingai/evidence/published.json` "
             "and `python3 -m tools.xingai.scenario_tests --published .xingai/evidence/published.json`.", "",
             "| Scenario | " + " | ".join(mode.title() for mode in STRIDES) + " |",
             "| --- |" + " --- |" * len(STRIDES)]
    for row in rows:
        cells = []
        for mode in STRIDES:
            results = [t for t in row["tests"] if t["mode"] == mode]
            if not results:
                cells.append("—")
                continue
            links = {}
            for t in results:
                key = (t["build"], t["status"])
                label = f"{t['build'][:8]} " if t["build"] else ""
                links[key] = f"[{label}{t['status']}{sample_label(t)}](../{t['evidence']})"
            cells.append(" · ".join(links.values()))
        lines.append("| " + " | ".join([row["id"], *cells]) + " |")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--published", type=Path)
    parser.add_argument("--add", action="append", type=Path, default=[])
    args = parser.parse_args()
    previous = document(LIST) if LIST.exists() else {}
    published = args.published or ROOT / previous["publishedReport"]
    baseline = document(published)
    build = baseline["build"]["id"]
    rows = {}
    for original in baseline["scenarios"]:
        scenario = original["id"]
        tests = []
        for route in original.get("routes", []):
            if "evidence" not in route:
                continue
            item = attempt(Path(original["evidence"]), route, build)
            if original["status"] != "matched" and item["status"] == "matched":
                item["status"] = "incomplete"
            tests.append(item)
        rows[scenario] = {"id": scenario, "tests": tests}
    require(len(rows) == baseline["counts"]["total"] == 249, "Expected the full 249-scenario inventory")
    folders = sorted({*previous.get("runs", []), *(relative(p) for p in args.add)})
    for folder in folders:
        require((ROOT / folder).is_dir(), f"Missing replay directory {folder}")
        add_run(rows, ROOT / folder)
    register = {"version": 1, "publishedReport": relative(published), "publishedBuild": build,
                "publishedMatched": baseline["counts"]["matched"], "runs": folders,
                "samplingStride": STRIDES, "resumeFull": finalize(rows), "scenarios": list(rows.values())}
    markdown = render(register)
    LIST.write_text(json.dumps(register, indent=2, ensure_ascii=False) + "\n")
    LIST.with_suffix(".md").write_text(markdown)
    print(markdown.splitlines()[6], "Replay groups:", len(register["resumeFull"]))


if __name__ == "__main__":
    main()
