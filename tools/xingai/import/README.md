# Local content packages

Generate the inventory, then import its source assets. `--verify` checks the installed package against the inventory without opening the source directory.

```sh
npm run xingai:inventory -- --source ../xingai-godot/game/assets
npm run xingai:import -- --source ../xingai-godot/game/assets
npm run xingai:import -- --verify
```

Creator loads `xingai/boot` as a `JsonAsset` from the `resources` bundle. The boot document contains the generation, source revision, inventory digest, title dependencies and paths to the remaining catalogs. Load each catalog as a `JsonAsset` under `xingai/packages/<generation>/<catalogPath>` when its source namespace is first needed. The script catalog includes the original scenario IDs, indices, kinds, and keys.

Use the source-relative key including its extension to look up `files`. Check `aliases` when the exact key is absent. Each file entry records its shard ID, offset, byte count, and SHA-256. Load `xingai/packages/<generation>/data/<shard>` as a `BufferAsset` and read the indicated range from `buffer()`. The `shards` entries record the size and hash of each complete buffer. The original bytes determine the format, including aliases such as `gfx/screens/00.png` resolving to `gfx/screens/00.jpg`.

Scenarios, backgrounds, maps, audio and video are independently fetchable. Other assets use category shards with a 2 MiB target. Movie entries preserve the original OGV bytes. Playback variants belong to the media adapter work.

The importer validates and verifies a staged package before publication. It installs the new generation and switches `boot.json` atomically. Earlier generations remain available to readers that already loaded their boot index. Repeating an unchanged import preserves the published files and UUIDs. A subsequent import can reclaim unfinished staging after the prior process exits.
