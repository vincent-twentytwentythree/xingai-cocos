import { describe, expect, it } from 'vitest';
import {
  type CampaignData,
  CampaignState,
} from '../../../assets/scripts/core/xingai/state/records/campaign';
import { RandomDivergence } from '../../../assets/scripts/core/xingai/state/records/random';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  HEAP_BASE,
  IMAGE_BASE,
  IMAGE_SIZE,
  MAP_BUFFER,
  PERSON_PTR,
  SHOP_PTR,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import {
  BAG,
  BAG_SLOTS,
  CONSUMABLES,
  EV,
  FACE_TABLE,
  FLAGS,
  GS,
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  PARTY_HISTORY,
  PT,
  RNG_SEED,
  STAGE_COUNTER,
} from '../../../assets/scripts/core/xingai/state/records/layout';

function data(): CampaignData {
  const image = new Uint8Array(IMAGE_SIZE);
  const view = new DataView(image.buffer);
  view.setUint32(RNG_SEED - IMAGE_BASE, 1, true);
  view.setUint16(PARTY_HISTORY + 1 - IMAGE_BASE, 0xffff, true);
  return {
    image,
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [
      {
        id: 0,
        name: 'HeroName1',
        face: 100,
        attack: 88,
        defense: 100,
        spirit: 96,
        agility: 96,
        morale: 94,
        hp: 600,
        mp: 300,
        class: 0,
        level: 0,
        exp: 0,
        weapon: 6,
        armor: null,
        accessory: 2,
      },
    ],
    shops: [{ id: 0, raw: '34127856' + '00ff'.repeat(8) + 'a0ff'.repeat(8) }],
  };
}

