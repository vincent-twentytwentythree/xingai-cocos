import { describe, expect, it } from 'vitest';
import {
  coloredText,
  textPages,
  TextPages,
} from '../../../assets/scripts/presentation/xingai/windows/text';

import {
  battleGoalBox,
  battleGoalTextWidth,
  battleTalkBox,
  battleTalkSide,
  choiceBox,
  dialogueThreeTop,
  equipmentLayout,
  messageBox,
  sortieCandidateRect,
  sortieLayout,
  talkBox,
} from '../../../assets/scripts/presentation/xingai/windows/layout';

const plain = (glyphs: readonly { text: string }[]) =>
  glyphs.map(({ text }) => text).join('');

it('keeps the three-person battle frame on screen and preserves the story origin', () => {
  expect(dialogueThreeTop(true)).toBe(84);
  expect(dialogueThreeTop(false) + 272 + 84).toBe(480);
});

describe('camp equipment window', () => {
  it('uses the native warehouse row and Close hit rectangles', () => {
    const { outerFrame, close, warehouse, listInset, rowHeight } =
      equipmentLayout;
    const clientX = outerFrame.x + 3;
    const clientY = outerFrame.y + 3;
    expect([
      clientX + warehouse.x + listInset,
      clientY + warehouse.y + listInset + (1 + 2) * rowHeight,
      warehouse.width - listInset * 2,
      rowHeight,
    ]).toEqual([15, 130, 311, 18]);
    expect([
      clientX + close.x,
      clientY + close.y,
      close.width,
      close.height,
    ]).toEqual([195, 413, 37, 20]);
  });
});

describe('sortie window', () => {
  it('matches the measured R_002 frame, pictures, and confirm button', () => {
    const {
      frame,
      roster,
      lineup,
      confirm,
      pictureScale: scale,
    } = sortieLayout;
    expect(sortieLayout.outerFrame).toEqual({
      x: 4,
      y: 21,
      width: 632,
      height: frame.height + 6,
    });
    expect([frame.x, frame.y, frame.width]).toEqual([7, 24, 626]);
    expect(frame.height).toBeCloseTo(431.81894, 4);
    expect(frame.x + roster.x).toBeCloseTo(9.079298, 4);
    expect(frame.y + roster.y).toBeCloseTo(43.878597, 4);
    expect(roster.width * scale).toBeCloseTo(449.8414, 4);
    expect(roster.height * scale).toBeCloseTo(260.06458, 4);
    expect(frame.y + lineup.y).toBeCloseTo(321.51508, 4);
    expect(lineup.height * scale).toBeCloseTo(112.46035, 4);
    expect([
      frame.x + confirm.x,
      frame.y + confirm.y,
      confirm.width,
      confirm.height,
    ]).toEqual([530, 434, 48, 18]);
  });

  it('puts the recorded R_002 clicks inside their roster cells and crops the last column', () => {
    const { frame, roster, pictureScale: scale } = sortieLayout;
    for (const [index, expectedX] of [
      [5, 314.83087],
      [2, 146.14035],
      [1, 89.91018],
      [6, 371.06104],
    ]) {
      const { x, y } = sortieCandidateRect(index);
      expect(frame.x + roster.x + (x + 20) * scale).toBeCloseTo(expectedX, 4);
      expect(frame.y + roster.y + (y + 20) * scale).toBeCloseTo(68.4793, 4);
    }
    expect(sortieCandidateRect(7)).toEqual({
      x: 456,
      y: 8,
      width: 56,
      height: 72,
    });
    expect(sortieCandidateRect(29)).toEqual({
      x: 328,
      y: 224,
      width: 64,
      height: 72,
    });
  });
});

