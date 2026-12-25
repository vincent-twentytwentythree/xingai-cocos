import type { XingaiMemory } from '../../state/memory/memory';
import type { CampaignState } from '../../state/records/campaign';
import type { EexInvocation } from '../machine/host';
import { readEexInteger } from './operands';
import { complete, type CommonResult } from './protocol';
import { eexPersonByName } from './text';

const STREAM_BYTES = 0x800;
export const TIMED_GRANTS = 0x512dc0;

function write(
  memory: XingaiMemory,
  address: number,
  bytes: Uint8Array,
): boolean {
  if (!bytes.some((value, i) => value !== memory.r8(address + i))) return false;
  memory.write(address, bytes);
  return true;
}

function keyed(
  memory: XingaiMemory,
  base: number,
  key: number,
  person: number,
  fields: readonly number[],
  remove = false,
  merge = false,
): boolean {
  key &= 0xff;
  if (key === 0xff) return false;
  const entry = Uint8Array.of(...fields, person & 0xff, (person >>> 8) & 0xff);
  const buffer = memory.slice(base, STREAM_BYTES);
  let target = -1;
  let insertion = -1;
  let end = -1;
  for (let pos = 0; pos + 1 < buffer.length;) {
    if (buffer[pos] !== 0xff) {
      pos++;
      continue;
    }
    const group = buffer[pos + 1];
    if (group === 0xff) {
      end = pos + 2;
      break;
    }
    pos += 2;
    while (pos + entry.length <= buffer.length && buffer[pos] !== 0xff) {
      if (
        group === key &&
        buffer[pos + fields.length] === entry[fields.length] &&
        buffer[pos + fields.length + 1] === entry[fields.length + 1]
      ) {
        target = pos;
        break;
      }
      pos += entry.length;
    }
    if (group === key) insertion = pos;
    if (target >= 0) break;
  }
  if (target >= 0 && !remove) {
    const data = entry.subarray(0, fields.length);
    return write(
      memory,
      base + target,
      merge
        ? data.map((value, index) => Math.max(value, buffer[target + index]))
        : data,
    );
  }
  if (target >= 0) {
    end = target + entry.length;
    while (
      end + 1 < buffer.length &&
      (buffer[end] !== 0xff || buffer[end + 1] !== 0xff)
    )
      end++;
    if (end + 1 >= buffer.length)
      throw new Error('Keyed EEX table has no terminator');
    end += 2;
    buffer.copyWithin(target, target + entry.length, end);
    buffer.fill(0, end - entry.length, end);
    return write(memory, base + target, buffer.subarray(target, end));
  }
  if (remove) return false;
  if (
    merge &&
    (end < 0 || end + entry.length + Number(insertion < 0) > STREAM_BYTES)
  )
    return false;
  if (end < 0) throw new Error('Keyed EEX table has no terminator');
  if (insertion < 0) {
    if (end + 1 + entry.length > STREAM_BYTES)
      throw new Error('Keyed EEX table capacity exceeded');
    const group = new Uint8Array(entry.length + 3);
    group[0] = key;
    group.set(entry, 1);
    group.fill(0xff, entry.length + 1);
    return write(memory, base + end - 1, group);
  }
  if (end + entry.length > STREAM_BYTES)
    throw new Error('Keyed EEX table capacity exceeded');
  buffer.copyWithin(insertion + entry.length, insertion, end);
  buffer.set(entry, insertion);
  return write(
    memory,
    base + insertion,
    buffer.subarray(insertion, end + entry.length),
  );
}

export function grantTimedSkill(
  memory: XingaiMemory,
  skill: number,
  person: number,
  value: number,
  turns: number,
): void {
  keyed(memory, TIMED_GRANTS, skill, person, [value, turns], false, true);
}

export function learnStrategy(
  memory: XingaiMemory,
  strategy: number,
  person: number,
  level: number,
): void {
  keyed(memory, 0x507800, strategy, person, [level]);
}

export function replaceTimedSkill(
  memory: XingaiMemory,
  skill: number,
  person: number,
  value: number,
  turns: number,
): void {
  keyed(memory, TIMED_GRANTS, skill, person, [value, turns]);
}

export const COMMON_EXTENSION_SUBS = [
  0, 4, 5, 6, 10, 12, 14, 24, 26, 35, 36,
] as const;

function renamePerson(state: CampaignState, name: string): boolean {
  const { memory, variables, codec } = state;
  const id = variables.ev(4054) & 0xffff;
  if (id >= 0x400) return false;
  const bytes = codec.encode(name).subarray(0, 13);
  if (eexPersonByName(state, codec.decode(bytes)) !== null) return false;
  for (let slot = 0; slot < 48; ++slot) {
    const record = 0x510d00 + 16 * slot;
    const person = memory.r16(record);
    if (person !== id && person !== 0x400) continue;
    if (person === 0x400) {
      memory.w8(0x5083fe, memory.r8(0x5083fe) + 1);
      memory.w16(record, id);
    }
    memory.write(record + 2, bytes);
    memory.w8(record + 2 + bytes.length, 0);
    const address = state.person(id).address;
    memory.write(address + 8, bytes);
    memory.fill(address + 8 + bytes.length, Math.max(1, 9 - bytes.length), 0);
    let tail = 0;
    while (tail < 5) {
      const byte = memory.r8(address + 0x10 + tail);
      if (byte === 0 || (byte >= 0x30 && byte <= 0x39)) break;
      memory.w8(address + 0x3f + tail, byte);
      tail++;
    }
    memory.w8(address + 0x3f + tail, 0);
    return true;
  }
  return false;
}

