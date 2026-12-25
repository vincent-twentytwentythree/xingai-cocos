# Xingai architecture for Cocos Creator

[Product and acceptance criteria](fix_play.md) · [GPT-6.2-Sol tasks](SOL_TASKS.md) · [Scenario assignments](scenarios/WORKLOAD.md) · [Status](PROGRESS.md)

## Decision

Add Xingai as a second entry point in the existing Creator 3.8.8 project. Keep one independent TypeScript runtime for the entire campaign. Drive it from the supplied EEX data, with one story stage and one tactical stage shared across all 249 files. Create the Creator scene once. Switch stage state inside it at scenario transitions.

The existing [session](../assets/scripts/application/session.ts) ties together the Relay catalog, narrative steps, combat rules, two-slot codec and rewards. Its types cannot represent the script-addressable fields and checkpoint semantics used by Xingai. Preserve that session as the working Signal Bridge baseline. Share engineering tools, the existing test runner and proven independent utilities. Extract shared runtime code only once the two callers have equivalent requirements and tests.

The current preparation implements the layer checks, inventory and reference capture. The runtime interfaces below are design contracts for implementation. [The earlier architecture](ARCHITECTURE.md) describes the demo.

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

### Scene and input

Use `assets/scenes/Xingai.scene` with an independent UUID, boot component and explicit preview and build entry. Keep the current `Starter.scene` available for demo regressions. Select the correct build by launch scene identity and rendered content. A successful HTTP status or running FPS counter cannot establish which game booted.

Use the 640 × 480 logical frame with the same scale on both axes. Compute scale as the smaller of viewport width / 640 and viewport height / 480. Center the result. Map input from the canvas CSS bounds through the inverse transform, reject margins and apply a single vertical-axis conversion. At 960 × 720 the game scale is 1.5. At 1280 × 800 the horizontal margins are approximately 106.67 CSS pixels. Test both sizes, a narrow screen, resizing and a high-DPI screen. Account for the existing demo's fixed-height resolution and the global Web template background when launching either scene.

## Evidence and delivery

- The private reference capture includes eight separately seeded title states and two repeated headless traces. The first answer enters R_107. Declining, taking the attack choice and watching the preview enters R_110. Both start at scenario zero, with autoplay. The title captures skip the logo and use dummy audio. Capture a player-driven path, normal audio and the unmodified logo separately.
- Assign scenario comparison work by [generated batch](scenarios/WORKLOAD.md). Build the interpreter and systems once. Each batch owns inputs, observations and a list of discrepancies. Send shared fixes to the owning system task and rerun every affected fixture.
- Track source inventory, packaged keys, parse success, execution and verified equivalence independently. A completed file needs matching input state, player decisions, relevant intermediate states and exit. Match all 249 files and connected routes, including alternate endings, before claiming complete campaign coverage. Follow the [M9 criteria](fix_play.md#implementation-milestones).