describe('battle dialogue windows', () => {
  it('keeps all seven lines of the S_000 objective on one advance', () => {
    const objective =
      '胜利条件\n一、击毙张宝和张梁。\n\n失败条件\n一、曹操死亡。\n二、回合数超过20。\n回合限制：20回合';
    const pages = textPages(objective, battleGoalTextWidth >> 3, Infinity);
    expect(pages.map(plain)).toEqual([objective]);
    expect(battleGoalBox(7)).toEqual({
      box: { x: 8, y: 261, width: 624, height: 211 },
      text: { x: 22, y: 273, width: 596, height: 191 },
    });
    expect(battleGoalBox(1).box.height).toBe(128);
    expect(battleGoalBox(25).box.height).toBe(464);
    const page = new TextPages(pages, false, true);
    expect(page.confirm(false)).toBe(false);
    expect(page.confirm(false)).toBe(true);
  });

  it('requires an advance for critical dialogue with timed text or Control held', () => {
    const page = new TextPages(textPages('Critical line', 40, 3), false, true);
    page.reveal();
    expect(page.canAutoAdvance(false, false, 10_000, 1)).toBe(false);
    expect(page.canAutoAdvance(true, true, 10_000, 1)).toBe(false);
    expect(page.confirm(false)).toBe(true);
    const scripted = new TextPages(textPages('Scripted line', 40, 3), true);
    expect(scripted.canAutoAdvance(false, false, 1000, 1)).toBe(true);
  });

  it('retains a readable dock from the camera before focus', () => {
    expect(
      battleTalkBox(
        false,
        { x: 280, y: 480 },
        { x: 12, y: 15 },
        { x: 40, y: 480 },
      ),
    ).toMatchObject({
      mark: { x: 557, y: 220, width: 24, height: 24 },
      portrait: { x: 416, y: 97, width: 120, height: 120 },
      box: { x: 72, y: 121, width: 344, height: 84 },
    });
  });

  it('uses the settled camera when the original dock is outside the viewport', () => {
    const camera = { x: 0, y: 480 };
    const cell = { x: 6, y: 16 };
    const settled = battleTalkBox(false, camera, cell);
    expect(battleTalkBox(false, camera, cell, { x: 0, y: 0 })).toEqual(settled);
  });

  it('preserves the S_067 round 2 portrait when only the speaker mark is above the board', () => {
    expect(
      battleTalkBox(true, { x: 136, y: 0 }, { x: 9, y: 0 }, { x: 136, y: 24 }),
    ).toMatchObject({
      mark: { x: 317, y: 0, width: 24, height: 24 },
      portrait: { x: 72, y: 9, width: 120, height: 120 },
      box: { x: 192, y: 33, width: 344, height: 84 },
    });
  });

  it('preserves a readable dock and moves a partially clipped mark to the edge', () => {
    expect(
      battleTalkBox(false, { x: 136, y: 264 }, { x: 9, y: 10 }, { x: 0, y: 0 }),
    ).toMatchObject({
      mark: { x: 453, y: 456, width: 24, height: 24 },
      portrait: { x: 488, y: 337, width: 120, height: 120 },
      box: { x: 144, y: 361, width: 344, height: 84 },
    });
  });

  it('slides the clamped S_113 mark past the portrait without moving its dock', () => {
    expect(
      battleTalkBox(true, { x: 88, y: 0 }, { x: 8, y: 0 }, { x: 232, y: 24 }),
    ).toMatchObject({
      mark: { x: 192, y: 0, width: 24, height: 24 },
      portrait: { x: 72, y: 9, width: 120, height: 120 },
      box: { x: 192, y: 33, width: 344, height: 84 },
    });
  });

  it('matches the readable S_000 reference geometry and the preceding line at its settled camera', () => {
    expect(battleTalkBox(true, { x: 40, y: 480 }, { x: 7, y: 16 })).toEqual({
      mark: { x: 317, y: 270, width: 24, height: 24 },
      portrait: { x: 72, y: 145, width: 120, height: 120 },
      box: { x: 192, y: 169, width: 344, height: 84 },
      name: { x: 216, y: 174, width: 320, height: 20 },
      text: { x: 216, y: 193, width: 320, height: 60 },
    });
    expect(battleTalkBox(false, { x: 0, y: 480 }, { x: 6, y: 16 })).toEqual({
      mark: { x: 309, y: 270, width: 24, height: 24 },
      portrait: { x: 456, y: 145, width: 120, height: 120 },
      box: { x: 112, y: 169, width: 344, height: 84 },
      name: { x: 128, y: 174, width: 328, height: 20 },
      text: { x: 128, y: 193, width: 328, height: 60 },
    });
  });

  it('keeps the unmarked center frame when the speaker is left of the old view', () => {
    expect(
      battleTalkBox(
        false,
        { x: 0, y: 216 },
        { x: 2, y: 9 },
        { x: 320, y: 216 },
      ),
    ).toMatchObject({
      mark: undefined,
      portrait: { x: 392, y: 137 },
      box: { x: 48, y: 161 },
    });
  });

  it('moves an unmarked clipped frame just far enough to show the portrait', () => {
    expect(
      battleTalkBox(true, { x: 0, y: 72 }, { x: 0, y: 6 }, { x: 136, y: 72 }),
    ).toMatchObject({
      mark: undefined,
      portrait: { x: 0, y: 137 },
      box: { x: 120, y: 161 },
    });
  });

  it('fits both sides with a fractional camera, clipped edge cells and offscreen speakers', () => {
    for (const left of [true, false]) {
      for (const x of [0, 2, 3, 15, 16, 25]) {
        for (const y of [0, 9, 10, 19, 20, 25]) {
          const { mark, portrait, box, name, text } = battleTalkBox(
            left,
            { x: 2 * 48 + 47.25, y: 9 * 48 + 47.5 },
            { x, y },
          );
          if (!mark)
            throw new Error('Expected a speech mark for the speaker cell');
          for (const rect of [mark, portrait, box, name, text]) {
            expect(rect.x).toBeGreaterThanOrEqual(0);
            expect(rect.y).toBeGreaterThanOrEqual(0);
            expect(rect.x + rect.width).toBeLessThanOrEqual(640);
            expect(rect.y + rect.height).toBeLessThanOrEqual(480);
          }
          for (const rect of [portrait, box]) {
            expect(
              mark.x + mark.width <= rect.x ||
                rect.x + rect.width <= mark.x ||
                mark.y + mark.height <= rect.y ||
                rect.y + rect.height <= mark.y,
            ).toBe(true);
          }
        }
      }
    }
  });

  it('centers a speaker without a unit and retains the side for repeated speakers', () => {
    expect(battleTalkBox(false, { x: 0, y: 0 })).toMatchObject({
      mark: undefined,
      portrait: { x: 424, y: 161, width: 120, height: 120 },
      box: { x: 80, y: 185, width: 344, height: 84 },
    });
    expect(battleTalkSide(true, null, 837, 837)).toBe(false);
    expect(battleTalkSide(false, 837, 837, 837)).toBe(false);
    expect(battleTalkSide(false, 837, 38, 38)).toBe(true);
    expect(battleTalkSide(false, 837, 0, 0)).toBe(true);
  });
});