function clickVoice(
  memory: XingaiMemory,
  mode: number,
  person: number,
  voice: number,
): boolean {
  person &= 0xffff;
  for (let slot = 0; slot < 102; ++slot) {
    const record = 0x5076c0 + 3 * slot;
    const current = memory.r16(record);
    if ((mode & 0xff) === 0) {
      if (current !== person) continue;
      return write(memory, record, memory.slice(record + 3, 0x5077f2 - record));
    }
    if (current === person)
      return write(memory, record + 2, Uint8Array.of(voice));
    if (current === 0xffff) {
      return write(
        memory,
        record,
        Uint8Array.of(person, person >>> 8, voice, 0xff, 0xff),
      );
    }
  }
  return false;
}

export function extensionNumbers(
  state: CampaignState,
  instruction: EexInvocation['instruction'],
): number[] {
  return (
    instruction.ext?.nums?.map((operand) =>
      typeof operand === 'number'
        ? operand
        : (operand.neg ? -1 : 1) *
          readEexInteger(state.variables, { var: operand.var }, 'i32'),
    ) ?? []
  );
}

export function runCommonExtension(
  state: CampaignState,
  { instruction, site }: EexInvocation,
): CommonResult {
  const { memory, variables } = state;
  const nums = extensionNumbers(state, instruction);
  const n = (index: number) => nums[index] ?? 0;
  const sub = instruction.ext?.sub;
  let changed: boolean;
  switch (sub) {
    case 0:
      changed = renamePerson(state, instruction.ext?.text ?? '');
      break;
    case 4:
      changed = keyed(memory, 0x507800, n(0), n(2), [n(1)]);
      break;
    case 5: {
      const slot = n(1) & 0xff;
      if ((n(0) & 0xff) === 0xff || slot > 5) return complete;
      const address =
        memory.r32(0x500c3b) +
        (n(0) & 0xff) * 16 +
        (slot < 4 ? slot * 3 : 12 + (slot - 4) * 2);
      const bytes =
        slot < 4
          ? Uint8Array.of(n(2), n(2) >>> 8, n(3))
          : Uint8Array.of(n(2), n(3));
      changed = write(memory, address, bytes);
      break;
    }
    case 6: {
      const id = n(0) & 0xff;
      if (id >= 80) return complete;
      const slot = n(1) & 0xff;
      const address = memory.r32(0x500c37) + 16 * id + 3 * slot;
      changed = write(
        memory,
        address,
        slot < 5 ? Uint8Array.of(n(3), n(3) >>> 8, n(2)) : Uint8Array.of(n(3)),
      );
      break;
    }
    case 10: {
      const mode = n(0) & 0xff;
      const slot = n(1);
      const row = n(2);
      if (mode >= 2 || slot < 0 || slot >= 2 || (row & 0xff) === 0xff)
        return complete;
      const address = 0x50e000 + 4 * slot + row * 16 + 8 * mode;
      changed = write(
        memory,
        address,
        mode === 0
          ? Uint8Array.of(n(3), n(3) >>> 8, n(4), n(5))
          : Uint8Array.of(n(3), n(4), n(5), n(6)),
      );
      break;
    }
    case 12: {
      const slot = n(0);
      const battle = site.scenarioKind === 'battle';
      changed = false;
      if (slot >= 0 && slot < 40) {
        const address = 0x507180 + 32 * slot;
        const bytes =
          nums.length < 10 || n(9) === 0
            ? new Uint8Array(32)
            : Uint8Array.of(
                slot,
                Number(battle),
                ...nums.slice(1, 10).flatMap((value) => [value, value >>> 8]),
              );
        changed = write(memory, address, bytes);
      }
      return {
        kind: 'complete',
        changed,
        effects: battle ? [{ kind: 'battle-pictures' }] : [],
      };
    }
    case 14: {
      const color = n(0) >>> 0;
      const level = n(1) & 0xff;
      const mode = n(2) & 0xff;
      changed = write(
        memory,
        0x501bd2,
        Uint8Array.of(
          mode,
          level,
          color,
          color >>> 8,
          color >>> 16,
          color >>> 24,
        ),
      );
      return {
        kind: 'complete',
        changed,
        effects:
          site.scenarioKind === 'battle'
            ? [{ kind: 'battle-tint', color, level, mode }]
            : [],
      };
    }
    case 24:
      changed = clickVoice(memory, n(0), n(1), n(2));
      break;
    case 26: {
      const bound = n(0);
      const value = bound < 2 ? 0 : state.random.draw(bound, 'ext_command:26');
      variables.setEv(4025, value);
      changed = true;
      break;
    }
    case 35:
      changed = keyed(memory, TIMED_GRANTS, n(0), n(3), [n(1), n(2)]);
      break;
    case 36:
      changed = keyed(
        memory,
        0x507ec0,
        n(0),
        n(2),
        [n(1)],
        (n(1) & 0xff) === 0,
      );
      break;
    default:
      return { kind: 'fault', reason: `Unsupported extension ${sub}` };
  }
  return { kind: 'complete', changed };
}
