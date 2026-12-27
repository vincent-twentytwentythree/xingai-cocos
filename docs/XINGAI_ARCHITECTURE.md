# Xingai architecture for Cocos Creator

[Product and acceptance criteria](fix_play.md) · [GPT-6.2-Sol tasks](SOL_TASKS.md) · [Scenario assignments](scenarios/WORKLOAD.md) · [Status](PROGRESS.md)

## Decision

Add Xingai as a second entry point in the existing Creator 3.8.8 project. Keep one independent TypeScript runtime for the entire campaign. Drive it from the supplied EEX data, with one story stage and one tactical stage shared across all 249 files. Create the Creator scene once. Switch stage state inside it at scenario transitions.

The existing [session](../assets/scripts/application/session.ts) ties together the Relay catalog, narrative steps, combat rules, two-slot codec and rewards. Its types cannot represent the script-addressable fields and checkpoint semantics used by Xingai. Preserve that session as the working Signal Bridge baseline. Share engineering tools, the existing test runner and proven independent utilities. Extract shared runtime code only once the two callers have equivalent requirements and tests.

The implementation uses one script interpreter, campaign session and battle runtime across the imported scenarios. The interface sketches below describe the original design. [The earlier architecture](ARCHITECTURE.md) describes the demo.

## Verifying connected play

The [chapter runner](../tools/xingai/CONNECTED_CHAPTERS.md) loads a pair of verified saves in an isolated Godot profile and a clean browser profile. It replays the player's choices, dialogue clicks, camp interactions and deployment. One story file may immediately redirect to another and return later. The recorder distinguishes each visit by ordinal and preserves the entry and exit of a redirect even when no click occurs.

The headless pilot proposes legal battle inputs against the browser entry save. A failed proposal can be retried from that same entry with a different policy and the same random seed. Only the native game and the published Web build can supply the observed outcome. The next chapter starts from their independently saved states after the runner verifies the pair. The report tracks visual discrepancies separately and requires strict comparison for scenario credit.

Battle movement uses two observations of a unit. Its record supplies its position, HP and status. The map cell supplies the slot used for a targeting click. During a walk through a friendly unit, the original game can leave a live unit on a cell with no targetable slot. Keep the two observations distinct. A pilot that cannot win from such a position must try another legal approach.

