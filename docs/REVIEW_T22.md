# Battle, training and save playtest

[Open the current game in Chrome](http://127.0.0.1:18765/). Reload if a tab was already open. The second title button opens saved games. To restart the local server, run `npm run play -- --port 18765` in the project folder. Keep the terminal open. To run the frozen review copy separately, use `npm run play -- --build build/review-t28-roll --port 18770` and open the printed URL.

Click the title to enable sound. If it stays silent, check the Chrome tab, the site's sound permissions and the selected macOS audio output. The automated test measures the game audio before it reaches the speakers.

## Combat animation check

In battle, **F** or **快進** toggles faster playback. The gold button shows that fast-forward is active. At either speed the unit uses four directional weapon frames, then the target guards, recoils from damage or cheers on recovery. Fast-forward shortens the animation and skips result panels. It still requires a click on dialogue and strategy names.

The automated Chrome check loads a local S_000 save in a clean profile. On round four it selects Cao Cao, moves him to (8, 10), then clicks the enemy at (8, 11) using Attack or 旋风. It watches Cocos after each frame renders, checks all four weapon frames before impact and confirms that the enemy moves away and returns to its cell. The [export](../.xingai/evidence/t29-combat/checks.log) and [Creator Preview](../.xingai/evidence/t29-combat/creator-refreshed.log) were checked at both speeds. A new Chrome profile is used for each action, leaving existing user saves alone.

| Action | Normal speed | Fast-forward |
| --- | --- | --- |
| Attack | [Swing](../.xingai/evidence/t29-combat/checks/attack-normal/action.png) · [Hit](../.xingai/evidence/t29-combat/checks/attack-normal/reaction.png) · [Frames](../.xingai/evidence/t29-combat/checks/attack-normal/frames.json) | [Frames](../.xingai/evidence/t29-combat/checks/attack-fast/frames.json) |
| 旋风 | [Cast](../.xingai/evidence/t29-combat/checks/strategy-normal/action.png) · [Hit](../.xingai/evidence/t29-combat/checks/strategy-normal/reaction.png) · [Frames](../.xingai/evidence/t29-combat/checks/strategy-normal/frames.json) | [Frames](../.xingai/evidence/t29-combat/checks/strategy-fast/frames.json) |

To repeat with the local test save and the running game, use Node 24 from the project root.

```sh
out=".xingai/evidence/combat-$(date +%Y%m%d-%H%M%S)"
XINGAI_CHROME_GRAPHICS=default node tools/xingai/browser/combat-playback.mjs http://127.0.0.1:18765/ .xingai/evidence/t29-motion/turn4/slot.json "$out"
```

## How to verify a scenario

The [Chrome opening report](SCENARIO_SMOKE.md) links each of the 249 files to its Godot reference, Cocos recording and screenshot. The [campaign list](SCENARIO_TESTS.md) separates full, half, quarter and eighth checks by build and includes instructions for resuming full checks from recorded routes.

The detailed T28 comparison reports belong to the frozen export. From the project root, check those recordings with the matching build.

```sh
npm run xingai:report -- --build build/review-t28-roll --scenario S_083
npm run xingai:report -- --build build/review-t28-roll
```

The report checks the build identity and saved evidence. It does not launch either game. An individual scenario passes when its status is `matched` and the command exits with code 0. If the report is `open`, inspect the route status and `firstMismatch`. A missing recording also leaves a scenario open.

The player tests record a route in the original Godot game, then use Chrome to play the same choices and commands from the corresponding Cocos save. They compare script events, dialogue, controls, random draws, combat results and game state through the successor save. Each engine can require a different number of clicks for the same command. The checks cover the recorded path and measured presentation elements. They do not establish identical audio, every animation frame or every possible choice.

For example, the [S_083 check](../.xingai/evidence/t28-roll/river83/chapter-01/battle-strict.stdout.log) on build `a84b5ef8` matched 126 commands, 1,330 draws and 99 windows. Nine windows used the [approved visibility adjustments](scenarios/EVIDENCE.md#approved-visibility-exception). The [S_082 check](../.xingai/evidence/t28-roll/city82/chapter-01/battle-strict.stdout.log) on that build reached the right save but failed on a 30-pixel portrait shift. Both files link to the underlying observations.

## Current battle controls

The minimap follows the saved setting. Use **×** to close it or press **Escape**. When a unit is selected and the map is open, the first Escape closes the map and the second cancels the selection. Drag the board outside the minimap.

Check the [first battle dialogue](../.xingai/evidence/t28-roll/chrome-messages/battle-dialogue-first.png) and [one-page objective](../.xingai/evidence/t28-roll/chrome-messages/battle-goal.png). To keep dialogue readable, Cocos moves clipped portraits and speaker markers inside the viewport.

For Creator 3.8.8, open `assets/scenes/Xingai.scene` and choose **Browser** preview. The scene creates its content when it runs. Use `npm run xingai:preview` if the editor was opened before the default scene changed.

## Previous victory review build

[Play the previous battle build](http://127.0.0.1:18829/). This separate preview includes the terrain, aura, facing, retreat and autosave fixes. Its save slots are independent of port 18765. To serve the frozen build again, run `npm run play -- --build build/review-t28-victory --port 18829`. The main script SHA-256 is `b8e86c11e3f946647068d7ad6bb80d63d72f47c07cb50b2e0eec0f014328f248`.

The fixed-seed Chrome replay won round 10 and reached a [visible R_001 dialogue](../.xingai/evidence/t28-visibility/chrome/battle-exit.png). It matched all 1,938 random draws. Live battles use a clock-based seed, so later turns can differ. Battle dialogue positions remain under review. The [progress log](PROGRESS.md) explains the original off-screen dialogue issue.

## Starting the main campaign

Choose the first title button. The first message is [通往颍川之路](../.xingai/evidence/t30-main/live/opening.png). The guide and 命运的选择 are skipped. Cao Cao starts at level 3 with the attack item, duel orders and food. 必杀模式 is off. After the [opening dialogue](../.xingai/evidence/t30-main/live/dialogue.png), the [first choice](../.xingai/evidence/t30-main/live/choice.png) is yours.

To follow the tested route, choose rows **2, 1, 2**, counting from one. This selects **似乎言之过早**, **我要打本关** and normal difficulty. In **S_000**, advance through the objective and dialogue and wait through the first allied and enemy turns. The first opportunity to move Cao Cao comes in **round 2**. Click his unit at (10,6) to reveal the movement range, choose a highlighted tile, select **待命**, and confirm the end of the phase. The tested route moved to (9,1) and saved and reloaded round 3. Enemy actions vary with the battle seed. The earlier battle recording continues through the next story scene.

An earlier preview rejected some valid battle saves when a moving unit crossed an ally. If loading failed, reload the current game at the same address and choose the slot again. The existing format is supported. The current main script SHA-256 is `88bb8e83334e66de9081b3d9e7196996ec8c7e00a68b7168be8a9079935e322d`.

## Continuing after the first victory

These are the one-based choices from the [recorded visit](../.xingai/evidence/t28-onward/godot/continuous/tape.json). Begin at the first R_001 dialogue after winning S_000.

1. Choose **2, 1, 3, 2, 1, 1, 3**. The last option is **不用了，謝謝**. Choosing **進入夢幻關卡** there instead opens R_093.
2. During R_072 choose **1, 1, 1, 2, 1, 3, 1, 1, 1, 1, 1, 1, 2, 1, 1, 2**. The final option is **跳過**.
3. Back in R_001 choose **不開啟**. At camp interact with 夏侯惇 twice, confirm the prompt, then speak to him again. Keep him as **驃騎兵**.
4. Select **出征**. The [recorded roster](../.xingai/evidence/t28-roll/routes/group-020/story/chrome/sortie-selected.png) has two required officers plus the five selectable members. Confirm, then choose **準時出發** and **敵軍能力100%** to enter [S_067](../.xingai/evidence/t28-roll/routes/group-020/story/chrome/destination.png).

## Playing the dream branch

Choose **進入夢幻關卡** at the seventh choice. The verified route uses regular portraits, talks to 許子將, deploys, and wins [S_093](../.xingai/evidence/t28-roll/routes/group-029/battle-1/chrome/battle-exit.png). In the next camp, talk to 趙雲 and confirm the challenge. Use the training window to start and attack. Talk to 許子將 after the duel to move on. For the jade belt dialogue, the recorded route answers **不知道** to keep the story moving. [The next deployment](../.xingai/evidence/t28-roll/routes/group-013/story/chrome/destination.png) enters S_028.

### Optional escape and dream battles

At the offer for **董府逃脫戰**, choose **進入**. The battle starts immediately. Keep Cao Cao away from the guards, including diagonally adjacent squares. The [round-16 escape](../.xingai/evidence/t28-roll/routes/group-002/battle-1/S_072-victory.json) follows the patrols east through the central corridor, then turns south at the right edge. The game returns through R_073 to the regular campaign.

The [dream route](../.xingai/evidence/t28-roll/routes/group-013/battle-1/S_028-victory.json) continues from the challenge through S_028. In R_060, speak to person 101 four times, then person 2. The [camp replay](../.xingai/evidence/t28-roll/routes/group-014/story/R_060-camp.json) reaches S_060. A [four-round test](../.xingai/evidence/t28-roll/partial-s060.json) covers throwing items, selecting spells, healing and choosing targets on the map.

To take the other dream path, speak to person 157 in R_060 and decline that mission. In [R_067](../.xingai/evidence/t28-roll/routes/group-015/story/chrome/destination.png) speak to person 837 and take the challenge. Winning [S_058](../.xingai/evidence/t28-roll/routes/group-015/battle-1/S_058-victory.json) leads to R_101 and the S_101 deployment.

## Playing the side story

At the seventh R_001 choice select **進入外傳**. Choose **好呀** and **開啟必殺模式**. At camp speak to person 830 and deploy. In S_081, Sun Jian can select **撤退** when the enemy has lost most of its force. The [other tested path](../.xingai/evidence/t28-roll/routes/group-000/battle-2/S_081-southeast.json) selects **继续战斗** and reaches the southeast camp.

The retreat route continues to R_084. Talk to person 119 and deploy. In [S_084](../.xingai/evidence/t28-roll/routes/group-024/battle-1/S_084-victory.json), guide Dong Zhuo toward the northwest edge. The tested route reached (3,0) in round four and entered R_085.

## Playing S_067

The seven-person sortie gives control in round 2. The objective is to defeat every enemy within 20 rounds while keeping Cao Cao alive. In the [tested victory](../.xingai/evidence/t28-roll/routes/group-020/battle-1/chrome/replay.json), Cao Cao and Xiahou Dun held back through round 12 and joined the counterattack from round 13. The win led to [R_002](../.xingai/evidence/t28-roll/routes/group-003/story/chrome/first-wait.png). After Continue, the tested route used the first choice and selected all four optional officers to enter [S_002](../.xingai/evidence/t28-roll/routes/group-003/story/chrome/destination.png). The verified follow-up won [S_002](../.xingai/evidence/t28-roll/routes/group-003/battle-1/chrome/battle-exit.png) and [S_003](../.xingai/evidence/t28-roll/routes/group-006/battle-1/chrome/battle-exit.png). The next camp leads to [S_004](../.xingai/evidence/t28-roll/routes/group-009/story/chrome/destination.png). The tested S_004 route chose 荀彧 and sent five scouts toward the inland bridge. The southern group waited until round six. The main route continued through [victory in S_006](../.xingai/evidence/t28-roll/routes/group-011/battle-1/chrome/battle-exit.png) and [S_007 deployment](../.xingai/evidence/t28-roll/routes/group-012/story/chrome/destination.png). Random outcomes can change in a live game.

## Optional city match

1. Open the [original guide for alternate routes](http://127.0.0.1:18765/?opening=original). Skip the intro or let it finish. Start with the first title button. Click to finish a line, then click again to advance.
2. Choose the first option, **遊玩兵種大對決**. Advance to camp.
3. Inspect equipment, shops and the roster. This route starts with zero gold. Select **出征**. The single required commander fills the roster so the game proceeds directly.
4. For the tested branch, choose **其他 → 凌霄、月霄、春霄 → 月霄先攻 → 城內 → 110級 → 開啟集氣模式**. Confirm the first two selections in their dialogs.
5. Advance the dialogue and dismiss the S_107 battle objective to reach the player phase. This opening mode is a spectator match. You place a bet and watch the armies fight. The city commander at (11, 0) has no legal movement on this turn. Click the commander, select **待命**, then choose **是** in the automatic end-turn confirmation.
6. Advance dialogue and choose **關閉必殺模式 → 三方混戰 → 藍隊會贏**. Watch the ally and enemy turns. Use **F** or **快進** during combat animations to toggle fast-forward. End later player phases when prompted. The battle returns to R_107 dialogue. Live matches use a clock-based seed, so the final round can vary.

## Training in the current build

At the first R_107 camp, open the story menu and choose **练武场**. The starting party has no gold. **普通模式** and **自动提升** check for members below the party average. **单挑模式** requires gold. **取消** returns to camp.

After the city match, advance the R_107 dialogue to camp. If you have at least 20 gold, choose **练武场 → 单挑模式**. Accept the first fee, press **开始**, then choose a command each round. **攻击** was tested through the result. The outcome depends on the match. Acknowledge it to return to camp. The training window follows the supplied Godot version's limited skill and item support.

## Save a game and resume it

1. At camp choose **選單 → 保存 → 1** and wait for **進度已保存**. The slot list shows the chapter and local time. Saving to a used slot replaces it.
2. Reload this same address in the same browser profile. The second title button, **烽煙再起**, lists **繼續遊戲** when an autosave is available and ten numbered slots. Select **1** to restore camp.
3. Enter S_107 as described above. When command buttons appear, choose **選單 → 保存 → 10**. Reload and choose slot **10**. Check the round, units, arrow keys and commander selection. Choose **選單 → 讀取 → 1** to return to the camp save.
4. The game keeps a separate autosave at scenario entry and flushes safe checkpoints periodically and when backgrounded. **繼續遊戲** resumes the latest completed autosave, which can precede an animation or an unfinished command. Save manually before closing the tab if you want a specific position. Scripts can disable manual saves.

Slots use IndexedDB on this browser origin. Different ports, private browsing sessions and other browser profiles have their own storage. Clearing site data removes your saves. Godot saves are separate and direct import is unsupported.

## Settings and permanent progress

Use the third title button to change settings. The game stores them with ending emblems and item collection flags in the current browser profile at this address.

The frozen T26 main script SHA-256 is `c93b182524f404e6feec779ae02f5f97798bde231b338aa83144d083e594ae16`. The frozen T24 copy is available with `npm run play -- --build build/review-t24 --port 18768`. Its main script SHA-256 is `b2fd62d2b08d4aa41ddef58e2128014066b9ccb31a6c44cd84b2bad8983a1b25`. The separately frozen T22 preview predates training.

## Controls during player input

Click **選單** for roster, inventory, history, objectives, minimap and settings. Use the arrow keys, middle-button drag or touch drag to pan. Tap a unit to select it. Click the minimap or press **M** to open the overview. Press **V** for objectives, **U** for unit status or **T** for terrain. **Esc** backs out. Use **N** to cycle units, **W** to wait and **E** to end the phase. **5** and **6** toggle health and status overlays.

## Scope

The [previous story build](REVIEW_T21.md) remains available separately. Full verification of all 249 scenarios is pending. If play stalls, note the last choice, round, phase and visible message.

## Reproducing the browser check

For the default New Game flow, run the following command. It checks the first visible prompt and the first playable decision in a clean Chrome profile. Historical comparison runs use `?opening=original` to replay the guide and its optional branches.

```sh
XINGAI_CHROME_GRAPHICS=default node tools/xingai/browser/main-story-start.mjs http://127.0.0.1:18765/
```

With the server running, the following opens a separate test browser. It clicks the rendered controls, observes battle animations, toggles fast-forward and waits for a new interactive R_107 scene after the match. It also checks the forest route and audio. Local screenshots and the report are written under the specified output directory.

```sh
XINGAI_BROWSER_OUTPUT=.xingai/evidence/replay-main node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --main-battle
XINGAI_BROWSER_OUTPUT=.xingai/evidence/replay-t26-saves node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --saves
XINGAI_BROWSER_OUTPUT=.xingai/evidence/replay-t26 node tools/xingai/browser/campaign.mjs http://127.0.0.1:18765/ --windows --story --audio --motions --aftermath --system --results --gestures
```

On the training preview, add `--training --training-match` to check the menu before deployment and pay for a duel using the resulting balance. This check requires enough gold after the match. Add `--normal-speed` to leave fast-forward off. The verified eight-command export has main script SHA-256 `fc9f0b21a66a58dc9e316d187bffc0fc47faa1db503ccf2f253a83411043965f`. The city battle showed walks, strategies and retreats. Physical strikes still require a visual check on another route.

## Checking combat against Godot

The repeatable city route uses seed 216. The original and the port matched on 797 gameplay checkpoints, 509 result requests and 43 unit removals, ending in round five with 1,800 gold and the R_107 dialogue. This comparison covers one route. The separate clock-seeded browser run finished in round six.

```sh
XINGAI_CITY_REFERENCE=.xingai/evidence/t22-godot-city-fixed npx vitest run tests/integration/xingai/city-reference.test.ts
```
