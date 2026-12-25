# Tactical RPG engine architecture

For the supplied 249-scenario campaign, use [Xingai architecture](XINGAI_ARCHITECTURE.md) and [implementation tasks](SOL_TASKS.md). The P0 design below describes the Signal Bridge baseline.

Phase P0 proposal for review. The reference is the sibling `xingai-godot` checkout at `53e6fedf1d4e20ad36e7fc1bf42b128e5da9a9fb`. The observations below come from its documentation. The target contracts are original design proposals. See [module backlog](MODULES.md), [acceptance tests](TEST_PLAN.md), and [reuse inventory](LICENSE_INVENTORY.md).

## Reference findings and decisions

| Reference observation | Cocos design decision |
| --- | --- |
| `Main` owns the story/battle loop and stage replacement. Story and battle stages extend a script host. The host dispatches EEX instructions, some of which await player input or animations. [Reference architecture](../../xingai-godot/docs/ARCHITECTURE.md) | An application session owns transitions, while the core narrative runner returns typed requests and explicit continuations. Use session and request IDs to reject stale or duplicate responses after load or scene replacement. |
| `Game` loads tables and tracks party, bag and scenario. `Mem` and its person/unit views share a legacy byte image that scripts can modify directly. Saves combine versioned JSON, base64 memory ranges and stage state. [Reference architecture](../../xingai-godot/docs/ARCHITECTURE.md), [reference memory notes](../../xingai-godot/docs/memory.md) | Use static definitions and typed runtime state with stable IDs. Scripts request narrowly scoped changes through typed commands. Persist validated domain snapshots and resumable waits. |
| Combat rules, effects, weighted grid movement and AI have distinct roles. The turn loop drives faction phases and checks scenario events at explicit checkpoints. Some battle action classes also drive animations. [Reference architecture](../../xingai-godot/docs/ARCHITECTURE.md), [battle notes](../../xingai-godot/docs/battle.md), [AI notes](../../xingai-godot/docs/ai.md), [skills notes](../../xingai-godot/docs/skills.md) | Design independent TypeScript for movement, damage, skill effects, turn progression and AI strategy. Commit validated actions before publishing ordered events that drive animation. Define original rule values, effect ordering and objectives. |
| The headless harness tests rules, scripts and AI. An input bot and windowed checks cover engine-dependent behavior. Long autoplay can skip stalled content. [Reference development guide](../../xingai-godot/docs/DEVELOPMENT.md) | Use deterministic headless tests with original fixtures, then verify real scene wiring and input in Cocos and a Web Desktop build. Any skip or timeout in the required vertical slice fails its acceptance case. |

## Layers and dependency direction

| Layer | Location and boundary |
| --- | --- |
| Game Core | `assets/scripts/core/` owns game models, validation, events, state transitions and rules. Imports are TypeScript-only and run under Node. Core has no dependency on `cc`, browser APIs, storage implementations or editor-generated modules. |
| Application | `assets/scripts/application/` coordinates story, battle, rewards and persistence. It uses core contracts and injected content/storage ports. Its engine-neutral session can drive headless integration tests. |
| Cocos Adapters | `assets/scripts/adapters/` implements platform-facing input, content loading, audio and storage. The Cocos entry point composes the session, adapters and views. No rules live here. |
| Presentation | `assets/scripts/presentation/`, `assets/scenes/` and `assets/prefabs/` bind input to application intents and render read models plus events. Selection, camera position and animation state stay local to the view. |
| Game Content | `assets/resources/data/` and media directories supply original JSON definitions, scenarios, maps and presentation assets. The loader hands untrusted JSON to validation before a session starts. Shared test fixtures live in `tests/fixtures/`. |
| Automated Tests | `tests/unit/` and `tests/integration/` exercise core and application through the same entry points used by Cocos, with in-memory ports. Editor and browser checks cover platform bindings. |

```mermaid
flowchart LR
    Content["Original content"] --> Adapters["Cocos platform adapters"]
    Adapters -->|"implement ports"| Application["Application session"]
    Presentation["Scenes and views"] -->|"intents and read models"| Application
    Application --> Core["Pure TypeScript core"]
    Tests["Headless tests"] --> Application
    Tests --> Core
```

The session validates each intent against the active mode. A valid action produces the next state and an ordered list of events. A rejection preserves state, RNG position and event history. Human and AI turns share the battle command path. Publish only committed events. Views can catch up from a read model after a scene change, and animation completion may affect presentation pacing without determining rules. Keep a single writer for each session to prevent double commits and duplicate rewards.

## Godot coupling and Cocos replacement

