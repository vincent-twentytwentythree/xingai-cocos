import type {
  MediaLease,
  WebMediaAssets,
} from '../../../adapters/xingai/media/assets';
import { ContentError } from '../../../application/xingai/content';
import type { ScriptedDuelEffect } from '../../../core/xingai/duel/scripted';
import {
  DuelPlayback,
  duelSheet,
  holdDuelPage,
  type DuelFrame,
} from './duel-playback';

const width = 624;
const height = 384;
const font = '"Xingai Windows", serif';
const mark = 'gfx/ui/mark/01.png';
const bubblePiece = (id: string, tall = false) =>
  `gfx/effects/kao/${id}_16x${tall ? 64 : 16}.png`;
const pieces = [
  bubblePiece('19ac0', true),
  bubblePiece('19ec0', true),
  bubblePiece('198c0'),
  bubblePiece('199c0'),
] as const;
const backdrop = (index: number) =>
  `gfx/screens/${String(index).padStart(2, '0')}.png`;
const portrait = (face: number) =>
  `gfx/portraits/large/${String(face).padStart(3, '0')}.png`;
const shades = ['#fff', '#eee', '#ddd', '#ccc', '#bbb', '#aaa', '#999', '#888'];

interface Options {
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  sound(id: number, signal: AbortSignal): void;
  textSpeed?(): number;
  canAdvance?(): boolean;
  before?: HTMLElement;
  actorAnchor?(person: number): { x: number; y: number } | undefined;
  battle?(): boolean;
}

export class ScriptedDuelView {
  private readonly canvas = document.createElement('canvas');
  private readonly tint = document.createElement('canvas');
  private readonly controls = document.createElement('div');
  private readonly context = this.canvas.getContext('2d')!;
  private readonly tintContext = this.tint.getContext('2d')!;
  private readonly textures = new Map<string, MediaLease<ImageBitmap>>();
  private life?: AbortController;
  private readonly playback: DuelPlayback;

  constructor(
    private readonly surface: HTMLElement,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
    private readonly options: Options,
  ) {
    const { canvas, controls } = this;
    canvas.width = 640;
    canvas.height = 480;
    canvas.dataset.xingaiDuel = '';
    Object.assign(canvas.style, {
      position: 'absolute',
      inset: '0',
      imageRendering: 'pixelated',
    });
    Object.assign(controls.style, { position: 'absolute', inset: '0' });
    this.tint.width = this.tint.height = 64;
    this.playback = new DuelPlayback({
      draw: (frame) => this.draw(frame),
      wait: options.wait,
      sound: options.sound,
      skippable: (signal, run) => this.skippable(signal, run),
    });
  }

  async apply(effect: ScriptedDuelEffect, stage: AbortSignal): Promise<void> {
    if (stage.aborted) return;
    if (effect.cue === 'closed') {
      await this.playback.apply(effect, stage);
      this.close();
      return;
    }
    if (effect.cue === 'experience') {
      await this.experience(effect, stage);
      return;
    }
    if (effect.cue === 'setup') {
      this.close();
      const life = new AbortController();
      this.life = life;
      stage.addEventListener(
        'abort',
        () => {
          if (this.life === life) this.close();
        },
        { once: true, signal: life.signal },
      );
      this.canvas.dataset.duelCue = effect.cue;
      const keys = new Set([mark, backdrop(effect.backdrop), ...pieces]);
      for (const fighter of effect.fighters) {
        keys.add(portrait(fighter.face));
        for (const sheet of ['mov', 'atk', 'spc'] as const)
          keys.add(duelSheet(fighter, sheet));
      }
      await this.load(Array.from(keys), life.signal);
      if (life.signal.aborted) return;
      const before = this.options.before ?? null;
      this.surface.insertBefore(this.canvas, before);
      this.surface.insertBefore(this.controls, before);
    }
    const signal = this.life?.signal;
    if (!signal || signal.aborted) return;
    this.canvas.dataset.duelCue = effect.cue;
    await this.playback.apply(effect, signal);
  }

