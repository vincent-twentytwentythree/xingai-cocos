const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_DIGITS = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64.length; ++i) BASE64_DIGITS[BASE64.charCodeAt(i)] = i;

export function encodeBytes(bytes: Uint8Array): string {
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    encoded +=
      BASE64[a >>> 2] +
      BASE64[((a & 3) << 4) | (b >>> 4)] +
      (i + 1 < bytes.length ? BASE64[((b & 15) << 2) | (c >>> 6)] : '=') +
      (i + 2 < bytes.length ? BASE64[c & 63] : '=');
  }
  return encoded;
}

export function decodeBytes(value: unknown, length: number): Uint8Array {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(length / 3))
    throw new RangeError('Invalid save byte length');

  const padding = (3 - (length % 3)) % 3;
  const dataEnd = value.length - padding;
  const result = new Uint8Array(length);
  for (let i = 0, j = 0; i < value.length; i += 4, j += 3) {
    let word = 0;
    for (let k = i; k < i + 4; ++k) {
      const code = value.charCodeAt(k);
      const digit =
        k < dataEnd ? (BASE64_DIGITS[code] ?? -1) : code === 61 ? 0 : -1;
      if (digit < 0) throw new TypeError('Invalid save base64 data');
      word = (word << 6) | digit;
    }
    result[j] = word >>> 16;
    if (j + 1 < length) result[j + 1] = word >>> 8;
    if (j + 2 < length) result[j + 2] = word;
    if (j + 3 >= length && padding && word & ((1 << (padding * 8)) - 1))
      throw new TypeError('Invalid save base64 padding');
  }
  return result;
}

// Adler-32 over UTF-16 code units. This detects accidental corruption in the
// JSON payload and has the same result on each runtime.
export function checksum(value: string): string {
  let first = 1;
  let second = 0;
  for (let i = 0; i < value.length; ++i) {
    first = (first + value.charCodeAt(i)) % 65521;
    second = (second + first) % 65521;
  }
  return ((second * 65536 + first) >>> 0).toString(16).padStart(8, '0');
}
