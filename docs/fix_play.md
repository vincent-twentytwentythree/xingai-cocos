# Full migration of 新改曹操傳 6.6 from Godot to Cocos Creator

**Full-port specification · 23 December 2026**

Start with [Xingai architecture](XINGAI_ARCHITECTURE.md), [the task queue](SOL_TASKS.md) and [current results](PROGRESS.md). The reference tools and scenario assignments are available. M0 remains in progress.

The deliverable is a standalone Cocos Creator game that plays the supplied Godot campaign, including **all 249 scenario files**. A player must be able to start from the original Chinese title, make the same choices, fight battles, save, resume and reach the same endings. The first visual reference is [example.png](../example.png).

## Instructions for the implementing model

1. Read this plan, [MIGRATION_PLAN.md](MIGRATION_PLAN.md), [PROGRESS.md](PROGRESS.md) and [LICENSE_INVENTORY.md](LICENSE_INVENTORY.md). The user's updated goal supersedes the earlier original-demo scope. Keep the engineering rules, test discipline and platform order. The old P0–P9 results describe **Signal Bridge**. They establish zero verified original scenarios.
2. Work in `/Volumes/zhitai4T/game/xingai-cocos`. Treat `/Volumes/zhitai4T/game/xingai-godot` as the reference. Preserve the user's checkout, screenshot and saves. Use an isolated copy and separate game user data for instrumentation and automated play. Check the Git state before changes. This workspace contained untracked user files at handoff.
3. Use the locally supplied material for the requested local port. Keep imported content and reference captures out of public source control. Document provenance and applicable permissions before distributing anything. Retain the font notice. Keep the existing demo separately accessible during development, with independent save keys and tests.
4. Execute M0–M10 in order. Each milestone ends with the checks below, a review of the changes and an update to `docs/PROGRESS.md`. Start with M0 and M1. Make M2 the first user-visible review. Continue through the full campaign. Pause for a critical decision if evidence shows the plan cannot preserve the game.
5. Use Creator 3.8.8, strict TypeScript, Node 24 and the pinned npm release. The shipped game must run with the Godot folder unavailable. Godot is a comparison tool during development. No embedded Godot player, background Godot process, GDScript runtime, Windows executable, remote game stream or screenshot-driven simulation.

## Evidence gathered before implementation

| Check | Observed baseline |
| --- | --- |
| Source | Godot commit `53e6fedf1d4e20ad36e7fc1bf42b128e5da9a9fb`. The project targets 4.7. The local `run_game.sh` launched Godot 4.8 stable on macOS. Record the exact reference version with each comparison. |
| Original assets | `du -sh game/assets` reported 739M. Excluding Godot `.import` and `.uid` sidecars leaves **9,110 files, 714,623,796 bytes**. Disk allocation, sidecars and converted formats make directory sizes unsuitable as a pass criterion. |
| Cocos at handoff | `assets/resources` occupied about 120K. A SHA-256 comparison found **zero identical payloads** with the Godot asset tree. The active Starter component opens the Signal Bridge demo. |
| Scenario inventory | **126 story files** named `R_*.json` and **123 battle files** named `S_*.json`. Together they contain 1,094 scenes and 8,012 sections. A recursive scan found 113 distinct numeric opcodes in instruction objects. The separate opcode dictionary is outside the 249. |
| Title | A windowed Godot run showed the logo followed by the same title layout as the supplied screenshot. The screenshot is 1072 × 860 including the desktop window. The game viewport begins at (56, 66) and measures 960 × 720. The 960 × 600 artwork starts at (56, 126). Compare game pixels only. The captured frame and screenshot differ slightly in color. |
| New Game | A separate headless trace starting at scenario 0 reached `R_000 → R_001 → R_150`, then the prologue popup **命運的選擇**. An autoplay trace choosing the first 兵種大對決 option reached the entry of `R_107`. This was a partial trace. The bounded runs reported ObjectDB warnings on exit. |
| Reference tests | Godot `t_parse` loaded 92 GDScript files with zero bad scripts. `t_rules`, `t_ai`, `t_strat66`, `t_rpgwalk`, `t_dialog`, `t_touch` and `t_equip` printed PASS. These checks ran against Godot only. |

### Why replacing the title or copying assets alone will fail