  input(text: string, stage: AbortSignal, submit: () => boolean): boolean {
    const signal = this.life?.signal;
    if (!signal || signal.aborted || stage.aborted) return false;
    const input = new AbortController();
    const button = this.button('繼續', input.signal);
    button.dataset.xingaiDuelAdvance = '';
    button.dataset.xingaiAdvance = '';
    button.setAttribute('aria-description', text);
    this.controls.dataset.xingaiWait = 'dialogue';
    input.signal.addEventListener(
      'abort',
      () => {
        delete this.controls.dataset.xingaiWait;
      },
      { once: true },
    );
    const cancel = () => input.abort();
    const advance = () => {
      if (
        !input.signal.aborted &&
        this.options.canAdvance?.() !== false &&
        submit()
      )
        cancel();
    };
    signal.addEventListener('abort', cancel, {
      once: true,
      signal: input.signal,
    });
    stage.addEventListener('abort', cancel, {
      once: true,
      signal: input.signal,
    });
    this.onAdvance(button, advance, input.signal);
    void holdDuelPage(
      this.options.textSpeed?.() ?? 1,
      input.signal,
      this.options.wait,
      () => this.options.canAdvance?.() !== false,
      advance,
    );
    return true;
  }

  close(): void {
    this.life?.abort();
    this.life = undefined;
    this.canvas.remove();
    this.controls.remove();
    delete this.canvas.dataset.duelCue;
    this.context.clearRect(0, 0, 640, 480);
    for (const lease of Array.from(this.textures.values())) lease.release();
    this.textures.clear();
  }

