# S_107 battle map and initialization

The confirmed city route enters S_107 scene 0 with sortie person 157, flags 1900 and 1901 set, and EV4017 equal to 50. Section 0 instruction #2 runs the operand-free `battle_init` opcode (`0x44`). Godot applies these writes before it creates the battlefield.

| State | Writes |
| --- | --- |
| Page and scratch state | Zero the word at `0x500ad4`, byte `0x19` of person `0x3ff`, and `0x200` bytes at `0x508a00`. |
| Script flags | Clear flags 0–255. The selected route continues to branch on flags 1900 and 1901. |
| Deployment entries | At `0x494fd4`, initialize 250 records of 16 bytes. Write the person ID as a dword at offset 0. Use up to 20 words from the sortie list at `0x48b350` and fill the remaining entries with `0xffff` after the first terminator. Write zero as a dword at offset 8 and preserve the dwords at offsets 4 and 12. |
| Roll accumulators | Fill 1,000 bytes at `0x4930c8` with the low byte of EV4017. |
| Visibility and sortie parameters | Zero `0x640` bytes at `0x4934b0`. Fill `0x50` bytes at `0x4b09dc` with `0xff` and zero the two dwords at `0x4b0a2c` and `0x4b0a30`. |

Instruction #7 supplies climate 0, weather level 1 and a turn limit of 50. Instructions #131–138 write deployment entries and apply scripted position and equipment overrides. Instruction #140 writes the map bank and stage name, then #141 sets EV4051 to 1. At #148, mode-3 `change_scene` resolves base 8 plus 100 times the low byte of EV4051, consumes EV4051, and loads map 108. The resulting map is 22 × 22 with image `gfx/maps/m108.jpg` and initial shown weather 0 (clear).

Map load initializes one hidden player unit in slot 0, 20 friends from slot 20, and 40 enemies from slot 60. Generated units use the deployment level, class promotion, growth and equipment codes. A selected player keeps the existing campaign person data. Placement checks the current occupancy and class terrain costs, probes neighboring cells in Godot's order, and falls back to a row-ordered Manhattan-distance scan.

The focused test runs the Godot battle stage in a temporary headless project. It compares the settings, deployment table, all 250 unit records, deployed person attributes and equipment, all 484 terrain bytes and the full occupancy layer. The live port seeds from a monotonic millisecond clock. The test fixes that seed and verifies that deployment consumes zero draws.

At #151, `op_52` changes person 119 to class 41. The reference comparison covers the person record, current unit records, rebuilt occupancy and refresh after the change. A second comparison exercises the acting-unit selector and ability recomputation with EV4081 set. The packaged campaign reaches #158 `set_equipment`, where battle equipment changes need their refresh rules.

## Movement and physical attack range

`BattleMovement` reads deployed unit records, live terrain and occupancy, and the imported class, family and item tables. `moveRange` returns reached cells in row order, each with its recorded flood cost and landing legality. `pathTo` returns steps from the unit's origin with the facing after each step. `face` applies the reference's horizontal priority to a turn toward a cell. The caller owns movement commands and their effects on battle state.

The flood visits levels in cost order. Within a level it scans rows and tries neighbors up, right, down and left. The first recorded cost stays. Route reconstruction takes the lowest available descending cost and uses the same direction order to break ties. Friendly occupancy can be traversed, and a hostile zone allows entry but stops further expansion. Occupied cells and the origin have separate landing rules. Forced movement, the scripted movement rectangle, AI activity bounds, known mines and EV4019 home sides use the same live state as deployment.

`attackRange` expands the unit's ordered physical range codes from the executable tables. It accounts for class, equipped range effects, seal and shape clipping. `rangeCells` also accepts explicit codes. The weather table supplies displayed weather. Terrain, statuses, equipment and unit placement determine movement and physical ranges under the reference rules. The fixture varies the weather level and checks both ranges remain identical.

The isolated Godot fixture compares the deployed S_107 lead and a weighted grid with allies, enemies, impassable and extended terrain, forced passing, a movement rectangle, a known and hidden mine, alternate home sides, and AI activity bounds. It checks recorded costs, legal destinations, route cells and facing, all 34 terrain profiles and all 38 packed range codes. The packaged campaign test checks the same lead at entry to the first player phase.

T19 needs to supply the skill and item-effect query for terrain substitution, terrain cost and percentage modifiers, pinning, passing and ignoring zones of control, interception, attack range upgrades and the selected special attack. Movement planning has hooks for these rules. Weather-sensitive strategies also belong to T19. T20 owns executing planned movement, resolving intercepts and mines, and recording movement for the turn. T21 owns score-guided AI probes and route retries.
