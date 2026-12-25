import {
  levelUpPerson,
  recomputePersonAbilities,
  type ClassGrowth,
} from '../../assets/scripts/core/xingai/state/records/growth';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { CampaignState } from '../../assets/scripts/core/xingai/state/records/campaign';
import {
  BAG_SLOTS,
  FACE_TABLE,
  FLAGS,
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  STAGE_COUNTER,
} from '../../assets/scripts/core/xingai/state/records/layout';
import {
  MAP_BUFFER,
  SHOP_COUNT,
} from '../../assets/scripts/core/xingai/state/memory/layout';

import { createCommonEexHost } from '../../assets/scripts/core/xingai/eex/handlers/common';
import type {
  EexClass,
  EexItem,
} from '../../assets/scripts/core/xingai/eex/handlers/party';
import type { EexInvocation } from '../../assets/scripts/core/xingai/eex/machine/host';
import { CampaignTrade } from '../../assets/scripts/core/xingai/story/trade';
import { EEX_OPCODES } from '../../assets/scripts/core/xingai/eex/decode/opcodes';

const source = process.env.XINGAI_GODOT_PROJECT;
const hash = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

function snapshot(campaign: CampaignState) {
  return {
    heap: hash(campaign.memory.snapshot().heap),
    ranges: campaign.memory.snapshot().ranges.map(hash),
    party: campaign.partyIds(),
    averageLevel: campaign.partyAverageLevel(),
  };
}

function methods(script: string, names: readonly string[]): string {
  return names
    .map((name) => {
      const expression = new RegExp(
        `^(?:static )?func ${name}\\([^\\n]*\\n(?:[ \\t][^\\n]*\\n|\\n)*`,
        'm',
      );
      const match = script.match(expression);
      if (!match) throw new Error(`Godot source method missing: ${name}`);
      return match[0];
    })
    .join('\n');
}

