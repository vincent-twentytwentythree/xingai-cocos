# Scenario replay evidence

Use the [inventory batches](WORKLOAD.md) to assign scenario IDs. Report a match only when the original Godot game and the published Cocos Web build replay equivalent inputs from the recorded predecessor, produce matching state and visible checkpoints, and reach the same exit. The report covers the assigned scenarios and required routes. Track connected playthroughs and uncovered branches separately.

## Published opening result

Web build `a84b5ef8b04507f24e98510f682b94acc047f1067f37a9c8e734c9da962a36cf` matched all five opening files on the tested paths. This includes the normal campaign route through entry to S_000. The setup window size difference seen on T26 was fixed by including the border in the dialog dimensions. The older build results below document the investigation. Run the batch report against the current build for the latest counts.

The [latest report](../../.xingai/evidence/t28-roll/current.json) records 82 distinct matches. Alternate routes are listed separately below. Each battle used a 600 ms minimum hold on ready messages. Counts refer to the recorded schedule. Exceptions count groups where the original clipped the dialogue or its marker.

| Battle | Inputs | Random draws | Paired windows | Clipping exceptions |
| --- | ---: | ---: | ---: | ---: |
| [S_000](../../.xingai/evidence/t28-roll/pair-S_000-messages.json) | 286 | 1,938 | 142 | 21 |
| [S_067](../../.xingai/evidence/t28-roll/routes/group-020/battle-1/S_067-victory.json) | 276 | 2,767 | 141 | 16 |
| [S_002](../../.xingai/evidence/t28-roll/routes/group-003/battle-1/S_002-victory.json) | 207 | 1,685 | 157 | 18 |
| [S_003](../../.xingai/evidence/t28-roll/routes/group-006/battle-1/S_003-victory.json) | 222 | 1,145 | 32 | 4 |
| [S_004](../../.xingai/evidence/t28-roll/routes/group-009/battle-1/S_004-victory.json) | 465 | 1,926 | 63 | 3 |
| [S_005](../../.xingai/evidence/t28-roll/routes/group-010/battle-1/S_005-victory.json) | 182 | 844 | 61 | 11 |
| [S_006](../../.xingai/evidence/t28-roll/routes/group-011/battle-1/S_006-victory.json) | 176 | 781 | 78 | 23 |
| [S_093](../../.xingai/evidence/t28-roll/routes/group-029/battle-1/S_093-victory.json) | 104 | 1,412 | 202 | 50 |
| [S_028](../../.xingai/evidence/t28-roll/routes/group-013/battle-1/S_028-victory.json) | 316 | 3,796 | 149 | 2 |
| [S_072](../../.xingai/evidence/t28-roll/routes/group-002/battle-1/S_072-victory.json) | 63 | 1,679 | 41 | 1 |
| [S_067 after escape](../../.xingai/evidence/t28-roll/routes/group-001/battle-1/S_067-after-escape.json) | 244 | 2,755 | 144 | 20 |
| [S_002 after escape](../../.xingai/evidence/t28-roll/routes/group-004/battle-1/S_002-after-escape.json) | 178 | 3,689 | 155 | 16 |
| [S_003 alternate](../../.xingai/evidence/t28-roll/routes/group-005/battle-1/S_003-after-escape.json) | 220 | 1,144 | 33 | 4 |
| [S_058](../../.xingai/evidence/t28-roll/routes/group-015/battle-1/S_058-victory.json) | 337 | 2,567 | 115 | 7 |
| [S_081 retreat](../../.xingai/evidence/t28-roll/routes/group-000/battle-1/S_081-retreat.json) | 98 | 1,792 | 129 | 23 |
| [S_081 southeast camp](../../.xingai/evidence/t28-roll/routes/group-000/battle-2/S_081-southeast.json) | 97 | 2,396 | 147 | 20 |
| [S_084](../../.xingai/evidence/t28-roll/routes/group-024/battle-1/S_084-victory.json) | 90 | 995 | 87 | 4 |
| [S_085](../../.xingai/evidence/t28-roll/routes/group-025/battle-1/S_085-victory.json) | 48 | 408 | 77 | 5 |
| [S_076](../../.xingai/evidence/t28-roll/routes/group-023/battle-1/S_076-victory.json) | 22 | 144 | 71 | 8 |
| [S_086](../../.xingai/evidence/t28-roll/routes/group-021/battle-1/S_086-victory.json) | 122 | 1,395 | 141 | 10 |
| [S_110](../../.xingai/evidence/t28-roll/routes/group-036/battle-1/S_110-victory.json) | 135 | 3,588 | 98 | 4 |
| [S_101](../../.xingai/evidence/t28-roll/routes/group-033/battle-1/S_101-victory.json) | 423 | 4,761 | 184 | 17 |
| [S_107](../../.xingai/evidence/t28-roll/routes/group-034/battle-1/S_107-city-spectator.json) | 5 | 372,102 | 293 | 22 |
| [S_088](../../.xingai/evidence/t28-roll/routes/group-028/battle-1/S_088-road88b-victory-01.json) | 134 | 1,293 | 106 | 5 |
| [S_003 pursuit](../../.xingai/evidence/t28-roll/routes/group-007/battle-1/S_003-pursuit-li-ru.json) | 183 | 869 | 22 | 1 |
| [S_068](../../.xingai/evidence/t28-roll/routes/group-019/battle-1/S_068-road88b-victory-02.json) | 49 | 674 | 134 | 35 |
| [S_061](../../.xingai/evidence/t28-roll/routes/group-016/battle-1/S_061-changan-dong-zhuo-duel.json) | 317 | 4,440 | 207 | 26 |
| [S_112](../../.xingai/evidence/t28-roll/resume/group-041/battle-1/S_112-market-rescue.json) | 184 | 4,156 | 164 | 31 |
| [S_116](../../.xingai/evidence/t28-roll/end117/chapter-01/battle-strict.stdout.log) | 16 | 5,107 | 116 | 9 |
| [S_124](../../.xingai/evidence/t28-roll/road124/chapter-01/battle-strict.stdout.log) | 105 | 2,460 | 108 | 8 |
| [S_070](../../.xingai/evidence/t28-roll/east84/chapter-01/battle-strict.stdout.log) | 79 | 586 | 57 | 3 |
| [S_083](../../.xingai/evidence/t28-roll/river83/chapter-01/battle-strict.stdout.log) | 126 | 1,330 | 99 | 9 |
| [S_078](../../.xingai/evidence/t28-roll/east71/chapter-01/battle-strict.stdout.log) | 121 | 3,253 | 127 | 3 |

Both S_081 routes reproduce the eight camera steps between acknowledging the reward and the next dialogue. The previous build advanced only seven. The S_084 recorder now captures the two player spell casts when the generator first executes. The caster faces the selected tile at dispatch. The comparison retains target coordinates for spells and items and checks each physical click.

The original and Cocos now show 重击 before physical damage in both follow-up battles after S_072. On S_058 the camera follows the animated retreat before revival. All 63 S_004 windows matched.

