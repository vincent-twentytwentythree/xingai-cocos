# Save format

The Cocos adapter stores a manual slot and a separate autosave under `signal-bridge/save/`. A slot is a single JSON record. Writes to a slot are serialized in submission order, and a failed atomic storage write preserves the previous record. The application captures autosaves after committed changes, including suspended story steps, individual battle actions, outcomes and reward claims.

Version 2 uses `version: 2`, `content: { id, version, script }`, `mode`, `state` and `checkpoint`. The state includes inventory, equipment, party progression, story variables, claimed reward IDs, the active battle and the exact RNG state. The checkpoint stores the script ID, named step, sequence and status. On load, the session issues a fresh request token, so a response from the previous session cannot commit.

The reader upgrades version 1 records with top-level `contentId`, `contentVersion` and `scriptId` to the version 2 shape in memory. It checks campaign identity, typed state, battle bounds and the relationship between the mode and the script before replacing the live session. A subsequent save writes version 2. The legacy fixture only represents an earlier layout of this engine's save record.
