import type { XingaiMemory } from '../memory/memory';
import {
  EV,
  EV_COUNT,
  FLAGS,
  FLAG_COUNT,
  indexIn,
  PT,
  PT_COUNT,
} from './layout';

export class ScriptVariables {
  constructor(private readonly memory: XingaiMemory) {}

  ev(index: number): number {
    return this.memory.r32(this.evAddress(index));
  }

  evSigned(index: number): number {
    return this.memory.r32s(this.evAddress(index));
  }

  setEv(index: number, value: number): void {
    this.memory.w32(this.evAddress(index), value);
  }

  evAddress(index: number): number {
    return EV + 4 * indexIn(index, EV_COUNT, 'EV');
  }

  pt(index: number): number {
    return this.memory.r32(this.ptAddress(index));
  }

  setPt(index: number, pointer: number): void {
    this.memory.w32(this.ptAddress(index), pointer);
  }

  ptAddress(index: number): number {
    return PT + 4 * indexIn(index, PT_COUNT, 'PT');
  }

  flag(index: number): boolean {
    const address = FLAGS + (indexIn(index, FLAG_COUNT, 'Flag') >> 3);
    return (this.memory.r8(address) & (0x80 >> (index & 7))) !== 0;
  }

  setFlag(index: number, enabled: boolean): void {
    const address = FLAGS + (indexIn(index, FLAG_COUNT, 'Flag') >> 3);
    const mask = 0x80 >> (index & 7);
    const current = this.memory.r8(address);
    this.memory.w8(address, enabled ? current | mask : current & ~mask);
  }
}
