# Xingai migration handoff

Continue the migration from the supplied sibling `../xingai-godot/game`. Keep source files unchanged. The target is all 249 scenarios. The published Web build starts with `npm run play`. The original demo is separate.

**Current build b9babaa4** on port 18765 goes directly from New Game to [通往颍川之路](REVIEW_T22.md#starting-the-main-campaign). Use `tools/xingai/browser/main-story-start.mjs` for the default. Original opening tapes still use the guide through `?opening=original`.

**Earlier Chrome acceptance** — All 249 independent openings matched Godot on build 441f1dab in `build/review-t29-combat`. See [screenshots and replay instructions](SCENARIO_SMOKE.md). The latest scope calls for a detailed run and fix only on a crash or blank opening. Neither occurred. T29 added [animated combat](REVIEW_T22.md#combat-animation-check) at both speeds. Prior campaign evidence remains on the frozen builds. The [campaign register](SCENARIO_TESTS.md) tracks the separate 183 connected passes through R_041. S_041 was the next main battle before the change in scope. For the alternate route, low25 reached R_027. The 569-command S_096 run matched. The optional second S_096 branch stopped when the scope changed. Its [524-command Godot recording](../.xingai/evidence/t28-pictures/mine96/battle-godot/capture.json) is available for a future Chrome replay. Exclude the partial minesafe96 capture.

Use short targeted reads of the supplied Godot game/src/battle, assets/scripts/core/xingai and tests/integration/xingai/campaign-session.test.ts. Keep the existing campaign and EEX host. Send the coordinator the changed files, focused test results and first gap in under 80 words.

Chrome played the city route through S_107 and back to R_107. The coordinator owns progress, release and full-suite checks.