| Godot API or integration surface | Cocos boundary |
| --- | --- |
| Autoloads `Game`, `Mem`, `Assets`, `Audio` and node-based stage references | Explicit constructor dependencies in core/application and editor wiring at the Cocos entry point. |
| `.tscn` scenes, node-based stages, Godot UI and `SubViewport` touch shell | Cocos scenes, components and prefabs with an original layout, camera and responsive canvas. Presentation owns world-to-grid conversion. |
| Godot input handling, `Game._input`, and the click counter for async dialogue | Cocos mouse/touch events mapped to typed intents, with one accepted response per active request and listener teardown on scene exit. [Input Event System](https://docs.cocos.com/creator/3.8/manual/en/engine/event/event-input.html) |
| Handlers that `await` and `Engine.time_scale` fast-forward | Explicit request/response continuations in the core. Cocos may finish or skip visual effects without advancing a second core step. |
| `res://assets` with raw Godot imports and a Godot JSON cache | Creator-managed resource loading in the content adapter and shared validation in core. Verify resource packaging in the Web export. [Asset Loading](https://docs.cocos.com/creator/3.8/manual/en/asset/dynamic-load-resources.html) |
| `user://` slots and Godot temporary-file saves | Async storage port with a Web adapter. Evaluate `sys.localStorage` for the vertical slice and verify origin, quota and write-failure behavior before choosing the final adapter. [User Data Storage](https://docs.cocos.com/creator/3.8/manual/en/advanced-topics/data-storage.html) |
| Godot BGM player and pooled sound players | Cocos `AudioSource` and a presentation cue map. Check browser gesture requirements in the exported build. [AudioSource reference](https://docs.cocos.com/creator/3.8/manual/en/audio-system/audiosource.html) |

Reference engine surfaces come from the [architecture guide](../../xingai-godot/docs/ARCHITECTURE.md) and [development guide](../../xingai-godot/docs/DEVELOPMENT.md). Cocos integration choices still require an editor/build check.

## Data contracts

| Data | Reference format | Proposed format |
| --- | --- | --- |
| Definitions | `Data.e5`, `Star.e5`, `Imsg.e5`, executable tables and converted data files. [Reference tables](../../xingai-godot/docs/rules.md) | Versioned UTF-8 JSON catalog with stable string IDs and typed class, character, equipment, skill and terrain definitions. Validate structure, bounds, uniqueness and cross-references at load. |
| Narrative | Binary `R_*.eex` / `S_*.eex` converted to scenes, conditional sections and instruction lists. [Reference scripts](../../xingai-godot/docs/eex.md) | Versioned JSON with named steps, discriminated commands and typed conditions over scenario variables. Validate targets and payloads before execution. Bound work per advance and report invalid or looping scripts with context. |
| Maps and media | Legacy map/terrain and proprietary graphics containers converted into engine assets. [Reference graphics](../../xingai-godot/docs/gfx.md), [build guide](../../xingai-godot/docs/BUILDING.md) | Original grid JSON with dimensions, terrain IDs, spawn positions and objective references. Original or licensed sprites and audio are mapped by asset IDs. Tile rendering can change independently of the map model. |
| Runtime and saves | Emulated executable memory plus Godot JSON save data. [Reference architecture](../../xingai-godot/docs/ARCHITECTURE.md) | Serializable `GameState` with party, inventory, scenario and optional battle. Save envelope carries schema/content version, state, RNG position and any suspended narrative checkpoint. Validate and upgrade before replacing the live session. Use stable commit points between actions, including suspended narrative requests. |

Use content IDs and schema versions to decide compatibility before restoring. Legacy executable memory, original save formats and EEX compatibility are outside the proposed scope. Web Desktop is the first deployment target with client-local saves. A backend is unnecessary for this scope.

## Risks and decisions to validate

| Risk | Mitigation and first check |
| --- | --- |
| Unclear provenance of reference code, converted data and bundled assets | Develop independently from architectural descriptions. Use original fixtures and track rights evidence before adopting any external artifact. See [reuse inventory](LICENSE_INVENTORY.md). |
| Core accidentally depends on Cocos, including through shared types or tooling config | P1 sets lint import boundaries and headless type/test commands. Validate a real Creator project independently of npm test configuration. |
| Script or AI work loops forever, or async input resumes an old session | P3 sets an execution budget and typed request IDs. P5 verifies deterministic ordering, an explicit legal end-turn fallback and a bounded terminal fixture. |
| Movement preview, command validation and AI diverge | P4 exposes shared reachability and legal action queries, with a stable tie rule and revalidation on submit. |
| Rule ordering or randomness causes divergent saves or replays | Inject seeded RNG, persist its position and test ordered state/event traces against uninterrupted runs. Define combat ordering with synthetic cases in P4. |
| Scene re-entry duplicates subscriptions or stale effects | Dispose bindings on exit and guard delayed responses with the active session ID. Verify repeated transitions in P6/P9. |
| Web asset packaging, storage failures, input scaling and audio playback | P1 verifies the Editor foundation. P6 checks resources, coordinates and audio. P8 validates save failure handling. P9 verifies the exported build. |
| Platform-specific behavior differs from Web Desktop | P10 records actual Windows/macOS results first, then Android/iOS with storage, lifecycle, input and display checks. |

Approval covers the dependency boundaries, independent implementation and new data formats. P1 then selects the exact Creator 3.8.x patch and supported Node version and establishes the project and test commands. Native compatibility is gated by P10 testing.
