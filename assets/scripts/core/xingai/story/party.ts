import { BattleEffects } from '../battle/rules/effects';
import { equipmentStat, specialValue } from '../battle/rules/equipment';
import type { EexClass, EexItem } from '../eex/handlers/party';
import type { CampaignState } from '../state/records/campaign';
import { canEquip } from '../state/records/equipment';
import {
  currentPersonGrowth,
  meritBonus,
  type ClassGrowth,
} from '../state/records/growth';
import type { BagEntry } from '../state/records/inventory';
import {
  BAG_SLOTS,
  CONSUMABLE_START,
  NO_ITEM,
  NO_PERSON,
  PARTY_HISTORY,
  PARTY_HISTORY_LIMIT,
} from '../state/records/layout';
import type { Equipment, PersonView } from '../state/records/person';

const gearSlots = [0, 1, 2] as const;
const equipmentEffectRows = 0x50e000;
const effectNames = 0x4cc600;
const partyColumns = [
  'id',
  'classId',
  'level',
  'exp',
  'hp',
  'mp',
  'attack',
  'defense',
  'spirit',
  'agility',
  'morale',
] as const;

type PartyColumn = (typeof partyColumns)[number];

export type PartyCommand =
  | { readonly kind: 'cancel' }
  | { readonly kind: 'sort'; readonly column: PartyColumn }
  | {
      readonly kind: 'equip';
      readonly person: number;
      readonly warehouseSlot: number;
    }
  | {
      readonly kind: 'unequip';
      readonly person: number;
      readonly equipmentSlot: number;
    }
  | { readonly kind: 'record-defaults' | 'restore-defaults' | 'unequip-all' };

interface PartyPerson extends Readonly<Record<PartyColumn, number>> {
  readonly name: string;
  readonly canEquip: boolean;
  readonly worn: readonly (Equipment | null)[];
}

interface WarehouseRow extends BagEntry {
  readonly name: string;
  readonly category: number;
  readonly eligible: readonly number[];
}

export interface PartyOptions {
  readonly people: readonly PartyPerson[];
  readonly warehouse: readonly WarehouseRow[];
  readonly consumables: readonly {
    readonly id: number;
    readonly name: string;
    readonly count: number;
  }[];
  readonly gold: number;
  readonly equipmentEnabled: boolean;
  readonly sort?: {
    readonly column: PartyColumn;
    readonly descending: boolean;
  };
}

interface EquipmentSkill {
  readonly name: string;
  readonly value: number;
}

export interface EquipmentDetail {
  readonly stats: readonly number[];
  readonly deltas: readonly number[];
  readonly skills: readonly EquipmentSkill[];
  readonly exclusive: readonly EquipmentSkill[];
  readonly sets: readonly EquipmentSkill[];
}

export class CampaignParty {
  private sort?: NonNullable<PartyOptions['sort']>;
  private readonly effects: BattleEffects;

  constructor(
    private readonly state: CampaignState,
    private readonly items: ReadonlyMap<number, EexItem>,
    private readonly classes: ReadonlyMap<
      number,
      EexClass & { growth?: ClassGrowth }
    >,
    private readonly equipmentEnabled: boolean,
  ) {
    this.effects = new BattleEffects(state, items);
  }

  options(): PartyOptions {
    const { state, sort } = this;
    const present = state.presentPersonIds();
    const people = present.map((id) => this.personRow(id));
    if (sort) {
      const direction = sort.descending ? -1 : 1;
      people.sort((a, b) => direction * (a[sort.column] - b[sort.column]));
    }
    const warehouse = state.inventory.entries().map((entry): WarehouseRow => {
      const item = this.items.get(entry.id);
      return Object.freeze({
        ...entry,
        name: item?.name.trim() ?? '',
        category: item?.category_code ?? -1,
        eligible: Object.freeze(
          item
            ? present.filter((id) => this.usable(state.person(id), item))
            : [],
        ),
      });
    });
    const consumables = [];
    for (let id = CONSUMABLE_START; id < NO_ITEM; ++id) {
      const count = state.inventory.consumables(id);
      if (count) {
        consumables.push(
          Object.freeze({
            id,
            count,
            name: this.items.get(id)?.name.trim() ?? '',
          }),
        );
      }
    }
    return {
      people: Object.freeze(people),
      warehouse: Object.freeze(warehouse),
      consumables: Object.freeze(consumables),
      gold: state.gold,
      equipmentEnabled: this.equipmentEnabled,
      sort,
    };
  }

