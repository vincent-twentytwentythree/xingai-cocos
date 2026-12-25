import type { XingaiMemory } from '../../state/memory/memory';
import type { CampaignState } from '../../state/records/campaign';
import { EV, EV_COUNT, FLAGS, PT, PT_COUNT } from '../../state/records/layout';
import type { EexInstruction } from '../decode/decode';
import type { EexInvocation } from '../machine/host';
import { readEexInteger } from './operands';

const VARIABLE_WIDTH_EV = 4076;
const PT_PATCH_FIRST = 200;
const PT_PATCH_NEW = 0x506464;
const PT_PATCH_ORIGINAL = 0x5068c8;
const PT_PATCH_WIDTH = 0x506f84;
const TIMED_GRANTS = 0x512dc0;
const TIMED_GRANT_BYTES = 0x800;
const TIMED_GRANT_SIZE = 4;

type DataResult =
  | {
      readonly kind: 'complete';
      readonly test?: boolean;
      readonly changed?: boolean;
    }
  | { readonly kind: 'fault'; readonly reason: string };

interface DataHandler {
  execute(state: CampaignState, invocation: EexInvocation): DataResult;
}

function testFlags(
  { variables }: CampaignState,
  { instruction }: EexInvocation,
): DataResult {
  const [set, clear] = instruction.args as readonly [
    readonly number[],
    readonly number[],
  ];
  return {
    kind: 'complete',
    test:
      set.every((flag) => variables.flag(flag)) &&
      clear.every((flag) => !variables.flag(flag)),
  };
}

function setFlag(
  { variables }: CampaignState,
  { instruction }: EexInvocation,
): DataResult {
  const index = readEexInteger(variables, instruction.args[0], 'u16');
  const enabled = readEexInteger(variables, instruction.args[1], 'u16') !== 0;
  const changed = variables.flag(index) !== enabled;
  variables.setFlag(index, enabled);
  return { kind: 'complete', changed };
}

function clearRange(
  memory: XingaiMemory,
  start: number,
  size: number,
): boolean {
  if (!memory.slice(start, size).some((byte) => byte !== 0)) return false;
  memory.fill(start, size, 0);
  return true;
}

/** Compact the keyed skill-grant stream before committing any reset writes. */
function purgeTimedGrants(table: Uint8Array): boolean {
  let changed = false;
  let pos = 0;
  while (pos + 1 < table.length) {
    if (table[pos] !== 0xff) {
      pos++;
      continue;
    }
    if (table[pos + 1] === 0xff) break;
    pos += 2;
    while (pos + TIMED_GRANT_SIZE <= table.length && table[pos] !== 0xff) {
      if (table[pos + 1] >= 100) {
        pos += TIMED_GRANT_SIZE;
        continue;
      }
      let end = pos;
      while (
        end + 1 < table.length &&
        !(table[end] === 0xff && table[end + 1] === 0xff)
      )
        end++;
      if (end + 1 >= table.length || end < pos + TIMED_GRANT_SIZE) {
        throw new Error('Invalid timed skill grant table');
      }
      end += 2;
      table.copyWithin(pos, pos + TIMED_GRANT_SIZE, end);
      table.fill(0, end - TIMED_GRANT_SIZE, end);
      changed = true;
    }
  }
  return changed;
}

function clearFlags({ memory }: CampaignState): DataResult {
  const grants = memory.slice(TIMED_GRANTS, TIMED_GRANT_BYTES);
  let changed = purgeTimedGrants(grants);
  if (changed) memory.write(TIMED_GRANTS, grants);
  changed = clearRange(memory, FLAGS, 32) || changed;
  changed = clearRange(memory, 0x501b00, 0x500) || changed;
  for (let record = 0; record < 3; record++) {
    changed = clearRange(memory, 0x501aac + 12 * record, 4) || changed;
  }
  changed = clearRange(memory, 0x510000, 0xc80) || changed;
  return { kind: 'complete', changed };
}