The demo uses a custom list of narrative steps, a synthetic map, its own rules and two save slots. The source uses EEX scenarios with conditions, nested blocks, cross-section jumps and instructions that change shared data through numeric addresses. Dialogue, inventory, battles, AI and saves all observe that data. A new TypeScript compatibility layer must reproduce those semantics. Keep one authoritative state and expose typed accessors to game systems. Isolate address handling inside the compatibility layer.

Read the reference [player guide](../../xingai-godot/docs/PLAYING.md), [architecture](../../xingai-godot/docs/ARCHITECTURE.md), [development and test guide](../../xingai-godot/docs/DEVELOPMENT.md) and [specification index](../../xingai-godot/docs/README.md). When the guide and the executable behavior differ, record the exact reproduction and use the pinned Godot build as the comparison baseline.

## Proposed layout

| Location in xingai-cocos | Responsibility |
| --- | --- |
| `tools/xingai/` | Import, validate, package, capture reference results, replay inputs, compare runs and report coverage. Accept a configurable source path. |
| `assets/scripts/core/xingai/` | TypeScript state, tables, EEX execution, story, movement, rules, battle, AI, duels and save codec. No Creator, DOM or filesystem imports. |
| `assets/scripts/application/xingai/` | Boot, stage transitions, commands, waits, saves, cancellation and replay. |
| `assets/scripts/adapters/xingai/` | Creator asset bundles, input, media, viewport and persistent storage. |
| `assets/scripts/presentation/xingai/` | Title, maps, sprites, windows, effects, dialogue, HUD and touch shell. |
| `assets/scenes/Xingai.scene` | Explicit preview and exported start scene. Preserve `Starter.scene` and its UUID for the separate demo. |
| `tests/xingai/` or existing Vitest test roots | Small fixtures, state comparisons, replay and coverage checks. Update Vitest discovery if adding a new root. |
| `docs/scenarios/` | Generated scenario inventory, progress and compact comparison summaries. Keep large logs, save fixtures and screenshots in ignored local report folders. |

## Implementation milestones

### M0 — Freeze the reference and build the comparison harness

- Record the source revision, dirty files, engine versions, asset manifest digest, locale, viewport, media configuration and test profile. Preserve a clean title capture with no ending emblems and one for every supported emblem combination.
- Launch the stock game with `./run_game.sh`. Capture real player input from the title, both first-choice paths, the first controllable story scene, a battle, a save/reload and an ending as fixtures become available. Distinguish recordings that start from the menu from direct scenario entry.
- Use `WG_SHOTS`, `WG_SHOT_EVERY`, `WG_TRACE_SEC`, `WG_TRACE_TEXT`, `WG_TRACE_OPS` and `WG_TRACE_BATTLE` as appropriate. Inspect [the reference test options](../../xingai-godot/docs/DEVELOPMENT.md) first. Add comparison-only state dumps to the isolated copy where logs lack fields. Normalize timestamps and machine paths. Keep the original instruction order and numeric values.
- Capture random draws or inject an equivalent deterministic random source on both sides. Compare the order, bounds and number of draws. A shared seed alone does not guarantee the same sequence across engines.
- Build a manifest from file names and actual metadata. Generate one row per source scenario and establish the full set before running any comparisons. Enumerate exits, direct jumps, dynamic destinations, resource references, required entry state and observed branch choices.

**Exit check** — Two runs from the same fixture produce comparable traces. A deliberate state mismatch identifies the first different scenario, scene, section, instruction and field. The inventory contains exactly 126 unique R and 123 unique S IDs for this revision.

### M1 — Import every supplied asset and make the build self-contained

| Source under `game/assets/` | Files | Work |
| --- | ---: | --- |
| `gfx/` | 8,501 | Preserve JPG, PNG, alpha, palettes as represented by the supplied images, frame boundaries, masks and lookup JSON. Verify orientation and nearest-neighbor sampling. |
| `audio/` | 341 | Index 198 MP3 and 143 WAV files. Keep BGM and sound-effect numbering, loops, volume, interruption and simultaneous playback. |
| `scripts/` | 250 | Retain the 249 EEX JSON documents and `opcodes.json`. Preserve IDs, offsets, resolved targets, variable operands and Chinese text. |
| `data/` | 13 | Validate all 11 JSON files and the two binary inputs. Read `exe_image.bin` as initial data only. Preserve the GBK translation table. |
| `fonts/` | 2 | Register the supplied Chinese font and preserve its OFL notice. Test mixed Traditional and Simplified Chinese and missing glyphs. |
| `video/` | 3 | Test logo, opening and ending decoding in each target. Convert unsupported OGV media locally to a supported format and verify duration, aspect, audio sync and skipping. |