function captureReference(project: string) {
  const temp = mkdtempSync(join(tmpdir(), 'xingai-records-'));
  const read = (file: string) =>
    readFileSync(join(project, 'src', file), 'utf8');
  const write = (name: string, content: string) =>
    writeFileSync(join(temp, name), content);
  try {
    mkdirSync(join(temp, 'data'));
    for (const file of [
      'persons.json',
      'classes.json',
      'items.json',
      'shops.json',
      'gbk.bin',
      'exe_image.bin',
    ]) {
      copyFileSync(
        join(project, 'assets/data', file),
        join(temp, 'data', file),
      );
    }
    for (const file of ['mem.gd', 'gbk.gd']) {
      copyFileSync(join(project, 'src/core', file), join(temp, file));
    }
    copyFileSync(
      resolve('tests/fixtures/xingai-records.gd'),
      join(temp, 'compare.gd'),
    );
    write(
      'project.godot',
      'config_version=5\n\n[application]\nrun/main_scene="res://compare.tscn"\n\n[autoload]\nAssets="*res://assets.gd"\nMem="*res://mem.gd"\nGame="*res://game.gd"\n',
    );
    write(
      'compare.tscn',
      '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://compare.gd" id="1"]\n\n[node name="Compare" type="Node"]\nscript = ExtResource("1")\n',
    );
    write(
      'assets.gd',
      `extends Node

func path(key: String) -> String:
	return "res://" + key

func json(key: String) -> Variant:
	return JSON.parse_string(FileAccess.get_file_as_string(path(key)))
`,
    );
    write(
      'text_expand.gd',
      'extends RefCounted\n\nstatic func invalidate() -> void:\n\tpass\n',
    );
    // Keep the source settings reader and give it a sandbox-local file path.
    const special = read('core/special_funcs.gd');
    write(
      'special.gd',
      'extends RefCounted\nconst SV := "res://sandbox-sv.e5s"\nconst SV_SIZE := 0x10f\n' +
        methods(special, ['sv_read', 'sv_write']),
    );

    // Use the source record logic directly, leaving out scene dependencies.
    const person = read('core/person.gd');
    write(
      'effects.gd',
      'extends RefCounted\nconst GROWTH_ADJ := 0x507ec0\nconst STREAM_SCAN := 0x904\n' +
        methods(read('core/effects.gd'), ['stream_find']),
    );
    write(
      'person.gd',
      person
        .split(
          '# ------------------------------------------------------------------ equipment math',
        )[0]
        .replace(
          'extends RefCounted',
          'extends RefCounted\nconst Gbk = preload("res://gbk.gd")\nconst Effects = preload("res://effects.gd")',
        ) +
        '\n' +
        person.match(/^const (?:GROWTH_KEYS|ACC_GROUPS).+$/gm)?.join('\n') +
        '\n' +
        methods(person, [
          'ability_grade',
          'class_growth',
          'growth_adj',
          'growth',
          'add_stat',
          'level_up',
          'recalc',
          'growth_sum',
          'merit_bonus',
          '_item',
          'is_treasure',
          'max_item_level',
          'slot_of',
          'can_equip',
          'family',
        ]),
    );
    const unit = read('battle/bunit.gd');
    const unitFields = unit
      .split('var person: Person:')[0]
      .replace('var node: UnitSprite\n', '')
      .replace('class_name BUnit\n', '');
    write(
      'unit.gd',
      unitFields +
        methods(unit, [
          'set_buff',
          '_cell_addr',
          '_grid_clear',
          '_grid_set',
          'side',
        ]),
    );
    write(
      'rules.gd',
      'extends RefCounted\nconst SEED := 0x48ecd4\n' +
        methods(read('core/rules.gd'), ['rand']),
    );
    const game = read('core/game.gd');
    const gameFields = game.split('func _ready()')[0];
    const constants = game.match(
      /^const (?:SORTIE_\w+|BAG|BAG_SLOTS|CONSUMABLES) := .+$/gm,
    );
    write(
      'game.gd',
      gameFields.replace(
        'extends Node',
        'extends Node\nconst Person = preload("res://person.gd")\nconst SpecialFuncs = preload("res://special.gd")\nconst TextExpand = preload("res://text_expand.gd")',
      ) +
        '\n' +
        constants?.join('\n') +
        '\n\n' +
        methods(game, [
          'reset_person',
          'reset_sortie_params',
          'new_game_state',
          'person',
          'cls',
          'item',
          'family_of',
          'change_class',
          '_can_use',
          'recompute_abilities',
          'default_equipment',
          'equip_by_code',
          'take_off',
          'auto_item_level',
          'record_item',
          'is_member',
          'party_ids',
          'party_avg_level',
          'set_membership',
          'bag_entries',
          'bag_free_slot',
          'init_bag',
          'bag_put',
          'remove_bag_slot',
          'consumable_count',
          'consumable_add',
        ]),
    );
    write(
      'item_text.gd',
      'extends RefCounted\n' +
        methods(read('ui/item_text66.gd'), [
          'it',
          'name',
          'category',
          'is_equipment',
          'is_treasure',
          'buy_price',
          'sell_price',
          'bag_count',
        ]),
    );
    const shopMenu = read('ui/shop_menu.gd');
    write(
      'trade.gd',
      `extends Node
const ItemText66 = preload("res://item_text.gd")
const Person = preload("res://person.gd")
var panel := TestPanel.new()

class TestPanel:
	func person() -> Person:
		return Game.person(0)
	func refresh_slot(_slot):
		pass
	func preview(_row):
		pass

func say(_owner, _person, _text, _style) -> bool:
	return true

func ask_count(_owner, maximum) -> int:
	return mini(maximum, 1)

` +
        methods(shopMenu, [
          'shop_record',
          'shop_person',
          'shop_equipment',
          'extra_items',
          'shop_items',
        ]) +
        methods(shopMenu.replace(/^\t/gm, ''), [
          '_buy_equipment',
          '_buy_items',
          '_sell_equipment',
          '_sell_items',
        ]).replaceAll('ShopMenu.', ''),
    );
    const binary = process.env.XINGAI_GODOT_BIN ?? 'godot';
    const args = [
      '--headless',
      '--path',
      temp,
      '--log-file',
      join(temp, 'godot.log'),
    ];
    execFileSync(binary, [...args, '--import'], { timeout: 15_000 });
    const output = execFileSync(binary, args, {
      encoding: 'utf8',
      timeout: 15_000,
    });
    const prefix = 'RECORD_COMPARISON ';
    const line = output.split('\n').find((line) => line.startsWith(prefix));
    if (!line)
      throw new Error(`Godot did not return record observations:\n${output}`);
    return JSON.parse(line.slice(prefix.length));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

it.skipIf(!source)(
  'matches source initialization, mutations, reset, trading and RNG',
  () => {
    const project = resolve(source!);
    const data = (name: string) =>
      readFileSync(join(project, 'assets/data', name));
    const campaign = new CampaignState({
      image: data('exe_image.bin'),
      gbk: data('gbk.bin'),
      people: JSON.parse(data('persons.json').toString()),
      shops: JSON.parse(data('shops.json').toString()),
    });
    const { memory, variables } = campaign;
    const initial = snapshot(campaign);
    const person = campaign.person(0);
    memory.w16(person.address + 0x11, 0x1234);
    const rawStat = person.stat(0);
    person.setAbility(0, 71);
    person.hpBase = 0x12345678;
    person.face = 100;
    memory.w16(FACE_TABLE, 39);
    campaign.resetPerson(0);
    person.level = 28;
    memory.w8(STAGE_COUNTER, 2);
    campaign.setMembership(0, 0);
    campaign.gold = 1000003;
    campaign.scenario = 255;
    variables.setEv(4095, -23);
    variables.setPt(480, person.address + 0x2c);
    memory.w8(variables.pt(480), 35);
    campaign.shop(0).setItem(2, 0xef);
    const classes: (EexClass & { growth: ClassGrowth })[] = JSON.parse(
      data('classes.json').toString(),
    );
    const growth = (classId: number) => classes[classId]?.growth;
    memory.write(
      0x507ec0,
      Uint8Array.of(0xff, 0, 0xfd, 0, 0, 0xff, 5, 2, 0, 0, 0xff, 0xff),
    );
    levelUpPerson(campaign, 0, 3, growth);
    const firstGrowth = hash(memory.slice(person.address, 0x48));
    person.classId = 2;
    memory.w16(0x508400, 30);
    variables.setEv(4094, 1);
    levelUpPerson(campaign, 0, 300, growth);
    const people = JSON.parse(data('persons.json').toString());
    const items: EexItem[] = JSON.parse(data('items.json').toString());
    const host = createCommonEexHost({
      items,
      classes,
      recomputeAbilities: (game, id) =>
        recomputePersonAbilities(game, id, growth, people[id]),
    });
    function execute(op: number, ...args: number[]) {
      const name = EEX_OPCODES[op].name;
      const invocation: EexInvocation = {
        instruction: { op, name, args, off: 0 },
        site: {
          file: 'R_107.eex',
          scenarioIndex: 214,
          scenarioKind: 'story',
          activeScene: 1,
          scene: 1,
          section: 0,
          pc: 0,
          block: 'body',
          depth: 0,
          offset: 0,
          opcode: op,
          operation: name,
        },
      };
      expect(
        host.handler(invocation.instruction)?.execute(campaign, invocation),
      ).toMatchObject({ kind: 'complete' });
    }
    person.classId = 3;
    memory.w32(person.address + 0x1b, 0x12345678);
    execute(0x3e, 0, 14, 2, 2, 0xff, 2);
    variables.setEv(4081, 1);
    execute(0x52, 0, 2);
    const classChange = hash(memory.slice(person.address, 0x48));
    execute(0x3e, 0, 1, 1, 70, 0xfe, 0xffff);
    const collected = campaign.permanent.read(109 + 0x10);

    variables.setFlag(0, true);
    variables.setFlag(65535, true);
    variables.setFlag((0x493af0 - FLAGS) * 8, true);
    campaign.inventory.changeConsumables(0xa0, 200);
    campaign.inventory.put(9, 3, 22);
    campaign.inventory.put(3, 2, 11);
    campaign.inventory.remove(0);
    campaign.inventory.put(4, 1, 5);
    campaign.inventory.put(255, 255, 255);

    const unit = campaign.unit(249);
    memory.w8(MAP_DIMENSIONS, 5);
    memory.w8(MAP_DIMENSIONS + 1, 5);
    unit.personId = 0;
    unit.position = { x: 1, y: 1 };
    unit.state = 2;
    unit.position = { x: 2, y: 3 };
    unit.kind = 3;
    variables.setEv(4053, 1);
    const side = unit.side;
    unit.hp = 0x80000000;
    unit.mp = -1;
    unit.setBuff(3, 5);
    unit.status = 0x84;
    unit.moved = true;
    unit.acted = true;

    const gold = campaign.gold;
    const bag = campaign.inventory
      .entries()
      .map(({ level, ...item }) => ({ ...item, lvl: level }));
    const consumables = campaign.inventory.consumables(0xa0);
    const grid = hash(memory.slice(MAP_BUFFER + MAP_OCCUPANCY_OFFSET, 25));
    const current = snapshot(campaign);
    const shopBytes = new Uint8Array(SHOP_COUNT * 36);
    const view = new DataView(shopBytes.buffer);
    for (let index = 0; index < SHOP_COUNT; ++index) {
      const shop = campaign.shopRecord(index)!;
      view.setUint16(36 * index, shop.keeper(0), true);
      view.setUint16(36 * index + 2, shop.keeper(1), true);
      for (let slot = 0; slot < 16; ++slot) {
        shopBytes[36 * index + 4 + slot] = shop.equipment(slot);
        shopBytes[36 * index + 20 + slot] = shop.item(slot);
      }
    }
    const shops = hash(shopBytes);
    const random = [100, 2, 1, 0, -5, 0x10000, 100, 57].map((bound) => [
      bound,
      campaign.random.draw(bound, 'Godot comparison'),
      campaign.random.seed,
    ]);
    campaign.newGame();
    const reset = snapshot(campaign);
    campaign.scenario = 4;
    campaign.gold = 50_000;
    campaign.setMembership(0, 0);
    campaign.person(0).level = 38;
    for (const [index, value] of [
      [4092, 2],
      [4091, 1],
      [4090, 2],
      [4089, 1],
    ])
      campaign.variables.setEv(index, value);

    const itemRows: EexItem[] = JSON.parse(data('items.json').toString());
    const classRows: EexClass[] = JSON.parse(data('classes.json').toString());
    const vendor = new CampaignTrade(
      campaign,
      new Map(itemRows.map((row) => [row.id, row])),
      new Map(classRows.map((row) => [row.id, row])),
    );
    const buy = vendor.options('buy');
    const gear = buy.equipment.find((row) => row.eligible.includes(0))!;
    const item = buy.items[0];
    const reject = snapshot(campaign);
    expect(
      vendor.execute('buy', {
        kind: 'buy-items',
        item: item.id,
        count: item.maxCount + 1,
      }),
    ).toBe(false);
    expect(
      vendor.execute('buy', {
        kind: 'buy-equipment',
        item: gear.id,
        person: 1,
      }),
    ).toBe(false);
    expect(vendor.execute('sell', { kind: 'sell-equipment', slot: 200 })).toBe(
      false,
    );
    expect(snapshot(campaign)).toEqual(reject);

    expect(
      vendor.execute('buy', {
        kind: 'buy-equipment',
        item: gear.id,
        person: 0,
      }),
    ).toBe(true);
    expect(
      vendor.execute('buy', { kind: 'buy-items', item: item.id, count: 1 }),
    ).toBe(true);
    const bagSlot = campaign.inventory.entries().length;
    campaign.inventory.put(1, 4, 20);
    expect(
      vendor.execute('sell', { kind: 'sell-equipment', slot: bagSlot }),
    ).toBe(true);
    expect(
      vendor.execute('sell', { kind: 'sell-items', item: item.id, count: 1 }),
    ).toBe(true);
    const trade = {
      equipment: buy.equipment.map(({ id, price }) => [id, price]),
      items: buy.items.map(({ id, price }) => [id, price]),
      keepers: buy.keepers,
      chosen: gear.id,
      state: snapshot(campaign),
    };
    campaign.gold = 999_999;
    campaign.inventory.changeConsumables(item.id, 255);
    while (campaign.inventory.put(1, 1, 0)) {
      // Fill each vacant warehouse slot before checking replacement.
    }
    expect(campaign.inventory.entries()).toHaveLength(BAG_SLOTS);
    const limits = snapshot(campaign);
    expect(
      vendor.execute('buy', {
        kind: 'buy-equipment',
        item: gear.id,
        person: 0,
      }),
    ).toBe(false);
    expect(
      vendor.execute('buy', { kind: 'buy-items', item: item.id, count: 1 }),
    ).toBe(false);
    expect(snapshot(campaign)).toEqual(limits);
    expect(
      vendor.execute('sell', { kind: 'sell-items', item: item.id, count: 1 }),
    ).toBe(true);
    expect(campaign.gold).toBe(999_999);
    expect(campaign.inventory.consumables(item.id)).toBe(254);
    expect({
      initial,
      current,
      firstGrowth,
      classChange,
      collected,
      reset,
      shops,
      gold,
      bag,
      consumables,
      rawStat,
      grid,
      side,
      random,
      trade,
    }).toEqual(captureReference(project));
  },
);
