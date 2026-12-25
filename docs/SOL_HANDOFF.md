# Xingai migration handoff

Continue the migration from the supplied sibling `../xingai-godot/game`. Keep source files unchanged. The target is all 249 scenarios. The published Web build starts with `npm run play`. The original demo is separate.

**Next change** — Paused for the user's review of T21. After the user asks to continue, start T22. Replace the T21 review end panel with the live board. Add a read-only battle view port, map and unit sprites, camera and clipping in presentation/xingai/battle. Keep session commands as the sole mutation path. Preserve the frozen build/review-t21 directory.

Use short targeted reads of the supplied Godot game/src/battle, assets/scripts/core/xingai and tests/integration/xingai/campaign-session.test.ts. Keep the existing campaign and EEX host. Send the coordinator the changed files, focused test results and first gap in under 80 words.

Last browser check in .xingai/evidence/t18-setup/ reached the S_107 player turn request. The coordinator owns progress, release and full-suite checks.