  execute(command: Exclude<PartyCommand, { kind: 'cancel' }>): boolean {
    if (command.kind === 'sort') {
      if (!partyColumns.includes(command.column)) return false;
      this.sort = Object.freeze({
        column: command.column,
        descending:
          this.sort?.column === command.column && !this.sort.descending,
      });
      return true;
    }
    if (!this.equipmentEnabled) return false;
    switch (command.kind) {
      case 'equip':
        return this.equip(command.person, command.warehouseSlot);
      case 'unequip':
        return this.unequip(command.person, command.equipmentSlot);
      case 'record-defaults':
        this.recordDefaults(this.defaultMembers());
        return true;
      case 'restore-defaults':
      case 'unequip-all':
        if (!this.unequipAll(this.defaultMembers())) return false;
        if (command.kind === 'restore-defaults') this.restoreDefaults();
        return true;
    }
  }

  sortieValue(id: number, key: number): number {
    const person = this.state.person(id);
    switch (key) {
      case 0:
        return person.classId;
      case 1:
        return id;
      case 2:
        return person.level;
      default:
        return this.stat(person, key - 3);
    }
  }

  sortieStats(id: number): readonly number[] {
    const person = this.state.person(id);
    return Array.from({ length: 8 }, (_, stat) => this.stat(person, stat));
  }

  equipmentDetail(id: number, warehouseSlot?: number): EquipmentDetail {
    const { state } = this;
    const person = state.person(id);
    const worn = gearSlots.map((slot) => person.rawEquipment(slot));
    const before = this.equipmentStats(person, worn);
    const candidate =
      warehouseSlot !== undefined &&
      Number.isInteger(warehouseSlot) &&
      warehouseSlot >= 0 &&
      warehouseSlot < BAG_SLOTS
        ? state.inventory.at(warehouseSlot)
        : null;
    const item = candidate && this.items.get(candidate.id);
    const equipped = [...worn];
    const usable = item && this.usable(person, item);
    if (usable) equipped[item.category_code] = candidate;
    const stats = usable ? this.equipmentStats(person, equipped) : before;
    return {
      stats,
      deltas: stats.map((value, stat) => value - before[stat]),
      ...this.equipmentSkills(person, equipped),
    };
  }

  private equipmentStats(
    person: PersonView,
    equipped: readonly (Equipment | null)[],
  ): readonly number[] {
    // 神魔附体 can change derived stats and the base of percentage bonuses.
    const [effect, item] = this.effects.queryPersonSources(
      {
        id: person.id,
        classId: person.classId,
        rawEquipment: (slot) => equipped[slot],
      },
      61,
      0x5c,
      0,
      0,
    );
    let grade: number | undefined = effect & 0xff;
    if (!item && grade === 0) grade = undefined;
    if (!item && grade === 0xff) grade = 0;
    return Array.from({ length: 8 }, (_, stat) =>
      this.stat(person, stat, equipped, grade),
    );
  }

  private equipmentSkills(
    person: PersonView,
    equipped: readonly (Equipment | null)[],
  ) {
    const { memory, codec } = this.state;
    const ids = equipped.map((item) => item?.id ?? NO_ITEM);
    const skills: EquipmentSkill[] = [];
    const exclusive: EquipmentSkill[] = [];
    const sets: EquipmentSkill[] = [];
    for (let sid = 0; sid < NO_ITEM; ++sid) {
      const skill = this.effects.innateValue(person.id, person.classId, sid);

      const equipmentRow = equipmentEffectRows + 16 * sid;
      let own = 0;
      let suit = 0;
      for (let slot = 0; slot < 2; ++slot) {
        const entry = equipmentRow + 4 * slot;
        const item = memory.r8(entry + 2);
        if (
          !own &&
          memory.r16(entry) === person.id &&
          item !== NO_ITEM &&
          ids.includes(item)
        )
          own = memory.r8(entry + 3);
        if (suit || !memory.r8(entry + 11)) continue;
        let matched = 0;
        for (const index of gearSlots) {
          const part = memory.r8(entry + 8 + index);
          if (part === NO_ITEM) continue;
          if (part !== ids[index]) {
            matched = 0;
            break;
          }
          ++matched;
        }
        if (matched >= 2) suit = memory.r8(entry + 11);
      }
      if (!skill && !own && !suit) continue;
      const name = codec.decode(memory.slice(effectNames + 16 * sid, 16));
      if (skill) skills.push({ name, value: skill });
      if (own) exclusive.push({ name, value: own });
      if (suit) sets.push({ name, value: suit });
    }
    return { skills, exclusive, sets };
  }

