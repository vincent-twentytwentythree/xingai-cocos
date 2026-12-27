import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { BATTLE_CELL, BATTLE_VIEW } from '../battle/layout';
import { gbkColumns } from './text';

export interface WindowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function dialogueThreeTop(story: boolean): number {
  // The native battle origin clips 56 pixels of the text frame. Move the
  // portraits and their attached frame together, preserving the story origin.
  return story ? 84 : Math.min(180, BATTLE_VIEW.height - 272 - 84);
}

// Sortie66 uses dialog units for the frame and source pixels for the pictures.
const sortieDialogScale = 626 / 475;
const sortiePictureScale = sortieDialogScale / 1.5;
const sortieFrame: WindowRect = {
  x: 7,
  y: Math.floor((480 - (314 * sortieDialogScale + 18)) / 2),
  width: 626,
  height: 314 * sortieDialogScale + 18,
};

export function sortieDialogRect(
  x: number,
  y: number,
  width: number,
  height: number,
): WindowRect {
  return {
    x: Math.floor(sortieFrame.x + x * sortieDialogScale) - sortieFrame.x,
    y: Math.floor(sortieFrame.y + 18 + y * sortieDialogScale) - sortieFrame.y,
    width: Math.floor(width * sortieDialogScale),
    height: Math.floor(height * sortieDialogScale),
  };
}

const sortieColumn = sortieDialogRect(3, 1, 340, 294);
const sortiePictureX =
  sortieColumn.x + (sortieColumn.width - 512 * sortiePictureScale) / 2;
const sortiePictureY = sortieColumn.y + sortiePictureScale;

export const sortieLayout = {
  frame: sortieFrame,
  // Dlg66 draws a three-pixel bevel outside the caption and client.
  outerFrame: {
    x: sortieFrame.x - 3,
    y: sortieFrame.y - 3,
    width: sortieFrame.width + 6,
    height: sortieFrame.height + 6,
  },
  pictureScale: sortiePictureScale,
  roster: { x: sortiePictureX, y: sortiePictureY, width: 512, height: 296 },
  count: {
    x: sortiePictureX,
    y: sortiePictureY + 298 * sortiePictureScale,
    width: 512 * sortiePictureScale,
    height: 16 * sortiePictureScale,
  },
  lineup: {
    x: sortiePictureX,
    y: sortiePictureY + 316 * sortiePictureScale,
    width: 512,
    height: 128,
  },
  position: sortieDialogRect(348, 298, 44, 14),
  confirm: sortieDialogRect(397, 298, 37, 14),
  cancel: sortieDialogRect(435, 298, 37, 14),
};

export function sortieCandidateRect(index: number): WindowRect {
  const x = 8 + (index % 8) * 64;
  return {
    x,
    y: 8 + Math.floor(index / 8) * 72,
    width: Math.min(64, 512 - x),
    height: 72,
  };
}

// EquipDlg66's 452 × 273 DLU client is fitted to the 626-pixel dialog limit.
const equipmentScale = 626 / 452;
const equipmentHeight = 273 * equipmentScale + 18;

export function equipmentDialogRect(
  x: number,
  y: number,
  width: number,
  height: number,
): WindowRect {
  return {
    x: Math.floor(x * equipmentScale),
    y: 18 + Math.floor(y * equipmentScale),
    width: Math.floor(width * equipmentScale),
    height: Math.floor(height * equipmentScale),
  };
}

export const equipmentLayout = {
  outerFrame: {
    x: 4,
    y: Math.floor((480 - equipmentHeight) / 2) - 3,
    width: 632,
    height: equipmentHeight + 6,
  },
  warehouse: equipmentDialogRect(5, 11, 228, 240),
  listInset: 2,
  rowHeight: 18,
  close: equipmentDialogRect(136, 256, 27, 15),
};

const choiceRows = [
  [26, 64],
  [20, 80],
  [10, 99],
  [0, 120],
];

export function choiceBox(count: number): WindowRect {
  const [offset, height] = choiceRows[Math.min(6, Math.max(count, 3)) - 3];
  return { x: 240, y: 200 + offset, width: 288, height };
}

export function messageBox(text: string, battle: boolean) {
  const columns = gbkColumns(text);
  const characters = Math.ceil(columns / 2);
  const remainder = characters % 3;
  const tiles = Math.max(
    2,
    Math.floor(characters / 3) + (remainder === 2 ? 2 : 1),
  );
  const width = tiles * 48;
  const x = 320 - width / 2;
  const y = battle ? 192 : 160;
  return {
    box: { x, y, width, height: 48 },
    text: {
      x: Math.floor((x + [24, 16, 32][remainder]) / 8) * 8,
      y: y + 16,
      width,
      height: 20,
    },
  };
}

export const battleGoalLineHeight = 27;
export const battleGoalTextWidth = 596;

export function battleGoalBox(lines: number) {
  const height = Math.min(
    464,
    Math.max(128, 12 + lines * battleGoalLineHeight + 10),
  );
  const y = 472 - height;
  return {
    box: { x: 8, y, width: 624, height },
    text: { x: 22, y: y + 12, width: battleGoalTextWidth, height: height - 20 },
  };
}

