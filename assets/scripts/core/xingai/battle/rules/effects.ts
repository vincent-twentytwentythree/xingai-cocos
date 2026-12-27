import { TIMED_GRANTS } from '../../eex/handlers/extensions';
import type { EexItem } from '../../eex/handlers/party';
import type { XingaiMemory } from '../../state/memory/memory';
import { PERSON_COUNT } from '../../state/memory/layout';
import type { CampaignState } from '../../state/records/campaign';
import type { PersonView } from '../../state/records/person';
import type { UnitView } from '../../state/records/unit';
import { BattleMap, EMPTY_MAP_CELL } from '../map/map';
import { battleFamily } from '../map/terrain';
import { specialValue } from './equipment';

const EFFECT_ROWS = 0x500c3b;
const EXCLUSIVE_AND_SET_ROWS = 0x50e000;
const NEIGHBOURS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;
const SURROUNDING_NEIGHBOURS = [
  ...NEIGHBOURS,
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;

type EffectResult = readonly [value: number, item: number];
type EffectPerson = Pick<PersonView, 'id' | 'classId' | 'rawEquipment'>;

function combine(mode: number, value: number, current: number): number {
  switch (mode) {
    case 0:
      return (current + value) >>> 0;
    case 1:
      return Math.max(value, current);
    case 3:
      return (current | value) >>> 0;
    default:
      return (value & 0xff) === 7 || (mode === 2 && current === 0)
        ? value
        : current;
  }
}

function mergeSlot(
  current: number,
  value: number,
  mode: number,
  slot: number,
): number {
  switch (mode) {
    case 0:
      return Math.min(current + value, 0xff);
    case 1:
      return Math.min(Math.max(current, value), 0xff);
    case 2:
      return current === 7 ? current : Math.min(value, 0xff);
    case 3:
      return Math.min(current | value, 0xff);
    case 4:
      return Math.min(value, 0xff);
    default:
      return slot === mode - 5 || current === 0
        ? Math.min(value, 0xff)
        : current;
  }
}

export function findEffectEntry(
  memory: XingaiMemory,
  base: number,
  key: number,
  pid: number,
  extra: number,
): number {
  const end = base + 0x904;
  // Search bytes between groups, including bytes inside another group's entries.
  let address = base;
  for (let steps = 0; steps < 0x900 && address + 1 < end; ++steps, ++address) {
    if (memory.r8(address) !== 0xff) continue;
    const group = memory.r8(++address);
    if (group === 0xff) return -1;
    if (group !== key) continue;
    for (
      let entry = address + 1;
      entry + extra + 2 < end && memory.r8(entry) !== 0xff;
      entry += extra + 3
    ) {
      if (memory.r16(entry + extra + 1) === pid) return entry;
    }
    return -1;
  }
  return -1;
}

export class BattleEffects {
  private sourceCache?: Map<number, EffectResult>;
  private unitCache?: Map<number, EffectResult>;

  // The caller keeps unit positions and effect sources fixed during evaluation.
  withQueryCache<T>(read: () => T): T {
    if (this.unitCache) return read();
    this.sourceCache = new Map();
    this.unitCache = new Map();
    try {
      return read();
    } finally {
      this.sourceCache = undefined;
      this.unitCache = undefined;
    }
  }

  constructor(
    private readonly game: CampaignState,
    private readonly items: ReadonlyMap<number, EexItem>,
    private readonly map = new BattleMap(game.memory),
  ) {}

  hasItemEffect(person: EffectPerson, effect: number): boolean {
    if (!effect) return false;
    for (let slot = 0; slot < 3; ++slot) {
      const equipment = person.rawEquipment(slot);
      const item = equipment && this.items.get(equipment.id);
      if (item && this.#slotEffect(item, slot) === effect) return true;
    }
    return false;
  }

  itemValue(person: EffectPerson, effect: number, mode: number): number {
    let value = 0;
    for (let slot = 0; slot < 3; ++slot) {
      const equipment = person.rawEquipment(slot);
      const item = equipment && this.items.get(equipment.id);
      if (!equipment || !item || this.#slotEffect(item, slot) !== effect)
        continue;
      const next =
        slot === 2
          ? (item.value ?? 0)
          : specialValue(this.game.memory, item, equipment.level);
      value = mergeSlot(value, next, mode, slot);
    }
    return value;
  }

  #slotEffect(item: EexItem, slot: number): number | null | undefined {
    return slot === 2 ? item.type : item.treasure ? item.special : undefined;
  }

  querySources(
    pid: number,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): EffectResult {
    const cache = this.sourceCache;
    if (!cache) return this.#querySources(pid, skill, effect, mode, itemAs100);
    const key = effectKey(pid, skill, effect, mode, itemAs100);
    let result = cache.get(key);
    if (!result) {
      result = this.#querySources(pid, skill, effect, mode, itemAs100);
      cache.set(key, result);
    }
    return result;
  }

  #querySources(
    pid: number,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): EffectResult {
    if (pid < 0 || pid >= PERSON_COUNT) return [0, 0];
    return this.queryPersonSources(
      this.game.person(pid),
      skill,
      effect,
      mode,
      itemAs100,
    );
  }

  /** Read the effect sources for a person or a projected equipment loadout. */
  queryPersonSources(
    person: EffectPerson,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): EffectResult {
    const { memory } = this.game;
    skill &= 0xff;
    const row = memory.r32(EFFECT_ROWS) + 16 * skill;
    let value = this.#personalValue(person.id, row);
    value = combine(mode, this.#timedValue(person.id, skill), value);
    value = combine(mode, this.#classValue(person.classId, row), value);
    const item = this.hasItemEffect(person, effect)
      ? itemAs100
        ? 100
        : this.itemValue(person, effect, mode)
      : 0;
    value = combine(mode, item, value);
    const equipmentRow = EXCLUSIVE_AND_SET_ROWS + 16 * skill;
    // Exclusive and set values seed their combine step, which matters in mode 2.
    value = combine(mode, value, this.#exclusiveValue(person, equipmentRow));
    value = combine(mode, value, this.#setValue(person, equipmentRow + 8));
    return [value, item];
  }

  innateValue(id: number, classId: number, skill: number): number {
    const row = this.game.memory.r32(EFFECT_ROWS) + 16 * skill;
    return this.#personalValue(id, row) || this.#classValue(classId, row);
  }

  query(
    unit: UnitView,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): number {
    return this.queryUnit(unit, skill, effect, mode, itemAs100)[0];
  }

  queryUnit(
    unit: UnitView,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): EffectResult {
    const cache = this.unitCache;
    if (!cache) return this.#queryUnit(unit, skill, effect, mode, itemAs100);
    const key = effectKey(unit.slot, skill, effect, mode, itemAs100);
    let result = cache.get(key);
    if (!result) {
      result = this.#queryUnit(unit, skill, effect, mode, itemAs100);
      cache.set(key, result);
    }
    return result;
  }

  #queryUnit(
    unit: UnitView,
    skill: number,
    effect: number,
    mode: number,
    itemAs100: number,
  ): EffectResult {
    const { memory, variables } = this.game;
    const pid = unit.personId;
    if (pid < 0) return [0, 0];
    const gate = memory.r32(unit.address) < variables.ev(4062);
    const neighbours = gate ? this.neighbours(unit) : [];
    if (
      neighbours.some(
        (other) => other.side !== unit.side && this.#shielded(other),
      ) &&
      !this.#shielded(unit, neighbours)
    )
      return [0, 0];

    const [sourceValue, item] = this.querySources(
      pid,
      skill,
      effect,
      mode,
      itemAs100,
    );
    let value = sourceValue;
    if (gate && this.#imitates(unit)) {
      for (const other of neighbours) {
        const [next] = this.querySources(
          other.personId,
          skill,
          effect,
          mode,
          itemAs100,
        );
        if (next !== 0) value = combine(mode, next, value);
      }
    }
    return [value, item];
  }

  #personalValue(pid: number, row: number): number {
    const { memory } = this.game;
    for (let slot = 0; slot < 4; ++slot) {
      const entry = row + 3 * slot;
      if (memory.r16(entry) === pid) return memory.r8(entry + 2);
    }
    return 0;
  }

  #classValue(classId: number, row: number): number {
    const { memory, variables } = this.game;
    const exact = (variables.ev(4058) & 0xff) !== 0;
    for (let slot = 0; slot < 2; ++slot) {
      const address = row + 12 + 2 * slot;
      const entry = memory.r8(address);
      if (entry >= 80) continue;
      if (
        exact
          ? entry === classId
          : entry <= classId && battleFamily(entry) === battleFamily(classId)
      )
        return memory.r8(address + 1);
    }
    return 0;
  }

  #timedValue(pid: number, skill: number): number {
    const { memory } = this.game;
    const entry = findEffectEntry(memory, TIMED_GRANTS, skill, pid, 1);
    return entry < 0 || memory.r8(entry + 1) === 0 ? 0 : memory.r8(entry);
  }

  #exclusiveValue(person: EffectPerson, row: number): number {
    const { memory } = this.game;
    if (memory.r32(row) === 0 && memory.r32(row + 4) === 0) return 0;
    for (let slot = 0; slot < 2; ++slot) {
      const entry = row + 4 * slot;
      if (memory.r16(entry) !== person.id) continue;
      const item = memory.r8(entry + 2);
      for (let equipmentSlot = 0; equipmentSlot < 3; ++equipmentSlot) {
        if (person.rawEquipment(equipmentSlot)?.id === item)
          return memory.r8(entry + 3);
      }
    }
    return 0;
  }

  #setValue(person: EffectPerson, row: number): number {
    const { memory } = this.game;
    if (memory.r32(row) === 0 && memory.r32(row + 4) === 0) return 0;
    for (let slot = 0; slot < 2; ++slot) {
      const entry = row + 4 * slot;
      let matched = 0;
      for (let equipmentSlot = 0; equipmentSlot < 3; ++equipmentSlot) {
        const item = memory.r8(entry + equipmentSlot);
        if (item === 0xff) continue;
        if (person.rawEquipment(equipmentSlot)?.id !== item) {
          matched = 0;
          break;
        }
        ++matched;
      }
      if (matched >= 2) return memory.r8(entry + 3);
    }
    return 0;
  }

  neighbours(unit: UnitView, includeDiagonals = false): UnitView[] {
    const { x, y } = unit.position;
    const neighbours: UnitView[] = [];
    const offsets = includeDiagonals ? SURROUNDING_NEIGHBOURS : NEIGHBOURS;
    for (const [dx, dy] of offsets) {
      const slot = this.map.slotAt({ x: x + dx, y: y + dy });
      if (slot !== EMPTY_MAP_CELL) neighbours.push(this.game.unit(slot));
    }
    return neighbours;
  }

  #imitates(unit: UnitView): boolean {
    return this.querySources(unit.personId, 88, 0x74, 1, 1)[0] !== 0;
  }

  #hasShield(unit: UnitView): boolean {
    return this.querySources(unit.personId, 89, 0x75, 1, 1)[0] !== 0;
  }

  #shielded(unit: UnitView, neighbours?: UnitView[]): boolean {
    if (this.#hasShield(unit)) return true;
    if (!this.#imitates(unit)) return false;
    let alliedShield = false;
    for (const other of neighbours ?? this.neighbours(unit)) {
      if (!this.#hasShield(other)) continue;
      if (other.side !== unit.side) return false;
      alliedShield = true;
    }
    return alliedShield;
  }
}

function effectKey(
  id: number,
  skill: number,
  effect: number,
  mode: number,
  itemAs100: number,
): number {
  return (
    ((id * 256 + (skill & 0xff)) * 256 + effect) * 16 +
    mode * 2 +
    Number(!!itemAs100)
  );
}