  private personRow(id: number): PartyPerson {
    const p = this.state.person(id);
    return Object.freeze({
      id,
      name: p.displayName,
      classId: p.classId,
      level: p.level,
      exp: p.exp,
      hp: this.stat(p, 5),
      mp: this.stat(p, 6),
      attack: this.stat(p, 0),
      defense: this.stat(p, 1),
      spirit: this.stat(p, 2),
      agility: this.stat(p, 3),
      morale: this.stat(p, 4),
      canEquip: this.equipmentEnabled,
      worn: Object.freeze(
        gearSlots.map((slot) => {
          const item = p.rawEquipment(slot);
          return item && Object.freeze(item);
        }),
      ),
    });
  }

  private stat(
    person: PersonView,
    stat: number,
    equipped?: readonly (Equipment | null)[],
    possessionGrade?: number,
  ): number {
    const { memory } = this.state;
    const base =
      stat === 5
        ? person.hpBase
        : stat === 6
          ? person.mpBase
          : stat === 7
            ? (this.classes.get(person.classId)?.move ?? 4)
            : person.stat(stat);
    let value = base;
    if (this.state.variables.ev(4046) & 0xff) {
      if (stat === 7) value += Number(person.kills >= 100);
      else {
        const percent = Math.floor(person.kills / (stat < 5 ? 30 : 15));
        value += Math.trunc((value * percent) / 100);
      }
    }
    let scaleBase = base;
    if (stat < 5) {
      const bonus = person.ability(stat) - 100;
      if (this.state.variables.ev(4073) & 0xff && bonus > 0)
        value += Math.trunc((value * bonus) / 100);
      value = Math.min(value, 9999);
      if (possessionGrade !== undefined) {
        const growth =
          possessionGrade ||
          currentPersonGrowth(
            this.state,
            person,
            stat,
            (classId) => this.classes.get(classId)?.growth,
          );
        scaleBase = growth * person.level + person.ability(stat);
        value += Math.max(
          scaleBase + meritBonus(this.state, person, stat) - base,
          0,
        );
      }
    }
    const percentOfBase = (amount: number) =>
      stat < 7 && memory.r8(0x4cb6c0 + stat) === 2
        ? Math.trunc((scaleBase * amount) / 100)
        : amount;
    for (const slot of gearSlots) {
      const gear = equipped ? equipped[slot] : person.rawEquipment(slot);
      if (!gear) continue;
      const item = this.items.get(gear.id);
      if (!item) continue;
      const type = equipmentStat(memory, item.type ?? NO_ITEM);
      if (
        type === stat ||
        (slot < 2 && type === 10 && (stat === 0 || stat === 2))
      ) {
        const amount = item.value ?? 0;
        value +=
          slot === 2
            ? percentOfBase(amount)
            : amount + (item.growth ?? 0) * ((gear.level - 1) & 0xff);
      }
      if (
        slot < 2 &&
        item.treasure &&
        equipmentStat(memory, item.special ?? NO_ITEM) === stat
      )
        value += percentOfBase(specialValue(memory, item, gear.level));
    }
    return Math.min(value, stat === 7 ? 127 : stat === 5 ? 0xffff : 9999);
  }

  private usable(person: PersonView, item: EexItem): boolean {
    return canEquip(
      item,
      person.classId,
      this.classes.get(person.classId)?.equip_raw,
    );
  }

  private equip(id: number, warehouseSlot: number): boolean {
    const { state } = this;
    if (
      !state.presentPersonIds().includes(id) ||
      !Number.isInteger(warehouseSlot) ||
      warehouseSlot < 0 ||
      warehouseSlot >= BAG_SLOTS
    )
      return false;
    const entry = state.inventory.at(warehouseSlot);
    if (!entry) return false;
    const person = state.person(id);
    const item = this.items.get(entry.id);
    if (!item || !this.usable(person, item)) return false;
    const slot = item.category_code;
    const old = person.rawEquipment(slot);
    state.inventory.remove(warehouseSlot);
    if (old) state.inventory.put(old.id, old.level, old.exp);
    person.setEquipment(slot, entry);
    return true;
  }

  private unequip(id: number, slot: number): boolean {
    if (
      !this.state.presentPersonIds().includes(id) ||
      !gearSlots.some((value) => value === slot)
    )
      return false;
    const person = this.state.person(id);
    const old = person.rawEquipment(slot);
    if (!old || !this.state.inventory.put(old.id, old.level, old.exp))
      return false;
    person.clearEquipment(slot);
    return true;
  }

