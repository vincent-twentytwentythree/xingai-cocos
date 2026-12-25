# Tactical RPG Engine: Godot to Cocos Migration Plan

## 1. Role

Act as a senior game engine architect and TypeScript
software engineer.

Design and implement a maintainable, reusable tactical
RPG engine using Cocos Creator and TypeScript.

Reference project:
/Volumes/zhitai4T/game/xingai-godot

Use the reference project's public architectural
documentation for research.

Only migrate source components for which permission
has been obtained. Otherwise, implement independently.

Do not reproduce the original game's proprietary
artwork, characters, story, maps, levels or scripts.
Use original or properly licensed content.

## 2. Technology Stack

- Cocos Creator 3.8.x LTS
- TypeScript with strict mode
- Node.js
- Vitest
- ESLint
- Prettier
- JSON-based configuration
- Git

Initial deployment target: Web Desktop.

Secondary targets:
- Windows
- macOS
- Android
- iOS

Do not introduce a backend server unless necessary.

## 3. Architecture Requirements

Separate the project into:

1. Pure TypeScript Game Core
2. Cocos Adapter Layer
3. Presentation Layer
4. Game Content Layer
5. Automated Test Framework

Game Core must not import anything from 'cc'.

All game rules must be independently testable
without launching Cocos Creator.

Use:
- Single Responsibility Principle
- Dependency Injection
- Composition over inheritance
- Event-driven architecture
- Strong typing
- Data-driven design

Avoid unnecessary abstractions and overengineering.

Do not use hard-coded memory addresses from legacy
executables as the new engine's primary data model.

The final engine must not depend on:
- Godot
- GDScript
- Ekd5.exe
- Windows-specific native libraries

## 4. Proposed Project Structure

project/
  assets/
    scripts/
      core/
        model/
        state/
        battle/
        ai/
        movement/
        narrative/
        events/
        inventory/
        skills/
        quests/
        save/
      adapters/
        cocos/
        audio/
        storage/
        input/
      presentation/
        scenes/
        components/
        animation/
        ui/
      application/

    scenes/
    prefabs/
    resources/
      data/
      textures/
      audio/

  tests/
    unit/
    integration/
    fixtures/

  tools/
  docs/
  package.json
  tsconfig.json
  vitest.config.ts
  AGENTS.md
  README.md

Use an actual Cocos Creator project as the foundation.
Preserve valid Cocos project settings and .meta files.

## 5. Phase P0: Analysis and Planning

Do not implement game features yet.

Review the available reference architecture
documentation and authorized source materials.

Identify:
- Reusable functional modules
- Module dependencies
- Godot-specific APIs
- Platform-independent logic
- Data formats
- Testing requirements
- Code reuse authorization
- Implementation risks

Create:

docs/ARCHITECTURE.md
docs/MODULES.md
docs/TEST_PLAN.md
docs/LICENSE_INVENTORY.md
docs/PROGRESS.md

For each module, document:
- Responsibilities
- Public interfaces
- Input and output
- Dependencies
- Implementation strategy
- Acceptance criteria
- Estimated complexity

Do not invent findings from files you cannot access.

## 6. Phase P1: Project Infrastructure

Initialize or validate the Cocos Creator project.

Configure:
- TypeScript strict mode
- Vitest
- ESLint
- Prettier
- npm scripts
- Test directory structure
- Git ignore rules

Required commands:

npm run typecheck
npm run lint
npm test

All three commands must pass.

Do not hide compiler errors using unchecked 'any'
types or broad TypeScript suppressions.

## 7. Phase P2: Core Domain Model

Implement typed, serializable domain objects:

- GameState
- CharacterData
- BattleUnit
- UnitClass
- Equipment
- Skill
- Inventory
- Terrain
- BattleMap
- PlayerParty
- ScenarioState

Separate static configurations from runtime state.

Implement:
- Configuration validation
- Dependency-free data loading interfaces
- State initialization
- State serialization
- Seeded random number generation
- Domain events

Add comprehensive unit tests.

## 8. Phase P3: Narrative and Script Engine

Implement a data-driven narrative interpreter
using a new, documented script format.