- Create an idempotent local importer. Preserve source-relative logical keys and file extensions. Record source bytes and SHA-256, destination, output digest, importer version, conversion settings and dependencies. Detect missing paths, case collisions and duplicate IDs. Identical bytes can share storage while every key remains addressable.
- Exclude Godot sidecars and caches. Generate valid Creator metadata or package verified raw files with a Creator-supported loader. Keep source data separate from generated output. Preserve stable UUIDs across reimports. Stage updates before replacing the previous known-good package.
- Package boot assets separately from shared tables, portraits, maps, campaign art, music and videos. Load the current scenario on demand and release previous assets once pending animation and audio users have finished. Measure cold start, bytes fetched, peak memory and repeated transitions.
- Validate the table dimensions, including 1,024 person entries, 80 classes, 256 items, 128 shops and 144 strategies. Resolve image-extension substitutions such as the title's logical PNG lookup mapping to the actual JPG.

**Exit check** — All 9,110 paths have a recorded disposition. Byte-preserved assets match hashes. Converted media pass playback or frame checks. Reimporting unchanged input produces no drift. Remove access to the source tree in a test copy and resolve every packaged key through the export loader. Missing and unsupported resources produce named diagnostics.

### M2 — Fix launch and reproduce the original title first

1. Create a real Cocos boot scene with a visible loading or error state. Use a 640 × 480 logical viewport, preserve 4:3, center it with black margins and map pointer coordinates back to logical pixels. Keep visible content inside the same coordinates in Creator and Chrome.
2. Play the approximately five-second `video/logo.ogv` equivalent. Support click, Enter and Esc to skip. Prevent skip input from selecting the first menu entry. Handle browser audio restrictions with an explicit unlock path. The opening movie belongs to script execution later.
3. Compose the title from `gfx/screens/00.jpg` at (0, 40), 640 × 400. Read the three ending markers and place each earned 64 × 64 emblem from `01.png` through `03.png` at (188 + 100 × index, 340). Start BGM track 18.
4. Use the eight source frames in `gfx/ui/u_select/11.png`. Draw the four 176 × 44 controls at x = 432 and y = 88, 152, 216, 280. Frames 0–3 are idle and 4–7 highlighted. Play `audio/se/se15.wav` on entering a new highlighted button. Follow [title_menu.gd](../../xingai-godot/game/src/ui/title_menu.gd) for hit boundaries, arrows, Enter, click and touch release.
5. Route **刀兵初現** to scenario 0, **烽煙再起** to continue or ten slots, **沙場點兵** to settings and **南山放馬** to the platform exit action. Browser tabs that cannot close should show clear exit guidance. Track that platform difference. Do not route any option into Signal Bridge.
6. Set the exported start scene explicitly. Verify Creator's scene selector after a clean import and restart. Provide an explicit preview command that resolves the scene UUID from its metadata if Creator defaults to an empty scene. Implement a local HTTP launch command for the export, with diagnostics for missing build, busy port and direct file opening.

**First review** — Provide the supplied screenshot, Godot frame, Creator browser frame, exported Chrome frame and a difference image at matching dimensions. Verify title geometry, text, black bands, button states, audio and input. Report any pending destinations separately. Final menu acceptance requires all four real actions after M4–M8. Never use the screenshot as the game background.

### M3 — Reproduce shared game state and data access

- Trace [mem.gd](../../xingai-godot/game/src/core/mem.gd), [game.gd](../../xingai-godot/game/src/core/game.gd) and [memory notes](../../xingai-godot/docs/memory.md). Implement checked little-endian byte, word and integer access, signed conversion, sparse pages, pointer indirection, initial image, person and shop heap, battle map buffer, flags, EV and PT variables, text encoding and save ranges.
- Implement typed person, equipment, party, inventory, resource, settings, status and battle-unit views. Keep writes coherent in both directions. Handle the original 250 battle slots, empty sentinels, caps, reset rules and the difference between a new campaign and permanent records.
- Compare initialization, address aliases, boundary values, GBK strings, flags, inventory changes and equipment effects against Godot fixtures. Check that starting a second game removes prior temporary state.

