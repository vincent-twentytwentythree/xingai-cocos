import { MAP_BUFFER } from '../memory/layout';
import type { XingaiMemory } from '../memory/memory';
import {
  EV,
  indexIn,
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  NO_PERSON,
  UNIT_COUNT,
  UNIT_SIZE,
  UNITS,
} from './layout';

export interface UnitPosition {
  readonly x: number;
  readonly y: number;
}

export const UNIT_ON_MAP = 2;
const ACTED = 0x02;
const MOVED = 0x04;
const SIDES = [1, 1, 0, 0, 2, 1, 1] as const;

export class UnitView {
  readonly address: number;

  constructor(
    private readonly memory: XingaiMemory,
    readonly slot: number,
  ) {
    this.address = UNITS + UNIT_SIZE * indexIn(slot, UNIT_COUNT, 'Unit');
  }

  byte(offset: number): number {
    return this.memory.r8(
      this.address + indexIn(offset, UNIT_SIZE, 'Unit byte'),
    );
  }

  setByte(offset: number, value: number): void {
    this.memory.w8(
      this.address + indexIn(offset, UNIT_SIZE, 'Unit byte'),
      value,
    );
  }

  get personId(): number {
    const value = this.memory.r16(this.address);
    return value === NO_PERSON ? -1 : value & 0xfff;
  }
  set personId(value: number) {
    this.memory.w32(this.address, value < 0 ? NO_PERSON : value);
  }

  get kind(): number {
    return this.byte(5);
  }
  set kind(value: number) {
    this.setByte(5, value);
  }

  get position(): UnitPosition {
    return this.#readPosition(6);
  }
  set position(value: UnitPosition) {
    const word = this.#positionWord(value);
    if (this.state === UNIT_ON_MAP) this.#clearCell();
    this.memory.w16(this.address + 6, word);
    if (this.state === UNIT_ON_MAP) this.#setCell();
  }

  get target(): number {
    return this.byte(8);
  }
  set target(value: number) {
    this.setByte(8, value);
  }

  get point(): UnitPosition {
    return this.#readPosition(9);
  }
  set point(value: UnitPosition) {
    this.memory.w16(this.address + 9, this.#positionWord(value));
  }

  get point2(): UnitPosition {
    return this.#readPosition(0x20);
  }
  set point2(value: UnitPosition) {
    this.memory.w16(this.address + 0x20, this.#positionWord(value));
  }

  #readPosition(offset: number): UnitPosition {
    return { x: this.byte(offset), y: this.byte(offset + 1) };
  }

  #positionWord({ x, y }: UnitPosition): number {
    return indexIn(x, 256, 'Unit x') | (indexIn(y, 256, 'Unit y') << 8);
  }

  get order(): number {
    return this.byte(0xb);
  }
  set order(value: number) {
    this.setByte(0xb, value);
  }

  get state(): number {
    return this.byte(0xc);
  }
  set state(value: number) {
    indexIn(value, 256, 'Unit state');
    const old = this.state;
    if (old === UNIT_ON_MAP && value !== UNIT_ON_MAP) this.#clearCell();
    this.setByte(0xc, value);
    if (old !== UNIT_ON_MAP && value === UNIT_ON_MAP) this.#setCell();
  }

  get flags(): number {
    return this.byte(0xd);
  }
  set flags(value: number) {
    this.setByte(0xd, value);
  }

  get moved(): boolean {
    return (this.flags & MOVED) !== 0;
  }
  set moved(value: boolean) {
    this.flags = value ? this.flags | MOVED : this.flags & ~MOVED;
  }

  get acted(): boolean {
    return (this.flags & ACTED) !== 0;
  }
  set acted(value: boolean) {
    this.flags = value ? this.flags | ACTED : this.flags & ~ACTED;
  }

  get ai(): number {
    return this.byte(0xe);
  }
  set ai(value: number) {
    this.setByte(0xe, value);
  }

  get facing(): number {
    return this.byte(0xf) & 3;
  }
  set facing(value: number) {
    this.setByte(0xf, value & 3);
  }

  get hp(): number {
    return this.memory.r32(this.address + 0x10);
  }
  set hp(value: number) {
    this.memory.w32(this.address + 0x10, Math.max(value, 0));
  }

  get mp(): number {
    return this.memory.r32(this.address + 0x14);
  }
  set mp(value: number) {
    this.memory.w32(this.address + 0x14, Math.max(value, 0));
  }

  buff(index: number): number {
    return this.byte(0x18 + indexIn(index, 6, 'Buff'));
  }

  setBuff(index: number, value: number): void {
    this.setByte(0x18 + indexIn(index, 6, 'Buff'), value);
  }

  get status(): number {
    return this.byte(0x1e);
  }
  set status(value: number) {
    this.setByte(0x1e, value);
  }

  statusTurns(index: number): number {
    return (this.status >> (2 * indexIn(index, 4, 'Status'))) & 3;
  }

  setStatusTurns(index: number, turns: number): void {
    const shift = 2 * indexIn(index, 4, 'Status');
    this.status =
      (this.status & ~(3 << shift)) |
      (indexIn(turns, 4, 'Status turns') << shift);
  }

  get onMap(): boolean {
    return this.personId >= 0 && this.state === UNIT_ON_MAP;
  }

  get active(): boolean {
    return this.onMap && this.hp > 0;
  }

  get side(): number {
    const kind = this.kind;
    if (kind === 3 && this.memory.r8(EV + 4 * 4053) !== 0) return 2;
    return SIDES[kind] ?? this.memory.r8(0x40672d + kind);
  }

  #cellAddress(): number | null {
    const { x, y } = this.position;
    const width = this.memory.r8(MAP_DIMENSIONS);
    const height = this.memory.r8(MAP_DIMENSIONS + 1);
    if (x >= width || y >= height) return null;
    return MAP_BUFFER + MAP_OCCUPANCY_OFFSET + x + y * width;
  }

  #clearCell(): void {
    const address = this.#cellAddress();
    if (address !== null && this.memory.r8(address) === this.slot) {
      this.memory.w8(address, 0xff);
    }
  }

  #setCell(): void {
    const address = this.#cellAddress();
    if (address !== null) this.memory.w8(address, this.slot);
  }
}
