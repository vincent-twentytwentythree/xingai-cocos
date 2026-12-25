import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SortieOrder } from '../../../assets/scripts/core/xingai/story/party';
import {
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { setupParty } from '../../fixtures/xingai-party';

const project = process.env.XINGAI_GODOT_PROJECT;

it.skipIf(!project)(
  'captures equipment defaults and stable sortie sorting from Godot',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'xingai-party-'));
    const write = (file: string, body: string) =>
      writeFileSync(join(root, file), body);
    const sourceMethods = (file: string, names: readonly string[]) => {
      const source = readFileSync(join(project!, 'src', file), 'utf8');
      return names
        .map((name) => {
          const method = source.match(
            new RegExp(
              `^(?:static )?func ${name}\\([^\\n]*\\n(?:[ \\t][^\\n]*\\n|\\n)*`,
              'm',
            ),
          );
          if (!method) throw new Error(`Godot method missing: ${file} ${name}`);
          return method[0];
        })
        .join('\n');
    };
    try {
      write(
        'project.godot',
        `config_version=5
[application]
run/main_scene="res://compare.tscn"
[autoload]
Mem="*res://mem.gd"
Game="*res://game.gd"
SoundMap="*res://sound.gd"
`,
      );
      write(
        'compare.tscn',
        `[gd_scene load_steps=2 format=3]
[ext_resource type="Script" path="res://compare.gd" id="1"]
[node name="Compare" type="Node"]
script = ExtResource("1")
`,
      );
      write(
        'mem.gd',
        `extends Node
var bytes := {}
func person_addr(pid: int) -> int:
	return 0x600000 + 64 * pid
func r8(address: int) -> int:
	return bytes.get(address, 255)
func r16(address: int) -> int:
	return r8(address) | (r8(address + 1) << 8)
func w8(address: int, value: int) -> void:
	bytes[address] = value & 255
func w16(address: int, value: int) -> void:
	w8(address, value)
	w8(address + 1, value >> 8)
func fill(address: int, count: int, value: int) -> void:
	for i in count:
		w8(address + i, value)
`,
      );
      write(
        'game.gd',
        `extends Node
const BAG := 0x4b0783
const BAG_SLOTS := 200
const SORTIE_FORCED := 0x4b09dc
const SORTIE_EXCLUDED := 0x4b0a04
const SORTIE_MAX := 0x4b09db
class Person:
	var id: int
	var cls: int
	var level: int
	func stat(_index: int) -> int:
		return 100
func person(pid: int) -> Person:
	var p := Person.new()
	p.id = pid
	p.cls = Mem.r8(Mem.person_addr(pid) + 0x2b)
	p.level = Mem.r8(Mem.person_addr(pid) + 0x2c)
	return p
func _can_use(_p: Person, _iid: int) -> bool:
	return true
` +
          sourceMethods('core/game.gd', [
            'take_off',
            'bag_free_slot',
            'bag_put',
            'remove_bag_slot',
          ]),
      );
      write(
        'sound.gd',
        'extends Node\nfunc play_se_id(_id: int, _channel: int) -> void:\n\tpass\n',
      );
      write(
        'compare.gd',
        [
          readFileSync('tests/fixtures/xingai-party.gd', 'utf8'),
          sourceMethods('ui/equip_dlg66.gd', [
            'auto_equip',
            'equip_default',
            'record_default',
          ]),
          sourceMethods('ui/sortie66.gd', [
            '_sort',
            '_sort_click',
            '_key_value',
          ]),
        ].join('\n'),
      );
      const result = execFileSync(
        process.env.XINGAI_GODOT_BIN ?? 'godot',
        ['--headless', '--path', root],
        { encoding: 'utf8', timeout: 8_000 },
      );
      const prefix = 'PARTY_REFERENCE ';
      const line = result.split('\n').find((entry) => entry.startsWith(prefix));
      if (!line) throw new Error(`Godot party evidence missing: ${result}`);
      const { state, party } = setupParty();
      state.person(0).setEquipment(0, { id: 1, level: 1, exp: 10 });
      state.person(1).setEquipment(0, { id: 1, level: 2, exp: 20 });
      state.person(3).setEquipment(0, { id: 2, level: 3, exp: 30 });
      state.inventory.put(1, 8, 77);
      const snapshot = () => ({
        worn: party.options().people.map(({ worn }) => {
          const weapon = worn[0];
          return weapon && [weapon.id, weapon.level, weapon.exp];
        }),
        warehouse: party
          .options()
          .warehouse.map(({ slot, id, level, exp }) => [slot, id, level, exp]),
      });
      expect(party.execute({ kind: 'record-defaults' })).toBe(true);
      state.memory.w16(SORTIE_FORCED, 1);
      state.memory.w16(SORTIE_EXCLUDED, 0);
      state.sortieMax = 1;
      expect(party.execute({ kind: 'restore-defaults' })).toBe(true);
      const forcedOnly = snapshot();
      state.memory.w8(0x501a6d, 1);
      expect(party.execute({ kind: 'restore-defaults' })).toBe(true);
      const all = snapshot();
      const order = new SortieOrder();
      const readKey = (id: number, key: number) => party.sortieValue(id, key);
      const initialSort = order.open([0, 1, 2, 3], readKey);
      const byPerson = order.click(initialSort, 'left', readKey);
      const byLevel = order.click(byPerson, 'right', readKey);
      expect({ forcedOnly, all, initialSort, byPerson, byLevel }).toEqual(
        JSON.parse(line.slice(prefix.length)),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  10_000,
);
