# Independent tactical inputs

**121 of 123 battle files matched** on 249 sampled actors. The paired replays executed 748 tactical commands in each game, excluding text confirmations. Those actions covered 6,318 legal destination entries, 183 moves and 66 waits in place.

From the [independent starts](SCENARIO_STARTS.md), Godot attempts the first eligible player unit and every eighth unit after it in slot order. A unit must be alive, commandable and occupy its own square. The register records exclusions. It selects the unit, tries a legal adjacent square in north, east, south, west order and waits. If no adjacent square is open it stays in place. Cocos replays the commands in its campaign session. We check the initial and final boards, available cells, actions, script sites, choices and random state. A blocked input or a scenario exit before player control earns no tactical pass. These results are separate from [campaign progress](SCENARIO_TESTS.md). In S_119 the first adjacent move triggered an interception before Wait. A separate run kept slot 1 in place. The [original attempt](../.xingai/evidence/t28-pictures/plays-moves-native/S_119.json) is retained.

2 tactical matches had different confirmation counts. The native UI can take separate taps to reveal and advance text. The headless session acknowledges prompts. We report the counts separately and require all tactical controls, script choices and board outcomes to match.

The [machine-readable list](SCENARIO_MOVES.json) includes zero-based player ordinals and trace checksums.

## Reproduce locally

```sh
d=.xingai/evidence/moves-$(date +%Y%m%d-%H%M%S)
mkdir "$d"
python3 -m tools.xingai.reference_openings --moves --output "$d/native"
python3 -m tools.xingai.reference_openings --moves --scenario S_119 --stay-slot 1 --output "$d/stay"
cp "$d/stay/S_119.json" "$d/stay/S_119.log" "$d/native/"
XINGAI_OPENINGS_PLAY=1 XINGAI_OPENINGS_MOVES="$d/native" XINGAI_OPENINGS_OUTPUT="$d/cocos" npx vitest run tests/integration/xingai/scenario-openings.test.ts
python3 -m tools.xingai.compare_moves --godot "$d/native" --cocos "$d/cocos"
```

