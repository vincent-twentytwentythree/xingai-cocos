import type { GbkCodec } from '../memory/gbk';
import { PERSON_COUNT, PERSON_PTR, PERSON_SIZE } from '../memory/layout';
import type { XingaiMemory } from '../memory/memory';
import {
  FACE_TABLE,
  indexIn,
  NO_ITEM,
  R_SPRITES,
  SP,
  S_SPRITES,
} from './layout';

export const PERSON_STATS = [
  'attack',
  'defense',
  'spirit',
  'agility',
  'morale',
] as const;

export interface PersonData {
  readonly id: number;
  readonly name: string;
  readonly face: number;
  readonly unk_10?: number;
  readonly army?: number;
  readonly attack: number;
  readonly defense: number;
  readonly spirit: number;
  readonly agility: number;
  readonly morale: number;
  readonly hp: number;
  readonly mp: number;
  readonly class: number;
  readonly level: number;
  readonly exp: number;
  readonly weapon: number | null;
  readonly armor: number | null;
  readonly accessory: number | null;
}

export interface Equipment {
  readonly id: number;
  readonly level: number;
  readonly exp: number;
}

export class PersonView {
  constructor(
    private readonly memory: XingaiMemory,
    private readonly codec: GbkCodec,
    readonly id: number,
  ) {
    indexIn(id, PERSON_COUNT, 'Person');
  }

  get address(): number {
    return (this.memory.r32(PERSON_PTR) + this.id * PERSON_SIZE) >>> 0;
  }

  get name(): string {
    return this.#name(false);
  }

  get displayName(): string {
    return this.#name(true);
  }

