# Replay a connected story in Chrome

Run from the repository root with Node 24 and Chrome. Serve the published `build/xingai-web` on port 18835. The runner checks resources served to Chrome against the local build. Set `XINGAI_BROWSER_URL`, `XINGAI_WEB_BUILD`, or `CHROME` to use a different server, export, or Chrome executable.

```sh
node tools/xingai/browser/connected-story.mjs \
  .xingai/evidence/t28-connected/entry.json \
  .xingai/evidence/t28-onward/godot/continuous/tape.json \
  .xingai/evidence/t28-onward/chrome

node --test tools/xingai/browser/test-connected-story.mjs
```

Use a fresh output path for each run. The entry manifest must point to both original Chrome autosave files and their SHA-256 hashes. Each run creates an isolated temporary Chrome profile, seeds the verified autosave, and uses the title’s load and Continue controls. Subsequent input goes through Chrome mouse events. For another route, pass its native Chrome entry manifest and continuous Godot tape, including the expected visits, choices, camp actions, and destination.

Open `replay.json` for the seed and build hashes, actual mouse inputs, route, first playable wait, and first difference. The comparison covers stage-entry state, story waits, and choice results in visit order. The destination screenshot is taken after its entry autosave persists. The files under `entries/` capture the native checkpoint at stage entry before the new script progresses. The numbered segment files hold the observer’s events, waits, windows, responses, and sortie commit, including visits to the same scenario. A failed run also records the last observed location and a screenshot when Chrome is available.

This command reruns the comparison from captured evidence and verifies the segment hashes.

```sh
node tools/xingai/browser/connected-story.mjs --compare \
  .xingai/evidence/t28-onward/chrome/replay.json
```

## Campaign measurements

Pass `--metrics` before the entry, tape, and output arguments. The same fresh-profile replay writes `metrics.json` alongside its evidence.

- `titleReadyMs` runs from page navigation to the title-ready marker. It includes the replay's intro skip, server response, and any startup work before that marker. The browser profile starts with an empty HTTP cache. The server and operating system can retain caches.
- `stageTransitions` measures from the finished story session's release to the next session entry. `scene-change` marks include time spent in the Web script-advance call that changed scenes. Neither mark promises that artwork has finished loading or painting.
- `frameIntervals` summarizes animation-frame callback gaps across navigation and playback. Percentiles use one-millisecond buckets capped at 1,000 ms. This measures callback pacing in headless Chrome with the evidence recorder active, including asset loads, input and screenshots. Display presentation and GPU rendering times require separate measurements.
- `heap` samples Chrome's JavaScript heap about every two seconds and once at the end. It reports CDP byte counts without forcing garbage collection. It does not represent process RSS, GPU memory, or peak memory between samples.
- `destinationSave` counts the UTF-8 bytes of the actual IndexedDB autosave body and summary read at the destination. It excludes IndexedDB storage overhead and compression. The connected story runner stops at the destination entry, so these measurements do not cover a battle or ending beyond that boundary.

## Next build replay

Serve the next candidate separately and set the server URL and matching export directory. This command names the new evidence directory `chrome-next-build`.

```sh
XINGAI_BROWSER_URL=http://127.0.0.1:18836/ \
XINGAI_WEB_BUILD=build/xingai-web-next \
node tools/xingai/browser/connected-story.mjs \
  .xingai/evidence/t28-connected/entry.json \
  .xingai/evidence/t28-onward/godot/continuous/tape.json \
  .xingai/evidence/t28-onward/chrome-next-build
```