  private unequipAll(members: readonly number[]): boolean {
    const { state } = this;
    const worn = members.flatMap((id) => {
      const p = state.person(id);
      return gearSlots.map((slot) => ({ p, slot, item: p.rawEquipment(slot) }));
    });
    if (
      worn.filter(({ item }) => item).length +
        state.inventory.entries().length >
      BAG_SLOTS
    )
      return false;
    for (const { p, slot, item } of worn) {
      if (item) state.inventory.put(item.id, item.level, item.exp);
      p.clearEquipment(slot);
    }
    return true;
  }

  private defaultMembers(): number[] {
    return this.state.partyIds().filter((id) => id < 0x3fe);
  }

  private historyEntry(id: number, append = false): number | undefined {
    const { memory } = this.state;
    for (let i = 0; i < PARTY_HISTORY_LIMIT; ++i) {
      const address = PARTY_HISTORY + 1 + 6 * i;
      const member = memory.r16(address);
      if (member === id) return address;
      if (member !== NO_PERSON) continue;
      if (!append) return undefined;
      memory.w16(address, id);
      memory.w8(address + 2, 0);
      memory.w8(PARTY_HISTORY, memory.r8(PARTY_HISTORY) + 1);
      if (i + 1 < PARTY_HISTORY_LIMIT) memory.w16(address + 6, NO_PERSON);
      return address;
    }
    return undefined;
  }

  private recordDefaults(members: readonly number[]): void {
    const { state } = this;
    if (state.memory.r16(PARTY_HISTORY + 5) === 0)
      state.memory.w16(PARTY_HISTORY + 1, NO_PERSON);
    for (const id of members) {
      const address = this.historyEntry(id, true);
      if (address === undefined) break;
      const person = state.person(id);
      for (const slot of gearSlots)
        state.memory.w8(
          address + 3 + slot,
          person.rawEquipment(slot)?.id ?? NO_ITEM,
        );
    }
  }

  private restoreDefaults(): void {
    const { state } = this;
    const includeAll = state.memory.r8(0x501a6d) === 1;
    const forced = Array.from({ length: 20 }, (_, i) =>
      state.sortiePerson('forced', i),
    ).filter((id) => id !== 0 && id !== NO_PERSON);
    const excluded = new Set(
      Array.from({ length: 20 }, (_, i) => state.sortiePerson('excluded', i)),
    );
    const priority = includeAll || !excluded.has(0) ? [0, ...forced] : forced;
    const members = new Set(state.partyIds());
    const others =
      includeAll || priority.length < state.sortieMax
        ? Array.from(members).filter(
            (id) =>
              id !== 0 &&
              !forced.includes(id) &&
              (includeAll || !excluded.has(id)),
          )
        : [];
    for (const id of new Set([...priority, ...others])) {
      if (!members.has(id)) continue;
      const address = this.historyEntry(id);
      if (address === undefined) continue;
      const person = state.person(id);
      for (const slot of gearSlots) {
        const wanted = state.memory.r8(address + 3 + slot);
        const item = this.items.get(wanted);
        if (!item || !this.usable(person, item)) continue;
        const entry = state.inventory.entries().find(({ id }) => id === wanted);
        if (!entry) continue;
        state.inventory.remove(entry.slot);
        person.setEquipment(slot, entry);
      }
    }
  }
}

export type SortieSortButton = 'left' | 'right';

export class SortieOrder {
  private keys: Readonly<{ left: number; right: number; current: number }> =
    Object.freeze({ left: 0, right: 2, current: 0 });

  get sort() {
    return this.keys;
  }

  open(
    people: readonly number[],
    readKey: (id: number, key: number) => number,
  ): number[] {
    const { right, current } = this.keys;
    const secondary = this.order(people, right, readKey);
    return current === right
      ? secondary
      : this.order(secondary, current, readKey);
  }

  click(
    people: readonly number[],
    button: SortieSortButton,
    readKey: (id: number, key: number) => number,
  ): number[] {
    let { left, right, current } = this.keys;
    if (button === 'left' && current < 2) left = 1 - left;
    if (button === 'right' && current >= 2) right = right === 5 ? 2 : right + 1;
    current = button === 'left' ? left : right;
    this.keys = Object.freeze({ left, right, current });
    return this.order(people, current, readKey);
  }

  private order(
    people: readonly number[],
    key: number,
    readKey: (id: number, key: number) => number,
  ): number[] {
    const values = new Map(people.map((id) => [id, readKey(id, key)]));
    const direction = key < 2 ? 1 : -1;
    return [...people].sort(
      (a, b) => direction * (values.get(a)! - values.get(b)!),
    );
  }
}