  #name(stopOnDigit: boolean): string {
    const base = this.address;
    const bytes = new Uint8Array(17);
    for (let index = 0; index < bytes.length; ++index) {
      const offset = index < 8 ? 8 + index : 0x3f + index - 8;
      const byte = this.memory.r8(base + offset);
      if (byte === 0 || (stopOnDigit && byte >= 0x30 && byte <= 0x39)) break;
      bytes[index] = byte;
    }
    return this.codec.decode(bytes);
  }

  get face(): number {
    return this.memory.r16(this.address + 4);
  }
  set face(value: number) {
    const face = indexIn(value, 0x10000, 'Face');
    this.memory.w32(this.address + 4, face);
    this.memory.w16(FACE_TABLE + 2 * this.id, face);
  }

  get resolvedFace(): number {
    const face = this.memory.r16(FACE_TABLE + 2 * this.id);
    return face === 0 ? 0 : face + 7;
  }

  get classId(): number {
    return this.memory.r8(this.address + 0x2b);
  }
  set classId(value: number) {
    this.memory.w8(this.address + 0x2b, value);
  }

  get level(): number {
    return this.memory.r8(this.address + 0x2c);
  }
  set level(value: number) {
    this.memory.w8(this.address + 0x2c, value);
  }

  get exp(): number {
    return this.memory.r8(this.address + 0x2d);
  }
  set exp(value: number) {
    this.memory.w8(this.address + 0x2d, value);
  }

  get hpBase(): number {
    return this.memory.r16(this.address + 0x1b);
  }
  set hpBase(value: number) {
    this.memory.w32(this.address + 0x1b, value);
  }

  get mpBase(): number {
    return this.memory.r16(this.address + 0x1f);
  }
  set mpBase(value: number) {
    this.memory.w16(this.address + 0x1f, value);
  }

  get voice(): number {
    return this.memory.r8(this.address + 0x26);
  }

  get army(): number {
    return this.memory.r8(this.address + 0x2a);
  }
  set army(value: number) {
    this.memory.w8(this.address + 0x2a, value);
  }

  get battles(): number {
    return this.memory.r8(this.address + 0x27);
  }
  set battles(value: number) {
    this.memory.w8(this.address + 0x27, value);
  }

  get retreats(): number {
    return this.memory.r8(this.address + 0x29);
  }
  set retreats(value: number) {
    this.memory.w8(this.address + 0x29, value);
  }

  get kills(): number {
    return this.memory.r16(this.address + 0x35);
  }
  set kills(value: number) {
    this.memory.w16(this.address + 0x35, value);
  }

  get battleSprite(): number {
    return this.memory.r16(S_SPRITES + 2 * this.id);
  }
  set battleSprite(value: number) {
    this.memory.w16(S_SPRITES + 2 * this.id, value);
  }

  get storySprite(): number {
    return this.memory.r16(R_SPRITES + 2 * this.id);
  }
  set storySprite(value: number) {
    this.memory.w16(R_SPRITES + 2 * this.id, value);
  }

  get sp(): number {
    return this.memory.r8(SP + this.id);
  }
  set sp(value: number) {
    this.memory.w8(SP + this.id, value);
  }

  stat(index: number): number {
    return this.memory.r16(this.address + 0x11 + 2 * indexIn(index, 5, 'Stat'));
  }

  setStat(index: number, value: number): void {
    this.memory.w16(this.address + 0x11 + 2 * indexIn(index, 5, 'Stat'), value);
  }

  ability(index: number): number {
    return this.memory.r8(this.address + 0x21 + indexIn(index, 5, 'Ability'));
  }

  setAbility(index: number, value: number): void {
    this.memory.w8(this.address + 0x21 + indexIn(index, 5, 'Ability'), value);
  }

  equipment(slot: number): Equipment | null {
    const item = this.rawEquipment(slot);
    return item && slot === 2 ? { id: item.id, level: 0, exp: 0 } : item;
  }

  rawEquipment(slot: number): Equipment | null {
    const address = this.address + 0x2e + 3 * indexIn(slot, 3, 'Equipment');
    const id = this.memory.r8(address);
    if (id === NO_ITEM) return null;
    return {
      id,
      level: this.memory.r8(address + 1),
      exp: this.memory.r8(address + 2),
    };
  }

  clearEquipment(slot: number): void {
    const address = this.address + 0x2e + 3 * indexIn(slot, 3, 'Equipment');
    this.memory.w8(address, NO_ITEM);
    if (slot < 2) this.memory.w16(address + 1, 0);
  }

  setEquipment(slot: number, equipment: Equipment | null): void {
    const address = this.address + 0x2e + 3 * indexIn(slot, 3, 'Equipment');
    if (!equipment) {
      this.memory.w8(address, NO_ITEM);
      return;
    }
    const id = indexIn(equipment.id, NO_ITEM, 'Equipment item');
    if (slot === 2) {
      this.memory.w8(address, id);
      return;
    }
    this.memory.write(
      address,
      Uint8Array.of(
        id,
        indexIn(equipment.level, 256, 'Equipment level'),
        indexIn(equipment.exp, 256, 'Equipment EXP'),
      ),
    );
  }

  initialize(data: PersonData, preserveFace = false): void {
    const face = preserveFace
      ? this.memory.r16(FACE_TABLE + 2 * this.id)
      : data.face;
    const base = this.address;
    const name = this.codec.encode(data.name);
    this.memory.fill(base, PERSON_SIZE, 0);
    this.memory.w32(base, this.id | 0x1000);
    this.memory.write(base + 8, name.subarray(0, 8));
    this.memory.write(base + 0x3f, name.subarray(8, 13));
    this.face = face;
    this.memory.w8(base + 0x26, data.unk_10 ?? 0);
    this.army = data.army ?? NO_ITEM;
    PERSON_STATS.forEach((key, index) => {
      this.setStat(index, data[key]);
      this.setAbility(index, data[key]);
    });
    this.hpBase = Math.min(data.hp, 500);
    this.mpBase = Math.min(data.mp, 250);
    this.classId = data.class;
    this.level = Math.max(1, data.level);
    this.exp = data.exp;
    [data.weapon, data.armor, data.accessory].forEach((id, slot) => {
      this.setEquipment(slot, id === null ? null : { id, level: 0, exp: 0 });
    });
  }
}
