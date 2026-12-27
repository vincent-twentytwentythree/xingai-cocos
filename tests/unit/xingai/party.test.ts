import { expect, it } from 'vitest';
import {
  BAG_SLOTS,
  PARTY_HISTORY,
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { setupParty } from '../../fixtures/xingai-party';

it('previews warehouse replacements and active skills without changing campaign state', () => {
  const { state, items, party } = setupParty();
  const { memory, codec } = state;
  items.set(1, { ...items.get(1)!, value: 20 });
  items.set(2, { ...items.get(2)!, value: 10, growth: 2 });
  items.set(110, { ...items.get(110)!, value: 30 });
  state.person(0).setEquipment(0, { id: 1, level: 3, exp: 33 });
  state.inventory.put(2, 2, 80);
  state.inventory.put(110, 0xff, 0xff);
  memory.w8(0x4067c5, 5);
  memory.w8(0x4cb6c0 + 5, 2);
  memory.w32(0x500c3b, 0x511000);
  memory.fill(0x511000, 255 * 16, 0xff);
  memory.fill(0x50e000, 255 * 16, 0xff);
  for (const [id, name] of ['Talent', 'Class', 'Exclusive', 'Suit'].entries())
    memory.write(0x4cc600 + 16 * id, codec.encode(name));
  memory.write(0x511000, Uint8Array.of(0, 0, 18));
  memory.write(0x511000 + 16 + 12, Uint8Array.of(0, 7));
  memory.write(0x50e000 + 2 * 16, Uint8Array.of(0, 0, 110, 6));
  memory.write(0x50e000 + 3 * 16 + 8, Uint8Array.of(1, 0xff, 110, 3));

  const before = memory.snapshot(true);
  const current = party.equipmentDetail(0);
  expect(current.skills).toEqual([
    { name: 'Talent', value: 18 },
    { name: 'Class', value: 7 },
  ]);
  expect(current.exclusive).toEqual([]);
  expect(current.sets).toEqual([]);
  expect(current.deltas).toEqual(Array(8).fill(0));

  const weapon = party.equipmentDetail(0, 0);
  expect(weapon.stats[0]).toBe(112);
  expect(weapon.deltas[0]).toBe(-8);
  const accessory = party.equipmentDetail(0, 1);
  expect(accessory.stats[5]).toBe(130);
  expect(accessory.deltas[5]).toBe(30);
  expect(accessory.exclusive).toEqual([{ name: 'Exclusive', value: 6 }]);
  expect(accessory.sets).toEqual([{ name: 'Suit', value: 3 }]);
  expect(party.equipmentDetail(2, 0)).toEqual(party.equipmentDetail(2));
  expect(party.equipmentDetail(0, BAG_SLOTS)).toEqual(current);
  expect(memory.snapshot(true)).toEqual(before);

  expect(party.execute({ kind: 'equip', person: 0, warehouseSlot: 1 })).toBe(
    true,
  );
  expect(party.equipmentDetail(0)).toEqual({
    ...accessory,
    deltas: Array(8).fill(0),
  });
});

it('includes an equipment effect that changes the attribute used for percentage bonuses', () => {
  const { state, items, party } = setupParty();
  const { memory } = state;
  items.set(110, { ...items.get(110)!, type: 0x5c, value: 10 });
  items.set(1, {
    ...items.get(1)!,
    treasure: true,
    special: 0x20,
    special_value: 50,
  });
  const person = state.person(0);
  person.setAbility(0, 110);
  person.setEquipment(0, { id: 1, level: 1, exp: 0 });
  state.inventory.put(110, 0xff, 0xff);
  memory.w8(0x4cb6c0, 2);

  const current = party.equipmentDetail(0);
  expect(current.stats[0]).toBe(150);
  const preview = party.equipmentDetail(0, 0);
  expect(preview.stats[0]).toBe(195);
  expect(preview.deltas[0]).toBe(45);
  expect(person.rawEquipment(2)).toBeNull();
});

it('moves raw item records through the same warehouse trade sells from', () => {
  const { state, party, trade } = setupParty();
  const blade = { id: 1, level: 3, exp: 33 };
  const better = { id: 2, level: 4, exp: 55 };
  state.person(0).setEquipment(0, blade);
  state.inventory.put(better.id, better.level, better.exp);
  expect(party.options().warehouse[0].eligible).toEqual([0, 1, 3]);
  expect(party.execute({ kind: 'equip', person: 2, warehouseSlot: 0 })).toBe(
    false,
  );
  expect(party.execute({ kind: 'equip', person: 0, warehouseSlot: 0 })).toBe(
    true,
  );
  expect(state.person(0).rawEquipment(0)).toEqual(better);
  expect(trade.options('sell').equipment[0]).toMatchObject(blade);
  expect(trade.execute('sell', { kind: 'sell-equipment', slot: 0 })).toBe(true);
  expect(party.options().warehouse).toEqual([]);
  expect(state.gold).toBe(450);

  state.person(0).setEquipment(2, { id: 110, level: 0, exp: 0 });
  state.memory.w16(state.person(0).address + 0x35, 0xabcd);
  expect(party.execute({ kind: 'unequip', person: 0, equipmentSlot: 2 })).toBe(
    true,
  );
  expect(state.inventory.at(0)).toEqual({
    slot: 0,
    id: 110,
    level: 0xcd,
    exp: 0xab,
  });
  expect(state.memory.r16(state.person(0).address + 0x35)).toBe(0xabcd);
});

it('records default IDs and restores the first matching warehouse copy in sortie priority order', () => {
  const { state, party } = setupParty();
  state.person(0).setEquipment(0, { id: 1, level: 1, exp: 10 });
  state.person(1).setEquipment(0, { id: 1, level: 2, exp: 20 });
  state.person(3).setEquipment(0, { id: 2, level: 3, exp: 30 });
  state.inventory.put(1, 8, 77);
  expect(party.execute({ kind: 'record-defaults' })).toBe(true);
  expect(state.memory.r8(PARTY_HISTORY)).toBe(4);
  expect(state.memory.r8(PARTY_HISTORY + 4)).toBe(1);
  state.memory.w16(SORTIE_FORCED, 1);
  state.memory.w16(SORTIE_EXCLUDED, 0);
  state.sortieMax = 1;
  expect(party.execute({ kind: 'restore-defaults' })).toBe(true);
  expect(party.options().people.map(({ worn }) => worn[0])).toEqual([
    null,
    { id: 1, level: 8, exp: 77 },
    null,
    null,
  ]);
  expect(party.options().warehouse.map(({ id, level }) => [id, level])).toEqual(
    [
      [1, 1],
      [1, 2],
      [2, 3],
    ],
  );
  state.memory.w8(0x501a6d, 1);
  expect(party.execute({ kind: 'restore-defaults' })).toBe(true);
  expect(party.options().people.map(({ worn }) => worn[0])).toEqual([
    { id: 1, level: 8, exp: 77 },
    { id: 1, level: 1, exp: 10 },
    null,
    { id: 2, level: 3, exp: 30 },
  ]);
});

it('keeps a full warehouse consistent and sorts people without changing slot order', () => {
  const { state, party } = setupParty();
  const original = { id: 1, level: 1, exp: 10 };
  state.person(0).setEquipment(0, original);
  for (let i = 0; i < BAG_SLOTS; i++) state.inventory.put(2, 1, i);
  expect(party.execute({ kind: 'unequip', person: 0, equipmentSlot: 0 })).toBe(
    false,
  );
  expect(party.execute({ kind: 'unequip-all' })).toBe(false);
  expect(party.execute({ kind: 'restore-defaults' })).toBe(false);
  expect(state.person(0).rawEquipment(0)).toEqual(original);
  expect(
    party.execute({ kind: 'equip', person: 0, warehouseSlot: BAG_SLOTS - 1 }),
  ).toBe(true);
  expect(state.inventory.at(BAG_SLOTS - 1)).toEqual({
    slot: BAG_SLOTS - 1,
    ...original,
  });
  expect(party.execute({ kind: 'sort', column: 'level' })).toBe(true);
  expect(party.options().people.map(({ id }) => id)).toEqual([0, 2, 3, 1]);
  expect(party.execute({ kind: 'sort', column: 'level' })).toBe(true);
  expect(party.options().people.map(({ id }) => id)).toEqual([1, 0, 2, 3]);
  expect(party.options().warehouse.map(({ slot }) => slot)).toEqual(
    Array.from({ length: BAG_SLOTS }, (_, i) => i),
  );
});