Support generic commands for:
- Dialogue
- Branching choices
- Conditions
- Variable assignments
- Character movement
- Scene transitions
- Wait for event
- Rewards
- Battle transitions

Create an original demonstration story.

Test:
- Conditional execution
- Branching
- Script variables
- Async events
- Save and resume
- Invalid script handling
- Prevention of infinite loops

Do not depend on Cocos in the script engine.

## 9. Phase P4: Tactical Battle Engine

Implement:
- Turn management
- Faction management
- Unit placement
- Grid movement
- Pathfinding
- Terrain costs
- Attack ranges
- Damage calculation
- Status effects
- Equipment modifiers
- Skills
- Victory and defeat conditions

Represent player actions as typed commands.

The battle engine must validate commands before
changing game state.

Each battle action should produce domain events.

Create original test scenarios with synthetic data.

Acceptance:
A complete battle can run automatically inside
Vitest without rendering or launching Cocos.

## 10. Phase P5: AI Engine

Implement modular AI strategies:

- Target selection
- Movement scoring
- Attack evaluation
- Skill evaluation
- Defensive decisions
- Action prioritization

AI must use the same validated battle commands
as a human player.

Test:
- Legal movement
- Valid target selection
- Turn completion
- Deterministic output with fixed random seeds
- Battle termination

## 11. Phase P6: Cocos Presentation

Implement the Cocos adapter layer.

Responsibilities:
- Tile map rendering
- Unit sprites
- Movement animation
- Camera control
- Selection indicators
- Attack animations
- Audio playback
- Mouse and touch input

Keep presentation state separate from game state.

Animations must respond to domain events rather
than calculate game rules.

Use original placeholder assets during development.

## 12. Phase P7: Game UI

Implement an original and visually distinct UI:

- Main menu
- Dialogue interface
- Choice selection
- Battle HUD
- Unit information
- Inventory
- Equipment
- Skill selection
- Save/load menu
- Settings

Use reusable prefabs and components.

Support different screen sizes and aspect ratios.

## 13. Phase P8: Save and Progression

Implement:
- Versioned save format
- Manual save
- Automatic save
- Save validation
- Save-format upgrades
- Character progression
- Inventory persistence
- Story variable persistence

Perform save/load round-trip tests.

## 14. Phase P9: Integration and Regression

Create a complete original vertical-slice demo:

Main menu
  -> Story scene
  -> Dialogue choice
  -> Tactical battle
  -> Battle result
  -> Reward
  -> Save
  -> Load
  -> Next story scene

Add automated tests covering the entire flow.

Validate:
- No invalid game state
- No unhandled exceptions
- No infinite script loops
- No invalid AI commands
- Correct save restoration
- Correct UI state transitions

Build the Web Desktop version.

Test using browser automation where feasible.

## 15. Phase P10: Platform Support

After the Web version passes integration tests,
add platform-specific adapters as needed.

Validate Windows and macOS builds first.

Adapt mobile input, storage, audio and screen layout
before exporting Android and iOS.

Do not claim platform compatibility until the
corresponding platform has actually been tested.

## 16. Development Rules

Work on one phase at a time.

Before implementing:
1. Read the current architecture and progress documents.
2. Identify the exact requirements for the current phase.
3. Identify affected modules and tests.
4. Create a small implementation checklist.

During implementation:
1. Make minimal and relevant changes.
2. Preserve existing working functionality.
3. Write tests for new features.
4. Avoid unrelated refactoring.
5. Fix root causes instead of suppressing errors.

After implementation:
1. Run typecheck.
2. Run lint.
3. Run unit and integration tests.
4. Review git diff.
5. Update docs/PROGRESS.md.

Do not mark a phase complete if any acceptance
criteria remain unverified.

If blocked, report the exact blocker and suggested
resolution instead of fabricating results.

## 17. Progress Tracking

For each phase, record:

- Status
- Completed tasks
- Changed files
- Test results
- Known issues
- Remaining tasks
- Next recommended action

Keep docs/PROGRESS.md up to date so that future
Codex sessions can resume without rereading
the entire repository.

## 18. First Task

Execute Phase P0 only.

Review the project requirements, inspect the available
workspace and prepare the architecture, migration
backlog and acceptance tests.

Wait for architecture approval before implementing P1.
