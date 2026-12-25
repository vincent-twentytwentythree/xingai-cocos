export interface TextGlyph {
  readonly text: string;
  readonly color?: number;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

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
    const weight = /^[\u0020-\u007e]$/.test(glyph.text) ? 1 : 2;
    if (columns > 0 && width > 0 && width + weight > columns) nextLine();
    pages.at(-1)!.push(glyph);
    width += weight;
  }
  return pages;
}

export class TextPages {
  private index = 0;
  private shown = 0;

  constructor(
    private readonly pages: readonly (readonly TextGlyph[])[],
    instant: boolean,
  ) {
    if (instant) this.reveal();
  }

  get visible() {
    return this.page.slice(0, this.shown);
  }

  get ready() {
    return this.shown >= this.page.length;
  }

  private get page() {
    return this.pages[this.index];
  }

  public tick() {
    if (!this.ready) this.shown++;
  }

  public reveal() {
    this.shown = this.page.length;
  }

  public confirm(instant: boolean): boolean {
    if (!this.ready) this.reveal();
    else if (this.index + 1 === this.pages.length) return true;
    else {
      this.index++;
      this.shown = 0;
      if (instant) this.reveal();
    }
    return false;
  }
}
