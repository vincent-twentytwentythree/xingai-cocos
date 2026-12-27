# GPT-6.2-Sol implementation queue

[Architecture](XINGAI_ARCHITECTURE.md) · [Milestone requirements](fix_play.md) · [Scenario batches](scenarios/WORKLOAD.md) · [Progress](PROGRESS.md)

## Resuming work

Read [the short handoff](SOL_HANDOFF.md) and the assigned row below. Refer to the matching milestone, architecture section or evidence only as needed. Preserve the supplied Godot project. Keep comparisons tied to the same source revision and inventory.

Use one fresh GPT-6.2-Sol medium worker at a time without inherited conversation history. Give it one bounded change. Do not resume large historical workers. Use targeted file ranges and tests. Store verbose logs under `.xingai/evidence/` and return only the result, first failure and evidence path. The coordinator owns the handoff, progress and release. Run each full acceptance gate once per revision and reuse its evidence.

## M0–M2 · Baseline, local packages and first visual review

| ID | Requires | Deliverable and ownership | Evidence to return |
| --- | --- | --- | --- |
| T01 | Prepared tools | Normalize Godot events and compare structured checkpoints under `tools/xingai/compare/`. Add `xingai:compare` and identify scenario, scene, section, instruction, field, expected and actual at the first mismatch. | Match repeated traces, detect a changed flag and missing final event. Identify forced skips and stale digest. |
| T02 | Prepared tools | Extend `tools/xingai/reference.py` and fixtures. Capture normal title input, both branches, random draws and state dumps in an isolated copy. Include an actual player entry through New Game. | Reproduce both paths, record input coordinates and choices, archive title with normal logo/audio, verify the source and player profile are intact. |
| T03 | T01, T02 | Create `tools/xingai/import/` and `xingai:import`. Stage indexed input, validate tables and metadata, detect collisions, generate a boot manifest and transactionally publish a package generation. | 9,110 input dispositions, stable repeated output, interrupted import recovery and named bad inputs. |
| T04 | T03 | Implement `application/xingai/content.ts` and `adapters/xingai/content/`. Read data and release stage leases. Resolve packaged variants and named errors. | Probe all keys in a fresh exported build with the source unavailable. Report startup bytes, memory and old-stage release. |
| T05 | T03 | Implement `adapters/xingai/media/`. Preserve audio numbering, decode video, verify conversions and font coverage. Include the OFL notice. | Verify three movies, skip/complete, user gesture unlock, loops, interruptions, concurrent effects and Chinese glyph samples. |
| T06 | T04, T05 | Own `Xingai.scene`, boot component, preview/export configuration, local HTTP command and Web diagnostics. Use independent scene IDs, explicit start scene and actionable resource errors. | Clean import and restart, correct preview and build scene, missing bundle and busy-port errors, HTTP launch and correct demo launch. |
| T07 | T04, T05 | Own `presentation/xingai/title/` and viewport/input transforms. Implement title composition and menu commands using supplied local resources. Include all eight ending states. | Fixed logical hit areas at multiple scales, keyboard, hover sound, touch release and video skip isolation. Report which actions await downstream integration. |
| T08 | T06, T07 | Integrate T07 into T06. Add `xingai:browser` in `tools/xingai/browser/` and compare the supplied screenshot, Godot, Creator preview and exported Web frames. | Deliver the first review with matched viewport crops, difference images, event logs and launch command. Repeat after T26 for real menu actions. |

## M3–M5 · Shared state, script execution and story

| ID | Requires | Deliverable and ownership | Evidence to return |
| --- | --- | --- | --- |
| T09 | T08 | `core/xingai/state/memory/` handles fixed-width data, pointers, bounds, byte image, sparse pages and GBK conversion. | Boundary and signed cases, aliases, corrupt tables, reset and mutation comparison with Godot. |
| T10 | T09 | `core/xingai/state/records/` owns typed views, flags, EV/PT, people, party, bag, shops, units, settings and RNG. | Cross-view writes and independent new games. Replay identical random requests and reject the first reordered draw. |
| T11 | T10 | `core/xingai/eex/decode/` validates every JSON document, conditions, target offsets, special functions and subcommands. Generate the handler register. | 249 identity and structural checks, 113 observed opcodes reconciled, extension counts and corrupted fixture failures. |
| T12 | T11 | `core/xingai/eex/machine/` implements polling, IF/ELSE, jump scope, waits, cancellation, progress budgets and explicit faults. | Step tests for each control-flow case, stale replies, missing handlers and resumable yields. |
| T13 | T11 | `core/xingai/eex/handlers/` implements common operations, indirect arguments, transfers, party changes, flags, choice registers, text expansion and typed presentation requests. | Compare state after representative instructions and every common handler on the recorded opening paths. |
| T14 | T12, T13 | `application/xingai/session/` owns generation, run loop, course of scenario transitions and stage host selection. Wire New Game. | Actual title input into R_000, R_001, R_150 and both recorded exits. Compare choice and grant order. Report first unsupported instruction. |
| T15 | T14 | `core/xingai/story/` and `presentation/xingai/story/` own backgrounds, isometric actors, movement groups, clicks, triggers and camera. | Interactive and linear story fixtures with actor pixel positions, facing and click polling. |
| T16 | T14 | `presentation/xingai/windows/` owns dialogue, captions, paging, colors, history, settings, long menus, text speed and transitions. | Source window comparisons, edge clicks, confirm/cancel, fast-forward and long multilingual content. |
| T17 | T15, T16 | Own story commands, shop and equipment changes, warehouse, sortie and forced deployments. Integrate story to first battle entry. | Follow a connected player route through trade, party changes and deployment. Compare team, resources and entry flags. |