**Exit check** — Normalized state agrees after reset and a series of scripted and player mutations. A raw field change immediately affects the typed view and a typed mutation is visible to an EEX instruction.

### M4 — Run the original EEX scenarios and prove New Game

- Implement a dedicated EEX reader and interpreter using [eex_vm.gd](../../xingai-godot/game/src/core/eex_vm.gd), [script_host.gd](../../xingai-godot/game/src/core/script_host.gd), [EEX notes](../../xingai-godot/docs/eex.md) and the supplied JSON. Preserve section ordering, last eligible section wins, per-depth IF/ELSE state, END rules, conditional and cross-section jumps, scene advance and scenario changes.
- Generate a handler inventory by opcode, context, extension subcommand and special function. Include condition operands and nested instructions. Record handler tests and runtime hits separately. Validate indirect variables, signedness, choice registers, data transfer, text expansion and memory side effects.
- Represent dialogue, choices, movement, animation, cutscene, battle and input waits explicitly. Track execution generation, cursor, next operation, outstanding response and resume state. Cancel stale work on title, load or stage transition. Yield periodically and detect non-progress. Unknown operations must report their full location and fail the affected test.
- Follow [main.gd](../../xingai-godot/game/src/main.gd) for transitions. Even scenario numbers select R and odd numbers S using integer division by two. Script jumps override normal progression. File numbering has gaps, so discover the actual set from the source directory.
- Start by clicking the title button. Compare `R_000 → R_001 → R_150`, the prologue, the guide, the granted items and both answers to the first question. Verify entry into `R_107` on the first option. Capture the other branch from Godot before asserting its destination.

**Exit check** — All 249 files parse. The first real player path agrees instruction by instruction through both answers. Report pending handlers. A parser pass grants no gameplay credit.

### M5 — Restore story presentation and the player menus

- Follow `story/story_stage.gd`, `story/rpg_actor.gd` and `ui/`. Render the 640 × 400 scene at y = 40. Implement isometric placement, walk timing, facing, occlusion masks, animation frames, parallel movement and actor-click conditions. Compare actor positions after every step.
- Implement portraits, dialogue positioning, names, typewriter timing, line wrapping, paging, colored text, choices, long-list scrolling, captions, chapter titles, fades, sound and movies. Preserve whether the first click reveals text or advances the script.
- Rebuild party information, items, history, shop pricing and stock, equipment transfer, default equipment, warehouse limits, forced deployments, sorting, minimum sortie size, disabled actions and story-specific save restrictions. Include settings, cancel/confirm behavior, keyboard shortcuts and fast-forward.
- Compare a linear scene, an interactive map, a choice that changes a later flag, a shopping and equipment sequence, and a sortie through battle handoff. Add at least one fixture for every distinct window and interaction type.

**Exit check** — The player can reach the first actual campaign battle through the menu and story, with the expected team, equipment, gold, flags and deployment. Record entry state for each reachable story scenario. Finish remaining branches in M9.

### M6 — Port tactical battles, strategy and AI

- Use [battle notes](../../xingai-godot/docs/battle.md), [rules](../../xingai-godot/docs/rules.md), [skills](../../xingai-godot/docs/skills.md), [AI](../../xingai-godot/docs/ai.md) and `game/src/battle/`. Load actual maps and terrain. Reproduce deployment, map patches, occupied cells, reinforcement, timed events, checkpoint polling, weather, turn limits and player → ally → enemy phases.
- Match movement cost, tie-breaking, reachable cells, facing, attack and strategy shapes, target legality, cancellation, additional moves and actions. Support attack, strategy, item, exchange, joint attack, special skill, wait and undo.
- Compare effective stats, hit and damage calculations, criticals, counterattacks, buffs, ailments, healing, revival, special effects, morale, experience, growth, rewards and death triggers. Implement every supplied strategy and relevant class, item and person effect. Preserve rounding and draw order.
- Reproduce AI orders, priorities, movement evaluation, targeting, threat and tie resolution. Compare legal candidates and selected actions with the same input state. Verify victory, defeat, retry, branching aftermath and retreat.
- Render original units, terrain, effects, camera motion, movement and attack ranges, status panels, menu windows, minimap, battle conditions, display toggles and hotkeys. Validate mouse, keyboard, drag and touch paths against the same game commands.

**Exit check** — Replay the first campaign battle from the actual sortie. Compare deployment, each phase boundary, action order, HP/MP/SP changes, effects, completion and next scenario. Repeat across all 123 battle files in M9 with their entry fixtures.