export function talkBox(left: boolean, footY?: number) {
  const y = (footY ?? 0) - 64 > 220 ? 48 : 312;
  return {
    portrait: { x: left ? 8 : 512, y, width: 120, height: 120 },
    box: { x: left ? 128 : 168, y: y + 24, width: 344, height: 84 },
    name: { x: left ? 152 : 184, y: y + 29, width: 310, height: 20 },
    text: { x: left ? 152 : 184, y: y + 48, width: 320, height: 60 },
  };
}
export function battleTalkSide(
  left: boolean,
  previous: number | null,
  person: number,
  speaker: number | null,
): boolean {
  if (speaker === 0) return true;
  return person === previous ? left : !left;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function battleTalkBox(
  left: boolean,
  camera: UnitPosition,
  cell?: UnitPosition,
  beforeScroll?: UnitPosition,
) {
  if (beforeScroll && cell) {
    // A completely clipped speaker mark can still belong to a readable
    // portrait and text frame. Move only that mark when there is room.
    // Windows66 uses the unmarked, centered frame for a speaker to the
    // left of the current camera, even if the pan will bring them into view.
    const offLeft = cell.x < Math.floor(beforeScroll.x / BATTLE_CELL);
    if (offLeft)
      return battleTalkPlacement(left, beforeScroll, undefined, true);
    const dock = battleTalkPlacement(left, beforeScroll, cell, false);
    const { mark, portrait, box, name, text } = dock;
    if ([portrait, box, name, text].every(fitsBattleView)) {
      if (!mark) return dock;
      const visibleMark = fitBattleMark(mark, [portrait, box]);
      if (visibleMark) return { ...dock, mark: visibleMark };
    }
  }
  return battleTalkPlacement(left, camera, cell, true);
}

function fitsBattleView({ x, y, width, height }: WindowRect) {
  return (
    x >= 0 &&
    y >= 0 &&
    x + width <= BATTLE_VIEW.width &&
    y + height <= BATTLE_VIEW.height
  );
}

function overlaps(a: WindowRect, b: WindowRect) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function fitBattleMark(mark: WindowRect, artwork: readonly WindowRect[]) {
  const x = clamp(mark.x, 0, BATTLE_VIEW.width - mark.width);
  const y = clamp(mark.y, 0, BATTLE_VIEW.height - mark.height);
  const visible = { ...mark, x, y };
  if (!artwork.some((rect) => overlaps(visible, rect))) return visible;

  // Slide the mark only as far as an artwork edge when the clamp collides.
  const columns = [
    x,
    ...artwork.flatMap((rect) => [rect.x - mark.width, rect.x + rect.width]),
  ];
  const rows = [
    y,
    ...artwork.flatMap((rect) => [rect.y - mark.height, rect.y + rect.height]),
  ];
  let nearest: WindowRect | undefined;
  let distance = Infinity;
  for (const x of columns) {
    for (const y of rows) {
      const candidate = { ...mark, x, y };
      if (
        !fitsBattleView(candidate) ||
        artwork.some((rect) => overlaps(candidate, rect))
      )
        continue;
      const offset = Math.hypot(x - mark.x, y - mark.y);
      if (offset < distance) {
        nearest = candidate;
        distance = offset;
      }
    }
  }
  return nearest;
}

function battleTalkPlacement(
  left: boolean,
  camera: UnitPosition,
  cell: UnitPosition | undefined,
  fit: boolean,
) {
  const { width, height } = BATTLE_VIEW;
  const size = BATTLE_CELL;
  const cols = Math.floor(width / size);
  const halfRows = Math.floor(height / size / 2);
  const originX = Math.floor(camera.x / size);
  const originY = Math.floor(camera.y / size);
  // Godot chooses the dock in whole cells, then offsets it by the camera remainder.
  const offsetX = originX * size - camera.x;
  const offsetY = originY * size - camera.y;
  let wx = Math.floor(cols / 2) * size - 216;
  let wy = halfRows * size - 48;
  let mark: WindowRect | undefined;
  const bound = (value: number, max: number) =>
    fit ? clamp(value, 0, max) : value;

  if (cell) {
    const cx = bound(cell.x - originX, Math.ceil((width - offsetX) / size) - 1);
    const cy = bound(
      cell.y - originY,
      Math.ceil((height - offsetY) / size) - 1,
    );
    const x = cx * size;
    const y = cy * size;
    const upperHalf = cy < halfRows;
    let markX = x + 16;
    let markY = y - 18;
    if (cx < 2) {
      wx = x + size + 16;
      markX = x + size - 20;
    } else if (cx >= cols - 2) {
      wx = x - 472;
    } else {
      if (x < 200) wx = x - 40;
      else if (x + size + 200 < width) wx = x - 184;
      else wx = (cols - 1) * size - 440;
      markY = y - 16;
    }
    wy = upperHalf ? y + 64 : y - 112;
    mark = {
      x: bound(markX + offsetX + 5, width - 24),
      y: bound(markY + offsetY - 2, height - 24),
      width: 24,
      height: 24,
    };
  }

  const groupWidth = 464;
  const portraitHeight = 120;
  const groupX = bound(wx + offsetX + (left ? -40 : 8), width - groupWidth);
  const top = bound(wy + offsetY - 31, height - portraitHeight);
  const portrait = {
    x: groupX + (left ? 0 : 344),
    y: top,
    width: 120,
    height: portraitHeight,
  };
  const box = {
    x: groupX + (left ? 120 : 0),
    y: top + 24,
    width: 344,
    height: 84,
  };
  const column = Math.floor((box.x + (left ? 24 : 16)) / 8) * 8;
  const textWidth = box.x + box.width - column;
  if (fit && mark && (overlaps(mark, portrait) || overlaps(mark, box))) {
    const above = top - mark.height;
    const below = top + portrait.height;
    mark = {
      ...mark,
      y:
        above >= 0 &&
        (below + mark.height > height || mark.y - above <= below - mark.y)
          ? above
          : below,
    };
  }

  return {
    mark,
    portrait,
    box,
    name: { x: column, y: top + 29, width: textWidth, height: 20 },
    text: { x: column, y: top + 48, width: textWidth, height: 60 },
  };
}