## M6–M8 · Battle, special systems and persistence

| ID | Requires | Deliverable and ownership | Evidence to return |
| --- | --- | --- | --- |
| T18 | T17 | `core/xingai/battle/map/` handles map decoding, occupancy, movement, facing, weather, ranges, spawn and reinforcement. | Legal cells, tie breaks, route, terrain, occupancy and deployment match reference fixtures. |
| T19 | T17 | `core/xingai/battle/rules/` owns stats, growth, skills, item effects, damage, healing, statuses and strategies. | Table-driven comparisons including all strategy entries, integer rounding and RNG order. |
| T20 | T18, T19 | `core/xingai/battle/turns/` owns commands, rollback, battle-only script operations, phases, checkpoints, objectives and aftermath. | Full turn sequence, undo, extra actions, victory, defeat, retry and branching exits. |
| T21 | T20 | `core/xingai/battle/ai/` owns candidate evaluation, priorities, movement scoring and target ties. | Replay ally and enemy turns, compare chosen action, draw order and resulting state, reject illegal commands. |
| T22 | T20 | `presentation/xingai/battle/` owns board, camera, sprites, effects, HUD, minimap, menus and shortcuts. | Connect T21 before M6 acceptance. Play the first actual sortie through aftermath and compare turn checkpoints and UI. |
| T23 | T21, T22 | Own duels, training, scripted minigames and special operations. Track every remaining handler by context and subcommand. | One fixture per distinct system plus branch, failure and cancellation cases. |
| T24 | T23 | Own permanent achievement state, endings, credits, retry and return-to-title transitions. | Each ending persists its marker and returns to title. New campaigns reset the correct fields. |
| T25 | T24 | `core/xingai/save/` owns versioning, validation, migration and stage snapshots. | Round trips at story, branch and mid-battle checkpoints, including next legal input and replay continuity. |
| T26 | T25 | Own storage, ten manual slots, autosave, lifecycle and load UI. Integrate settings and all four title actions. | Quota and crash recovery, stale loads, isolated demo saves, real reload and repeat T08 with all actions. |

## M9–M10 · Comparison and deployment

| ID | Requires | Deliverable and ownership | Evidence to return |
| --- | --- | --- | --- |
| T27 | T26 | Implement `xingai:report` and batch selection in the comparator. Join results against inventory keys and hashes. | Fail on stale build, duplicate ID, missing route, unknown handler, forced skip or absent checkpoint. Trial the opening batch first. |
| T28 | T27 | Assign one run per [batch](scenarios/WORKLOAD.md). Start with opening, then eight story batches and eight battle batches. | Return one evidence record per assigned ID, original entry state, inputs, observed route, expected exit, actual exit and first discrepancy. |
| T29 | All T28 batches | Own connected progression, alternate endings and cross-stage save/load replay. Route shared defects back to the owning task and rerun affected batches. | 126/126 story and 123/123 battle matches plus connected routes. Explicitly list any blocked reference paths. |
| T30 | T29 | Own clean standalone Web Desktop build, end-to-end input, media, storage and memory measurements. | Fresh Chrome profile, actual title, story, battle, restore and ending. Demonstrate independence from the Godot tree. |
| T31 | T30 | Validate Windows and macOS on their build hosts, then Android and iOS with touch, suspend/resume and audio. | Build identity, host/toolchain, device, verified gameplay and exact failures per platform. |

### Per-batch prompt for T28

> Run T28 for batch [batch name] in docs/scenarios/WORKLOAD.md. Use the generated inventory as the source of IDs. Record each replay under .xingai/evidence/[build]/[batch]/[id]/ using the [replay evidence contract](scenarios/EVIDENCE.md). Include the initial snapshot and its predecessor, input tape, ordered random draws, section and state comparisons, visible UI checks and the exit. Mark missing evidence or a forced bypass as blocked. File shared runtime discrepancies with the owning task and attach the smallest reproduction. Return counts and evidence paths.

## Completion checks

Use Node 24 with the pinned npm version and Python 3. Generate Creator declarations before the Creator typecheck. Run from the Cocos root.

```sh
npm run xingai:test
npm run typecheck
npm run typecheck:cocos
npm run lint
npm test
npm run format:check
```

Regenerate the inventory after input changes. Refresh reference captures for a new reference build, trace change or capture change. Use the relevant browser and comparison commands as each becomes available. Review the diff, including untracked files and Creator metadata. Record build and source versions, files, test results, reproduction steps, evidence paths, known gaps and next task in [PROGRESS.md](PROGRESS.md). Retain separate counts for inventory, parsing, execution and equivalence.