### M7 — Complete special systems and endings

- Port scripted and command duels, the three training-ground modes, scripted training, side chapters, alternate routes, puzzles, optional challenges and scenario-specific special functions. Use [duel notes](../../xingai-godot/docs/duel.md) and the reference stage handlers.
- Trace game over, retry, return to title, ending branches, credits, final video, collected items and title emblems. Verify that aborted scenes cannot issue further dialogue, apply a reward twice or leave looping audio playing.
- Derive explicit coverage requirements from the opcode inventory and route graph. Exercise each observed special function with representative valid and edge states. Identify any reference defects separately.

**Exit check** — All distinct endings and unlocks have recorded comparison evidence. Returning to the title and starting another game preserve exactly the intended permanent data.

### M8 — Restore saves, autosave and settings

- Match ten independent manual slots plus autosave, save-list metadata, story restrictions, mid-battle saves, game-over retry, permanent records and settings. Preserve the Godot checkpoint semantics at scenario entry, story input waits and idle player phases.
- Serialize the actual gameplay state, including changed memory ranges, heap and sparse pages, party, inventory, scene and script state, actor positions, turn and pending triggers. Restore to the same next legal action. Use versioned validation and transactional replacement. On Web, measure real save sizes and use IndexedDB if local storage cannot handle the full set.
- Test focus loss, page reload, interrupted writes, quota errors, malformed and future saves, repeated loads and upgrades. Ensure the last valid slot survives failures. Keep Signal Bridge slots isolated.
- Compare with disposable copies of Godot saves. Document whether direct Godot JSON import is supported and test it separately from Cocos round trips. The reference itself does not load original Windows slot files. Never overwrite the player's source saves.

**Exit check** — Resume representative story, battle and branching saves, then replay identical actions against uninterrupted runs. Compare state and next events. Verify the title's continue and slot selection with empty, full and damaged slots.

### M9 — Prove all 249 scenarios and connected routes

Generate a report from the inventory using the [scenario replay evidence contract](scenarios/EVIDENCE.md). Each row must include the source digest, kind, ID, entry fixture and predecessor, input tape, random source, expected checkpoints, observed checkpoints, next scenario or terminal state, uncovered branches, comparison result, evidence paths and first failure.

| Status | Evidence required |
| --- | --- |
| Inventoried | Actual source file and digest recorded. |
| Packaged | Build loader resolves the correct source or verified conversion. |
| Parsed | All scenes, sections, conditions, instructions and targets inspected. |
| Entered | The correct initial state is present and execution starts. |
| Played | Replayed through the expected exit or legitimate terminal state with no forced bypass. |
| Matched | Equivalent inputs produced matching Godot and Cocos checkpoint states, visible interactions and exit. Evidence is linked. |
| Blocked or divergent | Exact first mismatch, reproduction command, source behavior and remaining work recorded. The row stays open. |

Run every file in an isolated fixture, then replay connected routes from New Game to validate carried state. Build fixtures from real predecessors or verified source saves. Direct scenario starts are useful for diagnosis but can omit earlier flags and party changes. Include both sides of consequential choices, optional routes, alternate endings, dialogue waits, required defeats, victory and save/resume variants. Track branch and opcode coverage independently of file counts.

Compare at entry, section selection, user waits, resource grants, turn boundaries, objective changes, save/load and exit. Log semantic fields and differences, including variables, flags, party, inventories, units, terrain, turn, weather, positions, active triggers, result and next file. Use exact comparisons for discrete state. For screenshots align the same viewport and interaction state, record differences and define tolerances from repeated Godot captures. Keep geometry and hit targets exact. Review animation and audio timing separately.

The reference autoplay harness can force victories, retry, skip battles or abandon stalled stories. **Disallow those shortcuts in acceptance runs.** Track any `WG_GOD`, `WG_SKIPBATTLES`, forced aftermath, retry skip, unimplemented operation, timeout or missing resource as invalid evidence. If a scenario appears unreachable, demonstrate why, construct a valid isolated fixture and report its reachability separately. If Godot itself fails, record the failure and request a decision before claiming equivalence.

**Exit check** — **126/126 story and 123/123 battle scenarios matched**, every required route and ending checked, no missing or duplicate rows, no unresolved required handlers, no silent skips and no unexplained differences. Include a reproducible list of all IDs and evidence. A single campaign playthrough cannot certify mutually exclusive branches.

