"""Play connected story and battle chapters from a verified paired autosave."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

from .connected_evidence import NATIVE_FILES, artifact, source
from .reference_next_battle import proposed_inputs
from .reference_player import write_json
from .reference_story import equip_person, read_manifest
from .report import INVENTORY, ROOT, document, identify_build, named, open_batch, require
from .sampling import STRIDES, add_sampling, message_hold

PILOT = "tests/integration/xingai/battle-autopilot.test.ts"
BROWSER = "tools/xingai/browser"
MAX_FALLBACKS = 5
PRESENTATION_GAPS = {
    "chrome_control_bounds", "chrome_dialogue_art_visibility", "chrome_window_visibility",
    "click_camera_geometry", "invalid_ready_advance_timing",
    "control_geometry", "missing_chrome_visibility_measurements",
    "missing_action_menu_controls", "missing_chrome_window",
    "missing_click_camera", "missing_critical_dialogue",
    "missing_godot_visible_checkpoint", "missing_movement_controls",
    "missing_window_bounds", "occluded_speaker_mark", "window_geometry",
    "strategy_popup_presentation", "unverified_physical_advance",
}


def location(row):
    return {key: row[key] for key in ("file", "index")}


def scenario_files(values):
    keyed = {}
    for value in values:
        scenario, separator, path = value.partition("=")
        require(separator and re.fullmatch(r"S_\d{3}", scenario) and path and scenario not in keyed,
                f"Expected a unique S_NNN=PATH argument: {value}")
        keyed[scenario] = Path(path).resolve(strict=True)
    return keyed


def policy_file(value):
    scenario, separator, path = value.partition("=")
    if not separator or not re.fullmatch(r"S_\d{3}", scenario):
        scenario, path = None, value
    require(path, f"Missing battle policy file: {value}")
    file = Path(path).resolve(strict=True)
    require(file.is_file(), f"Expected a battle policy file: {file}")
    return scenario, file


def policy_options(path):
    policy = document(path) if path else {}
    require("follow" not in policy, "A battle policy cannot reference a command prefix")
    seed = policy.get("seed", 2)
    require(type(seed) is int and 0 <= seed <= 0x7fffffff, f"Invalid battle policy seed: {path}")
    return policy


def paired_entry(path):
    manifest, _, _ = read_manifest(path)
    for filename in NATIVE_FILES:
        source(manifest["chrome"]["save"], filename)
    source(manifest, "tape")
    return manifest


def same_artifact(mapping, name, path):
    require(source(mapping, name).resolve() == path.resolve(),
            f"Unexpected {name} source, expected {path}")


def same_save(entry, destination):
    for filename in NATIVE_FILES:
        source(entry, filename)
        source(destination, filename)
        require(entry[filename]["sha256"] == destination[filename]["sha256"],
                f"Pilot {filename} differs from the paired destination autosave")


def no_difference(result, *fields):
    for field in fields:
        require(result[field] is None, f"{field}: {result[field]}")


def matched_battle(observations):
    require(isinstance(observations["boundaries"], dict) and
            set(observations["boundaries"]) == {"entry", "exit", "successor"},
            "Missing paired battle boundaries")
    for name, boundary in observations["boundaries"].items():
        require(all(boundary[key] is True for key in ("memoryMatches", "stateMatches", "rngMatches")),
                f"Battle {name} state or save differs: {boundary}")
    inputs = observations["inputs"]
    require(inputs["difference"] is None and inputs["choicesMatch"] is True,
            f"Battle inputs or choices differ: {inputs['difference']}")
    no_difference(observations["authoredWaits"], "firstMismatch")
    no_difference(observations["rngAndSections"], "sectionsDifference", "randomDifference")
    require(observations["outcome"]["matches"] is True, "Battle outcome differs")
    require(observations["browserFirstLiveDifference"] is None, "Live battle input or checkpoint differs")


class Chapters:
    def __init__(self, args, plans, policies):
        self.args = args
        self.plans = plans
        self.policies = policies
        self.test_mode = args.mode
        self.stride = STRIDES[self.test_mode]
        evidence = (args.output / f"{self.test_mode}-evidence" if self.stride > 1 else
                    args.evidence or args.output / "strict")
        self.evidence = evidence.resolve()
        self.evidence_build = None
        self.report = {"status": "running", "chapters": [], "strictOpen": [], "evidence": str(self.evidence),
                       "testMode": self.test_mode}
        self.env = {
            **os.environ,
            "XINGAI_WEB_BUILD": str(args.build),
            "XINGAI_BROWSER_URL": args.url,
            "XINGAI_BATTLE_MESSAGE_HOLD_MS": str(args.message_hold_ms),
            "XINGAI_BATTLE_OPENING_HOLD_MS": "0",
        }
        if self.stride > 1 or args.inspect_idle:
            self.env["XINGAI_INSPECT_IDLE"] = "1"
        if self.stride > 1:
            self.env["XINGAI_TEST_MODE"] = self.test_mode
            self.report["testPlan"] = {
                "battleMessageHoldMs": args.message_hold_ms,
                "battleIdleInspectionStride": self.stride,
                "battleRoundScreenshotStride": self.stride,
            }
        else:
            self.env.pop("XINGAI_TEST_MODE", None)

    def run_step(self, directory, step, command, *, extra_env=None, accepted=(0,), report=None):
        report = self.report if report is None else report
        report["phase"] = step
        stdout = directory / f"{step}.stdout.log"
        stderr = directory / f"{step}.stderr.log"
        report["logs"] = [str(stdout), str(stderr)]
        with stdout.open("x") as out, stderr.open("x") as err:
            result = subprocess.run(
                list(map(str, command)), cwd=ROOT, env={**self.env, **(extra_env or {})},
                stdout=out, stderr=err, check=False,
            )
        require(result.returncode in accepted, f"{step} exited {result.returncode}. See {stderr}")
        return result.returncode, stdout

    @staticmethod
    def python(module, *options):
        return [sys.executable, "-m", f"tools.xingai.{module}", *options]

    @contextmanager
    def shared_route(self, scenario, route):
        if self.evidence_build is None:
            inventory = document(INVENTORY)
            self.evidence_rows, _ = open_batch(inventory, None, None)
            self.evidence_files = inventory["files"]
            self.evidence_build = identify_build(self.args.build, inventory, [])
        build_dir = self.evidence / self.evidence_build["id"]
        require(not self.args.output.is_relative_to(build_dir), "Output must be outside the strict build directory")
        row = self.evidence_rows[scenario]
        directory = build_dir / row["batch"] / scenario
        record = directory / "record.json"
        self.evidence.mkdir(parents=True, exist_ok=True)
        lock_path = self.evidence / ".connected-chapters.lock"
        with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            for path in (build_dir, directory.parent, directory):
                require(not path.is_symlink() and (not path.exists() or path.is_dir()),
                        f"Invalid shared evidence directory: {path}")
            require(not record.is_symlink() and (not record.exists() or record.is_file()),
                    f"Invalid shared evidence record: {record}")
            existing = document(record) if record.exists() else None
            if existing is not None:
                identity = {"version": 1, "id": scenario, "key": row["key"],
                            "sha256": self.evidence_files[row["key"]]["sha256"],
                            "buildId": self.evidence_build["id"],
                            "inventoryDigest": self.evidence_build["inventoryDigest"]}
                require(all(existing.get(key) == value for key, value in identity.items()),
                        f"Cannot merge different scenario or build identities: {record}")
            route_dir = directory / route
            require(not route_dir.exists() and not route_dir.is_symlink()
                    and (existing is None or all(old["name"] != route for old in existing["routes"])),
                    f"Strict route already exists: {route_dir}. Use a different --route-prefix.")
            yield route_dir

    def strict(self, directory, record, label, module, scenario, route, capture, *flags):
        self.report["phase"] = label
        if self.args.route_prefix:
            route = f"{self.args.route_prefix}-{route}"
        if self.stride > 1:
            flags += (f"--{self.test_mode}",)
            capture_env = [f"XINGAI_TEST_MODE={self.test_mode}"]
            if module == "connected_battle_evidence":
                capture_env.append(f"XINGAI_BATTLE_MESSAGE_HOLD_MS={self.args.message_hold_ms}")
            capture = ["env", *capture_env, *capture]
        command = self.python(
            module, *flags, "--scenario", scenario, "--route", route,
            "--build", self.args.build, "--evidence", self.evidence,
            "--reproduction", shlex.join(map(str, capture)),
        )
        with self.shared_route(scenario, route) if self.args.evidence and self.stride == 1 else nullcontext() as route_dir:
            code, stdout = self.run_step(directory, label, command, accepted=(0, 1))
        result = document(stdout)
        if route_dir:
            require(result["route"] == route and Path(result["evidence"]) == route_dir,
                    f"Unexpected shared evidence route in {stdout}")
            if "observations" in result:
                require(Path(result["observations"]).resolve(strict=True) == route_dir / "observations.json",
                        f"Unexpected shared observations path in {stdout}")
        status = result["status"]
        require((code == 0 and status == "matched") or
                (code == 1 and status in ("blocked", "different")),
                f"Invalid strict report at {stdout}")
        finding = {"scenario": scenario, "route": route, "report": artifact(stdout), "status": status}
        record["strict"].append(finding)
        if status != "matched":
            gap = result["firstMismatch"]
            self.report["strictOpen"].append({**finding, "firstMismatch": gap})
            require(gap["reason"] in PRESENTATION_GAPS,
                    f"{scenario} strict evidence differs: {gap}")
        return result

    def battle_plan(self, directory, record, scenario, entry, story_tape, destination):
        self.report["phase"] = "pilot"
        env = {
            "XINGAI_AUTOPILOT_ENTRY": str(entry),
            "XINGAI_AUTOPILOT_PREDECESSOR": str(story_tape),
            "XINGAI_AUTOPILOT_FOLLOW": "",
        }
        requested = self.plans.get(scenario)
        primary = None if requested else self.policies.get(scenario, self.policies.get(None))
        primary_options = policy_options(primary)
        seed = primary_options.get("seed", 2)
        fallbacks = []
        if requested:
            controls = document(requested)
            options = proposed_inputs(controls, destination)
            # The search cap must not truncate an existing long recording.
            # An end-phase command can trigger victory on the following turn.
            last_round = max(row["round"] for row in controls["nativeCommands"])
            if last_round >= 30:
                primary_options["roundLimit"] = last_round + 1
            follow = directory / "requested-commands.json"
            write_json(follow, {"entry": destination, "options": options,
                                "commands": controls["nativeCommands"]})
            env["XINGAI_AUTOPILOT_FOLLOW"] = str(follow)
            seed = options["seed"]
        else:
            fallbacks = [path for key, path in self.args.battle_fallback_options if key in (None, scenario)]
        record["pilotAttempts"] = []

        def attempt(index, policy_path, report):
            suffix = f"-fallback-{index:02d}" if index else ""
            step = f"pilot{suffix}"
            report["phase"] = step
            plan_file = directory / f"battle-plan{suffix}.json"
            policy = primary_options
            if requested and self.stride >= 4:
                # Only the headless rehearsal can replace timer yields with
                # setImmediate. The real games retain their own pacing.
                policy = {**policy, "fastYield": True}
            if index:
                policy = policy_options(policy_path)
                require(policy.get("seed", seed) == seed, f"Fallback policy must keep the primary seed: {policy_path}")
                policy["seed"] = seed
            self.run_step(directory, step, report=report,
                          command=["node", ROOT / "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", PILOT],
                          extra_env={**env, "XINGAI_AUTOPILOT_OUTPUT": str(plan_file),
                                     "XINGAI_AUTOPILOT_OPTIONS": json.dumps(policy)})
            plan = document(plan_file)
            receipt = {"proposal": artifact(plan_file), "result": plan.get("result")}
            if policy_path:
                receipt["policy"] = artifact(policy_path)
            require(not plan.get("error") and plan["seed"] == seed, f"Invalid pilot proposal: {plan_file}")
            proposed_inputs(plan, destination)
            if requested:
                require(plan["nativeCommands"] == controls["nativeCommands"]
                        and plan["decisions"] == controls["decisions"],
                        f"{scenario} did not use exactly the requested controls")
            result = plan["result"]
            if type(result) is int and result == 2:
                successor = plan.get("successor")
                require(isinstance(successor, dict) and re.fullmatch(r"[RS]_\d{3}", successor["file"])
                        and type(successor["index"]) is int
                        and successor["index"] == 2 * int(successor["file"][2:]) + (successor["file"][0] == "S"),
                        f"{scenario} victory proposal has no valid successor. See {plan_file}")
            else:
                require(type(result) is int and result == 3 and not plan.get("successor"),
                        f"{scenario} pilot did not finish in victory or defeat. See {plan_file}")
            return plan_file, plan, receipt

        # In eighth mode the first batch can include the primary proposal.
        # Always consume in policy order so timing cannot determine the winner.
        jobs = self.args.pilot_jobs
        policies = [primary, *fallbacks]
        start = 0
        if self.stride < 8 or jobs == 1 or not fallbacks:
            plan_file, plan, receipt = attempt(0, primary, self.report)
            record["pilotAttempts"].append(receipt)
            if plan["result"] == 2:
                return plan_file, plan
            start = 1
        for start in range(start, len(policies), jobs):
            with ThreadPoolExecutor(max_workers=jobs) as pool:
                pending = []
                for index, path in enumerate(policies[start:start + jobs], start):
                    report = {}
                    pending.append((pool.submit(attempt, index, path, report), report))
                winner = None
                for future, report in pending:
                    try:
                        plan_file, plan, receipt = future.result()
                    finally:
                        self.report.update(report)
                    record["pilotAttempts"].append(receipt)
                    if plan["result"] == 2 and winner is None:
                        winner = plan_file, plan
                if winner:
                    return winner
        raise ValueError(f"{scenario} pilot has no victory proposal. See {plan_file}")

    def chapter(self, number, entry):
        args = self.args
        initial = paired_entry(entry)
        directory = args.output / f"chapter-{number:02d}"
        directory.mkdir()
        record = {"entry": artifact(entry), "story": initial["visit"], "strict": []}
        self.report["chapters"].append(record)
        recorded = getattr(args, "reuse_story", None) if number == 1 else None
        captures = recorded or directory
        godot_story, web_story = captures / "story-godot", captures / "story-chrome"
        story_reference = self.python(
            "reference_story", "--entry", entry, "--output", godot_story, "--source", args.source, "--fast",
        )
        if number == 1 and args.camp_actors:
            story_reference += ["--camp-actors", *args.camp_actors]
        elif args.auto_camp:
            story_reference += ["--auto-camp"]
        else:
            story_reference += ["--camp-actor", args.camp_actor]
        if number == 1:
            if getattr(args, "sortie_roster", None):
                story_reference += ["--sortie-roster", *args.sortie_roster]
            for person, item in getattr(args, "equip_person", []):
                story_reference += ["--equip-person", f"{person}:{item}"]
        for choice in args.choose:
            story_reference += ["--choose", choice]
        if recorded:
            record["storyCaptures"] = str(recorded)
        else:
            self.run_step(directory, "story-reference", story_reference)
        story_tape_path = godot_story / "tape.json"
        same_artifact(document(godot_story / "capture.json"), "tape", story_tape_path)
        story_tape = document(story_tape_path)
        battle = story_tape["destination"]
        scenario = battle["file"]
        route = story_tape["route"]
        terminal = battle.get("kind") == "terminal-title"
        played = route if terminal else route[:-1]
        require(played and route[0] == initial["visit"] and route[-1] == location(battle)
                and all(re.fullmatch(r"R_\d{3}", row["file"]) for row in played),
                "Native story route is incomplete")
        if terminal:
            require(battle.get("operation") == "op_6a" and story_tape.get("terminal"),
                    "Missing native scripted title evidence")
            record["terminal"] = battle
        else:
            require(re.fullmatch(r"S_\d{3}", scenario) and battle["beforeStageStart"] is True,
                    "Native story did not reach a battle entry through story visits")
            record["battle"] = location(battle)
        replay_command = ["node", f"{BROWSER}/connected-story.mjs", entry, story_tape_path, web_story]
        if not recorded:
            self.run_step(directory, "story-replay", replay_command)
        story_replay = web_story / "replay.json"
        self.report["phase"] = "story-compare"
        web = document(story_replay)
        expected_story_modes = (self.test_mode, "full") if recorded and self.stride > 1 else (self.test_mode,)
        require(web.get("testMode", "full") in expected_story_modes,
                f"A {self.test_mode} run requires a {' or '.join(expected_story_modes)} Chrome story capture")
        _, comparison_file = self.run_step(directory, "story-compare",
                                           ["node", f"{BROWSER}/connected-story.mjs", "--compare", story_replay])
        comparison = document(comparison_file)
        same_artifact(comparison, "replay", story_replay)
        no_difference(comparison, "firstDifference", "firstInputDifference")
        require(comparison["route"] == route, "Chrome and Godot story routes differ")
        no_difference(web, "firstDifference", "firstInputDifference")
        require(not web.get("failure") and not web["errors"], "Chrome story replay reported a fault")
        same_artifact(web["sources"], "entry", entry)
        same_artifact(web["sources"], "tape", story_tape_path)
        final_segment = web["segments"][-1]
        require(location(final_segment) == location(battle), "Chrome reached a different destination")
        source({"segment": final_segment}, "segment")
        if terminal:
            require(web.get("terminal", {}).get("transition") == {"kind": "title"}
                    and "destinationAutosave" not in web, "Expected a scripted title return without a successor")
        else:
            same_save(final_segment["entrySave"], web["destinationAutosave"])
            entry_save = source(final_segment["entrySave"], "autosave.json")
        for ordinal, visit in enumerate(played):
            self.strict(directory, record, f"story-strict-{ordinal:02d}", "connected_story_evidence",
                        visit["file"], f"connected-{number:02d}-{ordinal:02d}", replay_command,
                        "--entry", entry, "--godot", godot_story, "--chrome", web_story, "--visit", ordinal)
        if terminal:
            return None
        return self.play_battle(number, directory, record, battle, entry_save, story_tape_path, story_replay)

    def handoff(self, number, previous):
        """Verify the previous victory and cold-load the two real battle-entry saves."""
        from .reference_next_battle import predecessor
        from .story_successor import link
        directory = self.args.output / f"chapter-{number:02d}"
        directory.mkdir()
        replay = document(previous)
        prior = source(replay["sources"], "predecessor")
        tape = source(replay["sources"], "reference")
        record = {"entry": artifact(previous), "strict": []}
        self.report["chapters"].append(record)
        require(previous.name == "replay.json", "Expected the preceding Chrome battle replay")
        command = ["node", f"{BROWSER}/connected-battle.mjs", prior, tape, previous.parent]
        strict = self.strict(directory, record, "handoff-strict", "connected_battle_evidence",
                             document(tape)["entry"]["file"], f"prior-{number:02d}", command,
                             "--godot", tape.parent, "--chrome", previous.parent, "--predecessor", prior)
        require(strict["status"] == "matched", "Prior battle handoff has open strict evidence")
        linked = link(tape.parent, previous.parent, allow_battle=True)
        _, _, _, battle, state = predecessor(tape)
        require(location(battle) == linked["visit"], "Unpaired battle handoff")
        record["battle"] = linked["visit"]
        self.report["verifiedEntry"] = record["entry"]
        # The headless planner only needs the destination. The reference game
        # always reloads the original autosave using the preceding victory tape.
        pilot = directory / "handoff-entry.json"
        write_json(pilot, {"destination": battle, "destinationState": state, "predecessor": artifact(tape)})
        return self.play_battle(number, directory, record, battle, source(linked["chrome"]["save"], "autosave.json"),
                                tape, previous, pilot)

    def play_battle(self, number, directory, record, battle, entry_save, story_tape_path, story_replay, pilot=None):
        args = self.args
        scenario = battle["file"]
        plan_path, plan = self.battle_plan(directory, record, scenario, entry_save, pilot or story_tape_path, battle)
        record["battlePlan"] = artifact(plan_path)
        godot_battle, web_battle = directory / "battle-godot", directory / "battle-chrome"
        command = self.python("reference_next_battle", "--entry", story_tape_path, "--output", godot_battle,
                              "--source", args.source, "--plan", plan_path, "--fast")
        if args.message_hold_ms:
            command += ["--message-hold-ms", args.message_hold_ms]
        self.run_step(directory, "battle-reference", command)
        battle_tape = godot_battle / "tape.json"
        same_artifact(document(godot_battle / "capture.json"), "tape", battle_tape)
        native = document(battle_tape)
        destination = location(native["stop"])
        require(native["commands"] == plan["nativeCommands"]
                and native["stop"]["reason"] == "destination-entry"
                and native["result"]["result"] == plan["result"] and destination == plan["successor"]
                and native["result"]["round"] == plan["round"],
                "Original battle outcome differs from the pilot")
        battle_command = ["node", f"{BROWSER}/connected-battle.mjs", story_replay, battle_tape, web_battle]
        self.run_step(directory, "battle-replay", battle_command)
        web = document(web_battle / "replay.json")
        if self.stride > 1:
            require(web.get("testMode") == self.test_mode,
                    f"Chrome battle replay is missing the {self.test_mode} mode marker")
            record["idleInspectionSampling"] = web["idleInspectionSampling"]
        no_difference(web, "firstDifference")
        require(not web.get("failure") and not web["errors"] and web["terminal"] == native["result"]
                and web["completedCommands"] == len(native["commands"])
                and web["outcome"]["successor"] == destination,
                f"{scenario} Chrome outcome or commands differ")
        battle_successor = destination["file"].startswith("S_")
        route = "handoff" if battle_successor else "victory"
        strict = self.strict(directory, record, "battle-strict", "connected_battle_evidence", scenario,
                             f"{route}-{number:02d}", battle_command, "--godot", godot_battle,
                             "--chrome", web_battle, "--predecessor", story_replay)
        observations = Path(strict["observations"]).resolve(strict=True)
        require(observations.is_relative_to(self.evidence),
                "Unexpected battle observations path")
        matched_battle(document(observations))
        if battle_successor:
            require(strict["status"] == "matched", f"{scenario} battle handoff has open strict evidence")
            record["battleSuccessor"] = {"visit": destination, "outcome": native["result"],
                                         "observations": artifact(observations)}
            return None
        next_entry = directory / "successor.json"
        self.run_step(directory, "successor", self.python(
            "story_successor", "--godot", godot_battle, "--chrome", web_battle, "--output", next_entry,
        ))
        require(paired_entry(next_entry)["visit"] == destination, "Linked story entry does not match the victory")
        record["successor"] = artifact(next_entry)
        self.report["verifiedEntry"] = record["successor"]
        write_json(args.output / "summary.json", self.report)
        return next_entry

    def run(self):
        args = self.args
        try:
            self.report["phase"] = "entry"
            if not getattr(args, "from_battle", False):
                paired_entry(args.entry)
                self.report["verifiedEntry"] = artifact(args.entry)
            entry = args.entry
            for chapter in range(1, args.chapters + 1):
                entry = (self.handoff(chapter, entry) if chapter == 1 and getattr(args, "from_battle", False)
                         else self.chapter(chapter, entry))
                if entry is None:
                    status = "battle_successor" if "battleSuccessor" in self.report["chapters"][-1] else "terminal"
                    self.report["status"] = status + ("_with_open_strict" if self.report["strictOpen"] else "")
                    return 0
        except (KeyError, IndexError, OSError, TypeError, ValueError) as error:
            self.report["status"] = "stopped"
            self.report["firstGap"] = {"phase": self.report["phase"], "detail": str(error)}
            return 1
        except KeyboardInterrupt:
            self.report["status"] = "stopped"
            self.report["firstGap"] = {"phase": self.report["phase"], "detail": "Interrupted"}
            return 130
        else:
            self.report["status"] = "linked_with_open_strict" if self.report["strictOpen"] else "linked"
            return 0
        finally:
            write_json(args.output / "summary.json", self.report)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("entry", "output", "build"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot")
    parser.add_argument("--chapters", type=int, default=1)
    camp = parser.add_mutually_exclusive_group()
    camp.add_argument("--camp-actor", type=int, default=-1)
    camp.add_argument("--auto-camp", action="store_true",
                      help="Talk to visible scripted people when sortie is unavailable. Decline stage skips.")
    parser.add_argument("--evidence", type=Path, help="Shared strict evidence root above the build ID")
    parser.add_argument("--route-prefix", help="Prefix strict route names with a lowercase name")
    parser.add_argument("--camp-actors", type=int, nargs="+", metavar="PERSON",
                        help="Click this ordered sequence in the first chapter, overriding --camp-actor there.")
    parser.add_argument("--sortie-roster", type=int, nargs="+", metavar="PERSON",
                        help="Select the first chapter's ordered roster including the forced opening members.")
    add_sampling(parser)
    parser.add_argument("--message-hold-ms", type=int,
                        help="Battle text hold in both engines (full 600 ms, half 300 ms, quarter 150 ms, eighth 75 ms).")
    parser.add_argument("--choose", action="append", default=[], metavar="[R_NNN:]SCENE.SECTION.INSTRUCTION=ROW")
    parser.add_argument("--battle-plan", action="append", default=[], metavar="S_NNN=PATH")
    parser.add_argument("--pilot-jobs", type=int, choices=range(1, 5), default=1,
                        help="Concurrent headless proposals (including the primary in eighth mode). Prefer earlier policies.")
    parser.add_argument("--battle-options", action="append", default=[], metavar="[S_NNN=]PATH")
    parser.add_argument("--battle-fallback-options", action="append", default=[], metavar="[S_NNN=]PATH")
    parser.add_argument("--inspect-idle", action="store_true")
    parser.add_argument("--equip-person", action="append", type=equip_person, default=[], metavar="PERSON:ITEM",
                        help="Equip a usable warehouse item in the first camp. Repeat in camp order.")
    parser.add_argument("--from-battle", action="store_true",
                        help="Use --entry with the prior battle replay.json for a direct battle successor.")
    parser.add_argument("--reuse-story", type=Path,
                        help="Recheck both first-chapter story captures in this directory before playing the battle.")
    args = parser.parse_args(argv)
    if args.message_hold_ms is None:
        args.message_hold_ms = message_hold(600, args.mode)
    try:
        require(args.chapters > 0 and args.message_hold_ms >= 0, "Invalid chapter count or message hold")
        args.entry = args.entry.resolve(strict=True)
        require(not args.equip_person or not (args.reuse_story or args.from_battle),
                "Equipment changes require a fresh camp visit")
        require(not args.sortie_roster or not (args.reuse_story or args.from_battle),
                "Roster changes require a fresh camp visit")
        if args.reuse_story:
            require(not args.from_battle, "A direct battle handoff has no story to reuse")
            args.reuse_story = args.reuse_story.resolve(strict=True)
            require(not args.camp_actors and args.camp_actor == -1 and not args.choose,
                    "Cannot change recorded story inputs when reusing a capture")
        args.source = args.source.resolve(strict=True)
        args.build = args.build.resolve(strict=True)
        args.output = args.output.resolve()
        require(not any(args.output.is_relative_to(root) for root in (args.source, args.build)),
                "Output must be outside the native source and Web build")
        require(args.route_prefix is None or named(args.route_prefix), "Invalid strict route prefix")
        if args.evidence and args.mode == "full":
            args.evidence = args.evidence.resolve()
            require(not any(args.evidence.is_relative_to(root) for root in (args.source, args.build, args.output)),
                    "Shared evidence must be outside the native source, Web build and capture output")
            existing = next(path for path in (args.evidence, *args.evidence.parents) if path.exists())
            require(existing.is_dir(), f"Invalid shared evidence directory: {existing}")
        plans = scenario_files(args.battle_plan)
        policies = {}
        for value in args.battle_options:
            scenario, path = policy_file(value)
            require(scenario not in policies, f"Expected one battle policy per scenario or campaign: {value}")
            policies[scenario] = path
        require(not plans.keys() & policies.keys(), "Use one source of battle controls per scenario")
        args.battle_fallback_options = [policy_file(value) for value in args.battle_fallback_options]
        keys = {None, *(key for key, _ in args.battle_fallback_options)}
        require(all(sum(key in (None, scenario) for key, _ in args.battle_fallback_options) <= MAX_FALLBACKS
                    for scenario in keys), f"Use at most {MAX_FALLBACKS} fallback policies per battle")
        args.output.mkdir(parents=True, exist_ok=False)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    code = Chapters(args, plans, policies).run()
    print(args.output / "summary.json")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