  private async load(
    keys: readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    let cancel = () => {};
    const aborted = new Promise<void>((resolve) => {
      cancel = resolve;
      signal.addEventListener('abort', cancel, { once: true });
    });
    const artwork = Promise.all(
      keys.map(async (key) => {
        try {
          const lease = await this.media.texture(key);
          if (signal.aborted) lease.release();
          else this.textures.set(key, lease);
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof ContentError && error.code === 'missing-key')
          )
            return;
          throw error;
        }
      }),
    );
    try {
      await Promise.race([artwork, aborted]);
    } catch (error) {
      if (signal.aborted) return;
      this.close();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private button(label: string, signal: AbortSignal) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    Object.assign(button.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      opacity: '0',
      border: '0',
      pointerEvents: 'auto',
    });
    this.controls.append(button);
    button.focus({ preventScroll: true });
    signal.addEventListener('abort', () => button.remove(), { once: true });
    return button;
  }

  private onAdvance(
    button: HTMLButtonElement,
    advance: () => void,
    signal: AbortSignal,
  ) {
    button.addEventListener('click', advance, { signal });
    button.addEventListener(
      'keydown',
      (event) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
        } else if (!event.repeat && event.key === 'Escape') {
          event.preventDefault();
          advance();
        }
      },
      { signal },
    );
    button.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        advance();
      },
      { signal },
    );
  }

  private async skippable(
    signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    if (signal.aborted) return;
    const skip = new AbortController();
    const stop = () => skip.abort();
    signal.addEventListener('abort', stop, { once: true, signal: skip.signal });
    const button = this.button('略過', skip.signal);
    button.dataset.xingaiDuelSkip = '';
    this.onAdvance(button, stop, skip.signal);
    try {
      await run(skip.signal);
    } finally {
      stop();
    }
  }

  private async experience(
    effect: Extract<ScriptedDuelEffect, { cue: 'experience' }>,
    signal: AbortSignal,
  ) {
    const anchor = this.options.actorAnchor?.(effect.person);
    if (
      !anchor ||
      anchor.x < 0 ||
      anchor.x > 640 ||
      anchor.y < 0 ||
      anchor.y > 480
    )
      return;
    const popup = document.createElement('div');
    popup.dataset.xingaiDuelExperience = String(effect.person);
    popup.setAttribute('role', 'status');
    popup.textContent = `經驗 +${effect.amount}${effect.level > effect.previousLevel ? ` · Lv${effect.level}` : ''}`;
    Object.assign(popup.style, {
      position: 'absolute',
      left: `${Math.max(4, Math.min(492, anchor.x - 58))}px`,
      top: `${Math.max(4, anchor.y - 48)}px`,
      padding: '4px 8px',
      color: '#fff',
      background: '#141525e6',
      border: '1px solid #999',
    });
    this.surface.insertBefore(popup, this.options.before ?? null);
    try {
      await this.options.wait(900, signal);
    } finally {
      popup.remove();
    }
  }

  private draw(frame: DuelFrame): void {
    const ctx = this.context;
    ctx.clearRect(0, 0, 640, 480);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.textBaseline = 'top';
    ctx.translate(8, this.options.battle?.() === false ? 48 : 84);
    const image = (key: string) => this.textures.get(key)?.value;
    const fill = (
      x: number,
      y: number,
      w: number,
      h: number,
      colour: string,
    ) => {
      ctx.fillStyle = colour;
      ctx.fillRect(x, y, w, h);
    };
    ['#999', '#777', '#555'].forEach((colour, i) => {
      fill(i, height + i, width + 1 - i, 1, colour);
      fill(width + i, i, 1, height + 3 - i, colour);
    });
    fill(-1, -1, width + 2, 1, '#eee');
    fill(-1, -1, 1, height + 2, '#eee');
    fill(0, 0, width, height, '#887957');
    const tile = image(mark);
    if (tile) {
      for (let y = 0; y < height; y += 48)
        for (let x = 0; x < width; x += 48) ctx.drawImage(tile, x, y, 48, 48);
    }
    for (let i = 0; i < 12; ++i) {
      const shade = shades[7 - (i >> 1)];
      fill(0, height - 12 + i, width, 1, shade);
      fill(width - 12 + i, 0, 1, height, shade);
    }
    for (let i = 0; i < 8; ++i) {
      const shade = shades[i < 3 ? 1 : i - 1];
      const cut = i >= 5 ? 3 * (i - 4) : 0;
      fill(i, i, width - i - cut, 1, shade);
      fill(i, i, 1, height - i - cut, shade);
    }
    const scene = image(backdrop(frame.backdrop));
    if (frame.fighting && scene) ctx.drawImage(scene, 8, 8, 604, 364);
    const layered = (
      name: string,
      x: number,
      y: number,
      size: number,
      layers: readonly (readonly [number, string])[],
    ) => {
      ctx.font = `bold ${size}px ${font}`;
      for (const [offset, colour] of layers) {
        ctx.fillStyle = colour;
        ctx.fillText(name, x + offset, y + offset);
      }
    };
    frame.fighters.forEach((fighter, side) => {
      if (!fighter.portrait) return;
      const face = image(portrait(fighter.data.face));
      if (face) {
        const h = Math.min(face.height, 120);
        const w = Math.min(face.width, 120);
        ctx.filter = fighter.data.grey ? 'grayscale(1)' : 'none';
        ctx.drawImage(
          face,
          0,
          0,
          w,
          h,
          side === 0 ? 8 : 492,
          side === 0 ? 8 : 252,
          w,
          h,
        );
        ctx.filter = 'none';
      }
      const name = fighter.data.name.replace(/[0-9]/g, '');
      const cells = Array.from(name).reduce(
        (n, ch) => n + (ch.charCodeAt(0) > 127 ? 2 : 1),
        0,
      );
      if (frame.fighting) {
        ctx.font = `16px ${font}`;
        const x = side === 0 ? 144 : 456 - 8 * (cells >> 1);
        const y = side === 0 ? 14 : 286;
        ctx.strokeStyle =
          ['#c30000', '#c25502', '#0000ff'][fighter.data.colour] ?? '#000';
        ctx.lineWidth = 4;
        ctx.lineJoin = 'round';
        ctx.strokeText(name, x, y);
        ctx.fillStyle = '#fff';
        ctx.fillText(name, x, y);
      } else if (fighter.bigName) {
        layered(
          name,
          side === 0 ? 136 : 482 - 32 * cells,
          side === 0 ? 32 : 288,
          64,
          [
            [7, '#999'],
            [6, '#999'],
            [2, side === 0 ? '#001f7b' : '#c30000'],
            [1, side === 0 ? '#0000c3' : '#c30000'],
            [0, side === 0 ? '#0000ff' : '#ff0000'],
          ],
        );
      }
    });
    for (const side of [1 - frame.front, frame.front]) {
      const fighter = frame.fighters[side];
      for (const [pose, ghost] of [
        ...fighter.ghosts.map((pose) => [pose, true] as const),
        [fighter.pose, false] as const,
      ]) {
        if (!ghost && fighter.hidden) continue;
        const strip = image(duelSheet(fighter.data, pose.sheet));
        const size = pose.sheet === 'atk' ? 64 : 48;
        const off = pose.sheet === 'atk' ? -16 : 0;
        if (!strip || (pose.index + 1) * size > strip.height) continue;
        const x = Math.max(
          0,
          Math.min(
            width - size * 2 - 1,
            pose.x + off + (ghost ? 0 : fighter.offset),
          ),
        );
        ctx.save();
        ctx.translate(x + (pose.mirror ? size * 2 : 0), 144 + off);
        ctx.scale(pose.mirror ? -2 : 2, 2);
        if (fighter.data.grey) ctx.filter = 'grayscale(1)';
        if (fighter.flash && !ghost) {
          const tint = this.tintContext;
          tint.clearRect(0, 0, size, size);
          tint.drawImage(
            strip,
            0,
            pose.index * size,
            size,
            size,
            0,
            0,
            size,
            size,
          );
          tint.globalCompositeOperation = 'source-atop';
          tint.fillStyle = fighter.red
            ? `rgb(255 0 0 / ${fighter.flash})`
            : `rgb(255 255 255 / ${fighter.flash})`;
          tint.fillRect(0, 0, size, size);
          tint.globalCompositeOperation = 'source-over';
          ctx.drawImage(this.tint, 0, 0, size, size, 0, 0, size, size);
        } else {
          ctx.drawImage(
            strip,
            0,
            pose.index * size,
            size,
            size,
            0,
            0,
            size,
            size,
          );
        }
        ctx.restore();
      }
    }
    if (frame.banner) {
      const intro = frame.banner === '单挑';
      layered(
        frame.banner,
        intro ? 245 : 192,
        intro ? 160 : 144,
        intro ? 64 : 96,
        [
          [3, '#000'],
          [2, '#999'],
          [1, '#ccc'],
          [0, '#fff'],
        ],
      );
    }
    frame.fighters.forEach(({ bubble, page }, side) => {
      if (!bubble.length) return;
      const x = side === 0 ? 144 : 184;
      const y = side === 0 ? 32 : 304;
      fill(x, y, 292, 64, '#fff');
      const left = image(pieces[0]);
      const right = image(pieces[1]);
      const tail = image(pieces[2 + side]);
      if (left) ctx.drawImage(left, x, y);
      if (right) ctx.drawImage(right, x + 276, y);
      fill(x + 16, y, page > 0 ? 265 : 261, 64, '#fff');
      if (tail) ctx.drawImage(tail, side === 0 ? 128 : 476, y + 24);
      ctx.font = `16px ${font}`;
      ctx.fillStyle = '#000';
      bubble.forEach((line, index) =>
        ctx.fillText(line, x + 16, y + 5 + 20 * index),
      );
    });
    ctx.restore();
  }
}
