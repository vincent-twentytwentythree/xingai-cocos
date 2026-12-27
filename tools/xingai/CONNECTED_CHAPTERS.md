# Play connected chapters

Use Python 3.10+, Node 24, Godot, and Chrome. From the repository root, start with a verified paired story-entry manifest and an already served Creator Web export.

```sh
python3 -m tools.xingai.connected_chapters \
  --entry .xingai/evidence/t28-target/r002.json \
  --output .xingai/evidence/next-chapters \
  --build build/xingai-web --url http://127.0.0.1:18835/ \
  --chapters 1
```

Each chapter ends at the verified story autosave after a battle victory. Godot and Chrome play the story route, then the headless pilot proposes battle commands from the actual Chrome entry save. A proposal reaches the next chapter only after original Godot and Chrome reproduce the victory and the successor autosaves match.

Some choices enter a battle directly. For example, `--choose R_072:6.0.433=0` enters S_072 without a camp. The reference checks the last story visit for the scripted jump and matching native exit before accepting the battle autosave. The tape records a null sortie in this case. Any deployment clicks or recorded sortie still require the complete roster checks.

- Repeat `--choose R_NNN:SCENE.SECTION.INSTRUCTION=ROW` to set story choices. Rows start at zero. A single row applies on each visit. Use `--choose R_095:3.1.34=0,1,2` for different answers on successive visits to the same question. A fourth visit with that list stops the capture.
- Use `--camp-actor N` to set the person Godot clicks while waiting for the sortie toolbar. The default is `-1`.
- Use `--auto-camp` for a route that changes camps. When sortie is unavailable, the native recorder reads the current scene's click conditions, finds the actors actually under the cursor at their portrait centers and prefers ordinary dialogue. It tries at most six visits per person per scene and 40 actor clicks per capture. Each click is recorded and replayed in Chrome. On a stage skip prompt automatic selection always chooses 不跳過 or 不跳過本關, even if a row override was supplied. An ambiguous skip prompt stops the run. To test the authored skip branch separately, use an explicit actor and choice with `reference_story --stop-at-entry` and link both saves with `story_successor`. A recorded skip can establish the next story entry, but gives no evidence for the omitted battle. An explicit first-chapter `--camp-actors` sequence takes precedence over automatic selection in that chapter.
- Use `--camp-actors 34 157` for an ordered list of camp interactions in the first chapter. Repeated numbers mean repeated visits. Later chapters revert to `--camp-actor`. The native capture checks the exact order.
- Repeat `--battle-plan S_NNN=PATH` to play supplied pilot-format controls from the observed battle checkpoint. The JSON needs `entry`, `seed`, `decisions`, and `nativeCommands`. The pilot measures the outcome again.
- Use `--battle-options PATH` to set a campaign-wide JSON policy. Use `--battle-options S_NNN=PATH` to override it for a battle. For example, `{"choiceRows":{"0.0.315":0},"holdUntil":2}` picks a dialogue choice and holds units through the second round according to the pilot policy.
- Repeat `--battle-fallback-options PATH` or `--battle-fallback-options S_NNN=PATH` to try up to five applicable policies after a defeat. The pilot tries them in command-line order until one wins. Each fallback replaces the primary policy, preserves the primary seed and starts from the same verified battle entry. An explicit battle plan, unfinished proposal, or fault stops the route without fallback. Each attempt has its own proposal and logs under the chapter directory. Only a winning proposal goes to Godot and Chrome for replay.
- Use `--pilot-jobs 3` to run up to three fallback policies together after the primary loses. The default is one and the maximum is four. The runner checks every result in the batch, selects the earliest winning policy in command-line order and stops before launching further batches. The native and browser checks still run in sequence.
- `--message-hold-ms` defaults to 600 for battle messages. Zero omits the hold. `--inspect-idle` passes `XINGAI_INSPECT_IDLE=1` to the subprocesses that support it.
- `--source` selects the original Godot checkout. It defaults to the sibling `xingai-godot` checkout.

Strict route records default to `<output>/strict/<build-id>/<batch>/<scenario>/`. Use `--evidence PATH` to write to a shared `PATH/<build-id>` tree that `xingai:report` reads. For example, `--evidence .xingai/evidence` uses the default central report location. With a custom location, pass `PATH/<build-id>` to `xingai:report -- --evidence`. Existing strict routes are protected. Use `--route-prefix NAME` to give a continuation or alternative route its own name. Prefixes start with a lowercase letter and contain only lowercase letters, digits, and hyphens.

