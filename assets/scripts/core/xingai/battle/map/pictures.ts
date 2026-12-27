import type { XingaiMemory } from '../../state/memory/memory';

export const PICTURE_RECORDS = 0x507180;
export const PICTURE_SLOTS = 40;
const RECORD_SIZE = 32;

/** The animation frame and completed loop count belong to the battle save.
 * The last timer sample, like the Godot node, lasts only for this view. */
export class BattlePictures {
  private readonly last = new Map<number, { id: number; time: number }>();

  constructor(private readonly memory: XingaiMemory) {}

  private address(slot: number): number {
    if (!Number.isInteger(slot) || slot < 0 || slot >= PICTURE_SLOTS)
      throw new RangeError('Invalid battle picture slot');
    return PICTURE_RECORDS + RECORD_SIZE * slot;
  }

  read(slot: number) {
    const a = this.address(slot);
    const m = this.memory;
    const number = m.r16(a + 18);
    if (!number) {
      this.last.delete(slot);
      return undefined;
    }
    const id = number - 1;
    if (this.last.get(slot)?.id !== id) this.last.set(slot, { id, time: 0 });
    const sliding = m.r16s(a + 4) < 0;
    return {
      id,
      frame: m.r8(a + 7),
      overUnits: Boolean(m.r8(a + 6) & 1),
      sliding,
      x: m.r16s(a + (sliding ? 20 : 2)),
      y: m.r16s(a + (sliding ? 22 : 4)),
    };
  }

  /** One timer delivery advances at most one frame, even after a long pause. */
  step(slot: number, now: number, frames: number): void {
    const a = this.address(slot);
    const m = this.memory;
    const delay = m.r8(a + 8);
    if (!frames || delay === 255 || !this.read(slot)) return;
    const loops = m.r8(a + 14);
    const count = m.r8(a + 15);
    if (loops && count >= loops) {
      const final = m.r8(a + 16);
      if (final === 255) {
        m.w16(a + 18, 0);
        this.last.delete(slot);
      } else m.w8(a + 7, final);
      return;
    }
    const timer = this.last.get(slot)!;
    if (now - timer.time < delay) return;
    timer.time = now;
    let frame = (m.r8(a + 7) + 1) & 255;
    const end = m.r8(a + 17);
    if (frame >= (end || frames)) {
      if (!end && loops) {
        m.w8(a + 15, count + 1);
        if (count + 1 >= loops) return;
      }
      frame = m.r8(a + 9);
    }
    m.w8(a + 7, frame);
  }
}
