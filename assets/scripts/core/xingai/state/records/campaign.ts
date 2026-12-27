import { GbkCodec } from '../memory/gbk';
import { PERSON_COUNT, SHOP_COUNT } from '../memory/layout';
import { XingaiMemory } from '../memory/memory';
import { InventoryView } from './inventory';
import {
  GS,
  indexIn,
  NO_ITEM,
  NO_PERSON,
  PARTY_HISTORY,
  PARTY_HISTORY_LIMIT,
  SORTIE_EXCLUDED,
  SORTIE_FORCED,
  SORTIE_MAX,
  SORTIE_RING,
  STAGE_COUNTER,
  UNIT_COUNT,
} from './layout';
import { PERSON_STATS, type PersonData, PersonView } from './person';
import { CampaignRandom } from './random';
import { PermanentRecord, SettingsView } from './settings';
import { type ShopData, ShopRecord, ShopView } from './shop';
import { UnitView } from './unit';
import { ScriptVariables } from './variables';

export interface CampaignData {
  readonly image: Uint8Array;
  readonly gbk: Uint8Array;
  readonly people: readonly PersonData[];
  readonly shops: readonly ShopData[];
  readonly permanent?: Uint8Array | PermanentRecord;
}

function peopleById(
  records: readonly PersonData[],
): Array<PersonData | undefined> {
  const people: Array<PersonData | undefined> = new Array(PERSON_COUNT);
  for (const record of records) {
    if (!record || typeof record.name !== 'string') {
      throw new TypeError('Invalid person record');
    }
    const { id, face, unk_10 = 0, army = NO_ITEM, hp, mp, level, exp } = record;
    indexIn(id, PERSON_COUNT, 'Person');
    if (people[id]) throw new RangeError(`Duplicate person ${id}`);
    for (const value of [face, hp, mp]) indexIn(value, 0x10000, 'Person word');
    for (const value of [unk_10, army, record.class, level, exp]) {
      indexIn(value, 256, 'Person byte');
    }
    for (const stat of PERSON_STATS)
      indexIn(record[stat], 0x10000, 'Person stat');
    for (const item of [record.weapon, record.armor, record.accessory]) {
      if (item !== null) indexIn(item, NO_ITEM, 'Person equipment');
    }
    people[id] = { ...record };
  }
  return people;
}

function shopsById(
  records: readonly ShopData[],
): Array<ShopRecord | undefined> {
  const shops: Array<ShopRecord | undefined> = new Array(SHOP_COUNT);
  for (const record of records) {
    const { id } = record;
    indexIn(id, SHOP_COUNT, 'Shop');
    if (shops[id]) throw new RangeError(`Duplicate shop ${id}`);
    shops[id] = new ShopRecord(record);
  }
  return shops;
}

export class CampaignState {
  readonly memory: XingaiMemory;
  readonly codec: GbkCodec;
  readonly variables: ScriptVariables;
  readonly inventory: InventoryView;
  readonly permanent: PermanentRecord;
  readonly settings: SettingsView;
  readonly random: CampaignRandom;
  readonly #people: Array<PersonData | undefined>;
  readonly #shops: Array<ShopRecord | undefined>;
  #party: number[] = [];

  constructor(data: CampaignData) {
    this.#people = peopleById(data.people);
    this.#shops = shopsById(data.shops);
    this.memory = new XingaiMemory(data.image);
    this.codec = new GbkCodec(data.gbk);
    this.variables = new ScriptVariables(this.memory);
    this.inventory = new InventoryView(this.memory);
    this.permanent =
      data.permanent instanceof PermanentRecord
        ? data.permanent
        : new PermanentRecord(data.permanent);
    this.settings = new SettingsView(this.memory, this.permanent);
    this.random = new CampaignRandom(this.memory);
    this.newGame();
  }

