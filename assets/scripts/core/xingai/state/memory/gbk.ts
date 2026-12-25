const LEAD_BASE = 0x81;
const TRAIL_BASE = 0x40;
const TRAILS = 0xff - TRAIL_BASE;
const PAIRS = (0xff - LEAD_BASE) * TRAILS;
const REPLACEMENT = 0x3f;

export const GBK_TABLE_SIZE = PAIRS * 2;

export class GbkCodec {
  readonly #decodeTable = new Uint16Array(PAIRS);
  readonly #encodeTable = new Uint16Array(0x10000);

  constructor(table: Uint8Array) {
    if (table.byteLength !== GBK_TABLE_SIZE) {
      throw new RangeError(
        `GBK table must contain exactly ${GBK_TABLE_SIZE} bytes`,
      );
    }
    const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
    for (let index = 0; index < PAIRS; ++index) {
      const codePoint = view.getUint16(index * 2, true);
      if (codePoint === 0) continue;
      const trail = TRAIL_BASE + (index % TRAILS);
      if (
        codePoint < 0x80 ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
        trail === 0x7f
      ) {
        throw new RangeError(`Invalid GBK mapping at table entry ${index}`);
      }
      this.#decodeTable[index] = codePoint;
      if (this.#encodeTable[codePoint] === 0) {
        const lead = LEAD_BASE + Math.floor(index / TRAILS);
        this.#encodeTable[codePoint] = (lead << 8) | trail;
      }
    }
  }

  /** Decode a bounded C string, consuming an unmapped pair as one character. */
  decode(bytes: Uint8Array): string {
    let result = '';
    for (let index = 0; index < bytes.length; ++index) {
      const lead = bytes[index];
      if (lead === 0) break;
      const trail = bytes[index + 1];
      let codePoint = lead < 0x80 ? lead : REPLACEMENT;
      if (
        lead >= LEAD_BASE &&
        lead < 0xff &&
        trail >= TRAIL_BASE &&
        trail < 0xff
      ) {
        codePoint =
          this.#decodeTable[(lead - LEAD_BASE) * TRAILS + trail - TRAIL_BASE] ||
          REPLACEMENT;
        ++index;
      }
      result += String.fromCharCode(codePoint);
    }
    return result;
  }

  /** Encode Unicode code points with the source fallback and no added NUL. */
  encode(text: string): Uint8Array {
    const bytes = new Uint8Array(text.length * 2);
    let length = 0;
    for (let index = 0; index < text.length; ++index) {
      const codePoint = text.codePointAt(index)!;
      if (codePoint > 0xffff) ++index;
      const pair = this.#encodeTable[codePoint];
      if (codePoint < 0x80) {
        bytes[length++] = codePoint;
      } else if (pair) {
        bytes[length++] = pair >> 8;
        bytes[length++] = pair & 0xff;
      } else {
        bytes[length++] = REPLACEMENT;
      }
    }
    return bytes.slice(0, length);
  }
}