Use a fresh output directory. The CLI verifies referenced artifact hashes and rejects existing output. To resume, use the last `verifiedEntry` in `summary.json` with a new output directory. The summary lists strict presentation gaps separately from input, state, or save divergence. A linked entry can coexist with open strict evidence. The command exits nonzero on a stopped route and records the failed phase and subprocess logs.

## Targeted battle commands

The pilot records a targeted ability as one command. An example from the S_060 capture throws item 201 at tile (9,15).

```json
{ "round": 1, "command": { "kind": "item", "id": 201, "cell": [9, 15] } }
```

Use `"kind":"strategy"` for a spell or `"kind":"skill"` for a targeted 武将技. Skill ID 0 is 重击. It uses the 必杀 menu and requires an occupied target in the single-unit picker. Family specials without a picker need a separate replay path. The native recorder checks the command menu, enabled row, selected cell, occupant and completed action. Chrome clicks the same three controls, records any scrolling, and measures row bounds, legal cells and visible highlights. The pairing step compares each physical click in order. A missing picker, a rejected action or a different target fails the comparison.

A spell can bring an enemy under player control. When the tape selects a slot above 59 the recorder checks the original manual selection rules across the full board. An extra move after acting is a second move command without a fresh unit selection.

The four-round S_060 exercise stops at the beginning of round five. It checks three throws and eight spells. It cannot establish a battle victory or a verified successor. To reproduce that exercise use `reference_next_battle` with the recorded [plan](../../.xingai/evidence/t28-glyph/abilities60/throw-plan.json) and the original [story tape](../../.xingai/evidence/t28-pursuit/route60d/chapter-01/story-godot/tape.json), then use `browser/connected-battle.mjs` with the [Web predecessor](../../.xingai/evidence/t28-pickers/r060/replay.json) and resulting battle tape.

## Verify a scripted return to the title

For a route ending at `op_6a`, the runner stops after the final story visit. A `terminal` result requires all story comparisons to pass. A `terminal_with_open_strict` result leaves the reported visits unresolved. Neither starts a battle pilot or creates a successor save.

The [R_116 example](../../.xingai/evidence/t28-map/end116/visit-3.json) begins with the [R_114 optional exit](../../.xingai/evidence/t28-map/road114b/skip/successor.json). It checks four visits to the same file. Godot records the final state before teardown, then checks that the stage has closed and the title is active. Chrome must reach the same instruction through its script, return to a visible title and open and close settings with physical clicks. Compare the [Godot frame](../../.xingai/evidence/t28-map/end116/native/terminal-title.png) and [Chrome frame](../../.xingai/evidence/t28-map/end116/chrome/terminal-title.png). The route leaves the S_114 victory open.

## Recheck recorded routes on another build

Use Node 24 and a fresh output directory. Serve the candidate build at the address passed to `--url`. The following example rechecks the pursuit and Lü Bu routes.

```sh
python3 -m tools.xingai.replay_regression \
  --baseline .xingai/evidence/t28-field/current.json \
  --build build/review-t28-speaker --url http://127.0.0.1:18868/ \
  --output .xingai/evidence/t28-speaker/check-routes \
  --scenario R_061 --scenario S_088 --jobs 2
```

Omit the scenario filters to run all matched connected groups. Each group starts with the recorded dual entry and native tape. The runner checks their hashes, captures a new Chrome story, and pairs each measured visit with its original Godot observations. The new Chrome save then seeds dependent battles. If a story fails, the group stops before its battles. Other groups continue. Each group writes `results.json` and retains its browser logs.

The replay count in `summary.json` includes alternate paths. Use `python3 -m tools.xingai.report --build BUILD` to count distinct matched scenarios. The opening checks and S_000 use independent capture tools. They appear in `separateChecks` and still need fresh verification. A successful group proves only the recorded path. A native change or a new branch needs a matching new Godot capture.

To repeat just `group-004`, replace the scenario filters with `--group 4` and use a fresh output directory. Group numbers are stable only for the same baseline report. Repeat the flag for additional groups.

Each visit uses the Godot capture recorded in its matched observations. Chrome repeats the recorded input tape. These paths may differ when a later native recording measured more windows for the same controls. Both receipts are checked before comparison.

Add `--metrics` to record story timing, frame intervals, save size and page heap in `story/chrome/metrics.json`. On macOS and Linux, `browserMemory` samples resident bytes for the launched Chrome process and its descendants every two seconds. This sum counts shared pages in each process and can exceed the physical memory in use. Check `complete`, `memoryError` and `heapError` before quoting a run.
