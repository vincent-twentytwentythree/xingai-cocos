"""Re-run connected Chrome routes against their native tapes on a new build."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import hashlib
import os
from pathlib import Path
import subprocess
from threading import Lock

from .connected_battle_evidence import pair_battle
from .connected_evidence import source
from .connected_story_evidence import pair_story
from .reference_player import write_json
from .report import INVENTORY, ROOT, compare_batch, document, file_hash, named, require
from .sampling import add_sampling, message_hold


@dataclass
class Replay:
    path: Path
    tape: Path
    entry: Path
    battle: bool
    routes: list = field(default_factory=list)
    children: list = field(default_factory=list)


def visit_index(segments, visits, scenario, *, terminal=False):
    # A route can revisit the same file. Match the measured adjacent segments.
    candidates = [len(segments) - 1] if terminal and segments else range(len(segments) - 1)
    matches = [i for i in candidates if segments[i]["file"] == scenario
               and segments[max(0, i-1):i+2] == visits]
    require(len(matches) == 1, f"Missing or ambiguous visit to {scenario}")
    return matches[0]


def connected_runs(report):
    runs, separate = {}, []
    for scenario in report["scenarios"]:
        for route in scenario.get("routes", []):
            if route["status"] != "matched":
                continue
            name = scenario["id"]
            if "observations" not in route:
                separate.append([name, route["route"]])
                continue
            obs = document(ROOT / route["observations"])
            require(named(route["route"]), "Invalid baseline route name")
            path = source(obs, "chromeReplay")
            capture = document(path)
            require(capture["build"] == report["build"], f"Wrong baseline build for {path}")
            battle = "chromePredecessor" in obs
            files = capture["sources"]
            if path not in runs:
                runs[path] = Replay(path, source(files, "reference" if battle else "tape"),
                                    source(files, "predecessor" if battle else "entry"), battle)
            run = runs[path]
            if battle:
                require(run.entry == source(obs, "chromePredecessor"), "Battle predecessor differs")
            visit = None if battle else visit_index(capture["segments"], obs["visits"], name,
                                                     terminal="terminal" in obs)
            # A fuller Godot capture can have the same controls as the tape
            # Chrome consumed. Preserve the exact baseline measurement per visit.
            reference = source(obs, "godotCapture").parent
            run.routes.append((name, visit, route, reference))
    for run in runs.values():
        if run.battle:
            require(run.entry in runs, f"Missing paired predecessor: {run.entry}")
            runs[run.entry].children.append(run)
    roots = [run for run in runs.values() if not run.battle]
    require(sum(len(sequence(root)) for root in roots) == len(runs), "Cyclic battle replay chain")
    return roots, separate


def recorded_runs(paths, build):
    """Reconstruct playable groups from recordings, including failed and sampled attempts."""
    runs = {}

    def load(path, parents=frozenset()):
        path = path.resolve(strict=True)
        require(path not in parents, "Cyclic battle replay chain")
        if path in runs:
            return runs[path]
        capture = document(path)
        require(capture["build"]["inventoryDigest"] == build["inventoryDigest"], "Source inventory changed")
        files = capture["sources"]
        battle = "predecessor" in files
        tape = source(files, "reference" if battle else "tape")
        run = Replay(path, tape, source(files, "predecessor" if battle else "entry"), battle)
        native = document(tape)
        if battle:
            parent = load(run.entry, parents | {path})
            parent.children.append(run)
            visits = [native["entry"]]
        else:
            visits = native["route"] if "terminal" in native else native["route"][:-1]
        key = hashlib.sha256(tape.read_bytes()).hexdigest()[:16]
        for index, visit in enumerate(visits):
            route = {"route": f"resume-{key}-{index}", "uncoveredBranches": [],
                     "reproduction": f"Replay the recorded route using --recording {path}"}
            run.routes.append((visit["file"], None if battle else index, route, tape.parent))
        runs[path] = run
        return run

    for path in paths:
        load(path)
    return [r for r in runs.values() if not r.battle]


def sequence(root):
    """Keep existing story and battle indices stable, then append direct successors."""
    visits = [root]
    for run in visits:
        visits.extend(run.children)
    return visits


def select_groups(roots, scenarios=None, numbers=None):
    groups = list(enumerate(roots))
    if scenarios:
        groups = [(i, r) for i, r in groups if any(s in scenarios for run in sequence(r)
                                                   for s, _, _, _ in run.routes)]
    if numbers:
        require(set(numbers) <= {i for i, _ in groups}, "Unknown regression group")
        groups = [(i, r) for i, r in groups if i in numbers]
    require(groups, "No connected routes selected")
    return groups


def resume_paths(register):
    paths = []
    for row in register["resumeFull"]:
        path = ROOT / row["recording"]
        require(file_hash(path) == row["sha256"], f"Recording changed since registration: {path}")
        paths.append(path)
    return paths


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sources = parser.add_mutually_exclusive_group(required=True)
    sources.add_argument("--baseline", type=Path)
    sources.add_argument("--recording", type=Path, action="append", help="Chrome replay.json to retry with its native tape.")
    sources.add_argument("--resume-list", type=Path, help="Replay the recorded pending routes in the test list.")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--build", type=Path, required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--metrics", action="store_true", help="Measure Chrome story timing and memory.")
    add_sampling(parser)
    parser.add_argument("--jobs", type=int, choices=range(1, 7), default=2)
    filters = parser.add_mutually_exclusive_group()
    filters.add_argument("--scenario", action="append", help="Run complete groups containing these IDs.")
    filters.add_argument("--group", type=int, action="append", help="Rerun a numbered group of this baseline.")
    parser.add_argument("--evidence", type=Path, default=ROOT / ".xingai/evidence")
    args = parser.parse_args()
    identity, _ = compare_batch(INVENTORY, args.build, identify=True)
    build = identity["build"]
    if args.baseline:
        baseline = document(args.baseline)
        roots, separate = connected_runs(baseline)
        require(build["inventoryDigest"] == baseline["build"]["inventoryDigest"], "Source inventory changed")
    else:
        paths = args.recording or resume_paths(document(args.resume_list))
        if not paths:
            print("No saved recordings pending full verification.")
            return 0
        roots, separate = recorded_runs(paths, build), []
    groups = select_groups(roots, args.scenario, args.group)
    out = args.output.resolve()
    out.mkdir(parents=True)
    env = {**os.environ, "XINGAI_WEB_BUILD": str(args.build.resolve()), "XINGAI_BROWSER_URL": args.url,
           "XINGAI_INSPECT_IDLE": "1", "XINGAI_TEST_MODE": args.mode}
    if args.mode != "full":
        args.evidence = out / (args.mode + "-evidence")
    # Multiple paths can update the same scenario's record.json.
    merge = Lock()

    def replay(run, folder, predecessor=None):
        folder.mkdir()
        capture = folder / "chrome"
        original = document(run.path)
        if run.battle:
            runner = "connected-battle"
            hold = message_hold(original["messageHoldMs"], args.mode)
            settings = {**env, "XINGAI_BATTLE_MESSAGE_HOLD_MS": str(hold),
                        "XINGAI_BATTLE_OPENING_HOLD_MS": str(original["openingDialogueHoldMs"])}
        else:
            runner, settings = "connected-story", env
        with (folder / "browser.log").open("w") as log:
            flags = ["--metrics"] if args.metrics and not run.battle else []
            subprocess.run(["node", ROOT / f"tools/xingai/browser/{runner}.mjs", *flags,
                            predecessor or run.entry, run.tape, capture], cwd=ROOT, env=settings,
                           check=True, stdout=log, stderr=subprocess.STDOUT)
        matched = True
        for scenario, visit, route, reference in run.routes:
            inputs = (reference, capture, predecessor or run.entry, args.build, INVENTORY,
                      args.evidence, scenario)
            descriptors = (route["route"], route["reproduction"], route["uncoveredBranches"])
            with merge:
                result = (pair_battle(*inputs, *descriptors, mode=args.mode) if run.battle
                          else pair_story(*inputs, visit, *descriptors, mode=args.mode))
            write_json(folder / f"{scenario}-{route['route']}.json", result)
            matched &= result["status"] == "matched"
        return matched

    def group(item):
        index, root = item
        folder = out / f"group-{index:03d}"
        folder.mkdir()
        results = []
        completed = {}
        for n, run in enumerate(sequence(root)):
            target = folder / (f"battle-{n}" if n else "story")
            row = {"source": str(run.path), "output": str(target), "matched": False}
            try:
                require(not run.battle or run.entry in completed, "Preceding replay did not match")
                row["matched"] = replay(run, target, completed.get(run.entry))
                if row["matched"]:
                    completed[run.path] = target / "chrome/replay.json"
            except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
                row["error"] = str(error)
            results.append(row)
            write_json(folder / "results.json", results)
            if not n and not row["matched"]:
                break
        return results

    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        results = list(pool.map(group, groups))
    passed = sum(row["matched"] for group_rows in results for row in group_rows)
    total = sum(len(sequence(run)) for _, run in groups)
    write_json(out / "summary.json", {"build": build, "separateChecks": separate,
                                     "testMode": env["XINGAI_TEST_MODE"],
                                     "replays": total, "matched": passed, "groups": results})
    print(f"{passed}/{total} connected replays matched. Opening checks are separate.")
    return int(passed != total)


if __name__ == "__main__":
    raise SystemExit(main())