describe('campaign records', () => {
  it('aliases script variables, flags, settings, and a moving person table', () => {
    const game = new CampaignState(data());
    const person = game.person(0);
    const { memory, variables } = game;
    expect(person.name).toBe('HeroName1');
    expect(person.displayName).toBe('HeroName');
    expect([person.hpBase, person.mpBase, person.level]).toEqual([500, 250, 1]);
    expect(memory.r32(person.address)).toBe(0x1000);
    variables.setEv(4095, -1);
    expect(memory.r32(EV + 4095 * 4)).toBe(0xffffffff);
    expect(variables.evSigned(4095)).toBe(-1);
    memory.w32(PT + 480 * 4, person.address + 0x1b);
    memory.w32(variables.pt(480), 0xa1234567);
    expect(person.hpBase).toBe(0x4567);
    game.choice = 0x0200;
    expect(game.settings.read()).toMatchObject({ moveSpeed: 0, volume: 2 });
    variables.setFlag(0, true);
    variables.setFlag(7, true);
    memory.w8(FLAGS + 1, 0xa0);
    expect([memory.r8(FLAGS), variables.flag(8), variables.flag(9)]).toEqual([
      0x81,
      true,
      false,
    ]);

    memory.w32(PERSON_PTR, MAP_BUFFER);
    person.setStat(0, 731);
    expect(memory.r16(MAP_BUFFER + 0x11)).toBe(731);
    expect(memory.r16(HEAP_BASE + 0x11)).toBe(88);
    person.face = 345;
    expect(memory.r32(MAP_BUFFER + 4)).toBe(345);
    expect(memory.r16(FACE_TABLE)).toBe(345);
    expect(person.resolvedFace).toBe(352);
    game.resetPerson(0);
    expect(person.stat(0)).toBe(88);
    expect(person.face).toBe(345);
  });

  it('keeps party, equipment, bag and flags visible through overlapping views', () => {
    const game = new CampaignState(data());
    const { inventory, memory, variables } = game;
    const person = game.person(0);
    memory.w8(STAGE_COUNTER, 3);
    game.setMembership(0, 0);
    expect(game.partyIds()).toEqual([0]);
    expect(memory.r16(PARTY_HISTORY + 1)).toBe(0);
    expect(memory.r8(PARTY_HISTORY + 3)).toBe(3);
    person.level = 19;
    expect(game.partyAverageLevel()).toBe(19);
    memory.w8(person.address + 0x2a, 0xff);
    expect(game.partyIds()).toEqual([]);
    person.kills = 422;
    person.setEquipment(2, { id: 18, level: 3, exp: 4 });
    expect(person.equipment(2)).toEqual({ id: 18, level: 0, exp: 0 });
    expect(person.kills).toBe(422);
    expect(inventory.put(8, 3, 32)).toBe(true);
    memory.w8(BAG + 1, 5);
    expect(inventory.at(0)).toEqual({ slot: 0, id: 8, level: 5, exp: 32 });
    inventory.remove(0);
    expect(memory.slice(BAG, 3)).toEqual(Uint8Array.of(255, 255, 255));
    const flag = (CONSUMABLES - FLAGS) * 8;
    variables.setFlag(flag, true);
    expect(inventory.consumables(0xa0)).toBe(128);
    expect(inventory.changeConsumables(0xa0, 300)).toBe(255);
    expect(inventory.changeConsumables(0xa0, -400)).toBe(0);
    expect(variables.flag(flag)).toBe(false);
    memory.fill(BAG, BAG_SLOTS * 3, 0);
    expect(inventory.put(8, 1, 0)).toBe(false);
    expect(inventory.put(255, 1, 0)).toBe(false);
  });

  it('preserves source menu rows and follows raw shop pointer changes in memory', () => {
    const game = new CampaignState(data());
    const shop = game.activeShop;
    const menu = game.activeShopRecord!;
    expect([
      menu.keeper(0),
      menu.keeper(1),
      menu.equipment(1),
      menu.item(14),
    ]).toEqual([0x1234, 0x5678, 0xff, 0xa0]);
    expect(shop.keeper(0)).toBe(0);
    expect(shop.item(14)).toBe(0);
    game.memory.w32(SHOP_PTR, MAP_BUFFER + 0x1000);
    shop.setKeeper(1, 0x12345678);
    shop.setItem(2, 0xef);
    expect(game.memory.r32(MAP_BUFFER + 0x1004)).toBe(0x12345678);
    expect(game.memory.r8(MAP_BUFFER + 0x101a)).toBe(0xef);
    expect(game.shopKeeper(1)).toBe(0x5678);
    expect(menu.item(2)).toBe(0xa0);
    game.scenario = 0xffff;
    game.memory.w16(0x510cfa, 0x78);
    expect(game.activeShop.id).toBe(127);
    expect(game.shopKeeper(0)).toBe(0x78);
  });

  it('shares unit HP, movement, flags and counters with raw battle state', () => {
    const game = new CampaignState(data());
    const unit = game.unit(249);
    const grid = MAP_BUFFER + MAP_OCCUPANCY_OFFSET;
    game.memory.w8(MAP_DIMENSIONS, 4);
    game.memory.w8(MAP_DIMENSIONS + 1, 4);
    unit.personId = -1;
    expect(unit.personId).toBe(-1);
    unit.personId = 200;
    unit.position = { x: 1, y: 2 };
    unit.state = 2;
    expect(game.memory.r8(grid + 9)).toBe(249);
    unit.position = { x: 2, y: 1 };
    expect(game.memory.r8(grid + 9)).toBe(255);
    expect(game.memory.r8(grid + 6)).toBe(249);
    game.memory.w32(unit.address + 0x10, 0xffeeddcc);
    expect(unit.hp).toBe(0xffeeddcc);
    expect(unit.active).toBe(true);
    unit.hp = -1;
    expect(unit.hp).toBe(0);
    expect(unit.active).toBe(false);
    unit.state = 3;
    expect(game.memory.r8(grid + 6)).toBe(255);
    unit.kind = 3;
    expect(unit.side).toBe(0);
    game.variables.setEv(4053, 1);
    expect(unit.side).toBe(2);
    unit.acted = true;
    unit.moved = true;
    unit.setStatusTurns(3, 2);
    expect(game.memory.r8(unit.address + 0xd)).toBe(6);
    expect(unit.status).toBe(0x80);
    expect(unit.statusTurns(3)).toBe(2);
  });

  it('starts independent games and preserves permanent settings across reset', () => {
    const input = data();
    const game = new CampaignState(input);
    const other = new CampaignState(input);
    game.memory.w8(GS, 0xf0);
    game.settings.apply({
      ...game.settings.read(),
      bits: 4,
      textSpeed: 2,
      moveSpeed: 0,
      volume: 74,
      acceleration: 3,
      pattern: 2,
    });
    game.permanent.write(0, 1);
    game.gold = 2_000_000;
    expect(game.gold).toBe(999999);
    game.person(0).level = 40;
    game.inventory.put(3, 1, 0);
    game.variables.setPt(20, 0x900000);
    game.memory.w8(0x900000, 42);
    game.random.draw(100, 'test');
    game.newGame();
    expect(game.permanent.read(0)).toBe(1);
    expect(game.permanent.read(3)).toBe(2);
    expect(game.settings.read()).toMatchObject({
      bits: 0xe4,
      textSpeed: 2,
      volume: 74,
    });
    expect(game.inventory.entries()).toEqual([]);
    expect(game.person(0).level).toBe(1);
    expect(game.memory.r8(0x900000)).toBe(0);
    expect(game.variables.pt(20)).toBe(0);
    expect(game.gold).toBe(0);
    expect(game.sortieMax).toBe(1);
    expect(game.sortiePerson('excluded', 19)).toBe(0xffff);
    expect(game.random.snapshot()).toEqual({ seed: 1, ordinal: 0 });
    expect(other.permanent.read(0)).toBe(0);
    expect(other.settings.read()).toMatchObject({
      bits: 0x1f,
      textSpeed: 1,
      volume: 100,
    });
  });

  it('checks record and table boundaries', () => {
    const input = data();
    const game = new CampaignState(input);
    expect(() => game.person(1024)).toThrow(/Person index/);
    expect(() => game.unit(250)).toThrow(/Unit index/);
    expect(() => game.variables.setEv(-1, 9)).toThrow(/EV index/);
    expect(() => game.variables.pt(481)).toThrow(/PT index/);
    expect(() => game.variables.flag(65536)).toThrow(/Flag index/);
    expect(
      () => new CampaignState({ ...input, shops: [{ id: 0, raw: '0' }] }),
    ).toThrow(/36 hexadecimal/);
    expect(
      () =>
        new CampaignState({
          ...input,
          people: [input.people[0], input.people[0]],
        }),
    ).toThrow(/Duplicate person/);
  });
});

