from argparse import Namespace
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tools.xingai.connected_chapters import Chapters, main
from tools.xingai.connected_evidence import NATIVE_FILES, artifact
from tools.xingai.reference_player import write_json
from tools.xingai.report import document


class ConnectedChaptersTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name).resolve()
        self.args = Namespace(
            entry=root / "entry.json", output=root / "output",
            build=root / "build", source=root / "native", url="http://example.test/",
            choose=["R_002:1.2.3=1"], inspect_idle=True, message_hold_ms=475, chapters=1,
            camp_actor=-1, camp_actors=None, auto_camp=False, evidence=None, route_prefix=None, battle_fallback_options=[],
            pilot_jobs=1, mode="full",
        )
        for directory in (self.args.output, self.args.build, self.args.source):
            directory.mkdir()
        self.calls = []
        self.native_rows = [{"round": 1, "command": {"kind": "end-phase"}}]
        self.decisions = [{"site": "0.0.3", "row": 1}]
        self.story_gap = None
        self.battle_gap = None
        self.story_difference = None
        self.battle_difference = None
        self.changed_save = False
        self.pilot_result = 2
        self.battle_successor = None
        self.pilot_results = {}
        self.failed_step = None
        self.write_entry(self.args.entry, self.story(2))

    @staticmethod
    def story(number):
        return {"file": f"R_{number:03}", "index": number * 2}

    def saves(self, folder, body):
        folder.mkdir()
        for name in NATIVE_FILES:
            write_json(folder / name, {"body": body, "name": name})
        return {name: artifact(folder / name) for name in NATIVE_FILES}

    def write_entry(self, path, visit):
        siblings = path.parent / path.stem
        siblings.mkdir()
        trace = siblings / "trace.json"
        write_json(trace, {})
        capture = siblings / "capture.json"
        write_json(capture, {"playerProfileVerified": True, "traceSha256": artifact(trace)["sha256"]})
        write_json(path, {
            "version": 1, "visit": visit, "route": ["S_001", visit["file"]], "visitOrdinal": 1,
            "firstWait": None, "outcome": {**visit, "reason": "destination-entry", "beforeStageStart": True},
            "tape": artifact(trace),
            "godot": {"trace": artifact(trace), "capture": artifact(capture), "save": self.saves(siblings / "native", 1)},
            "chrome": {"save": self.saves(siblings / "chrome", 2)},
        })

    def fake_step(self, command, *, stdout, stderr, env, **_):
        step = Path(stdout.name).name.removesuffix(".stdout.log")
        directory = Path(stdout.name).parent
        self.calls.append((step, command, env))
        if step == self.failed_step:
            stderr.write("test subprocess failed")
            return subprocess.CompletedProcess(command, 8)
        number = int(directory.name.split("-")[-1]) + 1
        story = self.story(number)
        battle = {"file": f"S_{number:03}", "index": number * 2 + 1, "beforeStageStart": True}
        successor = self.battle_successor or self.story(number + 1)
        interlude = self.story(150)
        route = [story, interlude, {key: battle[key] for key in ("file", "index")}]
        ending = getattr(self, "ending", False)
        test_mode = env.get("XINGAI_TEST_MODE", "full")
        sampled = test_mode != "full"
        if ending:
            route.pop()
            battle = {**interlude, "kind": "terminal-title", "operation": "op_6a"}
        strict_route = {}
        if self.args.evidence and "--route" in command and not sampled:
            name = command[command.index("--route") + 1]
            scenario = command[command.index("--scenario") + 1]
            batch = "story-01" if scenario.startswith("R_") else "battle-01"
            strict_route = {"route": name, "evidence": str(self.args.evidence / "build-id" / batch / scenario / name)}
        story_tape = directory / "story-godot/tape.json"
        story_replay = directory / "story-chrome/replay.json"
        native_result = {"result": 2, "round": 1}
        code = 0
        if step == "story-reference":
            story_tape.parent.mkdir()
            write_json(story_tape, {"entry": story, "route": route, "destination": battle,
                                    **({"terminal": {"title": {}}} if ending else {})})
            write_json(story_tape.with_name("capture.json"), {"tape": artifact(story_tape)})
        elif step == "story-replay":
            story_replay.parent.mkdir()
            segment = story_replay.with_name("battle.json")
            write_json(segment, {})
            entry_save = self.saves(story_replay.parent / "entry", 3)
            destination_save = self.saves(story_replay.parent / "duplicate", 4 if self.changed_save else 3)
            write_json(story_replay, {
                "errors": [], "firstDifference": None, "firstInputDifference": self.story_difference,
                "testMode": test_mode,
                "sources": {"entry": artifact(Path(command[2])), "tape": artifact(story_tape)},
                "segments": [{**route[-1], **artifact(segment), "entrySave": entry_save}],
                **({"terminal": {"transition": {"kind": "title"}}} if ending else {"destinationAutosave": destination_save}),
            })
        elif step == "story-compare":
            json.dump({"replay": artifact(Path(command[-1])), "route": route, "firstDifference": None,
                       "firstInputDifference": self.story_difference}, stdout)
        elif step.startswith("story-strict"):
            if self.story_gap and step == "story-strict-00":
                json.dump({**strict_route, "status": "blocked", "firstMismatch": {"reason": self.story_gap}}, stdout)
                code = 1
            else:
                json.dump({**strict_route, "status": "matched"}, stdout)
        elif step.startswith("pilot"):
            result = self.pilot_results.get(step, self.pilot_result)
            options = json.loads(env["XINGAI_AUTOPILOT_OPTIONS"])
            if env["XINGAI_AUTOPILOT_FOLLOW"]:
                options = document(Path(env["XINGAI_AUTOPILOT_FOLLOW"]))["options"]
            plan = {"entry": battle, "seed": options.get("seed", 2), "nativeCommands": self.native_rows,
                    "decisions": self.decisions, "result": result, "round": 1}
            if result == 2:
                plan["successor"] = successor
            write_json(Path(env["XINGAI_AUTOPILOT_OUTPUT"]), plan)
        elif step == "battle-reference":
            native = directory / "battle-godot"
            native.mkdir()
            write_json(native / "tape.json", {"commands": self.native_rows, "result": native_result,
                                            "stop": {**successor, "reason": "destination-entry"}})
            write_json(native / "capture.json", {"tape": artifact(native / "tape.json")})
        elif step == "battle-replay":
            web = directory / "battle-chrome"
            web.mkdir()
            write_json(web / "replay.json", {"firstDifference": None, "errors": [], "terminal": native_result,
                                            "testMode": test_mode, "idleInspectionSampling": {
                                                "eligible": 0, "sampled": 0, "eligibleEvents": [],
                                            },
                                            "outcome": {"successor": successor},
                                            "completedCommands": len(self.native_rows)})
        elif step == "battle-strict":
            evidence = (Path(strict_route["evidence"]) if strict_route else
                        Path(command[command.index("--evidence") + 1]))
            evidence.mkdir(parents=True, exist_ok=True)
            observations = evidence / ("observations.json" if strict_route else f"{number}.json")
            write_json(observations, {
                "inputs": {"difference": self.battle_difference, "choicesMatch": True},
                "authoredWaits": {"firstMismatch": None},
                "rngAndSections": {"sectionsDifference": None, "randomDifference": None},
                "boundaries": {key: {"memoryMatches": True, "stateMatches": True, "rngMatches": True}
                               for key in ("entry", "exit", "successor")},
                "outcome": {"matches": True}, "browserFirstLiveDifference": None,
            })
            summary = {**strict_route, "status": "matched", "observations": str(observations)}
            if self.battle_gap:
                summary.update(status="blocked", firstMismatch={"reason": self.battle_gap})
                code = 1
            json.dump(summary, stdout)
        elif step == "successor":
            self.write_entry(directory / "successor.json", successor)
        else:
            self.fail(f"Unexpected subprocess {command}")
        return subprocess.CompletedProcess(command, code)

    def run_workflow(self, plans=None, policies=None):
        with patch("tools.xingai.connected_chapters.subprocess.run", side_effect=self.fake_step):
            code = Chapters(self.args, plans or {}, policies or {}).run()
        return code, document(self.args.output / "summary.json")

    def policy(self, name, **options):
        path = self.args.entry.with_name(f"{name}.json")
        write_json(path, options)
        return path

    def test_reuse_story_revalidates_recorded_files_before_pilot(self):
        self.assertEqual(self.run_workflow()[0], 0)
        self.args.reuse_story = self.args.output / "chapter-01"
        self.args.choose = []
        self.args.output = self.args.output.with_name("retry")
        self.args.output.mkdir()
        self.calls.clear()
        self.assertEqual(self.run_workflow()[0], 0)
        self.assertEqual([step for step, _, _ in self.calls[:3]],
                         ["story-compare", "story-strict-00", "story-strict-01"])
        self.args.output = self.args.output.with_name("corrupt")
        self.args.output.mkdir()
        with (self.args.reuse_story / "story-godot/tape.json").open("a") as output:
            output.write(" ")
        self.calls.clear()
        self.assertNotEqual(self.run_workflow()[0], 0)
        self.assertFalse(self.calls)

    def test_terminal_stops_after_last_strict_visit_without_battle_or_successor(self):
        self.ending = True
        self.args.chapters = 3
        code, report = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(report["status"], "terminal")
        self.assertEqual(len(report["chapters"]), 1)
        self.assertEqual(self.calls[-1][0], "story-strict-01")
        self.assertNotIn("battle", report["chapters"][0])

    def test_two_chapters_link_successors_and_keep_strict_gaps_open(self):
        self.story_gap = "missing_godot_visible_checkpoint"
        self.args.chapters = 2
        code, result = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "linked_with_open_strict")
        self.assertEqual(len(result["strictOpen"]), 2)
        self.assertEqual([step for step, _, _ in self.calls].count("story-strict-01"), 2)
        self.assertEqual(result["chapters"][0]["successor"], result["chapters"][1]["entry"])
        self.assertEqual(document(Path(result["verifiedEntry"]["path"]))["visit"], self.story(4))
        _, native, _ = next(call for call in self.calls if call[0] == "battle-reference")
        self.assertIn("--fast", native)
        self.assertEqual(native[native.index("--message-hold-ms") + 1], "475")
        _, _, browser_env = next(call for call in self.calls if call[0] == "battle-replay")
        self.assertEqual(browser_env["XINGAI_BATTLE_MESSAGE_HOLD_MS"], "475")
        self.assertEqual(browser_env["XINGAI_INSPECT_IDLE"], "1")
        _, story, _ = self.calls[0]
        self.assertEqual(story[story.index("--camp-actor") + 1], "-1")

    def test_user_plan_replays_on_actual_segment_save(self):
        plan = self.args.entry.with_name("input.json")
        write_json(plan, {"entry": {"file": "S_002", "index": 5, "beforeStageStart": True},
                          "seed": 2, "nativeCommands": self.native_rows, "decisions": self.decisions})
        code, _ = self.run_workflow(plans={"S_002": plan})
        self.assertEqual(code, 0)
        _, _, env = next(call for call in self.calls if call[0] == "pilot")
        self.assertEqual(Path(env["XINGAI_AUTOPILOT_ENTRY"]).parent.name, "entry")
        self.assertEqual(document(Path(env["XINGAI_AUTOPILOT_FOLLOW"]))["commands"], self.native_rows)
        self.assertEqual(document(Path(env["XINGAI_AUTOPILOT_FOLLOW"]))["options"]["choiceRows"], {"0.0.3": 1})

    def test_story_input_difference_stops_before_strict_or_pilot(self):
        self.story_difference = {"ordinal": 3}
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertEqual(result["firstGap"]["phase"], "story-compare")
        self.assertEqual([step for step, _, _ in self.calls], ["story-reference", "story-replay", "story-compare"])

    def test_destination_save_difference_stops_before_strict_or_pilot(self):
        self.changed_save = True
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("destination autosave", result["firstGap"]["detail"])
        self.assertEqual([step for step, _, _ in self.calls][-1], "story-compare")

    def test_battle_input_difference_stops_even_with_first_strict_presentation_gap(self):
        self.battle_gap = "window_geometry"
        self.battle_difference = ["physicalCommands[2]"]
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("inputs or choices differ", result["firstGap"]["detail"])
        self.assertEqual(result["strictOpen"][0]["firstMismatch"]["reason"], "window_geometry")
        self.assertEqual(result["verifiedEntry"], artifact(self.args.entry))
        self.assertFalse(any(step == "successor" for step, _, _ in self.calls))

    def test_half_evidence_stays_local_and_gameplay_mismatches_still_block(self):
        self.args.mode = "half"
        self.args.inspect_idle = False
        self.args.evidence = self.args.output.with_name("shared")
        self.args.message_hold_ms = 300
        self.battle_difference = ["physicalCommands[2]"]
        code, report = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertEqual(report["testMode"], "half")
        self.assertEqual(report["testPlan"], {"battleMessageHoldMs": 300, "battleIdleInspectionStride": 2,
                                              "battleRoundScreenshotStride": 2})
        self.assertEqual(report["chapters"][0]["idleInspectionSampling"],
                         {"eligible": 0, "sampled": 0, "eligibleEvents": []})
        self.assertIn("inputs or choices differ", report["firstGap"]["detail"])
        self.assertFalse(self.args.evidence.exists())
        local = self.args.output / "half-evidence"
        self.assertEqual(report["evidence"], str(local))
        for step, command, env in self.calls:
            if "strict" in step:
                self.assertIn("--half", command)
                self.assertEqual(command[command.index("--evidence") + 1], str(local))
            if step in ("story-replay", "battle-replay"):
                self.assertEqual(env["XINGAI_TEST_MODE"], "half")
                self.assertEqual(env["XINGAI_INSPECT_IDLE"], "1")
            if step == "battle-reference":
                self.assertEqual(command[command.index("--message-hold-ms") + 1], "300")
            if step == "battle-replay":
                self.assertEqual(env["XINGAI_BATTLE_MESSAGE_HOLD_MS"], "300")

    def test_full_mode_rejects_reusing_half_story_capture(self):
        self.args.mode = "half"
        self.assertEqual(self.run_workflow()[0], 0)
        self.args.reuse_story = self.args.output / "chapter-01"
        self.args.mode = "full"
        self.args.output = self.args.output.with_name("full")
        self.args.output.mkdir()
        self.calls.clear()
        code, report = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("requires a full Chrome story capture", report["firstGap"]["detail"])
        self.assertEqual(self.calls, [])

    def test_defeated_pilot_stops_before_native_battle(self):
        self.pilot_result = 3
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertEqual(result["firstGap"]["phase"], "pilot")
        self.assertFalse(any(step == "battle-reference" for step, _, _ in self.calls))

    def test_first_camp_uses_ordered_actors_including_repeated_people(self):
        self.args.camp_actors = [101, 101, 101, 101, 2]
        code, _ = self.run_workflow()
        self.assertEqual(code, 0)
        _, story, _ = self.calls[0]
        self.assertNotIn("--camp-actor", story)
        start = story.index("--camp-actors") + 1
        self.assertEqual(story[start:start + 5], ["101", "101", "101", "101", "2"])

    def test_first_sortie_roster_preserves_forced_slots_and_does_not_leak(self):
        self.args.chapters = 2
        self.args.sortie_roster = [0, 22, 2, 12, 20, 24, 13]
        self.run_workflow()
        first, second = [cmd for step, cmd, _ in self.calls if step == "story-reference"]
        start = first.index("--sortie-roster") + 1
        self.assertEqual(first[start:start + 7], list(map(str, self.args.sortie_roster)))
        self.assertNotIn("--sortie-roster", second)

    def test_auto_camp_respects_first_chapter_explicit_sequence(self):
        self.args.chapters = 2
        self.args.auto_camp = True
        self.args.camp_actors = [34, 157]
        self.run_workflow()
        first, second = [cmd for step, cmd, _ in self.calls if step == "story-reference"]
        self.assertIn("--camp-actors", first)
        self.assertNotIn("--auto-camp", first)
        self.assertIn("--auto-camp", second)
        self.assertNotIn("--camp-actor", second)

    def test_campaign_policy_and_ordered_fallbacks_keep_entry_seed_and_defeats(self):
        self.args.camp_actor = 1
        campaign = self.policy("campaign", seed=3, holdUntil=3)
        first = self.policy("first", holdUntil=2)
        second = self.policy("second", navigate=True)
        self.args.battle_fallback_options = [("S_003", second), (None, first), ("S_002", second)]
        self.pilot_results = {"pilot": 3, "pilot-fallback-01": 3}
        code, result = self.run_workflow(policies={None: campaign})
        self.assertEqual(code, 0)
        _, story, _ = self.calls[0]
        self.assertEqual(story[story.index("--camp-actor") + 1], "1")
        pilots = [(step, env) for step, _, env in self.calls if step.startswith("pilot")]
        self.assertEqual([step for step, _ in pilots], ["pilot", "pilot-fallback-01", "pilot-fallback-02"])
        self.assertEqual([json.loads(env["XINGAI_AUTOPILOT_OPTIONS"]) for _, env in pilots],
                         [{"seed": 3, "holdUntil": 3}, {"seed": 3, "holdUntil": 2}, {"seed": 3, "navigate": True}])
        self.assertEqual(len({env["XINGAI_AUTOPILOT_ENTRY"] for _, env in pilots}), 1)
        self.assertEqual(len({env["XINGAI_AUTOPILOT_PREDECESSOR"] for _, env in pilots}), 1)
        chapter = result["chapters"][0]
        attempts = chapter["pilotAttempts"]
        self.assertEqual([attempt["result"] for attempt in attempts], [3, 3, 2])
        self.assertTrue(all(Path(attempt["proposal"]["path"]).is_file() for attempt in attempts))
        self.assertEqual(attempts[-1]["proposal"], chapter["battlePlan"])
        _, command, _ = next(call for call in self.calls if call[0] == "battle-reference")
        self.assertEqual(command[command.index("--plan") + 1], chapter["battlePlan"]["path"])

    def test_parallel_fallbacks_are_bounded_and_keep_policy_precedence(self):
        from threading import Event

        self.args.pilot_jobs = 2
        self.args.battle_fallback_options = [(None, self.policy(f"path{i}", holdUntil=i)) for i in (1, 2, 3)]
        self.pilot_results = {"pilot": 3}
        completed = Event()
        run = self.fake_step

        def delayed(*args, **kwargs):
            name = Path(kwargs["stdout"].name).name
            if name == "pilot-fallback-01.stdout.log":
                self.assertTrue(completed.wait(5))
            result = run(*args, **kwargs)
            if name == "pilot-fallback-02.stdout.log":
                completed.set()
            return result

        self.fake_step = delayed
        code, report = self.run_workflow()
        self.assertEqual(code, 0)
        chapter = report["chapters"][0]
        self.assertEqual([row["result"] for row in chapter["pilotAttempts"]], [3, 2, 2])
        self.assertEqual(chapter["battlePlan"], chapter["pilotAttempts"][1]["proposal"])
        self.assertTrue(chapter["battlePlan"]["path"].endswith("battle-plan-fallback-01.json"))
        self.assertFalse(any(step == "pilot-fallback-03" for step, _, _ in self.calls))

    def test_eighth_overlaps_primary_and_fallback_but_keeps_winning_primary(self):
        from threading import Event

        self.args.pilot_jobs = 2
        self.args.mode = "eighth"
        self.args.message_hold_ms = 75
        self.args.battle_fallback_options = [(None, self.policy(f"path{i}", holdUntil=i)) for i in (1, 2)]
        completed = Event()
        run = self.fake_step

        def delayed(*args, **kwargs):
            name = Path(kwargs["stdout"].name).name
            if name == "pilot.stdout.log":
                self.assertTrue(completed.wait(5))
            result = run(*args, **kwargs)
            if name == "pilot-fallback-01.stdout.log":
                completed.set()
            return result

        self.fake_step = delayed
        code, report = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(report["testPlan"], {"battleMessageHoldMs": 75, "battleIdleInspectionStride": 8,
                                              "battleRoundScreenshotStride": 8})
        self.assertEqual(report["evidence"], str(self.args.output / "eighth-evidence"))
        chapter = report["chapters"][0]
        self.assertEqual([row["result"] for row in chapter["pilotAttempts"]], [2, 2])
        self.assertEqual(chapter["battlePlan"], chapter["pilotAttempts"][0]["proposal"])

    def test_quarter_rehearsal_keeps_every_requested_command_and_choice(self):
        self.args.mode = "quarter"
        self.native_rows = [{"round": n, "command": {"kind": "end-phase"}} for n in range(1, 42)]
        plan = self.policy("requested", entry={"file": "S_002", "index": 5, "beforeStageStart": True},
                           seed=2, nativeCommands=self.native_rows, decisions=self.decisions)
        code, report = self.run_workflow(plans={"S_002": plan})
        self.assertEqual(code, 0, report.get("firstGap"))
        env = next(env for step, _, env in self.calls if step == "pilot")
        self.assertTrue(json.loads(env["XINGAI_AUTOPILOT_OPTIONS"])["fastYield"])
        self.assertEqual(json.loads(env["XINGAI_AUTOPILOT_OPTIONS"])["roundLimit"], 42)
        actual = document(Path(env["XINGAI_AUTOPILOT_OUTPUT"]))
        self.assertEqual(actual["nativeCommands"], self.native_rows)
        self.assertEqual(actual["decisions"], self.decisions)

    def test_explicit_plan_disables_fallbacks_even_after_defeat(self):
        plan = self.policy("requested", entry={"file": "S_002", "index": 5, "beforeStageStart": True},
                           seed=2, nativeCommands=self.native_rows, decisions=self.decisions)
        self.args.battle_fallback_options = [(None, self.policy("fallback", holdUntil=2))]
        self.pilot_result = 3
        code, result = self.run_workflow(plans={"S_002": plan})
        self.assertEqual(code, 1)
        self.assertEqual(result["firstGap"]["phase"], "pilot")
        self.assertEqual([step for step, _, _ in self.calls if step.startswith("pilot")], ["pilot"])

    def test_unfinished_proposal_does_not_trigger_fallback(self):
        self.args.battle_fallback_options = [(None, self.policy("fallback", holdUntil=2))]
        self.pilot_result = 0
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("did not finish", result["firstGap"]["detail"])
        self.assertEqual(self.calls[-1][0], "pilot")

    def test_direct_battle_successor_stops_after_strict_pair(self):
        self.args.chapters = 2
        self.battle_successor = {"file": "S_065", "index": 131}
        code, result = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "battle_successor")
        self.assertEqual(len(result["chapters"]), 1)
        handoff = result["chapters"][0]["battleSuccessor"]
        self.assertEqual(handoff["visit"], self.battle_successor)
        self.assertEqual(handoff["outcome"], {"result": 2, "round": 1})
        self.assertEqual(self.calls[-1][0], "battle-strict")

    def test_fallback_rejects_seed_changes(self):
        self.args.battle_fallback_options = [(None, self.policy("fallback", seed=3))]
        self.pilot_result = 3
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("keep the primary seed", result["firstGap"]["detail"])
        self.assertEqual(self.calls[-1][0], "pilot")

    def test_shared_evidence_is_central_and_preserves_existing_routes(self):
        self.args.evidence = self.args.entry.with_name("evidence")
        self.args.route_prefix = "onward"
        inventory = self.args.entry.with_name("inventory.json")
        rows = [{"id": scenario, "index": number, "key": scenario,
                 "batch": "story-01" if scenario.startswith("R_") else "battle-01"}
                for number, scenario in enumerate(("R_002", "R_150", "S_002"))]
        write_json(inventory, {"scenarios": rows, "files": {"R_002": {"sha256": "s"}}})
        directory = self.args.evidence / "build-id/story-01/R_002"
        directory.mkdir(parents=True)
        record = directory / "record.json"
        previous = {"version": 1, "id": "R_002", "key": "R_002", "sha256": "s",
                    "inventoryDigest": "i", "buildId": "build-id", "routes": [{"name": "onward-connected-01-00"}]}
        write_json(record, previous)
        with patch("tools.xingai.connected_chapters.INVENTORY", inventory), patch(
            "tools.xingai.connected_chapters.identify_build", return_value={"id": "build-id", "inventoryDigest": "i"},
        ):
            code, result = self.run_workflow()
            self.assertEqual(code, 1)
            self.assertIn("Strict route already exists", result["firstGap"]["detail"])
            self.assertEqual(self.calls[-1][0], "story-compare")
            self.args.route_prefix = "extended"
            self.args.output = self.args.output.with_name("new-output")
            self.args.output.mkdir()
            code, result = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(result["evidence"], str(self.args.evidence))
        self.assertEqual(document(record), previous)
        _, command, _ = next(call for call in self.calls if call[0] == "battle-strict")
        self.assertEqual(command[command.index("--evidence") + 1], str(self.args.evidence))
        self.assertEqual(command[command.index("--route") + 1], "extended-victory-01")

    def test_child_error_preserves_logs_and_stops(self):
        self.failed_step = "story-reference"
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("exited 8", result["firstGap"]["detail"])
        self.assertEqual(Path(result["logs"][1]).read_text(), "test subprocess failed")

    def test_changed_entry_save_is_rejected_without_children(self):
        entry = document(self.args.entry)
        Path(entry["chrome"]["save"]["autosave.json"]["path"]).write_text("changed")
        code, result = self.run_workflow()
        self.assertEqual(code, 1)
        self.assertIn("Changed matched source", result["firstGap"]["detail"])
        self.assertEqual(self.calls, [])

    def test_refuses_existing_output(self):
        marker = self.args.output / "old.json"
        marker.write_text("keep")
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            main(["--entry", str(self.args.entry), "--source", str(self.args.source),
                  "--output", str(self.args.output), "--build", str(self.args.build), "--url", self.args.url])
        self.assertEqual(marker.read_text(), "keep")

    def cli(self, *options):
        return main(["--entry", str(self.args.entry), "--source", str(self.args.source),
                     "--output", str(self.args.output.with_name("fresh-output")), "--build", str(self.args.build),
                     "--url", self.args.url, *options])

    def test_cli_passes_default_and_scenario_policies(self):
        default = self.policy("default", holdUntil=3)
        scenario = self.policy("scenario", preferTarget=1)
        fallback = self.policy("fallback", navigate=True)
        with redirect_stdout(io.StringIO()), patch("tools.xingai.connected_chapters.Chapters") as runner:
            runner.return_value.run.return_value = 0
            self.assertEqual(self.cli("--battle-options", str(default), "--battle-options", f"S_002={scenario}",
                                      "--battle-fallback-options", f"S_002={fallback}"), 0)
        args, plans, policies = runner.call_args.args
        self.assertEqual(plans, {})
        self.assertEqual(policies, {None: default, "S_002": scenario})
        self.assertEqual(args.battle_fallback_options, [("S_002", fallback)])

    def test_cli_rejects_evidence_inside_build_and_source(self):
        for folder in (self.args.build, self.args.source):
            with self.subTest(folder=folder), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.cli("--evidence", str(folder / "strict"))
            self.assertFalse((folder / "strict").exists())

    def test_cli_uses_sampled_default_holds_and_keeps_explicit_hold(self):
        for options, expected in (([], 600), (["--half"], 300), (["--quarter"], 150), (["--eighth"], 75),
                                  (["--quarter", "--message-hold-ms", "0"], 0)):
            with self.subTest(options=options), redirect_stdout(io.StringIO()), patch(
                "tools.xingai.connected_chapters.Chapters",
            ) as runner:
                runner.return_value.run.return_value = 0
                self.assertEqual(self.cli(*options), 0)
                args = runner.call_args.args[0]
                self.assertEqual(args.message_hold_ms, expected)
                args.output.rmdir()

    def test_quarter_run_marks_drivers_and_isolates_strict_evidence(self):
        self.args.mode = "quarter"
        self.args.message_hold_ms = 150
        code, report = self.run_workflow()
        self.assertEqual(code, 0)
        self.assertEqual(report["testMode"], "quarter")
        self.assertEqual(report["testPlan"], {"battleMessageHoldMs": 150, "battleIdleInspectionStride": 4,
                                              "battleRoundScreenshotStride": 4})
        self.assertEqual(report["evidence"], str(self.args.output / "quarter-evidence"))
        for step, command, env in self.calls:
            if "strict" in step:
                self.assertIn("--quarter", command)
            if step in ("story-replay", "battle-replay"):
                self.assertEqual(env["XINGAI_TEST_MODE"], "quarter")

    def test_cli_caps_applicable_fallbacks(self):
        fallback = self.policy("fallback", navigate=True)
        options = ["--battle-fallback-options", str(fallback)] * 5
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.cli(*options, "--battle-fallback-options", f"S_002={fallback}")


if __name__ == "__main__":
    unittest.main()
