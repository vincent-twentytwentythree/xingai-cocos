export interface TextGlyph {
  readonly text: string;
  readonly color?: number;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const gbkColumns = (text: string): number =>
  Array.from(text).reduce(
    (length, glyph) => length + (glyph.charCodeAt(0) < 0x80 ? 1 : 2),
    0,
  );

export function coloredText(source: string): TextGlyph[] {
  const glyphs: TextGlyph[] = [];
  const text = source.replace(/\r/g, '');
  let color: number | undefined;
  let saved: number | undefined;
  for (const part of text.split(/(\[C[\dA-F]{2}|\])/)) {
    if (/^\[C[\dA-F]{2}$/.test(part)) {
      saved = color;
      color = Number.parseInt(part.slice(2), 16);
    } else if (part === ']' && color !== undefined) {
      color = saved;
      saved = undefined;
    } else
      for (const { segment } of graphemes.segment(part))
        glyphs.push({ text: segment, color });
  }
  return glyphs;
}

export function textPages(
  source: string,
  columns: number,
  linesPerPage: number,
): TextGlyph[][] {
  const pages: TextGlyph[][] = [[]];
  let line = 1;
  let width = 0;
  const nextLine = () => {
    if (line === linesPerPage) {
      pages.push([]);
      line = 1;
    } else {
      pages.at(-1)!.push({ text: '\n' });
      line++;
    }
    width = 0;
  };
  const glyphs = coloredText(source);
  for (const [index, glyph] of glyphs.entries()) {
    if (glyph.text === '\n') {
      if (index !== glyphs.length - 1) nextLine();
      continue;
    }
    const weight = gbkColumns(glyph.text);
    if (columns > 0 && width > 0 && width + weight > columns) nextLine();
    pages.at(-1)!.push(glyph);
    width += weight;
  }
  return pages;
}

export class TextPages {
  private index = 0;
  private shown = 0;
  private finalTick = false;

  constructor(
    private readonly pages: readonly (readonly TextGlyph[])[],
    instant: boolean,
    private readonly manualAdvance = false,
    private readonly showFirstGlyphImmediately = false,
  ) {
    this.startPage(instant);
  }

  get visible() {
    return this.page.slice(0, this.shown);
  }

  get ready() {
    return this.shown >= this.page.length && !this.finalTick;
  }

  private get page() {
    return this.pages[this.index];
  }

  public tick() {
    if (this.shown < this.page.length) {
      this.shown++;
      this.finalTick =
        this.showFirstGlyphImmediately && this.shown === this.page.length;
    } else this.finalTick = false;
  }

  public reveal() {
    this.shown = this.page.length;
    this.finalTick = false;
  }

  public canAutoAdvance(
    skipHeld: boolean,
    clickMode: boolean,
    elapsed: number,
    speed: number,
  ): boolean {
    return (
      this.ready &&
      !this.manualAdvance &&
      (skipHeld ||
        (!clickMode && elapsed >= ([1500, 1000, 2000][speed] ?? 1500)))
    );
  }

  public confirm(instant: boolean): boolean {
    if (!this.ready) this.reveal();
    else if (this.index + 1 === this.pages.length) return true;
    else {
      this.index++;
      this.startPage(instant);
    }
    return false;
  }

  private startPage(instant: boolean) {
    this.shown = 0;
    this.finalTick = false;
    if (instant) this.reveal();
    else if (this.showFirstGlyphImmediately) this.tick();
  }
}