describe('campaign random', () => {
  it('replays the same requests and stops before consuming the first reordered draw', () => {
    const source = new CampaignState(data()).random;
    const replay = new CampaignState(data()).random;
    const start = source.snapshot();
    source.startRecording();
    const expectedValues = [
      source.draw(100, 'hit'),
      source.draw(1, 'fixed'),
      source.draw(50, 'damage'),
    ];
    const expected = source.stopRecording();
    expect(expectedValues).toEqual([38, 0, 8]);
    replay.startReplay(expected);
    expect(replay.draw(100, 'hit')).toBe(expected[0].value);
    const before = replay.snapshot();
    expect(() => replay.draw(50, 'damage')).toThrow(
      expect.objectContaining({ name: 'RandomDivergence', ordinal: 1 }),
    );
    expect(replay.snapshot()).toEqual(before);
    expect(() => replay.finishReplay()).toThrow(RandomDivergence);
    expect(replay.draw(1, 'fixed')).toBe(0);
    expect(replay.snapshot()).toEqual({ ...before, ordinal: 2 });
    expect(replay.draw(50, 'damage')).toBe(expected[2].value);
    replay.finishReplay();
    expect(replay.snapshot()).toEqual(source.snapshot());

    replay.restore(start);
    replay.startReplay([{ ...expected[0], value: 0 }]);
    expect(() => replay.draw(100, 'hit')).toThrow(RandomDivergence);
    expect(replay.snapshot()).toEqual(start);
    replay.restore(start);
    replay.startReplay([]);
    expect(() => replay.draw(100, 'hit')).toThrow(RandomDivergence);
  });
});
