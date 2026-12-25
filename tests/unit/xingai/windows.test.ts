import { describe, expect, it } from 'vitest';
import {
  coloredText,
  textPages,
  TextPages,
} from '../../../assets/scripts/presentation/xingai/windows/text';

import {
  choiceBox,
  messageBox,
  talkBox,
} from '../../../assets/scripts/presentation/xingai/windows/layout';

const plain = (glyphs: readonly { text: string }[]) =>
  glyphs.map(({ text }) => text).join('');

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
});