function integerOperation(
  state: CampaignState,
  { instruction }: EexInvocation,
): DataResult {
  const { memory, variables } = state;
  const args = instruction.args;
  const destinationKind = readEexInteger(variables, args[0], 'u16');
  const index = readEexInteger(variables, args[1], 'u32');
  const operation = readEexInteger(variables, args[2], 'u16');
  const sourceKind = readEexInteger(variables, args[3], 'u16');
  const value = readEexInteger(variables, args[4], 'u32');
  let address: number;
  switch (destinationKind) {
    case 0:
      address = variables.pt(index);
      break;
    case 1:
      address = variables.ptAddress(index);
      break;
    case 2:
      address = variables.evAddress(index);
      break;
    default:
      return {
        kind: 'fault',
        reason: `Invalid integer destination kind ${destinationKind}`,
      };
  }
  let source: number;
  switch (sourceKind) {
    case 0:
      source = value;
      break;
    case 1:
      source = memory.r32(variables.pt(value));
      break;
    case 2:
      source = variables.pt(value);
      break;
    case 3:
      source = variables.ptAddress(value);
      break;
    case 4:
      source = variables.ev(value);
      break;
    case 5:
      source = variables.evAddress(value);
      break;
    default:
      return {
        kind: 'fault',
        reason: `Invalid integer source kind ${sourceKind}`,
      };
  }

  const old = memory.r32(address);
  const op = operation & 0xff;
  let result = source;
  if (op === 0) result = old + source;
  else if (op === 1) result = old - source;
  else if (op === 3) result = Math.imul(old, source) >>> 0;
  else if (op > 3 && op & 1)
    result = Math.floor((Math.imul(old, source) >>> 0) / 100);
  else if (op > 3) {
    if (source === 0)
      return { kind: 'fault', reason: 'Integer division or remainder by zero' };
    result = operation === 6 ? old % source : Math.floor(old / source);
  }

  const width =
    destinationKind !== 1 && sourceKind < 2
      ? variables.ev(VARIABLE_WIDTH_EV) & 0xff
      : 4;
  if (width === 1) memory.w8(address, result);
  else if (width === 2) memory.w16(address, result);
  else memory.w32(address, result);
  const stored = memory.r32(address);
  let changed = old !== stored;

  if (destinationKind === 0 && index >= PT_PATCH_FIRST) {
    const newAddress = PT_PATCH_NEW + 4 * index;
    const originalAddress = PT_PATCH_ORIGINAL + 4 * index;
    const widthAddress = PT_PATCH_WIDTH + index;
    const widthByte = variables.ev(VARIABLE_WIDTH_EV) & 0xff;
    changed =
      changed ||
      memory.r32(newAddress) !== stored ||
      memory.r8(widthAddress) !== widthByte;
    memory.w32(newAddress, stored);
    memory.w8(widthAddress, widthByte);
    if (memory.r32(originalAddress) === 0) {
      changed ||= old !== 0;
      memory.w32(originalAddress, old);
    }
  }
  return { kind: 'complete', changed };
}

function testValue(state: CampaignState, kind: number, value: number): number {
  if (kind === 0) return value;
  const mode = kind & 0xff;
  // The resolver bounds-checks the low word and then indexes using the full dword.
  if ((value & 0xffff) >= (mode < 4 ? PT_COUNT : EV_COUNT)) return value;
  const memory = state.memory;
  if (mode >= 4) {
    const address = EV + 4 * value;
    return mode === 4 ? memory.r32(address) : address;
  }
  const address = PT + 4 * value;
  if (mode === 2) return memory.r32(address);
  if (mode !== 1) return address;
  const pointed = memory.r32(memory.r32(address));
  const width = state.variables.ev(VARIABLE_WIDTH_EV) & 0xff;
  return width === 1
    ? pointed & 0xff
    : width === 2
      ? pointed & 0xffff
      : pointed;
}

function testInteger(
  state: CampaignState,
  { instruction }: EexInvocation,
): DataResult {
  const { variables } = state;
  const [kindA, valueA, mode, kindB, valueB] = instruction.args;
  const a = testValue(
    state,
    readEexInteger(variables, kindA, 'u16'),
    readEexInteger(variables, valueA, 'u32'),
  );
  const b = testValue(
    state,
    readEexInteger(variables, kindB, 'u16'),
    readEexInteger(variables, valueB, 'u32'),
  );
  let test: boolean;
  switch (readEexInteger(variables, mode, 'u8')) {
    case 0:
      test = a === b;
      break;
    case 1:
      test = a >= b;
      break;
    case 2:
      test = a <= b;
      break;
    case 3:
      test = a !== b;
      break;
    case 4:
      test = a < b;
      break;
    default:
      test = a > b;
  }
  return { kind: 'complete', test };
}

const handlers: Readonly<Partial<Record<number, DataHandler>>> = {
  0x05: { execute: testFlags },
  0x0a: { execute: clearFlags },
  0x0b: { execute: setFlag },
  0x77: { execute: integerOperation },
  0x79: { execute: testInteger },
};

export function eexDataHandler(
  instruction: EexInstruction,
): DataHandler | undefined {
  return handlers[instruction.op];
}