| File | Unit ordinals | Gameplay commands | Traces | Result |
| --- | --- | ---: | --- | --- |
| S_000 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_000.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_000.json) | Matched |
| S_001 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_001.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_001.json) | Matched |
| S_002 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_002.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_002.json) | Matched |
| S_003 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_003.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_003.json) | Matched |
| S_004 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_004.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_004.json) | Matched |
| S_005 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_005.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_005.json) | Matched |
| S_006 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_006.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_006.json) | Matched |
| S_007 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_007.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_007.json) | Matched |
| S_008 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_008.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_008.json) | Matched |
| S_009 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_009.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_009.json) | Matched |
| S_010 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_010.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_010.json) | Matched |
| S_011 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_011.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_011.json) | Matched |
| S_012 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_012.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_012.json) | Matched |
| S_013 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_013.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_013.json) | Matched |
| S_014 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_014.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_014.json) | Matched |
| S_015 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_015.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_015.json) | Matched |
| S_016 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_016.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_016.json) | Matched |
| S_017 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_017.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_017.json) | Matched |
| S_018 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_018.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_018.json) | Matched |
| S_019 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_019.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_019.json) | Matched |
| S_020 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_020.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_020.json) | Matched |
| S_021 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_021.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_021.json) | Matched |
| S_022 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_022.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_022.json) | Matched |
| S_023 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_023.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_023.json) | Matched |
| S_024 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_024.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_024.json) | Matched |
| S_025 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_025.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_025.json) | Matched |
| S_026 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_026.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_026.json) | Matched |
| S_027 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_027.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_027.json) | Matched |
| S_028 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_028.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_028.json) | Matched |
| S_029 | — | 0 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_029.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_029.json) | The scenario exited before a commandable player turn |
| S_030 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_030.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_030.json) | Matched |
| S_031 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_031.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_031.json) | Matched |
| S_032 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_032.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_032.json) | Matched |
| S_033 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_033.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_033.json) | Matched |
| S_034 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_034.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_034.json) | Matched |
| S_035 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_035.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_035.json) | Matched |
| S_036 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_036.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_036.json) | Matched |
| S_037 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_037.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_037.json) | Matched |
| S_038 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_038.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_038.json) | Matched |
| S_039 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_039.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_039.json) | Matched |
| S_040 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_040.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_040.json) | Matched |
| S_041 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_041.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_041.json) | Matched |
| S_042 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_042.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_042.json) | Matched |
| S_043 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_043.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_043.json) | Matched |
| S_044 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_044.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_044.json) | Matched |
| S_045 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_045.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_045.json) | Matched |
| S_046 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_046.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_046.json) | Matched |
| S_047 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_047.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_047.json) | Matched |
| S_048 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_048.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_048.json) | Matched |
| S_049 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_049.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_049.json) | Matched |
| S_050 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_050.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_050.json) | Matched |
| S_051 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_051.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_051.json) | Matched |
| S_052 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_052.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_052.json) | Matched |
| S_053 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_053.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_053.json) | Matched |
| S_054 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_054.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_054.json) | Matched |
| S_055 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_055.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_055.json) | Matched |
| S_056 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_056.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_056.json) | Matched |
| S_057 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_057.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_057.json) | Matched |
| S_058 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_058.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_058.json) | Matched |
| S_059 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_059.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_059.json) | Matched |
| S_060 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_060.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_060.json) | Matched |
| S_061 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_061.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_061.json) | Matched |
| S_062 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_062.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_062.json) | Matched |
| S_063 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_063.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_063.json) | Matched |
| S_064 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_064.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_064.json) | Matched |
| S_065 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_065.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_065.json) | Matched |
| S_066 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_066.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_066.json) | Matched |
| S_067 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_067.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_067.json) | Matched |
| S_068 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_068.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_068.json) | Matched |
| S_069 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_069.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_069.json) | Matched |
| S_070 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_070.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_070.json) | Matched |
| S_071 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_071.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_071.json) | Matched |
| S_072 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_072.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_072.json) | Matched |
| S_073 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_073.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_073.json) | Matched |
| S_074 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_074.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_074.json) | Matched |
| S_075 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_075.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_075.json) | Matched |
| S_076 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_076.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_076.json) | Matched |
| S_077 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_077.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_077.json) | Matched |
| S_078 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_078.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_078.json) | Matched |
| S_079 | 0, 8, 16, 24 | 12 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_079.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_079.json) | Matched |
| S_080 | 0, 8, 16, 24 | 12 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_080.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_080.json) | Matched |
| S_081 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_081.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_081.json) | Matched |
| S_082 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_082.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_082.json) | Matched |
| S_083 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_083.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_083.json) | Matched |
| S_084 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_084.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_084.json) | Matched |
| S_085 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_085.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_085.json) | Matched |
| S_086 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_086.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_086.json) | Tactics matched · 10 taps / 5 acknowledgements |
| S_087 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_087.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_087.json) | Matched |
| S_088 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_088.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_088.json) | Matched |
| S_089 | 0, 8, 16, 24 | 12 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_089.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_089.json) | Matched |
| S_090 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_090.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_090.json) | Matched |
| S_091 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_091.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_091.json) | Matched |
| S_092 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_092.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_092.json) | Matched |
| S_093 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_093.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_093.json) | Matched |
| S_094 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_094.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_094.json) | Matched |
| S_095 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_095.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_095.json) | Matched |
| S_096 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_096.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_096.json) | Matched |
| S_097 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_097.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_097.json) | Matched |
| S_098 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_098.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_098.json) | Matched |
| S_099 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_099.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_099.json) | Matched |
| S_101 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_101.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_101.json) | Matched |
| S_102 | 0, 8, 16, 24 | 12 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_102.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_102.json) | Matched |
| S_103 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_103.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_103.json) | Matched |
| S_104 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_104.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_104.json) | Matched |
| S_105 | 0, 8 | 7 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_105.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_105.json) | Tactics matched · 15 taps / 8 acknowledgements |
| S_106 | 0, 8, 16, 24 | 12 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_106.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_106.json) | Matched |
| S_107 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_107.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_107.json) | Matched |
| S_110 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_110.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_110.json) | Matched |
| S_111 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_111.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_111.json) | Matched |
| S_112 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_112.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_112.json) | Matched |
| S_113 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_113.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_113.json) | Matched |
| S_114 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_114.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_114.json) | Matched |
| S_115 | — | 0 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_115.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_115.json) | The scenario exited before a commandable player turn |
| S_116 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_116.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_116.json) | Matched |
| S_117 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_117.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_117.json) | Matched |
| S_118 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_118.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_118.json) | Matched |
| S_119 | 0, 8, 16 | 9 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_119.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_119.json) | Matched |
| S_120 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_120.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_120.json) | Matched |
| S_121 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_121.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_121.json) | Matched |
| S_122 | 0 | 3 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_122.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_122.json) | Matched |
| S_123 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_123.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_123.json) | Matched |
| S_124 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_124.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_124.json) | Matched |
| S_125 | 0, 8 | 6 | [Godot](../.xingai/evidence/t28-pictures/plays-moves-native-final/S_125.json) · [Cocos](../.xingai/evidence/t28-retreat46/independent/moves/S_125.json) | Matched |
