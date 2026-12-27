import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';
import type { BattleBoardSnapshot } from '../../../application/xingai/session/battle-board';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import {
  BATTLE_CELL,
  BATTLE_VIEW,
  clampBattleCamera,
  resetBattleOverview,
  type BattleOverviewState,
} from './layout';
import type { BattleRenderer } from './renderer';

export type { BattleOverviewState } from './layout';

const SIDE_COLORS: Record<number, string> = {
  0: '#5c90ff',
  1: '#57df75',
  2: '#ee6857',
  3: '#ee6857',
  7: '#efb84d',
};

function mapView(width: number, height: number, maxCell: number) {
  const scale = Math.min(
    maxCell,
    (maxCell * 50) / width,
    (maxCell * 40) / height,
  );
  const element = document.createElement('div');
  const picture = document.createElement('canvas');
  picture.width = Math.max(1, Math.round(width * scale));
  picture.height = Math.max(1, Math.round(height * scale));
  const frame = document.createElement('span');
  frame.dataset.battleOverviewFrame = '';
  element.append(picture, frame);
  return { element, picture, frame };
}

export class BattleOverview {
  readonly minimap = document.createElement('button');
  readonly element = document.createElement('section');
  private readonly view;
  private readonly closeButton = document.createElement('button');
  private frameDrag?: { id: number; start: UnitPosition; origin: UnitPosition };
  private captionDrag?: {
    id: number;
    pointer: UnitPosition;
    origin: UnitPosition;
  };
  private pending?: UnitPosition;
  private active = true;

  constructor(
    private readonly snapshot: BattleBoardSnapshot,
    private readonly board: BattleRenderer,
    private readonly state: BattleOverviewState,
    media: Pick<WebMediaAssets, 'texture'>,
    onPan: () => void,
  ) {
    const { map } = snapshot;
    if (state.map !== map) resetBattleOverview(state, map, 0);
    this.view = mapView(map.width, map.height, 6);
    this.minimap.type = 'button';
    this.minimap.dataset.battleMinimap = '';
    this.minimap.dataset.battleCommand = 'overview';
    this.minimap.setAttribute('aria-label', '戰場縮小圖');
    this.minimap.setAttribute('aria-keyshortcuts', 'M');
    this.minimap.setAttribute('aria-controls', 'xingai-battle-overview');
    this.minimap.title = '戰場縮小圖 (M)';
    this.minimap.textContent = '縮小圖';
    this.minimap.onclick = () => this.toggle();

    this.element.dataset.battleOverview = '';
    this.element.id = 'xingai-battle-overview';
    this.element.setAttribute('aria-label', '戰場縮小圖');
    this.view.element.dataset.battleOverviewMap = '';
    this.view.element.tabIndex = 0;
    this.view.element.setAttribute(
      'aria-label',
      '戰場地圖，使用方向鍵移動視窗',
    );
    const caption = document.createElement('header');
    caption.textContent = '戰場縮小圖';
    this.closeButton.type = 'button';
    this.closeButton.dataset.battleCommand = 'close-overview';
    this.closeButton.textContent = '×';
    this.closeButton.setAttribute('aria-label', '關閉戰場縮小圖');
    this.closeButton.onclick = () => this.toggle();
    caption.append(this.closeButton);
    this.element.append(caption, this.view.element);
    this.placeWindow();
    this.updateVisibility();
    this.sync();
    this.paint();
    void media
      .texture(map.imageKey)
      .then((lease) => {
        try {
          if (this.active) this.paint(lease.value);
        } finally {
          lease.release();
        }
      })
      .catch(() => undefined);

    this.view.element.onpointerdown = (event) => {
      if (event.button !== 0 || this.frameDrag) return;
      const at = this.mapPoint(event);
      const { x, y } = this.board.cameraOrigin;
      if (
        at.x < x ||
        at.x >= x + BATTLE_VIEW.width ||
        at.y < y ||
        at.y >= y + BATTLE_VIEW.height
      )
        return;
      this.frameDrag = { id: event.pointerId, start: at, origin: { x, y } };
      this.view.element.setPointerCapture(event.pointerId);
    };
    this.view.element.onpointermove = (event) => {
      const drag = this.frameDrag;
      if (drag?.id !== event.pointerId) return;
      const at = this.mapPoint(event);
      if (
        at.x < 0 ||
        at.y < 0 ||
        at.x >= map.width * BATTLE_CELL ||
        at.y >= map.height * BATTLE_CELL
      ) {
        this.cancelDrag();
        return;
      }
      this.pending = clampBattleCamera(map, {
        x:
          drag.origin.x +
          Math.trunc((at.x - drag.start.x) / BATTLE_CELL) * BATTLE_CELL,
        y:
          drag.origin.y +
          Math.trunc((at.y - drag.start.y) / BATTLE_CELL) * BATTLE_CELL,
      });
      this.sync();
    };
    this.view.element.onpointerup = (event) => {
      if (this.frameDrag?.id !== event.pointerId) return;
      if (this.pending) this.board.setCamera(this.pending);
      this.cancelDrag();
      onPan();
    };
    this.view.element.onlostpointercapture = () => this.cancelDrag();

    caption.onpointerdown = (event) => {
      if (
        event.button !== 0 ||
        event.target === this.closeButton ||
        this.captionDrag
      )
        return;
      this.captionDrag = {
        id: event.pointerId,
        pointer: { x: event.clientX, y: event.clientY },
        origin: { x: this.element.offsetLeft, y: this.element.offsetTop },
      };
      caption.setPointerCapture(event.pointerId);
    };
    caption.onpointermove = (event) => {
      const drag = this.captionDrag;
      if (drag?.id !== event.pointerId) return;
      const { width } = this.element.getBoundingClientRect();
      const scale = width / this.element.offsetWidth;
      if (!scale) return;
      state.position = {
        x: Math.max(
          0,
          Math.min(
            BATTLE_VIEW.width - this.element.offsetWidth,
            drag.origin.x + (event.clientX - drag.pointer.x) / scale,
          ),
        ),
        y: Math.max(
          0,
          Math.min(
            BATTLE_VIEW.height - this.element.offsetHeight,
            drag.origin.y + (event.clientY - drag.pointer.y) / scale,
          ),
        ),
      };
      this.placeWindow();
    };
    caption.onlostpointercapture = () => {
      this.captionDrag = undefined;
    };
  }

