# T21 playtest

[Open the local game](http://127.0.0.1:18766/) in Chrome. The review build is frozen in `build/review-t21`. If the local server has stopped, run this in the Cocos project folder and open the printed address.

```sh
npm run play -- --build build/review-t21 --port 18766
```

Leave the terminal running during play. The export contains the game package and does not need Godot or the Creator editor. Opening the HTML file directly bypasses the local asset server.

## First battle route

1. Skip the intro or let it finish. Start with the first title button. Click to finish a line, then click again to advance.
2. Choose the first option, **遊玩兵種大對決**. Advance to camp.
3. Inspect equipment, shops and the roster. This route starts with zero gold. Select **出征**, try **取消**, reopen it, and use **決定** with the required character selected.
4. For the tested branch, choose **其他 → 凌霄、月霄、春霄 → 月霄先攻 → 城內 → 110級 → 開啟集氣模式**. Confirm the first two selections in their dialogs.
5. Advance the remaining dialogue. The T21 preview ends at **S_107 · 我軍階段**. Press **返回標題** to return.

## Forest route

Start again. Choose the second option, then the first option twice. Watch the mounted character enter the forest in R_110 and advance the dialogue. Check the character portraits, colored text and movement.

## Review scope

Check the opening visuals and audio, text, decisions, character movement, shops, roster and deployment. The playable battle board, manual save/load and verification of all 249 scenarios remain unfinished. Refreshing starts a fresh session. Please note which option you chose and the last message on screen if anything stalls.

The reviewed main script has SHA-256 `ec34434395d4fcf6b0af08c3f9781d0eab98940299f41bf80827f9418c742825`.