Dialogue uses the [approved visibility exception](scenarios/EVIDENCE.md#approved-visibility-exception). Record both raw placements. Correct clipping in Cocos while preserving the speaker, text, page breaks and input sequence. Compare camera, targeting, action menus and duel controls independently.

## Dependency direction

```mermaid
flowchart TD
  Scene["Xingai.scene and XingaiBoot"] --> UI["Presentation and input bindings"]
  Scene --> Platform["Creator adapters"]
  Scene --> Session["XingaiSession"]
  UI --> Session
  Platform -. implements ports .-> Session
  Session --> VM["EEX interpreter"]
  Session --> Stages["Story and tactical stages"]
  VM --> State["Typed game state and compatibility memory"]
  Stages --> State
  Runner["Headless replay"] --> Session
  Import["Offline importer"] --> Bundle["Local Creator bundles"]
  Platform --> Bundle
```

Arrows represent dependencies. The session accepts injected ports and emits immutable view data and effects. The replay runner uses the same session as the scene. Offline comparison runs may launch Godot. A packaged game resolves every dependency locally.

| Proposed location under `assets/scripts/` | Owner and limits |
| --- | --- |
| `core/xingai/state/` | Own fixed-width values, checked address translation, base data, mutable pages and typed records. Keep address constants here. |
| `core/xingai/eex/` | Decode and validate instruction documents, resolve operands and control flow, expose resumable instruction cursors. |
| `core/xingai/{story,battle,duel}/` | Apply stage rules, derive views, handle commands, evaluate triggers and emit effects. AI uses battle legality queries and commands. |
| `core/xingai/save/` | Encode and validate campaign and stage snapshots. Keep permanent records distinct from campaign slots. |
| `application/xingai/` | Own the active run, transitions, resource lifetime, commands, cancellation and persistence. Define the ports here. |
| `adapters/xingai/` | Implement package access, display sizing, input conversion, media and persistent storage. |
| `presentation/xingai/` | Compose the scene, display views, deliver input and acknowledge effects. Dispose scene-owned listeners, tweens and audio together. |
| `tests/{unit,integration}/xingai/` | Exercise the same TypeScript via Vitest with fixture ports. Keep machine-specific input under `.xingai/`. |

ESLint now checks resolved local imports in the two engine-independent layers, including re-exports, dynamic string imports, Cocos project aliases and TypeScript import types. Application can import core. Core cannot import application. Both layers reject adapters, presentation and Cocos imports. Each code review should also check browser globals, Node dependencies, computed imports and accidental demo coupling.

## Contracts to implement at the first consuming task

| Contract | Call and result | Failure or lifetime rule |
| --- | --- | --- |
| Content | `ContentSource.read(key) → Promise<Uint8Array>` for data. `MediaSource.acquire(key) → Promise<MediaLease>` in the adapter for texture, sound and movie handles. | Use case-sensitive source-relative keys with extension. Verify package generation and bounds. Release leases on stage teardown and on late completion. |
| State | `CampaignState` owns party, inventory, history, compatibility bytes, permanent record view and random source. Provide typed access to the same bytes as script reads and writes. | One authoritative representation per field. Never synchronize two mutable copies of HP, flags, EV or unit position. |
| Interpreter | `advance(state, cursor, response?, budget) → Step`. Step variants are yield, wait, transition, finish and fault. | Budget exhaustion yields a resumable cursor. Detect repeated non-progress. A fault identifies file, scene, section, PC, operation, extension and reason. |
| Session | `dispatch(command) → Update` with a read-only view, ordered effects and the next pending input. Commands include generation and wait ID when resolving a wait. | Accept a response once. Bump generation before loading, restarting or leaving a stage. Reject stale commands and delayed callbacks before mutation. |
| Randomness | `draw(bound, purpose) → integer` recorded with its ordinal. | Persist generator state. Replay checks ordinal, purpose, bound and value, then fails at the first divergence. |
| Saves | `read(slot)`, `replace(slot, snapshot, summary)`, `list()` plus a separate permanent record. | Use the Xingai namespace for slots 0–9 and autosave. A failed transaction preserves the prior snapshot and summary. |
| Comparison | `TraceSink.record(checkpoint)` accepting source revision, input digest, route, step and normalized state. | A recording is evidence only after its input and initial state match the comparison run. Report the earliest differing field. |

### Content lifecycle

1. Run `npm run xingai:inventory`. The private `.xingai/inventory.json` has a format version, digest, per-key byte count and SHA-256, and scenario statistics including opcode counts, extension counts and raw jump operands. The digest covers the sorted key-to-file metadata map. Use it to invalidate stale fixtures.
2. Build the importer around this index. Stage a new generation under `.xingai/staging/`. Publish a small boot index, title assets and separate shared, map, audio, video and scenario groups. For the Web prototype, test Creator BufferAsset packages with indexed byte ranges for binary tables and JSON. Verify cold load and peak memory before deciding shard sizes. Use Creator media formats for independently streamed assets.
3. Keep source, generated payloads and derived test captures local. Reserve `assets/resources/xingai/` for generated Creator content. If separate asset bundles are needed, configure their root and ignore rules before generating them. Commit stable scene and script metadata. Keep a deterministic mapping from logical keys to generated metadata for repeat imports.
4. Open a build without the source folder mounted in the test environment. Probe every packaged key. Confirm that reaching the title fetches only boot dependencies. A missing package is a visible error with its logical key and build generation. A previously loaded demo cannot be a fallback.

### Execution and state

- Bootstrap from the supplied tables, GBK mapping and initial byte data. Treat binary input as inert data. Implement source-width reads, signed conversion, sparse page handling, pointer aliasing, reset and typed views behind one compatibility boundary. See [reference memory](../../xingai-godot/docs/memory.md).
- Identify a scenario by its actual file ID and runtime number. Names have gaps. Look up the next number in the manifest after the host applies stage completion, explicit jumps and any EV-dependent effects. Raw jump operands alone cannot establish a route.
- EEX section polling selects the last eligible section. Keep condition results, pending next-scene flags and block exits per nesting level. Track script offsets as well as instruction indices for jumps. Model yields, effect waits and player input separately. Preserve grouped actor movement and checkpoint polling order. See [reference interpreter](../../xingai-godot/game/src/core/eex_vm.gd).
- The application owns the transition sequence. Validate the next stage and its dependencies, cancel the previous generation, dispose the previous stage and install the new state. Loading a corrupt save or a missing bundle must leave a recoverable screen. Expose only complete checkpoints to persistence. Never serialize a Promise, scene node or audio handle.
- Save the active stage, cursor, wait type, heaps and changed ranges, random state and pending triggers needed to produce the next legal action. Issue fresh wait IDs on restore. Test a stale response, repeated load and a save between two effects. Measure serialized data across ten full slots before selecting Web storage.
- Use ordered command and effect logs during verification. Emit as much information as needed to explain differences in attack order, draw order, branch choice, inventory, stage exit and visible events. Keep recording optional in production.

### Campaign persistence on Web

The opening body and summary total 646,544 bytes. Ten such slots plus the autosave would take about 7.1 MB before browser overhead. Use a separate Xingai IndexedDB database. Store each body and summary together in one read/write transaction with the slot number as key. Keep the small permanent record independent. Only report a save after transaction completion. Abort, quota failure and blocked storage must leave the game playable and the previous valid slot intact.

The session owns checkpoint eligibility and restore. The application tracks elapsed play time and the last title or chapter label (0x18 or 0x67). Capture scenario entry before execution, then retain the last safe story wait or idle player phase. Write slot −1 at entry, at one-minute intervals during play and on backgrounding. Serialize writes to avoid replacing a newer checkpoint with an older one. The ten manual slots use keys 0 through 9. Only expose manual saving from menus allowed by the [source stage](../../xingai-godot/game/src/main.gd).

On load, validate a candidate campaign and its resources before replacing the current one. Resume an entry by running its first instruction. Resume a saved wait by reissuing its pending interaction and rebuilding the display. Reject stale callbacks and preserve the active session on failure. Cocos v1 and Godot JSON are separate formats. Never write to the source save directory.

Construct `CampaignSaveController(session, storage, { onError })` around the campaign session and call `observe(update)` synchronously at the start of its publish callback. The controller captures scenario entries immediately and keeps the latest valid story input, story idle or idle player phase for the next minute tick. A restored entry starts counting from its saved play time before the first update is rendered. Returning to the title or leaving a defeated battle flushes the checkpoint for Continue. Natural campaign completion clears the autosave.

Call `list()` for slot summaries, `saveManual(slot)` for slots 0–9 and `load(slot)` for a manual slot or `AUTOSAVE_SLOT`. The manual result `disabled` maps to 「目前禁止存檔」 and `unavailable` indicates that the session has no safe manual checkpoint. A load can return `empty`, `stale` or `failed` while keeping the current campaign. Call `cancelLoad()` when the slot picker closes, `flush()` at stable camp and player phases and on backgrounding and `dispose()` when unmounting to cancel pending loads, stop the timer and flush writes. The Web mount flushes early because an immediate reload can interrupt a transaction started on page hide. Failed writes leave the prior slot intact, and pending autosave changes retry on a later tick or flush.

### Scene and input

Use `assets/scenes/Xingai.scene` with an independent UUID, boot component and explicit preview and build entry. Keep the current `Starter.scene` available for demo regressions. Select the correct build by launch scene identity and rendered content. A successful HTTP status or running FPS counter cannot establish which game booted.

Use the 640 × 480 logical frame with the same scale on both axes. Compute scale as the smaller of viewport width / 640 and viewport height / 480. Center the result. Map input from the canvas CSS bounds through the inverse transform, reject margins and apply a single vertical-axis conversion. At 960 × 720 the game scale is 1.5. At 1280 × 800 the horizontal margins are approximately 106.67 CSS pixels. Test both sizes, a narrow screen, resizing and a high-DPI screen. Account for the existing demo's fixed-height resolution and the global Web template background when launching either scene.

Battle dialogue uses the authored speaker cell and Godot's battle portrait side and docking rules. Retain the pre-scroll position if it fits. Otherwise compute the dock using the settled camera. Wait for the actual portrait and speaker marker to load before accepting the advance. When Godot's geometry clips the portrait, parchment, text or speech mark, the Web layout keeps the window inside the 640 × 480 frame and moves the mark clear of the dialogue if needed. For example, the first soldier's line at S_000 instruction 108 opens below the frame while Godot pans. A speaker without a deployed unit uses the battle window's center anchor without a speech mark.

Combat rules emit ordered motion events for critical lines and strategy introductions. Resolve personal lines and generic variants using the same random draws that determine the attack. The presentation layer renders these events through the campaign windows. A fast-forward request may shorten a motion but must leave its interactive dialogue and popups available until the player advances. Keep these transient waits separate from EEX replies. The replay observer records the originating script location and actual input for both.

## Connected scenario replay

A script ID alone cannot identify the player's place in this campaign. New Game enters R_001 before the R_150 detour, and the normal S_000 victory enters R_001 again with a different party and memory. Identify a visit by the ordered path of predecessor visits, selected choices and recorded battle commands. Preserve the entry fingerprint and the newly reached destination. Compare each branch against its own predecessor.

For a long route, keep each engine's own save at the next playable checkpoint. Godot's scenario loop records the stage entry before it creates the stage. Cocos can capture an entering session before presenting the first input. Retain both native formats and separately compare their normalized entry state, including the random seed, party, gold, flags, save ranges and sparse pages. Store the save checksums, parent trace locations and build identity with the local evidence. Use a fresh profile for each branch so a test cannot replace a player's Continue slot.

A replay from a verified save can shorten diagnosis. Verify the loaded state and first wait against the continuous run before using the save as a predecessor. Retain the original prefix and all input observations up to that checkpoint. A post-entry save can resume work only from its own position. Replay the connected route separately to detect changes to state carried across stages.

The [T28 successor capture](scenarios/EVIDENCE.md#t28-second-r_001-entry-checkpoint) archives each engine's native entry save after the round-10 S_000 victory. Its manifest identifies the repeated R_001 by the full route and carries the tape, predecessor evidence, export and save hashes. The continuous replays check the entry memory and first dialogue at scene 1, section 0, instruction 48. Loading and advancing the saved visit is a separate replay.

## Evidence and delivery

- The private reference capture includes eight separately seeded title states and two repeated headless traces. The first answer enters R_107. Declining, taking the attack choice and watching the preview enters R_110. Both start at scenario zero, with autoplay. The title captures skip the logo and use dummy audio. Capture a player-driven path, normal audio and the unmodified logo separately.
- Assign scenario comparison work by [generated batch](scenarios/WORKLOAD.md). Build the interpreter and systems once. Each batch owns inputs, observations and a list of discrepancies. Send shared fixes to the owning system task and rerun every affected fixture.
- Track source inventory, packaged keys, parse success, execution and verified equivalence independently. A completed file needs matching input state, player decisions, relevant intermediate states and exit. Match all 249 files and connected routes, including alternate endings, before claiming complete campaign coverage. Follow the [M9 criteria](fix_play.md#implementation-milestones).