  get open(): boolean {
    return this.state.open;
  }

  toggle(focus = true): void {
    this.state.open = !this.state.open;
    this.cancelDrag();
    this.updateVisibility();
    if (focus)
      (this.open ? this.view.element : this.minimap).focus({
        preventScroll: true,
      });
  }

  close(): void {
    this.active = false;
  }

  sync(): void {
    const { map } = this.snapshot;
    const { x, y } = this.board.cameraOrigin;
    const origin = this.pending ?? { x, y };
    const { frame } = this.view;
    const width = map.width * BATTLE_CELL;
    const height = map.height * BATTLE_CELL;
    frame.style.left = `${(100 * origin.x) / width}%`;
    frame.style.top = `${(100 * origin.y) / height}%`;
    frame.style.width = `${Math.min(100, (100 * BATTLE_VIEW.width) / width)}%`;
    frame.style.height = `${Math.min(100, (100 * BATTLE_VIEW.height) / height)}%`;
    frame.dataset.cameraX = String(origin.x);
    frame.dataset.cameraY = String(origin.y);
  }

  private paint(image?: CanvasImageSource): void {
    const { map, units } = this.snapshot;
    const { picture } = this.view;
    const context = picture.getContext('2d');
    if (!context) return;
    const { width, height } = picture;
    const cellWidth = width / map.width;
    const cellHeight = height / map.height;
    context.imageSmoothingEnabled = false;
    context.fillStyle = '#171c24';
    context.fillRect(0, 0, width, height);
    if (image) context.drawImage(image, 0, 0, width, height);
    for (const unit of units) {
      if (!unit.overviewVisible) continue;
      const x = Math.round(unit.cell.x * cellWidth);
      const y = Math.round(unit.cell.y * cellHeight);
      const w = Math.max(1, Math.round((cellWidth * 5) / 6));
      const h = Math.max(1, Math.round((cellHeight * 5) / 6));
      context.fillStyle = SIDE_COLORS[unit.overviewSide] ?? '#d6d6d6';
      context.fillRect(x, y, w, h);
      if (unit.overviewSpent && w >= 3 && h >= 3) {
        context.fillStyle = '#263651';
        context.fillRect(x + 1, y + 1, w - 2, h - 2);
      }
    }
  }

  private cancelDrag(): void {
    this.frameDrag = undefined;
    this.pending = undefined;
    this.sync();
  }

  private updateVisibility(): void {
    this.minimap.setAttribute('aria-expanded', String(this.open));
    this.element.hidden = !this.open;
  }

  private placeWindow(): void {
    if (!this.state.position) return;
    const { x, y } = this.state.position;
    this.element.style.left = `${x}px`;
    this.element.style.top = `${y}px`;
    this.element.style.right = 'auto';
  }

  private mapPoint(event: PointerEvent): UnitPosition {
    const rect = this.view.picture.getBoundingClientRect();
    const { map } = this.snapshot;
    return {
      x: ((event.clientX - rect.left) * map.width * BATTLE_CELL) / rect.width,
      y: ((event.clientY - rect.top) * map.height * BATTLE_CELL) / rect.height,
    };
  }
}
