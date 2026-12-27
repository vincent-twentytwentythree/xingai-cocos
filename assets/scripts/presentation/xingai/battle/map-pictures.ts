import { Color, UITransform, type Sprite, type SpriteFrame } from 'cc';
import {
  PICTURE_SLOTS,
  type BattlePictures,
} from '../../../core/xingai/battle/map/pictures';
import type { CellAnimation, CellAnimationIndex } from './effects';

type Tick = (times: readonly number[]) => void;
type PictureClock = (slot: number, tick: Tick) => () => void;

// The replay host can supply the original timer delivery times. The callback
// has no access to a frame number, a save or a reference outcome.
const wallClock: PictureClock = (_, tick) => {
  const handle = window.setInterval(
    () => tick([Math.floor(performance.now())]),
    50,
  );
  return () => window.clearInterval(handle);
};

interface Picture {
  id: number;
  over: boolean;
  art: Sprite;
  animation: CellAnimation;
  images: readonly SpriteFrame[];
  stop: () => void;
}

export class BattlePictureLayer {
  private readonly active = new Map<number, Picture>();
  private readonly clock =
    (window as Window & { xingaiPictureClock?: PictureClock })
      .xingaiPictureClock ?? wallClock;

  constructor(
    private readonly model: BattlePictures,
    private readonly signal: AbortSignal,
    private readonly index: () => Promise<CellAnimationIndex>,
    private readonly load: (key: string) => Promise<readonly SpriteFrame[]>,
    private readonly make: (above: boolean) => Sprite,
  ) {
    signal.addEventListener(
      'abort',
      () => {
        for (const entry of this.active.values()) entry.stop();
        this.active.clear();
      },
      { once: true },
    );
  }

  async sync(): Promise<void> {
    for (let slot = 0; slot < PICTURE_SLOTS; slot++) {
      const state = this.model.read(slot);
      const old = this.active.get(slot);
      if (old && (old.id !== state?.id || old.over !== state.overUnits))
        this.remove(slot, old);
      if (!state) continue;
      if (!this.active.has(slot)) {
        const key = String(state.id).padStart(2, '0');
        const animation = (await this.index()).dt.anims[key];
        if (!animation?.records.length) continue;
        const images = await Promise.all(
          Array.from({ length: animation.images }, async (_, i) => {
            const path =
              'gfx/effects/dt/' +
              key +
              '/img_' +
              String(i).padStart(2, '0') +
              '.png';
            return (await this.load(path))[0];
          }),
        );
        if (this.signal.aborted) return;
        const art = this.make(state.overUnits);
        const stop = this.clock(slot, (times) => {
          if (this.signal.aborted || this.model.read(slot)?.id !== state.id)
            return;
          for (const now of times)
            this.model.step(slot, now, animation.records.length);
          this.draw(slot);
        });
        this.active.set(slot, {
          id: state.id,
          over: state.overUnits,
          art,
          animation,
          images,
          stop,
        });
      }
      this.draw(slot);
    }
  }

  private remove(slot: number, picture: Picture): void {
    picture.stop();
    picture.art.node.removeFromParent();
    picture.art.node.destroy();
    this.active.delete(slot);
  }

  private draw(slot: number): void {
    const entry = this.active.get(slot);
    if (!entry) return;
    const state = this.model.read(slot);
    if (!state) return this.remove(slot, entry);
    const { animation, images, art } = entry;
    const frame =
      animation.records[Math.min(state.frame, animation.records.length - 1)];
    const image = images[frame.image];
    art.spriteFrame = image ?? null;
    if (!image) return;
    const { width, height } = image.rect;
    art.node.getComponent(UITransform)!.setContentSize(width, height);
    art.node.setPosition(
      state.x + (state.sliding ? 0 : frame.dx) + width / 2,
      -state.y - (state.sliding ? 0 : frame.dy) - height / 2,
    );
    art.color = new Color(
      255,
      255,
      255,
      Math.round(255 * Math.max(0, Math.min(1, frame.opacity ?? 1))),
    );
  }
}
