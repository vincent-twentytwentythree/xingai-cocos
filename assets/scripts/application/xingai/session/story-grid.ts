import type { StoryGrid } from '../../../core/xingai/story/geometry';
import type { ContentSource } from '../content';

export interface StoryPicture {
  readonly resource: string;
  readonly gridResource?: string;
  readonly entry: number;
}
interface ImageEntry {
  readonly file: string;
}
interface MaskEntry extends ImageEntry {
  readonly header_words: readonly number[];
}

function resource(entry: ImageEntry): string {
  return `gfx/backgrounds/${entry.file}`;
}

export class StoryPictures {
  constructor(
    readonly content: ContentSource,
    readonly images: readonly ImageEntry[],
    readonly masks: readonly MaskEntry[],
  ) {}

  resolve(mode: number, image: number, bank: number): StoryPicture | undefined {
    if (mode === 3) return undefined;
    const base = image + bank * 256;
    const entry = base + (mode === 2 ? 40 : 0);
    const picture = this.images[entry] ?? this.images[0];
    const grid = this.masks[base] ?? this.masks[0];
    return (
      picture && {
        resource: resource(picture),
        gridResource: grid && resource(grid),
        entry,
      }
    );
  }

  async grid(key: string): Promise<StoryGrid> {
    const mask = this.masks.find((entry) => resource(entry) === key);
    if (!mask)
      throw new Error(`${key}: story collision mask is absent from the index`);
    const [, width, height] = mask.header_words;
    try {
      return {
        width,
        height,
        bytes: await unpackMask(
          await this.content.read(key),
          width * 2,
          height,
        ),
      };
    } catch (cause) {
      throw new Error(`${key}: invalid story collision mask`, { cause });
    }
  }
}

function paeth(a: number, b: number, c: number): number {
  const prediction = a + b - c;
  const da = Math.abs(prediction - a);
  const db = Math.abs(prediction - b);
  const dc = Math.abs(prediction - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

async function unpackMask(
  bytes: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length < 33 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a ||
    !Number.isInteger(width) ||
    width <= 0 ||
    width > 400 ||
    !Number.isInteger(height) ||
    height <= 0 ||
    height > 200 ||
    view.getUint32(12) !== 0x49484452 ||
    view.getUint32(16) !== width ||
    view.getUint32(20) !== height ||
    bytes[24] !== 8 ||
    bytes[25] !== 0 ||
    bytes[26] !== 0 ||
    bytes[27] !== 0 ||
    bytes[28] !== 0
  ) {
    throw new Error(
      'Expected an 8-bit grayscale PNG of the indexed dimensions',
    );
  }
  const compressed: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = view.getUint32(offset);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length) throw new Error('Truncated collision-mask PNG');
    const type = view.getUint32(offset + 4);
    if (type === 0x49444154)
      compressed.push(Uint8Array.from(bytes.subarray(offset + 8, end)));
    if (type === 0x49454e44) break;
    offset = end + 4;
  }
  const scanlines = new Uint8Array(
    await new Response(
      new Blob(compressed)
        .stream()
        .pipeThrough(new DecompressionStream('deflate')),
    ).arrayBuffer(),
  );
  if (scanlines.length !== (width + 1) * height)
    throw new Error('Invalid mask scanline length');
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = scanlines[y * (width + 1)];
    if (filter > 4) throw new Error('Invalid mask scanline filter');
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = x > 0 ? pixels[at - 1] : 0;
      const up = y > 0 ? pixels[at - width] : 0;
      const diagonal = y > 0 && x > 0 ? pixels[at - width - 1] : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >> 1
                : paeth(left, up, diagonal);
      pixels[at] = scanlines[y * (width + 1) + x + 1] + predictor;
    }
  }
  return pixels;
}

export function storyPictures(
  content: ContentSource,
  json: unknown,
): StoryPictures {
  const data = json as {
    readonly images?: ImageEntry[];
    readonly buha?: { readonly masks?: MaskEntry[] };
  };
  if (!Array.isArray(data?.images) || !Array.isArray(data.buha?.masks))
    throw new Error('Invalid story background index');
  return new StoryPictures(content, data.images, data.buha.masks);
}