In S_028, the dialogue frames that began at y=697 and y=481 in Godot are readable at y=217 and y=169. In S_072 the frame that began at y=-183 now starts at y=97. Each linked record points to the original and adjusted portrait, frame and marker bounds in its visibility observations.

R_072 can [enter S_072 directly](../../.xingai/evidence/t28-roll/routes/group-002/story/R_072-optional.json) by selecting the optional mission. Godot must record the script jump, matching exit index and successor autosave before the battle starts. Neither engine opens the deployment picker on that path. The escape returns through [R_073](../../.xingai/evidence/t28-roll/routes/group-001/story/R_073-escape.json) to [R_001](../../.xingai/evidence/t28-roll/routes/group-001/story/R_001-escape.json). Check the three shop greeting values at scene 6, section 0, instruction 84 as well as the final save.

S_093 pans while opening dialogue. The camera used to position the window now advances by the scripted movement and pose durations, including when fast-forward shortens the animation. Native dialogue paint origins in the comparison trace use Chrome’s 1/64 CSS pixel layout grid. A [browser probe](../../.xingai/evidence/t28-pose/chrome-layout.json) measured 13 offsets. The original measurements remain in the source captures. Window sizes and click targets remain exact.

The camp route separately verifies the [automatic R_004 redirect](../../.xingai/evidence/t28-roll/routes/group-009/story/R_004-connected-00.json), [R_062](../../.xingai/evidence/t28-roll/routes/group-009/story/R_062-connected-01.json) and [return to R_004](../../.xingai/evidence/t28-roll/routes/group-009/story/R_004-connected-02.json). The [R_093 alternate](../../.xingai/evidence/t28-roll/routes/group-029/story/R_093-dream.json) includes three-portrait lines, both panel bounds and the clickable target. In the recorded camp the selected person is 157.

### Map picture timing

Godot advances each active map picture from wall-clock readings. The frame and loop count are part of the save. On S_096 the first comparison found 13 different frame bytes, even though all 569 battle commands and random draws agreed. The [original comparison](../../.xingai/evidence/t28-pan/win96/chapter-01/battle-strict.stdout.log) remains blocked.

The isolated Godot probe now records the millisecond argument to each picture timer call, grouped by slot and command position. The Chrome runner supplies these times to the Cocos animation clock. Cocos computes the frame, loop count, position and opacity from its own records. The runner delivers each batch before the corresponding command. It delivers any final batch before the last input because that input can close the scene immediately. This checks the saved animation state at the boundaries. It cannot establish simultaneous frame display during a command. Interactive play uses the browser clock.

The comparison checks the recorded times against the native trace, verifies delivery counts per slot and continues to compare the entire saved memory. Clock inputs are retained at every sampling level. The [one-round diagnostic](../../.xingai/evidence/t28-pictures/sample96/inspect/ready-audit.json) paired 136 windows across 23 commands. It stopped at the next player turn and has no victory evidence.

### Approved visibility exception

The Web replay on build `7088fc76` paired all 142 S_000 window groups. All text, speakers and advances matched on that replay. Twenty groups required readability adjustments. Thirteen had a clipped or off-screen portrait or frame. A speaker with no deployed unit can move only by the minimum offset required to keep both portrait and frame visible. In seven others, only the 24 × 24 speaker marker was clipped. For these seven, the comparator requires the nearest visible edge and unchanged portrait and frame positions. The [raw window report](../../.xingai/evidence/t28-state-final/comparison.json) retains 12 other placement differences as failures.

