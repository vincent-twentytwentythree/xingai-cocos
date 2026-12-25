export interface WindowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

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

export const gbkColumns = (text: string): number =>
  Array.from(text).reduce(
    (length, glyph) => length + (glyph.charCodeAt(0) < 0x80 ? 1 : 2),
    0,
  );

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

export function talkBox(left: boolean, footY?: number) {
  const y = (footY ?? 0) - 64 > 220 ? 48 : 312;
  return {
    portrait: { x: left ? 8 : 512, y, width: 120, height: 120 },
    box: { x: left ? 128 : 168, y: y + 24, width: 344, height: 84 },
    name: { x: left ? 152 : 184, y: y + 29, width: 310, height: 20 },
    text: { x: left ? 152 : 184, y: y + 48, width: 320, height: 60 },
  };
}
