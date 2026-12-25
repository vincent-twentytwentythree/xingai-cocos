# Migration progress

## T21 review · 25 December 2026

[Playtest instructions](REVIEW_T21.md) · [Open locally](http://127.0.0.1:18765/)

Paused before T22 for user verification. The battle board and controls are pending.

## GPT-6.2-Sol execution queue

Resume from [the short handoff](SOL_HANDOFF.md). The table records previous assignments. Use fresh worker contexts for outstanding [tasks](SOL_TASKS.md).

| Worker | Assignments | Active | Verified |
| --- | --- | --- | --- |
| sol_runtime | T01, T03, T04, T06, T08, T14, T15, T17, T18, T20, T21, T23, T25, T27, T28 battle, T29 | — | T01, T03, T04, T06, T08, T14, T15 rendering, T17 opening, T18 map, T20 turns, T21 AI |
| sol_reference | T02, T05, T07, T16, T19, T22, T24, T26, T28 opening and story, T30, T31 | Awaiting T21 review | T02, T05, T07 controls, T16 windows, T19 rules |
| sol_state | T09, T10, T17 party | — | T09, T10, T17 party |
| sol_eex | T11, T12, T13, T15 logic, T16 dialogue | — | T11, T12, T13 opening, T14 content port, T15 logic, T16 three-portrait |
| sol_audit | M0 graph and resource checks | — | Static audit |

Run one worker at a time after the initial checks. Resume by checking the active row, test outputs and the five-hour quota.

- T01 passed. Two independent Godot repeats per opening matched 12,347 and 12,393 normalized checkpoints. The comparator detected a changed flag, missing final event, stale digest and forced skip. Reproduction evidence is local in `.xingai/evidence/t01/`. These initial captures are autoplay traces.
- M0 static audit covered 249 unique scenario IDs, 234 state-dependent jump sites, 228 local goto sites, 690 next-scene sites and four observed transition edges. Run `python3 tools/xingai/analysis.py` to refresh `.xingai/analysis.json`. One missing source sound key, `audio/se/se_e_30.wav`, appears in 161 resource records. Check the behavior of those calls at runtime. Dynamic and indirect lookups remain open.

- T02 passed. Six isolated Godot runs from the title produced three repeatable input fixtures in `.xingai/reference/player/`. The accept, decline and decline-random routes matched 12,378, 12,438 and 13,214 checkpoints with 17, 30 and 220 inputs respectively. The extended route captured RNG bounds 6 and 5 with results 2 and 3. The title run used natural logo playback and CoreAudio. Run `npm run xingai:reference -- --player` to recapture. The comparator verified all three with `--require-fixture`. Source and save profiles intact. All 22 Python and 56 Vitest tests, typechecks, lint and formatting passed.


- T03 · Packaged 9,110 inputs into 2,593 BufferAssets with 608 aliases. Verified all ranges with an unavailable source path. Creator Web export preserved all shard hashes. Repeat, interruption and retry tests passed. See `.xingai/evidence/t03/` and [package instructions](../tools/xingai/import/README.md).

- T04 · Fresh Chrome Web build verified 9,110 keys and 608 aliases in 43.331 s. Startup fetched five shards (2,522,047 bytes). Zero retained shard bytes after closing stages. 27 Python and 61 Vitest tests passed. See `.xingai/evidence/t04/browser-report.json`.

- T05 · Web media check passed for 198 MP3 and 143 WAV entries and the OFL font samples. Run `python3 -m tools.xingai.web_video` after import for VP9/Opus variants. Theora hold timing is preserved. Chrome completed all three converted source movies and passed skip/cancel checks. See `.xingai/evidence/t05/production-report.json`. Native playback is pending.

- T06 · Creator 3.8.8 release and restarted preview passed explicit Xingai boot, logo and click/Enter/Esc skip. Missing-build, wrong-scene, missing-bundle, busy port and demo regression checks passed. T06 ends at the title mount. See `.xingai/evidence/t06/browser-report.json`.

- T07 · Sol implemented the reusable title view and 10 tests. The supplied local background, eight menu frames, three emblems, music and hover keys are bound at the boot mount. Commands emit events and show pending status until gameplay and storage integration. Visual verification is T08.

- T08 first run · Release title input and audio passed. Preview desktop mouse and keyboard passed. Narrow touch preview timed out in the Creator wrapper. Resume with explicit device selection, verify screenshots, publish the verified title build, then start T09. Evidence in `.xingai/evidence/t08/`.

- T08 passed on 24 December. Creator preview using an explicit 393px device and Chrome Web using 480px touch passed. Verified identical 960 × 720 idle and hover frames across Creator and Web. Mean absolute RGB difference from Godot at idle was 6.577, 6.280, 4.937. Check `.xingai/evidence/t08/visual-report.json` and `browser-events.json`. Published `build/xingai-web` main SHA-256 `2da79baffb8de65e3436eda8c4e0f9a47670532319d2483c50075ef95997838a`. Menu events work. Repeat with real destinations after T26. 27 Python and 72 Vitest tests passed along with typechecks, lint and formatting.

- T09 passed. Isolated Godot 4.8 comparison matched both memory ranges, heap and sparse-page hashes after mutations, reset and restore, plus 24,066 GBK positions. Reset and restore clear active journals. Set `XINGAI_GODOT_PROJECT=../xingai-godot/game` for the differential tests. 81 Vitest tests, both typechecks, lint and formatting passed.

- T10 passed. Godot fixture matched the complete heap, two saved memory ranges, all 128 menu shop rows, party, inventory and unit mutations and eight RNG calls. The original stores shop menus in JSON and initially clears the separate shop memory. CampaignState preserves both behaviors. 89 tests plus both typechecks, lint and formatting passed.

- T11 passed. All 126 story and 123 battle documents decoded. Verified 670,689 instruction sites, 113 observed opcodes, 18 extension subcommands, 228 jump targets and maximum IF depth 11. See `.xingai/evidence/t11/handler-inventory.json` for static counts. Runtime verification is pending. 103 Vitest tests and both typechecks, lint and formatting passed.

- T12 passed. The interpreter and stub host matched all 42 dispatched R_000 locations and depths at budgets 1 and 256. Tests covered 18 simulated waits. See `.xingai/evidence/t12/r-000-control-flow.json`. 119 Vitest tests, typechecks, lint and formatting passed. T13 owns actual effects and T14 owns scenario changes.

- T13 data slice. Implemented indirect operands, flag operations, EV/PT variable arithmetic, comparison and patch tracking for 0x05/0x0a/0x0b/0x77/0x79. 31 focused tests and both typechecks passed. Remaining work includes data transfers, common stage handlers, presentation requests and reference state comparison. Bound and divisor errors currently yield explicit faults.

- T13 opening passed. The continuous headless replay starts with a fresh CampaignState. Both paths match saved ranges, heap and sparse pages across all captured opening entries, exits, choices and grants up to R_107 or R_110. The session increments the scenario number modulo 65536 after each file. R_001 location comparisons covered the recorded prefix. Additional handlers, growth, battle refresh and the post-entry RNG segment remain. See `.xingai/evidence/t13/`. 139 tests, both typechecks, lint and formatting passed.

- T14 opening passed on 24 December. New Game uses the installed package, a fresh campaign and typed pending replies. Chrome input through R_000, R_001 and R_150 matched both Godot choice and grant sequences. Accept reached R_107 after 7 prompts, decline reached R_110 after 16. Package tests pin the first pending operations at R_107 scene 1 section 0 #2 join (growth rules) and R_110 scene 1 section 0 #40 actor_appear (T15). Update the fault assertions as these advance. Replaced typed array spread after Creator compiled it into an incorrect concatenation at R_001 #828. Both title tests passed twice after resetting Creator's device. 146 Vitest, 27 Python tests, both typechecks, lint and formatting passed. See `.xingai/evidence/t14/` and run `node tools/xingai/browser/campaign.mjs` against `npm run play`. Published Web build main SHA-256 `9c2296256f3939a9539cb06cced14702194287319a886a963d2f7cc0f1b7e626`. Prompt UI is provisional. T15 and T16 still own stage visuals, media and the full story windows.

- T15 logic passed. The Godot fixture compared foot coordinates, collision mask, route, direction, frame and click targets. Session tests cover simultaneous movement, completion waits, missed clicks and stale generations. The packaged decline branch now reaches R_110 scene 1 section 0 #260 join. Both branches need the level-up callback. Both typechecks, formatting, lint and 148 Vitest tests passed. T15 rendering is in progress.

- T15 passed. Two live R_110 stops in the Chrome release showed actor 34 at foot coordinates (600,112) and (312,256) with source rectangle (0,128,48,64). Verified both opening routes again. Cocos masks clip the 640 × 400 viewport, foot depth orders overlapping actors, and the reference BUHA masks govern collision. See `.xingai/evidence/t15/` and `node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --story`. Published Web main SHA-256 `c5fe8a24b0835dbbbdf80a13ae810ebdbb2c5f7e495658bd85d51fe76495f099`. All 151 Vitest and 27 Python tests, typechecks, lint and formatting passed. The temporary text panel covers part of the actor at the second stop. T16 owns its replacement.

- T16 opening passed. The Chrome release passed both routes, first-click reveal and both actor positions. Four choice captures matched Godot geometry with mean RGB differences of 3.06–3.74/255. Packaged campaign audio and movie handlers are connected. Published main SHA-256 `265c3bd6843fff6e8883e69dd5829c12750afc828df9e9b6bec24b8604fa0427`. Evidence in `.xingai/evidence/t16/` and `ui/choice-comparison.json`. Run `node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --windows --story`. An empty exported scene manifest is now rejected before launch. 162 Vitest and 27 Python tests, typechecks, lint and formatting passed. System-dialog and settings reference frames, three-portrait host support, settings persistence and later media events remain open. T17 starts with shared party growth rules.

- T17 party checks passed. The reference comparisons cover growth, class changes and equipment writes. R_107 now reaches scene 3 idle and produces the sortie menu effect. Repeated polling does not select a team. The actual selection UI and its session command still need integration. R_110 reaches #532 dialog3. Fourteen focused tests, both typechecks and scoped lint passed.

- T17 partial. The packaged session passed three-portrait dialogue at R_110 #532. Both routes repoll at real player input, R_107 scene 3 and R_110 scene 4. No team was auto-selected. A clean Web export passed the opening and R_110 actor checks. 164 Vitest and 27 Python tests, both typechecks, lint and formatting passed. Published main SHA-256 `5295f62613640a3cec46d33faace7593b97929c59ed3d9e5b98f91217b5ce2f6`. Evidence in `.xingai/evidence/t17-party/`. The idle points were verified headlessly. Live sortie, shopping and first battle entry remain open.

- T17 sortie commands passed seven focused tests, both typechecks and scoped lint and formatting. R_107 scene 3 confirms person 157 once. Cancel preserves party state and R_110 stays at scene 4 idle. These commands have not yet been published in a browser build.

- T17 sortie UI passed in Chrome. Canceled, reopened and confirmed R_107 with required member 157. R_110 reached idle without the sortie toolbar. Both typechecks, lint, formatting, 164 Vitest and 27 Python tests passed. See `.xingai/evidence/t17-sortie/campaign.json`. Published main SHA-256 `c4d2228efc01f8b5029ce5e9d3329da9eafac521fca0553bc624e7c9176ae027`. Trading and inventory UI, equipment and first battle entry remain.

- T17 trading logic passed Godot transaction comparisons, rejection state checks, typecheck, scoped lint and 23 tests. Success returns refreshed rows. Trading presentation and live verification remain.

- T17 buying and selling UI passed 8 focused tests, both typechecks, lint and a seeded Chrome component check. R_107 starts with zero cash, so test both shop tabs and cancel on the live route and verify funded purchases separately.

- T17 equipment, warehouse, defaults, roster, sorting and exclusive menu state passed 37 tests including Godot comparisons, typechecks and lint. See `.xingai/evidence/t17-equipment/`. Bulk operations reject warehouse overflow. Special-effect stats remain for battle rules.

- T17 party UI and sorting passed 16 focused tests, both typechecks, lint and Chrome fixture. Combined live shop, roster, gear, sorting, deployment and first battle verification remain.

- T17 packaged accept route reaches S_107 file entry. Isolated Godot agrees on person 157, class 29, level 110, 0 EXP, empty equipment, gold 0, two item 171, six sampled flags and EV4017/4018. See `.xingai/evidence/t17-entry/godot-entry.json`. First battle blocker is S_107 scene 0 section 0 #2 battle_init. No battle play verified.

- T17 connected route passed Chrome 159. R_107 showed 13 unavailable equipment rows at zero gold, no consumables to buy, two items to sell, and working cancel, roster and sortie sorting. Deployed to S_107 via [6,6,1,1,1,0]. R_110 actor stops and idle passed. Live funded trades were not exercised. Both typechecks, lint, formatting, 168 Vitest and 27 Python tests passed. Published `ab7787fae82a959b5c332ee9dc4e5d7774c5c9de492fec15142bca4231270514`. See `.xingai/evidence/t17-final/`.

- T18 map fixture matched Godot on all 484 terrain bytes for S_107 map 108, weather, occupancy and restore. The initialization contract is in `docs/SOL_BATTLE_MAP.md`. Three focused tests, Node typecheck, lint and formatting passed. See `.xingai/evidence/t18-map/`.

- T18 battle_init now dispatches in battle/host.ts. The connected campaign test matched Godot reset ranges and retained state. Three focused tests, Node typecheck and scoped lint passed. The script reaches #7 battle_settings. This change has not been exported yet.

- The packaged campaign loads S_107 map 108 under clear weather. Godot matched battle settings, deployment records, initial empty occupancy and all terrain bytes. Four tests, typecheck and targeted lint passed. Actual battlefield unit generation still needs implementation. Next opcode at #151 is battle class change.

- T18 S_107 battlefield generation matched all 250 unit records, deployed attributes, equipment and occupancy under Godot’s autoplay seed. Three focused tests, typecheck and scoped lint passed. Live RNG and movement effects still need checking.

- T18 live deployment now uses the source monotonic clock seed. Reference recorded zero deployment draws. Class changes refresh acting-unit attributes and occupancy. Seven tests, typecheck, lint and formatting passed. Next operation is #158 set_equipment. See `.xingai/evidence/t18-battle-class/`.

- T18 S_107 setup now reaches the first battle-turn request in Chrome. Godot matched equipment, attributes, reinforcements, all unit records, occupancy and #288 rectangle effects on the verified path. Four focused tests, both typechecks, lint and formatting passed. See `.xingai/evidence/t18-setup/`. Player commands, battle display and the alternate #275 strategy remain.

- T18 map and movement checks passed. Godot matched weighted paths, legal cells, tie breaks, facing, mine stops, 34 terrain profiles and 38 range codes. All 169 Vitest and 27 Python tests, typechecks, lint and formatting passed. See `.xingai/evidence/t18-movement/`. T19 must integrate live skill and item modifiers.

- T19 skill and equipment lookup matched Godot on eight merge modes, five treasure levels, learning, expiry, imitation, suppression, terrain, pinning and range. Three tests, both typechecks, lint and formatting passed. See `.xingai/evidence/t19-effects/`.

- T19 physical single strikes and healing passed eight S_107 Godot fixtures including player, friend and enemy rates and results, status, retry draws, deck cursors and accumulators. Both typechecks and scoped lint passed. Exchanges, strategies and fog updates remain.

- T19 physical exchanges passed 18 headless Godot comparisons and campaign integration. Typecheck and scoped ESLint passed. See `.xingai/evidence/t19-exchange/`. Strategy preemption, pursuit and counters, auto-item use and rewards remain open.

- T19 strategy selection and previews matched all 144 records, 1,440 extension values, 288 footprints, 432 hit rates and four draw cases. Campaign loads the packaged table. Three focused tests, typecheck and lint passed. Strategy execution still needs verification.

- T19 applied damage, healing, status, cost, weather, terrain and preemption. 21 headless Godot comparisons, two campaign tests, both typechecks, scoped lint and format passed. 18 controller-dependent strategy IDs, automatic items and progression remain.

- T19 cast checks now cover 48 comparisons, including combo order, summons 96/97, cap and retired slots, source blank IDs and controller calls. Two campaign tests, both typechecks, lint and formatting passed. Godot emitted ObjectDB warnings at exit. Default host wiring for 52, 74, 75 and 77 remains for T20. See `.xingai/evidence/t19-controller/`.

- T19 progression matched Godot on 19 exchanges, 49 casts and 25 item cases including automatic reactions, level and merit changes. All 169 Vitest and 27 Python tests, typechecks, lint and formatting passed. See `.xingai/evidence/t19-rewards/`. Godot reported ObjectDB cleanup at exit. T20 must wire turn actions and controller-dependent effects, including item duels later in T23.

- T20 submitBattleTurn now handles select, move, undo, wait, attack and extra actions. Invalid or stale commands preserve state. Five tests passed including Godot rollback parity, along with typechecks, targeted lint and formatting. Next work is EEX polling between actions.

- T20 two-stage EEX action checkpoints passed 17 focused tests plus the Godot rollback fixture. S_107 scene dialogue interrupts and resumes before the next legal actor. Stale events and title cancellation checked. Both typechecks, scoped lint and formatting passed. Godot cleanup warning remains.

- T20 phase orchestration includes end-phase and BattleAiDecisionPort. S_107 reached the next player round under injected test decisions. Eight focused tests including Godot reference, typecheck and scoped lint passed. T21 owns real AI decisions. See `.xingai/evidence/t20-phases/`.

- T20 submitBattleTurn handles strategy, item and cancel. Resumable move and attack choices passed three focused tests including strategy IDs 52/74/75/77, combo selection and consumption. Both typechecks, lint and formatting passed. Godot ObjectDB cleanup warning remains. T21 AI and T23 duel callbacks are pending.

- T20 connected tests exercised S_107 victory prizes of 5000, 3000 and 1000, scripted draw, turn-limit loss, replay via title and return to R_107. All 23 focused tests, typechecks, scoped lint and formatting passed. Godot emitted an ObjectDB cleanup warning. `.xingai/evidence/t20-outcomes/unsupported.log` lists remaining unregistered operations in the 123 battle scripts.

- T20 added eight battle handlers through 0x4e. Isolated Godot comparisons covered S_106, S_090 and S_014. Eight tests, both typechecks, lint and formatting passed. `.xingai/evidence/t20-dispatch/` holds evidence. Movement interruption timing and ordering after mark reuse remain open.

- T20 now dispatches the remaining nine non-duel handlers. 23 focused tests, both typechecks, lint and formatting passed. Registration scan across 123 files reaches 0x5f duel_start as the next gap. See `.xingai/evidence/t20-late-dispatch/`. Overlapping terrain writes on slot reuse still need comparison.

- T20 overlap and reused terrain records, scripted movement, mines and occupied/unreachable targets matched Godot. Full gate passed 177 Vitest tests, 27 Python tests, typechecks, lint and formatting. See `.xingai/evidence/t20-overlap/`. Pending T22 viewport-dependent effects, movement presentation and T23 duel operations. T21 will replace test decisions.

- T21 default physical AI matched four real attacks and one approach against Godot including draw order, strikes and state. Nine focused tests passed. A reduced S_107 fixture reached round 2. Full-strength timing still needs investigation. Strategy and special selection plus edge movement remain.

- T21 strategy AI matched ten Godot turns including moving healer, sealed healer, attack and cure, verifying decisions, state and ordered draws. S_107 selected spell 59. Nine tests, both typechecks, lint and formatting passed. `.xingai/evidence/t21-strategy/`. Godot exit warning persists.

- T21 matched all nine family specials, randomized selection, martial skills, movement priority, reactivation, SP and ordered draws in Godot fixtures. Thirteen focused tests, typecheck and lint passed. Unreachable scripted goals, training and siege remain.

- T21 full S_107 reached round 2 in 13.58 seconds with 61 starting units through normal session commands and default AI. The scripted lead withdrawal means no round-2 player prompt is assumed. Nine campaign tests passed. Isolated Godot matched training, siege and scripted movement. Both typechecks, lint and formatting passed. Strategy-based preemption during siege still needs verification.

- T21 siege spell preemption and cancellation between actors passed. Seeded S_107 round improved from 12.42s to 12.11s with 55 unchanged decisions and matching ordered draws before and after optimization. Decision p95 fell to 33.1ms. Fifteen focused tests, typechecks, scoped lint and formatting passed. See `.xingai/evidence/t21-siege/`.

- T21 RNG audit compared seed transitions across both local profiles. 213,569 advances were verified, 213,525 inside decisions and 44 between them. Three recorded calls remain outside the verified windows. Logging itself does not consume RNG. See `.xingai/evidence/t21-rng-audit/`.

- T21 review checkpoint, 25 December. Integrated preemption, pursuit and counters, including eight controlled hook tests. Live hook coverage across other scenarios is pending. The full local gate passed 188 Vitest and 27 Python tests, both typechecks, lint and formatting. Chrome 159 verified both opening paths, shops, roster, sortie cancel/reopen/confirm, six setup selections, S_107 first player turn, return to title and R_110 idle. Frozen `build/review-t21` and default Web export match. See [playtest instructions](REVIEW_T21.md) and `.xingai/evidence/review-t21/`. Paused before T22 for user verification.

## Xingai full port · Architecture and M0 preparation · 23 December 2026

**M0 in progress.** 249 source scenarios inventoried. Original Cocos gameplay verified for 0/126 story and 0/123 battle scenarios. The P0–P10 history below covers Signal Bridge. Start with [T01 and T02](SOL_TASKS.md) using the [architecture](XINGAI_ARCHITECTURE.md) and [workload](scenarios/WORKLOAD.md).

- Added `tools/xingai/`, npm commands, private capture and generated asset ignore rules, and lint restrictions on layer dependencies. Existing game sessions and serialized scenes retain their current identities.
- `npm run xingai:inventory` indexed 9,110 inputs and 714,623,796 bytes under the supplied Godot project. Two runs produced identical manifest and assignment checksums. All 249 scenario IDs appear once across 17 assignments. Static counts include 1,094 scenes, 8,012 sections and 113 distinct numeric opcodes. The full manifest is local at `.xingai/inventory.json`.
- `npm run xingai:reference` captured a temporary copy of revision `53e6fedf1d4e20ad36e7fc1bf42b128e5da9a9fb` under Godot 4.8 stable on macOS. Two identical headless runs per route reached R_107 (12,347 trace lines) and R_110 (12,393 lines, declining the initial game and selecting the next two defaults). Eight distinct 960 × 720 title frames used seeded emblem bits, skipped logo and dummy audio. See local `.xingai/reference/capture.json` for options and ObjectDB exit warnings. Source checkout remained clean.
- Both TypeScript checks, lint, formatting, 56 Vitest tests and five Python tests passed. Tests exercise the import boundary, nested instructions, unique file ownership, repeatable assignment and deliberate trace mismatches.
- Remaining M0 work includes structured state and random draw comparison, player-driven recordings, graph and resource analysis, and comparison fixtures for later stages. Packaging, the Xingai launch scene and the playable TypeScript runtime are pending.

## Signal Bridge demo history

## P10 · Native Platform Validation

**Status** — Blocked. PLATFORM-01 remains open. No native platform passed compile and runtime validation.

| Target | Verified result and blocker |
| --- | --- |
| Windows | Creator export in an isolated copy reached native project generation and returned 34. CMake could not create a Visual Studio generator on this Apple silicon host. A Windows build host with Creator and the required Visual Studio C++ toolchain is needed. |
| macOS | Creator export in an isolated copy with an explicit test bundle ID reached native project generation and returned 34. CMake could not create the Xcode generator, and `xcrun xcodebuild -version` failed with only Command Line Tools selected. Full Xcode is needed to compile and run the build. |
| Android | SDK/NDK, `adb` and emulator tools were unavailable in the checked environment. Android compile and runtime validation follow the desktop targets. |
| iOS | Full Xcode and `simctl` were unavailable. iOS compile and simulator/device validation follow the desktop targets. |

- P10 only updated this log. Native export attempts were isolated from the workspace. No native runtime results can be inferred from the verified Web Desktop mouse or emulated touch tests.
- Next action is to confirm access to the native build environments before continuing. After Windows and macOS launch and pass gameplay, audio and save/load checks, validate Android and iOS input, storage, audio and display layout on their runtimes. [Creator native environment requirements](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/setup-native-development.html)

## P9 · Integration and Regression

**Status** — Complete. SLICE-01 and SLICE-02 verified on Web Desktop.

- Added a headless campaign test and [browser regression](../tools/web-smoke.mjs) that drive the real application. The complete flow covers a choice, combat and AI, victory, reward, save, browser reload, load, the tower scene and campaign completion.
- Cocos Creator 3.8.8 exported the `Starter` scene to `build/web-desktop/` with exit code 36. Chrome 159.0.8154.113 on macOS 15.8.1 passed the browser regression on localhost at 1280×800 with mouse input and 480×820 with emulated touch. No unexpected JavaScript or console errors. UI-01 Save/Load navigation was verified against real slots.
- The verified build's main bundle SHA-256 is `9f150607d90aad23c962c8fbd15d4f2ee7f3b53f7755e04c704cf7b90de465f8`.
- Headless typecheck, Creator typecheck, lint, formatting and all 42 tests passed across nine files. Reviewed the diff and verified Creator asset metadata coverage and unique UUIDs. Reproduction steps are in the [README](../README.md).
- Next is P10. Native platform compatibility is pending native compile and runtime checks.

## P8 · Persistence and Progression

**Status** — Complete. SAVE-01 and SAVE-02 verified.

- Added versioned saves, version 1 migration, content and checkpoint validation, ordered slot writes, manual saves, autosaves and scoped restoration. The Creator storage adapter uses `sys.localStorage`. See [save format](SAVE_FORMAT.md).
- Added campaign reward definitions, idempotent inventory grants and level advancement. Wired real manual and automatic save slots into the Creator menu.
- Changed `assets/scripts/core/{save,inventory}/`, application session and slot service, the Creator storage adapter and controls, reward content and persistence tests. Reviewed the diff and whitespace.
- Headless typecheck, Creator typecheck, lint, formatting and all 41 tests passed. Tests verified story and battle round-trips, RNG continuity, reward persistence, old/malformed/future saves, a quota failure and overlapping writes. Chrome also reloaded the Web Desktop build and restored equipped gear from both slots.
- Next is P9. Verify the entire campaign and repeat the Web Desktop smoke build with the full browser regression.

## P6–P7 · Creator Presentation and Game UI

**Status** — Presentation and UI implemented. VIEW-01 and VIEW-02 verified. UI-01 navigation verified for dialogue, choices, battle HUD, unit selection, equipment, skill selection and settings. Save/Load persistence is exercised in P8–P9.

- Bound the original Signal Bridge campaign to the Creator scene. Added tile rendering, unit sprites, board panning and zoom, selection and range marks, event-driven movement and attack animation, sound cues, and a shared mouse/touch gesture path.
- Added original layouts for the title, narrative, battle, outcome, equipment, Save/Load and settings. Controls reuse a prefab. Scene teardown clears bindings, tweens and audio. Web Desktop fits its canvas to the browser viewport.
- Changed `assets/scripts/{adapters,application,presentation}/`, original `assets/resources/`, the Starter scene and Creator metadata, `build-templates/web-desktop/style.css`, and pointer regression tests. The export compiler required explicit `Array.from` for Map iterators in movement and equipment code.
- Headless typecheck, Creator typecheck, lint, formatting and all 35 tests passed. Reviewed the diff and asset metadata. Creator browser preview verified mouse-driven movement, attacks, cue dispatch and scene re-entry. A fresh Web Desktop export verified the same combat flow on a 1280×800 viewport and touch selection and settings on a 480×820 viewport without browser exceptions or console errors.
- Next is P8. The Save/Load panel is present and will be connected to durable slots there.

## P5 · Tactical AI

**Status** — Complete. AI-01 and AI-02 verified.

- Implemented movement, target, damage, skill, defense and end-turn scoring in `assets/scripts/core/ai/tactics.ts`. Scoring uses battle queries and submits the same command type as a player. Stable action ordering resolves score ties without advancing combat RNG.
- Verified legal movement, ranged targeting, a defensive skill, end-turn fallback and a terminal deterministic replay comparing every action, event and final state.
- Headless typecheck, Creator typecheck, lint, formatting and all 33 tests passed. Reviewed the diff and whitespace.
- Next are P6 and P7 to bind the core to Creator presentation and UI.

## P4 · Headless Tactical Battle

**Status** — Complete. BATTLE-01 through BATTLE-03 verified.

- Implemented deployment, player/ally/enemy turns, weighted movement, range and target checks, attacks, equipment modifiers, skills, timed guard/poison and terminal elimination or round-limit objectives. Code lives under `assets/scripts/core/battle/` and `movement/` and uses shared typed domain events.
- Verified valid action ordering, rejected-command atomicity, skill costs, poison expiry, equipment damage, battle snapshot restore, victory and round-limit defeat using synthetic battles in Vitest.
- Headless typecheck, Creator typecheck, lint, formatting and all 29 tests passed. Reviewed the diff and whitespace.
- Next phase is P5. The battle core can complete an encounter without rendering.

## P3 · Narrative and Script Engine

**Status** — Complete. STORY-01 and STORY-02 verified.

- Implemented a validated script format, dependency-free interpreter, typed requests, scoped responses and serializable checkpoints under `assets/scripts/core/narrative/`. Added original [Signal Bridge content](../assets/resources/data/relay-story.json) and [format documentation](SCRIPT_FORMAT.md).
- Verified both choice branches, state and event updates, movement, scene transitions, event waits, battle results, reward requests, invalid scripts and atomic loop-budget failure. A restored checkpoint rejects tokens from the prior session and resumes with the same scenario state.
- Headless typecheck, Creator typecheck, lint, formatting and all 23 tests passed. Reviewed the diff and whitespace.
- Next phase is P4. Narrative presentation and reward fulfillment are pending their planned phases.

## P2 · Core Domain Model

**Status** — Complete. CORE-01 and CORE-02 verified.

- Added typed static definitions, runtime snapshots, catalog validation, an injected data source, state initialization, serialization, gameplay RNG and the initial domain event. Core files are under `assets/scripts/core/{model,state,events}/`.
- Added a synthetic catalog and tests under `tests/fixtures/` and `tests/unit/core-model.test.ts`. Verified invalid definitions, initialized content isolation, round-trip snapshots and deterministic continuation.
- Headless typecheck, Creator typecheck, lint, formatting and all 17 tests passed. Reviewed the diff and whitespace. Creator uses ES2022 library declarations for core APIs while keeping its generated emit target.
- Next phase is P3. Application and platform bindings are pending their planned phases.

## P1 · Project Infrastructure

**Status** — Complete. ENV-01 verified on Apple silicon with Cocos Creator 3.8.8, Node.js 24.24.0 and npm 11.21.3.

**Completed**

- Initialized an Empty 2D Creator project with the built-in [Starter scene](../assets/scenes/Starter.scene). Creator imported the project and generated folder metadata, project settings and engine declarations. Added the core, application, adapter, presentation, content and test directories.
- Configured strict TypeScript for headless code and Creator assets, ESLint with a Cocos import boundary, Prettier, and Vitest unit and integration discovery. Pinned npm dependencies and excluded generated Creator state, dependencies and reports from Git.
- Added a project metadata smoke test and boundary tests. The [README](../README.md) documents the two typecheck commands and how to open and preview the project.

**Changed files**

| Files | Result |
| --- | --- |
| [assets/](../assets/), [.creator/](../.creator/), [settings/](../settings/), [.gitignore](../.gitignore) | Creator project settings, starter scene, asset metadata, layer directories and ignore rules. |
| [package.json](../package.json), [package-lock.json](../package-lock.json), [.nvmrc](../.nvmrc), [tsconfig.json](../tsconfig.json), [tsconfig.node.json](../tsconfig.node.json) | Pinned Node/npm tooling and strict project configurations. |
| [eslint.config.mjs](../eslint.config.mjs), [vitest.config.mts](../vitest.config.mts), [.prettierrc.json](../.prettierrc.json), [.prettierignore](../.prettierignore), [tests/](../tests/) | Import boundary, formatting configuration, test discovery, and unit and integration smoke tests. |
| [README.md](../README.md), [LICENSE_INVENTORY.md](LICENSE_INVENTORY.md), [PROGRESS.md](PROGRESS.md) | Developer setup, toolchain provenance and acceptance evidence. |

**Verification**

| Check | Result |
| --- | --- |
| Clean `npm ci` | Pass in a temporary project copy with no `node_modules/`, Creator cache or Creator process. |
| `npm run typecheck`, `npm run lint`, `npm run format:check` | Pass in the clean copy. |
| `npm test` | Pass. Seven tests across two files in headless Vitest. |
| Core import boundary | A temporary core file importing `cc` failed `npm run lint` with `no-restricted-imports`. The probe was removed. |
| `npm run typecheck:cocos` | Pass using real generated Creator declarations. A temporary adapter using `Vec2` typechecked and then rejected a string assigned to `Vec2` with TS2322. The probe was removed. |
| Creator browser preview | Pass. The editor's preview server loaded `Starter` in headless Chrome with Cocos 3.8.8 and no JavaScript or console errors. |
| Web Desktop smoke build | Pass. Creator returned exit code 36. The generated build loaded `Starter` in headless Chrome on localhost with a 1280×960 canvas and no JavaScript or console errors. |
| Change review | Checked asset-to-metadata pairs, scene references, Git ignore behavior and diff whitespace. |

**Known issues and remaining work**

- Creator's bundled declarations report upstream type errors under strict TypeScript. The Creator configuration uses `skipLibCheck` for declaration files while retaining strict checking of project scripts. The headless configuration checks without this option.
- npm 10.9.2 failed internally during lockfile resolution. The pinned npm 11.21.3 completed the install and all checks. npm 11 reported an optional `fsevents` install-script warning during the clean install.
- Full Web Desktop gameplay regression is P9. Native platform checks are P10.

**Next action** — Start P2 with the typed core model, content validation, seeded RNG, state snapshots and domain events.

## P0 · Analysis and Planning

**Status** — P0 deliverables complete. Architecture approval gates P1.

**Completed**

- Read the [migration plan](MIGRATION_PLAN.md) and inspected the target workspace. `PROGRESS.md` was absent at the start of P0. The target had no Cocos project, package manifest or tests.
- Reviewed the sibling reference documentation at `53e6fedf1d4e20ad36e7fc1bf42b128e5da9a9fb` and inventoried tracked paths and licensing notices. Identified the functional boundaries, dependencies, Godot coupling, data formats, reuse status and implementation risks.
- Proposed an engine-neutral TypeScript core, explicit Cocos adapters and original content contracts. Defined public interfaces, inputs/outputs, dependencies, strategies, complexity and acceptance criteria by module.
- Specified acceptance fixtures and checks from P1 infrastructure through P10 platform validation. Phase P0 produced documentation only.

**Changed files**

| File | Result |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Reference findings, decisions, dependency direction, platform substitutions, formats and risks. |
| [MODULES.md](MODULES.md) | Module responsibilities and interfaces, dependencies, complexity, acceptance criteria and phased backlog. |
| [TEST_PLAN.md](TEST_PLAN.md) | Planned unit, integration, browser and platform acceptance cases. |
| [LICENSE_INVENTORY.md](LICENSE_INVENTORY.md) | Reference rights evidence, reuse decisions and future dependency/asset tracking. |
| [PROGRESS.md](PROGRESS.md) | Phase status, verification and handoff. |

**Verification**

- Reviewed all five P0 deliverables against the migration plan. Checked relative links, acceptance case references, Markdown table structure and whitespace in the new files.
- `npm run typecheck`, `npm run lint` and `npm test` each stopped with `ENOENT` for `package.json`. Runtime checks begin in P1 after project setup. No Cocos preview or build was attempted.

**Known issues and remaining decisions**

- No authorized reference source components were identified. Independent implementation with original fixtures is the P0 proposal. The reference README is inconsistent about converted asset inclusion. The inventory records what the reviewed checkout tracks.
- Creator was not located in the checked application directories. P1 must locate or install the editor and confirm the exact 3.8.x patch and a supported Node version. This workspace currently exposes Node `v23.11.0` and npm `10.9.2`.
- Web storage selection, browser support and native compatibility require the later builds and tests listed in the test plan. TypeScript names and data contracts are proposals until implemented.

**Next action** — Review and approve the architecture, module scope and independent implementation approach. After approval, start P1 with a Creator-generated project and verify the three required npm commands.