### M10 — Ship and validate each target

- Verify a clean import, explicit preview scene and fresh Web Desktop export. Start the export over HTTP with no source project, editor cache or reference process available. Verify startup under normal Chrome graphics settings and a separate automated profile. Capture the actual visible title, first click, a choice, battle input, reload and ending.
- Run the full scenario regression against the packaged content. Exercise real browser input for representative story, battle, special-system and save routes. Report headless rules coverage and rendered UI coverage separately. Measure startup, scene load, long-session memory, frame pacing and save size.
- Validate Windows and macOS next, followed by Android and iOS. Check real storage, resume, audio, video, fullscreen, 4:3 layout, high DPI and touch controls including 菜单, 返回 and 快进. Previous native attempts lacked Windows Visual Studio and full macOS Xcode. Check the installed toolchains again before claiming any native result.
- Deliver source, import/build directions, verified build location, exact launch steps, comparison report and unresolved platform differences. Keep a reviewable distinction between Web acceptance and each native target.

**Exit check** — A fresh user can launch the original game from the supplied instructions. Each platform marked supported has a verified build and runtime report. Outstanding native work remains open independently of the Web result.

## Reproduction and reporting contract

### Reference checks

Run from the isolated Godot copy. These are reference commands. The second run bypasses the title and stops after a bounded number of frames.

```sh
shots="$(mktemp -d)"
WG_SHOTS="$shots" WG_SHOT_EVERY=0.7 ./run_game.sh --audio-driver Dummy --max-fps 30 --quit-after 310
WG_START=0 WG_TRACE_SEC=1 WG_TRACE_TEXT=1 WG_TRACE_OPS=1 ./run_game.sh --headless --quit-after 120
```

Use an additional run with normal audio for music and effects. Capture the actual menu selection and first choice independently. A timed exit cannot prove completion.

### Target checks for every implementation milestone

Use the pinned toolchain. Run Creator once to generate declarations where needed. Review tracked and untracked changes, resource metadata, UUIDs and generated inputs. Preserve existing tests.

```sh
npm run typecheck
npm run typecheck:cocos
npm run lint
npm test
npm run format:check
```

The inventory command is available. The remaining commands below are planned interfaces. The [task queue](SOL_TASKS.md) assigns implementation and verification.

| Proposed command | Purpose |
| --- | --- |
| `npm run xingai:inventory -- --source ../xingai-godot/game/assets` | Generate the private input manifest and public scenario assignment rows. |
| `npm run xingai:import -- --source ../xingai-godot/game/assets` | Stage and verify local bundles. |
| `npm run xingai:preview` | Resolve the original scene on the running Creator preview server. |
| `npm run play` | Check the Web export and serve it on loopback with a clickable URL. |
| `npm run xingai:compare -- --scenario R_000` | Compare one scenario's recorded evidence and report the earliest difference. |
| `npm run xingai:compare -- --batch opening` | Compare every scenario in the opening batch. |
| `npm run xingai:compare -- --all` | Compare all indexed scenarios and fail on incomplete evidence. |
| `npm run xingai:browser` | Check visible frames, input, startup errors, network failures and persistence. |
| `npm run xingai:report` | Publish local coverage counts and evidence references, grouped by kind and route. |

Report each milestone with changed files, commands, environment, elapsed test time, pass/fail counts, evidence, remaining blockers and next action. Record the original port in its own section of PROGRESS.md. Never transfer demo test counts into the port's coverage.

### Known launch failures to keep as regression cases

- Creator's previous default `current_scene` preview loaded an unnamed scene with only a camera under Canvas. It rendered a black screen with the FPS overlay and no exception. Explicitly selecting Starter showed Signal Bridge. Verify the new Xingai entry point by scene name, component, rendered title and successful input.
- Opening `build/web-desktop/index.html` via `file://` blocked the SystemJS import map in Chrome. The previous build worked when served over HTTP. Provide readable file-open guidance in the build template and document the launch command. Preserve browser security settings.
- The existing [web smoke test](../tools/web-smoke.mjs) checks Signal Bridge. Keep it scoped to the demo. The new game needs independent assertions derived from the source recordings.

## First prompt for the next model

Use the [T01 assignment](SOL_TASKS.md#first-assignment-to-paste-into-gpt-62-sol). Continue through the queue and use the milestone exit checks above.
