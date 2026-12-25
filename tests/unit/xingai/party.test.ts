import { expect, it } from 'vitest';
import {
  BAG_SLOTS,
  PARTY_HISTORY,
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import { setupParty } from '../../fixtures/xingai-party';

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
