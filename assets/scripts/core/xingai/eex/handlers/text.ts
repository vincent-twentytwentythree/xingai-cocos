import type { CampaignState } from '../../state/records/campaign';
import { EV_COUNT } from '../../state/records/layout';

const CUSTOM_NAMES = 0x512500;
const HISTORY = 0x509000;
const HISTORY_CAPACITY = 0x4c00;
const HISTORY_LENGTH = 0x508994;

function digits(
  bytes: Uint8Array,
  start: number,
): { value: number; end: number } {
  let end = start;
  let value = 0;
  while (bytes[end] >= 0x30 && bytes[end] <= 0x39)
    value = value * 10 + bytes[end++] - 0x30;
  return { value, end };
}

function replacement(
  state: CampaignState,
  form: number,
  value: number,
): Uint8Array | undefined {
  if (form === 0x2f) {
    if (state.variables.ev(4071) === 0 && value < EV_COUNT) {
      return state.codec.encode(String(state.variables.evSigned(value)));
    }
  } else if (form === 0x2e) {
    return state.codec.encode(
      value < 1024 ? state.person(value).displayName : '',
    );
  } else {
    for (let row = 0; row < 20; row++) {
      const address = CUSTOM_NAMES + 16 * row;
      if (state.memory.r16(address) !== (value & 0xffff)) continue;
      const bytes = state.memory.slice(address + 2 + 5 * (form - 0x2b), 4);
      const end = bytes.indexOf(0);
      return end < 0 ? bytes : bytes.subarray(0, end);
    }
  }
  return undefined;
}

function expandBytes(state: CampaignState, bytes: Uint8Array): Uint8Array {
  const output: number[] = [];
  for (let p = 0; p < bytes.length && bytes[p] !== 0;) {
    const byte = bytes[p];
    if (byte === 0x2a && bytes[p + 1] >= 0x2b && bytes[p + 1] <= 0x2f) {
      const { value, end } = digits(bytes, p + 2);
      if (end > p + 2) {
        const expanded = replacement(state, bytes[p + 1], value);
        if (expanded) {
          for (const part of expanded) output.push(part);
          p = end;
          continue;
        }
      }
    }
    if (byte === 0x0a && bytes[p + 1] === 0x26) break;
    output.push(byte);
    // This reader steps over the following byte after any printable byte, including ASCII.
    if (byte >= 0x20 && p + 1 < bytes.length && bytes[p + 1] !== 0)
      output.push(bytes[++p]);
    p++;
  }
  return Uint8Array.from(output);
}

export function expandEexText(state: CampaignState, text: string): string {
  return state.codec.decode(expandBytes(state, state.codec.encode(text)));
}

export function eexSpeaker(
  state: CampaignState,
  header: string,
): number | null {
  const encoded = state.codec.encode(header);
  if (encoded[0] === 0x2a && encoded[1] === 0x2e) {
    const id = digits(encoded, 2);
    if (id.end > 2) return id.value === 0xffff ? null : id.value;
  }
  const delimiter = encoded.findIndex((byte) => byte === 0x2c || byte === 0x0a);
  const name = state.codec.decode(
    encoded.subarray(0, delimiter < 0 ? 17 : Math.min(delimiter, 17)),
  );
  return eexPersonByName(state, name);
}

export function eexPersonByName(
  state: CampaignState,
  name: string,
): number | null {
  if (name === '') return null;
  for (let id = 0; id < 1024; id++) {
    const person = state.person(id);
    if (person.name === name || person.displayName === name) return id;
  }
  return null;
}

export function writeEexText(
  state: CampaignState,
  address: number,
  length: number,
  text: string,
): void {
  const bytes = state.codec.encode(text).subarray(0, length - 1);
  state.memory.write(address, bytes);
  state.memory.w8(address + bytes.length, 0);
}

export function appendEexHistory(
  state: CampaignState,
  category: number,
  text: string,
): boolean {
  const { memory } = state;
  const length = memory.r32(HISTORY_LENGTH);
  const raw = state.codec.encode(text);
  if (category !== 0xff) {
    if (length >= HISTORY_CAPACITY) return false;
    const body = expandBytes(state, raw);
    memory.w8(HISTORY + length, 0x26);
    memory.w8(HISTORY + length + 1, category);
    memory.write(HISTORY + length + 2, body);
    memory.w8(HISTORY + length + 2 + body.length, 0);
    memory.w32(HISTORY_LENGTH, length + body.length + 2);
    return true;
  }
  if (length === 0) return false;
  const existing = memory.slice(HISTORY, length);
  const target = digits(raw, 0);
  let at = 0;
  while (at + 2 <= length) {
    const start = at + 2;
    let end = start;
    while (end < length && existing[end] !== 0x26 && existing[end] !== 0) end++;
    if (digits(existing, start).value === target.value) {
      const remove = raw.length === target.end;
      const prefix = remove ? at : start;
      const next = prefix + (remove ? 0 : raw.length) + length - end;
      if (!remove) memory.write(HISTORY + prefix, raw);
      memory.write(HISTORY + next - (length - end), existing.subarray(end));
      memory.fill(HISTORY + next, Math.max(0, length - next) + 1, 0);
      memory.w32(HISTORY_LENGTH, next);
      return true;
    }
    at = end;
    if (existing[at] !== 0x26) break;
  }
  return false;
}

export function readEexHistory(state: CampaignState): string[] {
  const length = Math.min(state.memory.r32(HISTORY_LENGTH), HISTORY_CAPACITY);
  const stored = state.memory.slice(HISTORY, length);
  const entries: string[] = [];
  for (let marker = 0; marker + 2 <= length && stored[marker] === 0x26;) {
    const start = marker + 2;
    let end = start;
    while (end < length && stored[end] !== 0x26 && stored[end] !== 0) end++;
    entries.push(state.codec.decode(stored.subarray(start, end)));
    marker = end;
  }
  return entries;
}