  newGame(): void {
    this.memory.reset();
    this.#party.length = 0;
    this.#people.forEach((record, id) => {
      if (record) this.person(id).initialize(record);
    });
    this.inventory.reset();
    this.settings.initialize(this.variables.ev(4024) !== 0);
    this.memory.w32(GS + 4, 0xff);
    this.sortieMax = 1;
    this.resetSortie();
    this.random.resetTracking();
  }

  person(id: number): PersonView {
    return new PersonView(this.memory, this.codec, id);
  }

  initialPersonClass(id: number): number | undefined {
    return this.#people[indexIn(id, PERSON_COUNT, 'Person')]?.class;
  }

  initialPersonEquipment(
    id: number,
  ): Readonly<Pick<PersonData, 'weapon' | 'armor' | 'accessory'>> | undefined {
    return this.#people[indexIn(id, PERSON_COUNT, 'Person')];
  }

  resetPerson(id: number): void {
    const record = this.#people[indexIn(id, PERSON_COUNT, 'Person')];
    if (record) this.person(id).initialize(record, true);
  }

  unit(slot: number): UnitView {
    return new UnitView(this.memory, slot);
  }

  unitSlotOfPerson(id: number): number {
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      if (this.unit(slot).personId === id) return slot;
    }
    return -1;
  }

  shop(id: number): ShopView {
    return new ShopView(this.memory, id);
  }

  get activeShop(): ShopView {
    return this.shop(this.shopIndex);
  }

  shopRecord(id: number): ShopRecord | null {
    return this.#shops[indexIn(id, SHOP_COUNT, 'Shop')] ?? null;
  }

  get activeShopRecord(): ShopRecord | null {
    return this.shopRecord(this.shopIndex);
  }

  get shopIndex(): number {
    return Math.min(this.scenario >>> 1, SHOP_COUNT - 1);
  }

  shopKeeper(index: number): number {
    indexIn(index, 2, 'Shop keeper');
    return this.shopIndex === SHOP_COUNT - 1
      ? this.memory.r16(0x510cfa + 2 * index)
      : (this.activeShopRecord?.keeper(index) ?? 0);
  }

  resetToolbarGreetings(): void {
    for (let index = 0; index < 3; ++index)
      this.memory.w32(0x496f4c + index * 4, 1);
  }

  get scenario(): number {
    return this.memory.r16(GS + 6);
  }
  set scenario(value: number) {
    this.memory.w16(GS + 6, value);
  }

  get choice(): number {
    return this.memory.r16(GS + 2);
  }
  set choice(value: number) {
    this.memory.w16(GS + 2, value);
  }

  get gold(): number {
    return this.memory.r32(GS + 0xc);
  }
  set gold(value: number) {
    this.memory.w32(GS + 0xc, Math.min(Math.max(0, value), 999_999));
  }

  get loyalty(): number {
    return this.memory.r8(GS + 0x12);
  }
  set loyalty(value: number) {
    this.memory.w8(GS + 0x12, Math.min(Math.max(0, value), 100));
  }

  get sortieMax(): number {
    return this.memory.r8(SORTIE_MAX);
  }
  set sortieMax(value: number) {
    this.memory.w8(SORTIE_MAX, value);
  }

  sortiePerson(kind: 'forced' | 'excluded', index: number): number {
    const base = kind === 'forced' ? SORTIE_FORCED : SORTIE_EXCLUDED;
    return this.memory.r16(base + 2 * indexIn(index, 20, 'Sortie'));
  }

  resetSortie(): void {
    this.memory.fill(SORTIE_FORCED, SORTIE_RING - SORTIE_FORCED, 0xff);
    this.memory.w32(SORTIE_RING, 0);
    this.memory.w32(SORTIE_RING + 4, 0);
  }

  isMember(id: number): boolean {
    return (
      Number.isInteger(id) &&
      id >= 0 &&
      id < PERSON_COUNT &&
      this.person(id).army === 0
    );
  }

  partyIds(): number[] {
    const ids: number[] = [];
    this.#people.forEach((record, id) => {
      if (record && this.isMember(id)) ids.push(id);
    });
    return ids;
  }

  get party(): readonly number[] {
    return [...this.#party];
  }

  restoreParty(party: readonly number[] | undefined): void {
    // Legacy saves contain membership bytes but no reliable join order.
    this.#party = party === undefined ? this.partyIds() : [...party];
  }

  joinParty(id: number): boolean {
    const wasMember = this.isMember(id);
    this.setMembership(id, 0);
    if (this.#party.includes(id)) return !wasMember;
    this.#party.push(id);
    return true;
  }

  leaveParty(id: number): boolean {
    const changed = this.person(id).army !== NO_ITEM;
    this.setMembership(id, NO_ITEM);
    const index = this.#party.indexOf(id);
    if (index === -1) return changed;
    this.#party.splice(index, 1);
    return true;
  }

  presentPersonIds(): number[] {
    const ids: number[] = [];
    this.#people.forEach((record, id) => {
      if (record && this.person(id).army !== NO_ITEM) ids.push(id);
    });
    return ids;
  }

  partyAverageLevel(): number {
    let total = 0;
    let count = 0;
    for (let id = 0; id < 127; ++id) {
      if (this.#people[id] && this.isMember(id)) {
        total += this.person(id).level;
        ++count;
      }
    }
    return count === 0 ? 1 : Math.max(1, Math.floor(total / count));
  }

  // Battle side changes call this directly, bypassing the chronological list.
  setMembership(id: number, army: number): void {
    indexIn(army, 256, 'Army');
    const person = this.person(id);
    if (person.army === army) return;
    person.army = army;

    const count = this.memory.r8(PARTY_HISTORY);
    if (count >= PARTY_HISTORY_LIMIT) return;
    for (let entry = 0; entry < PARTY_HISTORY_LIMIT; ++entry) {
      const address = PARTY_HISTORY + 1 + 6 * entry;
      const member = this.memory.r16(address);
      if (member === id || member === NO_PERSON) {
        if (member === NO_PERSON) {
          this.memory.w8(PARTY_HISTORY, count + 1);
          this.memory.w16(address, id);
          if (count + 1 < PARTY_HISTORY_LIMIT)
            this.memory.w16(address + 6, NO_PERSON);
        }
        this.memory.w8(address + 2, this.memory.r8(STAGE_COUNTER));
        return;
      }
    }
  }
}