On 26 December the user approved readable battle dialogue where the original can open a window off-screen. Keep raw measurements for both engines, including the camera position. Compare the text, speaker, options and action first. Require the actual Cocos portrait, text, buttons and speaker mark to be visible. Document any placement correction needed for readability alongside the original bounds. The exception does not apply to missing dialogue, a different choice, altered play state or unrelated controls. See the [source defect and screenshots](../PROGRESS.md#approved-battle-dialogue-exception--26-december-2026).

In S_113 scene 0, section 0, instruction 251 the original 24 × 24 speaker mark opens at (173, −42). Moving it to (173, 0) puts it over the portrait. The approved readability adjustment moves it to the closest unobstructed point along the top edge, (192, 0). The comparison requires that exact position, the original portrait at (72, 9) and text frame at (192, 33). It still rejects occlusion, a more distant position, or shifting either frame. [Regression tests](../../tools/xingai/test_compare_battle_windows.py) cover the conflicting positions.

S_062 scene 0, section 0, instruction 380 uses the same nearest unobstructed edge rule during a camera pan. In the [Chrome layout check](../../.xingai/evidence/t28-choice/layout62/chrome.json), the fractional position (443.851837, 0) appeared at (443.84375, 0). The comparator accepts the exact positions or the same 1/64 CSS pixel projection for the entire group. Box sizes must remain exact. Shifting a single box by another layout unit fails the test. The [rechecked S_062 result](../../.xingai/evidence/t28-choice/layout62/battle-strict.json) uses the original 142 commands from the S_060 pursuit transition.

The three-person dialogue in S_119 at 0.0.247 uses a 192 × 272 portrait at (224, 180) and a 600 × 84 text frame at (20, 452). The bottom 56 pixels fall outside the 640 × 480 viewport. Cocos moves the entire group up 56 pixels, so the frame ends at y=480. The comparison requires the original portrait order, sizes and horizontal positions, matching cameras, visible textures and the same advance control. Story dialogue stays at y=84.

## Identify and compare

```sh
npm run xingai:report -- --identify-build
npm run xingai:compare -- --batch opening
npm run xingai:compare -- --scenario R_000
npm run xingai:report
```

`--build` selects the actual exported Creator Web directory, which defaults to `build/xingai-web`. The build ID is the SHA-256 of the sorted, compact JSON mapping of relative build file paths to their SHA-256 hashes. Rebuilding or changing a build file changes the ID. The tool resolves the packaged boot and script catalog, checks the boot generation against the inventory, and checks the selected scenario bytes in their shipped shards. `--inventory` defaults to `.xingai/inventory.json`.

`xingai:report` without a selection and `xingai:compare -- --all` cover all inventory rows. Both tools emit JSON and exit with 0 when every selected row matches, 1 when evidence remains blocked or differs, or 2 for an invalid inventory, build or argument. The two-positional-trace comparator remains available for diagnostics.

Opening requires `accept` and `decline` for `R_000`, `R_001` and `R_150`, `accept` for `R_107`, and `decline` for `R_110`. Other scenarios require at least one route. Plan additional required routes independently of the capture with `--route-plan paths.json`, a JSON object such as `{"R_110":["decline-random"]}`. Commit the acceptance plan to the batch before running the captures. Report unverified branches in `uncoveredBranches`.

## Files for each scenario

```text
.xingai/evidence/<build-id>/<batch>/<scenario-id>/
  record.json
  <route-name>/
    entry.json
    predecessor.json       # Scenario predecessor
    predecessor.save       # Verified save predecessor, replaces predecessor.json
    reference.json         # Godot trace
    replay.json            # Cocos trace from the identified Web export
```

`--evidence` overrides the directory at the `<build-id>` level, for example when reviewing a separate trial. Keep report output and supporting notes outside the batch directories. Scenario and source key come from the inventory. Use one record per scenario and one record entry per distinct route. Route names start with a lowercase letter and use lowercase letters, digits and hyphens.

A version 1 `record.json` declares the scenario, raw source fingerprint, build identity and route results. Copy the SHA-256 from `inventory.files[key].sha256`.

```json
{
  "version": 1,
  "id": "R_000",
  "key": "scripts/R_000.json",
  "sha256": "<inventory file SHA-256>",
  "inventoryDigest": "<inventory digest>",
  "buildId": "<identified Web artifact SHA-256>",
  "routes": [
    {
      "name": "accept",
      "status": "complete",
      "reproduction": "Start New Game, advance to the opening choice, and take its first option.",
      "uncoveredBranches": []
    }
  ]
}
```

Declare a recorded gap with a route entry such as `{"name":"decline","status":"blocked","reproduction":"Replay the decline path from New Game.","firstMismatch":{"reason":"missing_replay_exit","detail":"The replay stopped on the last dialogue."}}`. Include the exact location, observed and expected behavior, and paths to available captures when known. A blocked route can omit the route files. A complete route is compared before any result is assigned. The comparator reports the first differing checkpoint and field, including scenario, scene, section and instruction when present.

## Entry fixture and traces

An `entry.json` contains the capture provenance and the normalized snapshot used by both runs.

```json
{
  "predecessor": {
    "kind": "scenario",
    "scenario": "<inventory predecessor ID>",
    "capture": "<reference run and checkpoint locator>",
    "sha256": "<predecessor artifact SHA-256>"
  },
  "initialState": {
    "gold": 0,
    "flags": {},
    "party": []
  }
}
```

For a scenario predecessor, `predecessor.json` records `scenario`, `destination` and a nonempty outgoing `state` from the original. Retain the transition and record its actual result in the entry snapshot. For a verified original save, use `kind: "verified_save"`, give its recorded scenario and hash the actual `predecessor.save`. Describe where the save came from and how its load was verified in `capture`. `R_000` can use `{"kind":"new_game","capture":"<title selection capture locator>"}` without a predecessor file. Record the actual starting state in every case.

Use the existing normalized version 1 trace envelope for `reference.json` and `replay.json`. Each trace supplies these fields.

| Field | Required observation |
| --- | --- |
| `sourceRevision`, `inventoryDigest`, `route` | The actual original revision, inventory fingerprint and route name. |
| `buildId` | Required on the Cocos replay. Compute it from the exact Web export used for capture. |
| `entryFixtureSha256`, `initialState` | Hash of the exact `entry.json` bytes and the independently observed entry state. |
| `inputs` | Ordered tape of actual inputs, each with a zero-based integer `ordinal`, an `action` and the action's arguments or click coordinates. Use an empty array for a genuine input-free scenario. |
| `randomSource`, `randomDrawCount` | Random generator `algorithm`, its `initialState` and the number of observed draws. Use count zero when no draws occurred. |
| `options`, `forcedSkips`, `runtimeFaults` | Actual run options and all bypasses or faults. Use empty arrays for a clean run. |
| `checkpoints` | Ordered normalized events with `kind`, `scenario`, `scene`, `section`, `instruction` and `data`. The final three location fields can be null when inapplicable. |

Use one scenario segment per pair of traces. Its first checkpoint is `scenario` with `data.index` from the inventory. Its last checkpoint is `exit` with either `{"nextScenario":"R_001"}` or `{"terminal":"<observed terminal state>"}`. A destination entry alone is insufficient evidence for that destination's exit.

Record the selected `section` checkpoints, semantic `state` snapshots with `data.checkpoint` and `data.state`, and `visible` checks with `data.check`, a two-integer `data.viewport` and nonempty `data.observed`. Include relevant text, interactions, geometry and hit targets in the visible observations. Put screenshots or measurement notes next to the traces as supporting evidence and compare normalized measurements in the trace. Compare sections, grants, waits and choices as they occur. Include party and inventory state, flags, resources, units, turn and phase, objectives, save/load state and results where relevant. Emit every observed `random` draw in order with `data.ordinal` and `data.value`. The comparator uses exact semantic values, with JSON numbers compared by value.

Record unsupported operations, missing resources, timeouts and any forced success, skips, retries or aftermath as runtime faults or forced skips. Leave an affected route blocked. Keep diagnostic runs that use autoplay shortcuts outside acceptance evidence.

## T27 opening trial

The existing Godot player traces have entry and exit states for `R_000`, `R_001` and `R_150` on both branches. The T26 browser campaign summary confirms those entries and the entries into `R_107` and `R_110`. The first gap is the build-bound Cocos replay trace for `R_000`, including paired state, visible and exit checkpoints. The Godot opening captures stop before the exits of `R_107` and `R_110`.

The trial recorded five blocked scenarios across eight route records, with zero matches or divergences. The two commands returned exit 1 and identical JSON in `.xingai/t27/opening-report.json` and `.xingai/t27/opening-compare.json`. The trial records link the existing captures and leave the default build-specific evidence directory ready for T28.

## T28 silent opening scenarios

Both reports matched accept and decline on build `b1837d068f16e825290843becaaee5667d17ec7919ac4e3f64802a969268fac2`. Each route matched 47 body instruction sites in `R_000` and 12,000 in `R_001`, with one selected section and byte-identical entry and exit save ranges, heap and pages in each file. The exits led to `R_001` and `R_150`, respectively. The visibility check compares zero player interactions using the Godot text, input, grant and choice observations and the Chrome session waits and DOM panels. Viewports are expressed in logical game pixels.

Raw observations from the silent-scenario run are under `.xingai/t28/chrome/`.

## T28 interactive opening scenario `R_150`

Run the Web export on port 18765 with `npm run play`, then capture both games. Use a fresh Godot output directory for each capture and pass it to the pairing command with `--reference`.

```sh
python3 tools/xingai/reference.py --player --output .xingai/t28/godot-r150
XINGAI_BROWSER_OUTPUT=.xingai/t28/chrome-r150-recheck node tools/xingai/browser/opening-evidence.mjs
python3 -m tools.xingai.opening_evidence --chrome .xingai/t28/chrome-r150-recheck
npm run xingai:report -- --scenario R_150
npm run xingai:report -- --batch opening
```

Both routes matched on build `b1837d068f16e825290843becaaee5667d17ec7919ac4e3f64802a969268fac2`. The Godot probe ran in a disposable project and profile. The pairing command checks its original events against `.xingai/reference/player/{accept,decline}/trace.json` before using the added wait and window measurements. Chrome verified the served bundles against the selected Web export. Raw measurements are under `.xingai/t28/godot-r150/` and `.xingai/t28/chrome-r150-paired/`.

| Route | Choices, counting from 1 | Instruction and section checkpoints | Player waits | Mouse clicks | Destination |
| --- | --- | ---: | ---: | ---: | --- |
| Accept | 1, play the training route | 285 | 9 | 15 | `R_107` |
| Decline | 2, 1, 1, decline training, take the attack item, watch the preview | 322 | 18 | 28 | `R_110` |

Each wait pairs its script site, text or options, and the fully displayed window. Measurements include the 640×480 logical viewport, window rectangles, clickable row or advance bounds, and the target reached by the click. The input tape includes separate reveal and advance clicks for dialogue and captions. The grant and choice checkpoints compare the saved ranges, heap and pages byte for byte, with the chosen option and the resulting choice register recorded separately. The entry and exit snapshots also matched.

## T28 camp sortie in `R_107`

The accept route starts at New Game, takes the first opening choice, advances to camp, and clicks 出征. In the original, the toolbar click selects the forced member 157 and opens no roster window. The six setup rows are 7, 7, 2, 2, 2 and 1. Both runs reach `S_107` after those inputs. The pair includes 176 executed instructions, four selected sections, 21 waits and 36 clicks with zero RNG draws. The saved ranges, heap and pages match byte for byte at entry, sortie, all six setup choices and exit.

Build `b1837d068f16e825290843becaaee5667d17ec7919ac4e3f64802a969268fac2` first differs at checkpoint 117, scene 3, section 0, instruction 30. The original setup dialog is 244×180 and the Web dialog is 246×182 at the same origin. At instruction 60 the respective dimensions are 316×180 and 318×182. The dialog text, clickable rows and confirm button bounds match at both sites. The batch has three matches, one difference and one blocked scenario. The missing paired exit is `R_110` on decline.

The verified original is archived under `.xingai/t28/godot-r107-idle/` and can be reused when pairing against another Web export. The paired Chrome capture is under `.xingai/t28/chrome-r107-idle/`. The report and opening comparison are in `.xingai/t28/report-r107-idle.log` and `.xingai/t28/compare-opening-r107.log`.

With the Web export served by `npm run play` on port 18765, use a fresh Chrome capture directory for each invocation. Pair the opening captures for `R_000`, `R_001` and `R_150`, then pair `R_107`.

```sh
XINGAI_BROWSER_OUTPUT=.xingai/t28/chrome-opening-recheck node tools/xingai/browser/opening-evidence.mjs
XINGAI_BROWSER_OUTPUT=.xingai/t28/chrome-r107-recheck node tools/xingai/browser/opening-evidence.mjs R_107
python3 -m tools.xingai.opening_evidence --chrome .xingai/t28/chrome-opening-recheck
python3 -m tools.xingai.opening_evidence --scenario R_107 --reference .xingai/t28/godot-r107-idle --chrome .xingai/t28/chrome-r107-recheck
npm run xingai:report -- --batch opening
```

To record a fresh original run, add `--scenario R_107` to the player reference command and choose a new output directory. The route is defined in `tools/xingai/story-replays.json`.

## T28 preview exit in `R_110`

From New Game, choose rows 2, 1 and 1 to decline training, take the attack item and watch the preview. Advance the preview and select row 2, 我要回正傳, at scene 1, section 0, instruction 252. Both engines exited `R_110` and entered `R_150` at scenario index 300. The route into 趙雲歪傳, including the market and gambling branches, remains uncovered.

Build `e120033822131299f0ad7049741fda052bed868530c264f2f5b3166dc067dcfc` matched 472 instructions, two sections, 65 waits and windows, and 120 clicks inside `R_110`. The auto-advancing caption at instruction 161 matched the visible band and text after its reveal click. Entry, choice and exit save ranges, heap and pages matched byte for byte with zero RNG draws.

The archived Godot and Chrome captures are under `.xingai/evidence/t28-forest/godot-passive/` and `.xingai/evidence/t28-forest/chrome-passive/`. To recapture on the published game at port 18765, choose fresh output directories.

```sh
published_build=build/xingai-web
python3 tools/xingai/reference.py --player --scenario R_110 --output .xingai/t28/godot-r110-recheck
XINGAI_BROWSER_URL=http://127.0.0.1:18765/ XINGAI_WEB_BUILD="$published_build" \
  XINGAI_BROWSER_OUTPUT=.xingai/t28/chrome-r110-recheck node tools/xingai/browser/opening-evidence.mjs R_110
python3 -m tools.xingai.opening_evidence --scenario R_110 --build "$published_build" \
  --reference .xingai/t28/godot-r110-recheck --chrome .xingai/t28/chrome-r110-recheck
npm run xingai:report -- --scenario R_110 --build "$published_build"
```

## T28 main route from `R_150` to `S_000`

From New Game, choose rows 2, 1, 2, 2, 2, 1, 1, 2, 2, 1 and 2. Decline training, take the attack item, bypass the preview and prologue, decline mod information, accept the items, start at level 3, disable charge mode, choose 似乎言之过早, select 我要打本關, and decline increased difficulty.

Build `e120033822131299f0ad7049741fda052bed868530c264f2f5b3166dc067dcfc` matched 516 instructions, four sections, 89 waits and windows, and 156 clicks in `R_150`. Godot reproduced the route twice with zero RNG draws. Both engines entered `S_000` with identical saved ranges, heap and pages. The original exit and entry fixture is archived under the build's `battle-08/S_000/main/` evidence directory. The raw inputs and captures are under `.xingai/evidence/t28-main/`. The capture ends at battle entry.

```sh
published_build=build/xingai-web
python3 tools/xingai/reference.py --player --scenario R_150 --output .xingai/t28/godot-r150-main-recheck
XINGAI_BROWSER_URL=http://127.0.0.1:18765/ XINGAI_WEB_BUILD="$published_build" \
  XINGAI_BROWSER_OUTPUT=.xingai/t28/chrome-r150-main-recheck node tools/xingai/browser/opening-evidence.mjs R_150
python3 -m tools.xingai.opening_evidence --scenario R_150 --build "$published_build" \
  --reference .xingai/t28/godot-r150-main-recheck --chrome .xingai/t28/chrome-r150-main-recheck
npm run xingai:report -- --batch opening --build "$published_build"
```

## Earlier S_000 window diagnostics before the popup and objective fixes

The measured Godot and Chrome replays reached the round-10 victory and the same R_001 entry. The window comparison diverged. It paired 119 window groups by site and occurrence, including the battle objective. The result archives 142 original ready windows and 120 Chrome ready windows, including the objective pages.

The original makes its first dialogue at scene 0, section 0, instruction 108 with the camera at (0, 0). The portrait stays at (456, 625) after the camera settles at (0, 480). Chrome places it at (456, 145), with the loaded portrait, mark, text and speaker glyphs inside the viewport. The click reaches the full-viewport advance surface, which both engines implement as a transparent control. The comparison records this and 11 further readable placements under the approved visibility exception.

At instruction 119 the original dialogue is fully visible. The original mark and portrait start at (557, 220) and (416, 97), with the sampled camera at (130, 480). In Chrome they start at (317, 222) and (464, 97), with the camera at (280, 480). This is the first geometry difference outside the visibility exception. Six other Chrome dialogue observations recorded unpainted art at the ready click. The report preserves each art rectangle and texture observation.

The original displays its objective in one 624×211 window. Chrome presents the same lines in two 624×148 pages with two advances. The strategy names originate in standalone Godot windows and share the last EEX site recorded during battle turns. Cocos presents strategy names as floating text during the cast animation. Those 14 windows are recorded as a presentation difference. Nine original critical-hit lines share the same inherited site and have their own dialogue wait and advance. Chrome has no corresponding dialogue waits on this tape.

The measured report is in `.xingai/evidence/t28-window-comparison/final.json`. It keeps both engines' raw bounds, camera, text and input measurements. For another capture, use a fresh directory and set `XINGAI_WEB_BUILD` to the Web export served at the selected URL.

```sh
tape=.xingai/reference-main-victory-01/tape.json
baseline=.xingai/reference-main-victory-01/trace-1.jsonl
output=.xingai/evidence/t28-windows-recheck
python3 tools/xingai/reference_battle.py --tape "$tape" --repeat 1 --visibility-evidence --output "$output/godot"
XINGAI_WEB_BUILD=build/xingai-web XINGAI_BROWSER_OUTPUT="$output/chrome" \
  node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --main-battle --battle-tape="$tape"
python3 -m tools.xingai.compare_battle_windows --baseline "$baseline" \
  --godot "$output/godot/trace-1.jsonl" --chrome "$output/chrome/main-battle.json" \
  --output "$output/comparison.json"
```

The comparator exits 1 when the windows diverge or a required measurement is missing. Use the battle replay comparison for play state and RNG and the campaign report for scenario coverage.

## T28 paired S_000 battle evidence

Build `afa43cd5ebe00051a738456d8c432857c78141086a58f982af4df8dc5716f1b6` replayed the verified `R_150` main route into `S_000`. The repeated Godot baseline and actual Chrome capture agree on entry memory, 265 selected sections, the order and values of 1,938 consumed RNG draws, 12 observed battle commands, the player input rounds and the round-10 victory into `R_001` at index 2.

The first measured window difference is at scene 1, section 30, instruction 0. The original portrait starts at (376, 169) with the camera at approximately (250.34, 464.99). Chrome starts the portrait at (464, 97) with the camera at (232, 480). The window report records this and 12 further geometry differences. At the battle exit and successor entry, Godot saves `0a09` at `0x497ff5` and Chrome saves `0000`. Two sparse pages also differ at both boundaries.

The paired capture now includes ordered instruction occurrences from the original VM and the loaded Chrome VM. Each occurrence records scene, section, block, instruction index and opcode. The comparison also checks byte offsets where the supplied original script includes them. Chrome verifies the loaded JS, JSON and binary files against the selected export, including the script catalog and the shards needed for the route. The route directory retains the trace envelopes, `battle-comparison.json`, raw window measurements in `window-comparison.json` and byte differences at all three boundaries.

The T28 state-final capture matched all 3,725,286 ordered instruction occurrences and verified 143 loaded file digests. The pairing still fails on dialogue geometry at scene 1, section 30, instruction 0. See the [state-final pair result](../../.xingai/evidence/t28-state-final/pair-S_000-instructions.json).

Use the repeated Godot baseline, a fresh pair of instrumented Godot runs and a new Chrome capture. The example uses the existing T28 export and server. For a different export, regenerate the same-build `R_150` main fixture using the opening capture above.

```sh
capture=.xingai/evidence/t28-state-final
baseline=.xingai/reference-main-victory-01
tape="$baseline/tape.json"
build="$(cat "$capture/isolated-path")/build/xingai-web"
python3 tools/xingai/reference_battle.py --tape "$tape" --visibility-evidence \
  --output "$capture/godot-instructions"
XINGAI_WEB_BUILD="$build" XINGAI_BROWSER_OUTPUT="$capture/instructions" \
  node tools/xingai/browser/campaign.mjs http://127.0.0.1:18833/ --main-battle --battle-tape="$tape"
python3 -m tools.xingai.battle_evidence --reference "$baseline" \
  --godot-windows "$capture/godot-instructions" --chrome "$capture/instructions" --build "$build"
npm run xingai:report -- --scenario S_000 --build "$build"
```

Use fresh output directories when rerunning either probe. The pairing checks that both instrumented Godot traces are identical and that their underlying events agree with the archived baseline. The pairing exits 1 for measured differences or a remaining evidence gap, and 2 if the evidence fails validation. Unresolved window differences fail the route.

## T28 S_000 dialogue reading replay

The rapid replay in `.xingai/evidence/t28-camera/comparison.json` recorded eight window position differences. The reading replay uses the same victory tape with a 600 ms minimum wall-clock hold from the first observed ready state to the real advance click. This exceeds the original camera scroll's 450 ms maximum. The hold applies to battle dialogue pages, including critical-hit dialogue. Reveal clicks, objective pages, choices, popups and tactical commands use the original input path and timing.

Each probe records monotonic ready and click timestamps, actual elapsed milliseconds and the camera sampled at readiness. After the hold, the probes sample the window again and click its advance control. The pairing rejects missing, misplaced or inconsistent timing samples. It checks native state and executed instructions against the baseline, compares repeated Godot geometry exactly, and records any native window positions that changed from the rapid replay. The usual cross-engine text, hit, visibility and geometry checks also apply. The timed report is written alongside the captures in `reading-pair-600ms`.

The archived 600 ms replay in `.xingai/evidence/t28-camera/reading-pair-600ms` paired 142 windows and verified 123 timed dialogue advances per engine. Its remaining window difference was at scene 1, section 24, instruction 1. Both cameras read (0, 360) after the hold. The original mark and portrait start at (213, 198) and (504, 73), while Chrome's start at (213, 150) and (504, 201).

The pairing command writes a separate `main-timed-600ms` route under the build's `battle-08/S_000` evidence directory. The rapid run retains its own `main` record. The timed route requires the same-build opening fixture, repeated Godot runs, verified loaded Chrome resources, observed entry and exit, and all existing instruction, RNG, tactical, memory and window checks. It also runs the strict report comparison on the two envelopes.

Each envelope retains the captured `rawInputs`, with original ordinals and coordinates, alongside the comparable `inputs` tape. The comparable tape includes reveal and advance clicks, choices, movement, and requests and confirmations to end a phase. Godot right-clicks an empty map cell to open its context menu before choosing End Phase. Cocos has a direct End Phase button. The Godot menu clicks and the Cocos F key remain in the raw logs and are identified in `physicalInputs`. The F key enables battle animation fast-forward, which is recorded in the Cocos run options. Other inputs need an observed command or window action.

The envelopes keep `rawWindows` for each engine, including click-time camera, timing samples, original bounds and approved readability corrections with their reasons. The visible checkpoints compare the observed values using the measured one-pixel tolerance and apply approved corrections to dialogue bounds only. Camera measurements when a page first becomes ready can occur at different points in the scroll. Those measurements remain attached to their monotonic timestamps. A camera difference at the advance click outside the one-pixel tolerance blocks the timed route, including for a strategy popup whose bounds match.

The fresh capture in `.xingai/evidence/t28-focus` paired all 142 windows, verified 123 timed dialogue advances per engine and aligned 286 semantic inputs from 294 Godot and 287 Chrome input events. It agreed on 3,725,286 instructions, 1,938 RNG draws, 12 tactical commands, the round-10 victory into `R_001` and all three memory boundaries. Three strategy popups still have click-time camera differences. The first occurs at scene 1, section 0, instruction 2209, where Godot reads (232, 342) and Chrome reads approximately (232, 314.61).

```sh
capture=.xingai/evidence/t28-focus
baseline=.xingai/reference-main-victory-01
tape="$baseline/tape.json"
build="$(cat "$capture/isolated-path")/build/xingai-web"
python3 tools/xingai/reference_battle.py --tape "$tape" --visibility-evidence \
  --dialogue-hold-ms 600 --output "$capture/godot-reading"
XINGAI_WEB_BUILD="$build" XINGAI_BROWSER_OUTPUT="$capture/chrome-reading" \
  node tools/xingai/browser/campaign.mjs http://127.0.0.1:18834/ --main-battle \
  --battle-tape="$tape" --dialogue-hold-ms=600
python3 -m tools.xingai.battle_evidence --reference "$baseline" \
  --godot-windows "$capture/godot-reading" --chrome "$capture/chrome-reading" \
  --build "$build" --dialogue-hold-ms 600
```

#### All battle messages

The `main-messages-600ms` route applies the same 600 ms wall-clock minimum to every ready text advance in `S_000`, including the objective, ordinary and critical dialogue, strategy names, narration and grants. A reveal click still uses its usual timing. Each probe captures the camera on readiness and immediately before sending the real advance click. The simulation continues during the hold. Godot's capture uses a 30 FPS cap with real-time deltas so the wall-clock hold can complete within the original message timeout.

The pairing checks the timing and click camera of every ready text page alongside the existing strict comparisons. The raw windows and inputs preserve both camera samples and the actual elapsed hold. The immediate replay and the dialogue-only replay remain available under their original routes.

The `t28-focus` capture paired all 142 windows, including the 14 strategy popups, with no geometry differences or evidence gaps. The minimum holds were 600.22 ms and 600.33 ms in the two Godot replays and 604.74 ms in Chrome. The strict report matched `main-messages-600ms` across 286 semantic inputs, 3,725,286 instructions, 1,938 RNG draws, 12 tactical commands and all three memory boundaries. Both engines reached the round-10 victory and entered `R_001`. The per-route report is in `.xingai/evidence/t28-focus/report-S_000-messages.json`.

```sh
capture=.xingai/evidence/t28-focus
baseline=.xingai/reference-main-victory-01
tape="$baseline/tape.json"
build="$(cat "$capture/isolated-path")/build/xingai-web"
python3 tools/xingai/reference_battle.py --tape "$tape" --visibility-evidence \
  --message-hold-ms 600 --output "$capture/godot-messages"
XINGAI_WEB_BUILD="$build" XINGAI_BROWSER_OUTPUT="$capture/chrome-messages" \
  node tools/xingai/browser/campaign.mjs http://127.0.0.1:18835/ --main-battle \
  --battle-tape="$tape" --message-hold-ms=600
python3 -m tools.xingai.battle_evidence --reference "$baseline" \
  --godot-windows "$capture/godot-messages" --chrome "$capture/chrome-messages" \
  --build "$build" --message-hold-ms 600
```

## T28 second R_001 entry checkpoint

The S_000 victory route reaches `R_001` twice. The checkpoint in this run belongs to the visit after `R_000 → R_001 → R_150 → S_000`. In its disposable project, Godot copies the autosave body and summary immediately after the normal stage-entry autosave call. In Chrome, the capture observes the return value of the live session checkpoint method as the save controller handles the entry. Each tool keeps its own save format. The paired entry retains the verified predecessor traces, export identity, save hashes and entry memory fingerprint.

Use fresh output directories and the existing T28 focus export on port 18835.

```sh
capture=.xingai/evidence/t28-connected
focus=.xingai/evidence/t28-focus
tape=.xingai/reference-main-victory-01/tape.json
build="$(cat "$focus/isolated-path")/build/xingai-web"
python3 tools/xingai/reference_battle.py --repeat 1 --tape "$tape" \
  --capture-successor-save --output "$capture/godot"
XINGAI_WEB_BUILD="$build" XINGAI_BROWSER_OUTPUT="$capture/chrome" \
  node tools/xingai/browser/campaign.mjs http://127.0.0.1:18835/ --main-battle \
  --battle-tape="$tape" --capture-successor-save
python3 -m tools.xingai.connected_evidence --godot "$capture/godot" --chrome "$capture/chrome" \
  --focus "$focus" --build "$build" --output "$capture/entry.json"
```

The verifier checks the native bodies against the continuous replays. The saves share the entry party, gold, RNG seed, saved ranges, heap and sparse pages. The first playable input matches the verified visit's dialogue at scene 1, section 0, instruction 48. The manifest gives a later replay the original files and expected first input for cold-load verification.

### T28 native story replay from the second R_001 entry

Run the isolated Godot replay with a fresh output directory. The source checkout defaults to
`../xingai-godot`. The title load button and **继续游戏** read the original, hashed autosave in
a disposable profile. The probe verifies the loaded state and the dialogue at scene 1, section 0,
instruction 48 before playing the story.

```sh
entry=.xingai/evidence/t28-connected/entry.json
out=.xingai/evidence/t28-onward/godot
python3 -m tools.xingai.reference_story --entry "$entry" --output "$out/continuous" --fast --camp-actor 1 \
  --choose R_001:1.0.67=1 --choose R_001:1.0.136=2 --choose R_001:1.0.172=1 \
  --choose R_001:1.0.254=2 --choose R_001:1.0.334=2 --choose R_001:1.0.372=1 \
  --choose R_001:1.0.412=1 --choose R_001:6.0.84=1 --choose R_001:6.0.99=1 \
  --choose R_001:7.0.3=1 --choose R_072:2.0.103=1 --choose R_072:2.0.259=2 \
  --choose R_072:2.0.509=1 --choose R_072:6.0.433=1
python3 -m tools.xingai.reference_story --entry "$entry" --output "$out/branches/R_072" \
  --stop-at-entry --choose R_001:1.0.67=1 --choose R_001:1.0.136=2 \
  --choose R_001:1.0.172=1 --choose R_001:1.0.254=2
python3 -m tools.xingai.reference_story --entry "$entry" --output "$out/branches/R_093" \
  --stop-at-entry --choose R_001:1.0.67=1 --choose R_001:1.0.136=2 \
  --choose R_001:1.0.172=1 --choose R_001:1.0.254=0
python3 -m unittest tools.xingai.test_reference_story tools.xingai.test_connected_evidence
```

Choice overrides use `[FILE:]scene.section.instruction=row` with zero-based rows. Other choices
take the first row. At R_001 scene 1, section 0, instruction 254, the displayed choice
**不用了，謝謝** reaches R_072 (index 144), and **進入夢幻關卡** reaches R_093 (index 186).
The entry-only runs preserve both first successors before either stage starts. The continuous
main route takes the game's **跳過** choice at the optional 董府逃脫戰 prompt and keeps playing
through the story. In camp, the replay clicks the configured Xiahou Dun actor when the sortie
button is unavailable. The sortie dialog keeps forced units and fills available slots in
the game's candidate order.

The output includes the ordered `trace.jsonl`, `tape.json`, observed memory snapshots, and the native
`autosave.json` and `autosave.info.json` written by Godot. The tape includes logical mouse positions,
scenario and EEX locations, waits, selected rows and the sortie roster. Its zero-based
`eventOrdinal` values index the combined trace. During continuous play the runner also copies native
entry saves for intermediate story stages, then stops immediately after the post-sortie entry
autosave and before constructing its stage. This run follows one main-story branch. Camp automation
supports a configured visible actor and the sortie toolbar. The continuous run uses Godot’s fixed
simulation frames for offline playback.

The continuous capture follows **R_001 (2) → R_072 (144) → R_001 (2) → S_067 (135)**.
Three clicks on Xiahou Dun make the sortie control available. The committed roster is
`[0, 1, 5, 6, 10, 11, 12]`. The capture records 1,378 mouse inputs, 38 decisions,
721 waits and 21 sections. Its native S_067 body and summary are in `godot/continuous`,
and its intermediate R_072 and R_001 checkpoints are in `godot/continuous/entries`.

### T28 strict R_072 story result

The onward route matched on Web build `437c2ca8ab6fc3e97ecec4da36d6c3dc18bd98a0afe5fb48ae17fc474bc99d64`.
The pair includes 1,702 instructions, seven sections, 488 waits, 508 visible checkpoints,
and 953 clicks. Sixteen choices match their displayed rows, hit rectangles, selected results
and subsequent memory. The entry, grant, choice and exit states match, with zero RNG draws.
Both engines autosaved the return to R_001. The timed chapter title has click evidence.
Its animation geometry and other branches, including the optional escape battle, remain uncovered.
[Scenario report](../../.xingai/evidence/t28-story-strict/scenario-report.json)

Repeat the native continuous run above in a fresh folder using the current probe for
window measurements. The bridge accepts a Chrome replay that used an earlier tape when
the two Godot tapes agree on the actions, waits, sections, decisions and state. Pass the
zero-based visit, so repeated IDs in the route remain distinct. The bridge checks both
native autosaves at the target and successor, plus the predecessor exit and the served export.
It saves a receipt linking the raw artifacts alongside the report traces.

```sh
target=.xingai/evidence/t28-target
strict=.xingai/evidence/t28-story-strict
build="$(cat "$target/isolated-path")/build/xingai-web"
python3 -m tools.xingai.connected_story_evidence \
  --entry .xingai/evidence/t28-connected/entry.json \
  --godot "$strict/godot-recheck" --chrome "$target/onward" --build "$build" \
  --scenario R_072 --visit 1 --route onward --evidence "$strict/report" \
  --reproduction 'Cold-load the second R_001 autosave and follow the continuous native tape.' \
  --uncovered-branch 'Other R_072 choices, including entering the optional Dong escape battle.'
npm run xingai:report -- --scenario R_072 --build "$build" \
  --evidence "$strict/report/437c2ca8ab6fc3e97ecec4da36d6c3dc18bd98a0afe5fb48ae17fc474bc99d64"
```

## S_067 native battle replays

The next-battle runner copies the verified S_067 autosave into an isolated clone of the
supplied Godot game. It uses the title load button and **继续游戏**, checks the live entry
against the predecessor tape's `destinationState`, and supplies seed 2 at the normal battle
clock. The first player input is in round 2 on map 67. The tape includes the 48 units,
all 380 grid cells, seven selectable units, and the ordered waits and input coordinates.

```sh
entry=.xingai/evidence/t28-onward/godot/continuous/tape.json
proof=.xingai/evidence/t28-next

python3 -m tools.xingai.reference_next_battle --entry "$entry" \
  --output "$proof/first-reproduction" --fast
python3 -m tools.xingai.reference_next_battle --entry "$entry" \
  --output "$proof/defeat-reproduction" --replay "$proof/godot-replay/tape.json" --fast
python3 -m tools.xingai.reference_next_battle --entry "$entry" \
  --output "$proof/timeout-reproduction" --replay "$proof/godot-protect/tape.json" --fast
python3 -m tools.xingai.reference_next_battle --entry "$entry" \
  --output "$proof/victory-reproduction" --replay "$proof/godot-counterattack/tape.json" --fast
```

The default capture stops at the first player input. Add `--play-rounds` to issue native
movement and attack commands. Use `--continue-rounds` with a tape that stopped on player input
to replay its commands and then continue. Give each run a fresh output directory.

- [Round-10 defeat](../../.xingai/evidence/t28-next/godot/verification.json). Replay matched all 205 tactical commands, 451 physical inputs and 1,498 consumed RNG draws. Cao Cao fell, and the confirmed capture stopped on the native retry dialog.
- [Round-21 time-limit loss](../../.xingai/evidence/t28-next/godot-protect/tape.json). Cao Cao and Xiahou Dun held their deployment positions. Cao Cao had 168 HP and two enemy units remained at timeout.
- [Round-20 victory](../../.xingai/evidence/t28-next/godot-counterattack/capture.json). The route shared 232 commands with the time-limit route through round 12 and advanced both reserves from round 13. Godot played the victory in scene 1, section 33, and wrote the native R_002 autosave at index 4.

The corrected Web export's S_067 entry saves are in
[segment-3-S_067](../../.xingai/evidence/t28-party/onward/entries/segment-3-S_067).
Use the [first-turn tape](../../.xingai/evidence/t28-next/godot-first/tape.json)
for the opening replay and the individual outcome tapes for tactical input.

The [fresh victory replay](../../.xingai/evidence/t28-next/sol-movement-native/capture.json)
reproduced all 276 commands and the same R_002 memory. At command 10, Godot
highlighted both disputed cells and its destination check allowed them. A unit
walking through had cleared their occupancy bytes. The historical automation
excluded those cells because the allies' unit records still named them. The
raw native legal destinations match the Cocos replay at all 78 movement prompts.
[Movement comparison and raw probes](../../.xingai/evidence/t28-next/sol-movement-comparison.json)

To replay the native tape through the Cocos campaign session without a browser,
point the opt-in test at the actual entry save and the native tape. The
successor autosave enables a byte-for-byte memory check. The optional output
records the successor memory and each movement prompt.

The [headless victory replay](../../.xingai/evidence/t28-next/sol-headless-memory-fixed.json)
matched native R_002 memory byte for byte after restoring the strategy target
context reset, the active AI target flag, and the movement preview's flood
after path planning.

```sh
XINGAI_BATTLE_ENTRY_SAVE=.xingai/evidence/t28-party/onward/entries/segment-3-S_067/autosave.json \
XINGAI_BATTLE_NATIVE_TAPE=.xingai/evidence/t28-next/sol-movement-native/tape.json \
XINGAI_BATTLE_NATIVE_SUCCESSOR=.xingai/evidence/t28-next/sol-movement-native/autosave.json \
XINGAI_BATTLE_ENTRY_REPLAY_OUTPUT=.xingai/evidence/t28-next/headless-reproduction.json \
npm test -- tests/integration/xingai/battle-entry-replay.test.ts
```

### Continuing from a recorded chapter

For a new battle attempt, pass `--reuse-story <chapter-directory>` to `tools.xingai.connected_chapters` with the original entry and build and a fresh output directory. This rechecks the recorded story tape, replay, input sequence, destination autosaves and strict visit evidence before running the battle. Supply new story choices only on a fresh capture. The optional `--pilot-jobs 3` tests fallback policies concurrently after a defeat and selects the first victory in policy order.

To branch at an earlier camp, use `tools.xingai.story_successor --story-entry <original-entry> --intermediate N` with the recorded Godot and Chrome directories, build, evidence and output paths. Visit zero is the initial chapter. The runner checks every preceding visit and the selected entry against both autosaves, including the number of random draws consumed before that entry. Later visits do not belong to the new route. For example, [visit 5](../../.xingai/evidence/t28-roll/camp70/entry.json) starts R_070 after R_075, R_076, R_082, R_083 and R_084. The automatic R_076 jump requires a recorded script instruction and matching entry memory with no player action.

### Continuing from S_067 to R_002

The battle probe stops after the native stage-entry autosave and before the successor’s first
instruction. Link the two native saves using the original capture, command tape, browser
replay, state dumps and random ordinal. A successful link only authorizes the next replay.
The new Godot cold load records the first wait independently. Chrome must reach the same
wait from its own Continue button, and the comparison checks that wait against the Godot trace.

```sh
d=.xingai/evidence/t28-target
out="$(mktemp -d "$d/recheck.XXXXXX")"
python3 -m tools.xingai.story_successor \
  --godot .xingai/evidence/t28-next/sol-attack-native --chrome "$d/victory" --output "$out/entry.json"
python3 -m tools.xingai.reference_story --entry "$out/entry.json" --output "$out/native" --fast
XINGAI_BROWSER_URL=http://127.0.0.1:18765/ XINGAI_WEB_BUILD=build/review-t28-target \
  node tools/xingai/browser/connected-story.mjs "$out/entry.json" "$out/native/tape.json" "$out/browser"
node tools/xingai/browser/connected-story.mjs --compare "$out/browser/replay.json"
python3 -m tools.xingai.connected_story_evidence \
  --entry "$out/entry.json" --godot "$out/native" --chrome "$out/browser" \
  --build build/review-t28-target --scenario R_002 --visit 0 --route onward \
  --evidence "$out/report" --reproduction 'Continue from victory, first choice and all four available officers.' \
  --uncovered-branch 'Alternate choices and rosters.'
```

The [first cold replay](../../.xingai/evidence/t28-target/r002/comparison.json) reached S_002.
Chrome used an extra intro skip before Continue. The original [strict comparison](../../.xingai/evidence/t28-target/r002-pair.json)
stopped at the first unmeasured camp control, scene 4.

### T28 strict connected S_067 victory audit

The audit binds the native battle tape to its original R_001 autosave, and the
Chrome replay to the corresponding R_001 continuation and served Web export.
It checks the native R_002 autosave against the live entry snapshot in each
engine, including memory, party, scenario and the position in the RNG stream.

The round-20 victory agrees on the entry, exit and R_002 successor memory
and RNG state, 754 ordered section sites, 2,767 RNG draws, 276 tactical commands
observed in the physical input logs, 78 movement prompts, 78 action menus,
and all six messages and item grants.
The first open checkpoint is the ready dialogue in scene 0, section 0,
instruction 107. Its text agrees. Godot and Chrome sampled the portrait and
dialogue box at different camera positions. The first later wait discrepancy
is an inherited-site Guan Yu line at scene 1, section 0, instruction 2187.
The Chrome tactical trace also contains walk unit rows shorter than its
declared format. Both findings are recorded in `observations.json`. The route
remains blocked in the scenario report. Defeat and timeout are separate routes.

```sh
target=.xingai/evidence/t28-target
native=.xingai/evidence/t28-next/sol-attack-native
build="$(cat "$target/isolated-path")/build/xingai-web"

python3 -m tools.xingai.connected_battle_evidence --build "$build" \
  --godot "$native" --chrome "$target/victory" --predecessor "$target/onward/replay.json" \
  --scenario S_067 --reproduction 'See T28 strict connected S_067 victory audit in docs/scenarios/EVIDENCE.md' \
  --uncovered-branch 'Cao Cao defeat' --uncovered-branch 'Turn-limit defeat' \
  > "$target/strict-victory.json"
python3 -m tools.xingai.report --build "$build" --scenario S_067 \
  > "$target/strict-victory-report.json"
```

The commands exit 1 while the route is open. For fresh measurements, use the
same export on port 18838 and write to a fresh directory. To measure only the
opening ready dialogue, set `XINGAI_BATTLE_OPENING_HOLD_MS=600` in place of
`XINGAI_BATTLE_MESSAGE_HOLD_MS=600`.

```sh
XINGAI_WEB_BUILD="$build" XINGAI_BROWSER_URL=http://127.0.0.1:18838/ \
XINGAI_BATTLE_MESSAGE_HOLD_MS=600 node tools/xingai/browser/connected-battle.mjs \
  "$target/onward/replay.json" "$native/tape.json" "$target/victory-message-hold-600"
```

### R_002 verification on build 0fe3986c

[The paired report](../../.xingai/evidence/t28-frame/pair-R_002-r002.json) records a match through S_002 entry. Both native loads began at the stage-entry autosave after the round-20 victory in S_067. The route covered 500 checkpoints and 162 in-scenario inputs with no random draws. Both opening controls for Continue are outside those 162 inputs. Chrome also skipped the intro.

The source at `src/ui/dlg66.gd` paints a three-pixel bevel outside the caption and client. The comparison therefore includes the complete frame and both pictures. For every candidate and the confirmation button, replay checks the actual click against the original fractional hit rectangle and checks which control received it. It compares painted edges to the nearest logical pixel since the two renderers store fractional rectangles differently. The original trace and Web capture retain unrounded values. No tolerance applies to the officer, order, enabled state or clicked choice.

```sh
d=.xingai/evidence/t28-frame
python3 -m tools.xingai.connected_story_evidence \
  --entry .xingai/evidence/t28-target/r002.json \
  --godot .xingai/evidence/t28-target/r002-camp.WrFhG4/native \
  --chrome "$d/r002" --build build/review-t28-frame \
  --scenario R_002 --visit 0 --route onward --evidence "$d/recheck" \
  --reproduction 'Continue after S_067, take the first choice and select all four available officers.' \
  --uncovered-branch 'Other choices and deployments.'
```

### S_002 ambush route

The original [529-input capture](../../.xingai/evidence/t28-frame/native-s002/tape.json) and
[Chrome replay](../../.xingai/evidence/t28-frame/s002-web/replay.json) both reached Cao Cao’s
defeat in round 18 after 191 player commands. They agreed on the first player snapshot
and all comparisons made by the interactive runner. The earlier build carried an AI pass
of 2 from the previous battle in an extra image patch at 0x500c47. Godot restores its
clean image before applying the two save ranges. Entry autosaves now restore the same
way, including when reading earlier v1 bodies. Mid-stage saves still retain transient
state. The defeat run does not establish victory or full-file equivalence.
