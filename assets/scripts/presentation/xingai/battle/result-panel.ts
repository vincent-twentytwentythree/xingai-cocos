import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import { ContentError } from '../../../application/xingai/content';
import type { BattleResultPanel } from '../../../core/xingai/battle/results';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { runStoryTimeline } from '../story/timeline';
import {
  RESULT_PANEL_SIZE,
  resultPanelFrame,
  resultPanelPosition,
  resultPanelTiming,
} from './result-panel-frame';
const ROWS = [32, 56, 80] as const;
const PATTERN_ROWS = [16, 8, 40, 32] as const;
const FALLBACK_BARS = ['#58a94c', '#d6c53c', '#e28697', '#7ac4df'];

function text(panel: HTMLElement, x: number, y: number, value = '') {
  const element = document.createElement('span');
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
  element.textContent = value;
  panel.append(element);
  return element;
}

export class BattleResultWindow {
  private artwork?: Promise<readonly (HTMLCanvasElement | undefined)[]>;
  private readonly layer = document.createElement('div');

  constructor(
    surface: HTMLElement,
    private readonly media: Pick<WebMediaAssets, 'texture'>,
  ) {
    this.layer.dataset.battleResultLayer = '';
    surface.append(this.layer);
  }

  preload(): void {
    this.artwork ??= Promise.all(
      ['u_select/17', 'mark/10', 'mark/00'].map((key) => this.load(key)),
    );
    void this.artwork.catch(() => undefined);
  }

  private async load(key: string): Promise<HTMLCanvasElement | undefined> {
    try {
      const lease = await this.media.texture(`gfx/ui/${key}.png`);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = lease.value.width;
        canvas.height = lease.value.height;
        canvas.getContext('2d')?.drawImage(lease.value, 0, 0);
        return canvas;
      } finally {
        lease.release();
      }
    } catch (error) {
      if (error instanceof ContentError && error.code === 'missing-key') return;
      throw error;
    }
  }

  private async loadUntilAborted(signal: AbortSignal) {
    let abort: () => void = () => undefined;
    const cancelled = new Promise<undefined>((resolve) => {
      abort = () => resolve(undefined);
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([this.artwork, cancelled]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  async show(
    result: BattleResultPanel,
    camera: UnitPosition,
    signal: AbortSignal,
    color?: (index: number) => string,
  ): Promise<void> {
    const point = resultPanelPosition(result.cell, camera);
    if (!point || signal.aborted) return;
    this.preload();
    const [icons, marks, strip] = (await this.loadUntilAborted(signal)) ?? [];
    if (signal.aborted) return;
    const panel = document.createElement('section');
    panel.dataset.battleResultPanel = String(result.slot);
    const exp = result.displayMode === 'exp';
    panel.dataset.resultMode = result.displayMode;
    panel.style.left = `${point.x}px`;
    panel.style.top = `${point.y}px`;
    panel.style.color = color?.(0x12) ?? '#fff';
    const canvas = document.createElement('canvas');
    canvas.width = RESULT_PANEL_SIZE.width;
    canvas.height = RESULT_PANEL_SIZE.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    panel.append(canvas);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
    ctx.fillRect(0, 0, RESULT_PANEL_SIZE.width, RESULT_PANEL_SIZE.height);
    for (let step = 0; step < 3; ++step) {
      ctx.fillStyle =
        color?.(0x1d + step) ?? ['#887c69', '#50483f', '#222'][step];
      ctx.fillRect(
        0,
        RESULT_PANEL_SIZE.height - 3 + step,
        RESULT_PANEL_SIZE.width,
        1,
      );
      ctx.fillRect(
        RESULT_PANEL_SIZE.width - 3 + step,
        0,
        1,
        RESULT_PANEL_SIZE.height,
      );
    }
    ctx.fillStyle = color?.(0x18) ?? '#e5d9c4';
    ctx.fillRect(0, 0, RESULT_PANEL_SIZE.width, 1);
    ctx.fillRect(0, 0, 1, RESULT_PANEL_SIZE.height);
    const header = [
      text(panel, 8, 8, result.name),
      text(panel, 72, 8, `Lv${result.level}`),
      text(panel, 112, 8, result.className),
    ];
    const labels = ROWS.map((y, index) => {
      const part = index === 2 && exp ? 3 : index;
      if (icons) ctx.drawImage(icons, 0, 24 * part, 24, 24, 16, y, 24, 24);
      const label = text(panel, 72, y);
      label.dataset.resultGauge = ['hp', 'mp', exp ? 'exp' : 'sp'][index];
      return label;
    });
    const itemLabel = (level: number | undefined, x: number, part: number) => {
      if (level === undefined) return;
      if (marks) ctx.drawImage(marks, 0, 16 * part, 16, 16, x, 112, 16, 16);
      return text(panel, x + 16, 112);
    };
    const weapon = itemLabel(result.weaponLevel, 24, 0);
    const armour = itemLabel(result.armourLevel, 112, 1);
    const patterns = strip
      ?.getContext('2d')
      ?.getImageData(0, 0, 1, strip.height).data;
    const timing = resultPanelTiming(result);
    const draw = (elapsed: number) => {
      const frame = resultPanelFrame(result, elapsed, timing);
      const values = [frame.hp, frame.mp, frame.third];
      const maxima = [result.maxHp, result.maxMp, exp ? 100 : 255];
      ROWS.forEach((y, index) => {
        const value = values[index];
        const max = maxima[index];
        const full = index === 2 && exp && value === 0xff;
        const width = full
          ? 128
          : Math.min(
              128,
              Math.floor(
                (Math.floor((value * 100) / Math.max(max, 1)) * 128) / 100,
              ),
            );
        ctx.fillStyle = color?.(0x1f) ?? '#000';
        ctx.fillRect(48, y + 8, 128, 8);
        const kind = index === 2 && !exp ? 3 : index;
        for (let row = 0; row < 8; ++row) {
          const offset =
            Math.min(PATTERN_ROWS[kind] + row, (strip?.height ?? 1) - 1) * 4;
          ctx.fillStyle = patterns
            ? `rgb(${patterns[offset]}, ${patterns[offset + 1]}, ${patterns[offset + 2]})`
            : FALLBACK_BARS[kind];
          ctx.fillRect(48, y + 8 + row, width, 1);
        }
        labels[index].textContent = full
          ? '    MAX   '
          : `${String(value).padStart(4)} /${String(max).padStart(4)}`;
      });
      if (weapon)
        weapon.textContent = `Lv${result.weaponLevel} ${frame.weaponExp}`;
      if (armour)
        armour.textContent = `Lv${result.armourLevel} ${frame.armourExp}`;
    };
    this.layer.append(panel);
    try {
      // Web font digits can be wider than the original fixed-width glyphs.
      // Fit long labels inside the three source columns without clipping.
      const widths = header.map((label) => label.offsetWidth);
      [60, 36, 74].forEach((room, index) => {
        if (widths[index] <= room) return;
        header[index].style.transformOrigin = 'left center';
        header[index].style.transform = `scaleX(${room / widths[index]})`;
      });
      await runStoryTimeline(
        {
          now: () => performance.now(),
          request: (tick) => requestAnimationFrame(tick),
          cancel: (id) => cancelAnimationFrame(id),
        },
        timing.duration,
        signal,
        draw,
      );
    } finally {
      panel.remove();
    }
  }
}