describe('campaign text windows', () => {
  it('uses the original row table, message tiles, and speaker-side anchors', () => {
    expect(choiceBox(2)).toEqual({ x: 240, y: 226, width: 288, height: 64 });
    expect(choiceBox(6)).toEqual({ x: 240, y: 200, width: 288, height: 120 });
    expect(talkBox(true, 280).portrait).toEqual({
      x: 8,
      y: 312,
      width: 120,
      height: 120,
    });
    expect(talkBox(false, 285).box).toEqual({
      x: 168,
      y: 72,
      width: 344,
      height: 84,
    });
    expect(messageBox('得到了米！', false)).toEqual({
      box: { x: 248, y: 160, width: 144, height: 48 },
      text: { x: 280, y: 176, width: 144, height: 20 },
    });
    expect(textPages('A long line\nnext', 0, 1).map(plain)).toEqual([
      'A long line',
      'next',
    ]);
  });

  it('keeps bracket text, preserves graphemes and applies palette runs across lines', () => {
    const glyphs = coloredText('繁[C3A體\n排]版 [literal] e\u0301 🌏');
    expect(plain(glyphs)).toBe('繁體\n排版 [literal] e\u0301 🌏');
    expect(glyphs.slice(0, 5).map(({ color }) => color)).toEqual([
      undefined,
      58,
      58,
      58,
      undefined,
    ]);
    expect(glyphs.slice(-3).map(({ text }) => text)).toEqual([
      'e\u0301',
      ' ',
      '🌏',
    ]);
  });

  it('wraps mixed text, carries color between pages and preserves blank lines', () => {
    const pages = textPages('A简B体\n\n[C1F繁體日本語]', 4, 2);
    expect(pages.map(plain)).toEqual(['A简B\n体', '\n繁體', '日本\n語']);
    expect(pages[2].at(-1)?.color).toBe(31);
  });

  it('reveals before advancing and acknowledges only a completed final page', () => {
    const state = new TextPages(textPages('中文\nABC', 8, 1), false);
    state.tick();
    expect(plain(state.visible)).toBe('中');
    expect(state.confirm(false)).toBe(false);
    expect(plain(state.visible)).toBe('中文');
    expect(state.confirm(false)).toBe(false);
    expect(state.ready).toBe(false);
    expect(state.confirm(true)).toBe(false);
    expect(plain(state.visible)).toBe('ABC');
    expect(state.confirm(true)).toBe(true);
  });

  it('supports instant empty, single-page, and multipage prompts', () => {
    expect(new TextPages(textPages('', 8, 1), true).confirm(true)).toBe(true);
    const state = new TextPages(textPages('one\ntwo\n', 12, 1), true);
    expect(state.confirm(true)).toBe(false);
    expect(plain(state.visible)).toBe('two');
    expect(state.confirm(true)).toBe(true);
  });

  it('keeps story typing active during the last glyph tick on each page', () => {
    const state = new TextPages(textPages('？\n答', 8, 1), false, false, true);
    expect(plain(state.visible)).toBe('？');
    expect(state.ready).toBe(false);
    expect(state.confirm(false)).toBe(false);
    expect(state.ready).toBe(true);
    expect(state.confirm(false)).toBe(false);
    expect(plain(state.visible)).toBe('答');
    expect(state.ready).toBe(false);
    state.tick();
    expect(state.ready).toBe(true);
    expect(state.confirm(false)).toBe(true);
  });
});
