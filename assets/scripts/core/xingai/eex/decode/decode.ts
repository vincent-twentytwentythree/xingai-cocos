import type { GbkCodec } from '../../state/memory/gbk';
import { EV_COUNT } from '../../state/records/layout';
import {
  parseExtension,
  SPECIAL_FUNCTION_COUNT,
  type EexExtension,
  type EexNumber,
} from './extension';
import { EEX_OPCODES } from './opcodes';

export type EexKind = 'story' | 'battle';
export type EexArgument = EexNumber | string | readonly EexArgument[];

export interface EexTarget {
  readonly scene: number;
  readonly section: number;
  readonly index: number;
  readonly off: number;
}

export interface EexInstruction {
  readonly op: number;
  readonly name: string;
  readonly args: readonly EexArgument[];
  readonly off: number;
  readonly cond?: EexInstruction;
  /** First body instruction after the child END. */
  readonly end?: number;
  readonly end_off?: number;
  readonly ext?: EexExtension;
  readonly target?: EexTarget;
}

export interface EexSection {
  readonly index: number;
  readonly offset: number;
  readonly title: string | null;
  readonly body_off: number;
  readonly body_end: number;
  readonly conditions: readonly EexInstruction[];
  readonly body: readonly EexInstruction[];
}

export interface EexScene {
  readonly index: number;
  readonly offset: number;
  readonly sections: readonly EexSection[];
}

export interface EexDocument {
  readonly id: string;
  readonly file: string;
  readonly kind: EexKind;
  readonly scenario_index: number;
  readonly version: readonly [1, 2];
  readonly tlv: readonly [];
  readonly scenes: readonly EexScene[];
}

export class EexDecodeError extends Error {
  constructor(
    readonly id: string,
    readonly path: string,
    reason: string,
  ) {
    super(`${id} ${path}: ${reason}`);
    this.name = 'EexDecodeError';
  }
}

type JsonObject = Record<string, unknown>;
type Fail = (path: string, reason: string) => never;

interface Block {
  readonly end: number;
  readonly endOffset: number;
}

function object(value: unknown, path: string, fail: Fail): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(path, 'expected an object');
  }
  return value as JsonObject;
}

function list(value: unknown, path: string, fail: Fail): readonly unknown[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  return value;
}

function integer(
  value: unknown,
  min: number,
  max: number,
  path: string,
  fail: Fail,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(path, `expected an integer in [${min}, ${max}]`);
  }
  return value;
}

function sameNumber(value: unknown, expected: EexNumber): boolean {
  if (typeof expected === 'number') return value === expected;
  if (value === null || typeof value !== 'object') return false;
  const variable = value as JsonObject;
  return (
    variable.var === expected.var &&
    variable.neg === expected.neg &&
    Object.keys(variable).length === (expected.neg ? 2 : 1)
  );
}

class Decoder {
  readonly #jumps: { readonly target: EexTarget; readonly path: string }[] = [];

  constructor(
    readonly id: string,
    readonly gbk: GbkCodec,
  ) {}

  readonly fail: Fail = (path, reason) => {
    throw new EexDecodeError(this.id, path, reason);
  };

  document(value: unknown): EexDocument {
    const fail: Fail = this.fail;
    if (this.id.length !== 5 || !/^[RS]_\d{3}$/.test(this.id)) {
      fail('identity', 'expected an R_### or S_### scenario ID');
    }
    const source = object(value, 'document', fail);
    const kind = this.id[0] === 'R' ? 'story' : 'battle';
    const file = `${this.id}.eex`;
    const scenarioIndex =
      Number(this.id.slice(2)) * 2 + Number(kind === 'battle');
    if (source.file !== file) fail('file', `expected ${file}`);
    if (source.kind !== kind) fail('kind', `expected ${kind}`);
    if (source.scenario_index !== scenarioIndex) {
      fail('scenario_index', `expected runtime index ${scenarioIndex}`);
    }
    const version = list(source.version, 'version', fail);
    if (version.length !== 2 || version[0] !== 1 || version[1] !== 2) {
      fail('version', 'expected converter version 1.2');
    }
    if (list(source.tlv, 'tlv', fail).length !== 0)
      fail('tlv', 'expected an empty TLV list');
    const scenes = list(source.scenes, 'scenes', fail);
    if (scenes.length === 0) fail('scenes', 'expected a scene offset table');
    let offset = 10 + 4 * scenes.length;
    const decoded = scenes.map((scene, index): EexScene => {
      const path = `scenes[${index}]`;
      const item = object(scene, path, fail);
      if (item.index !== index)
        fail(`${path}.index`, `expected scene index ${index}`);
      if (item.offset !== offset)
        fail(`${path}.offset`, `expected byte offset ${offset}`);
      const start = offset;
      offset += 2;
      const sections = list(item.sections, `${path}.sections`, fail);
      if (sections.length > 0xffff)
        fail(`${path}.sections`, 'section count exceeds 16-bit width');
      const decodedSections = sections.map((section, part) => {
        const decodedSection = this.section(
          section,
          part,
          offset,
          `${path}.sections[${part}]`,
        );
        offset = decodedSection.body_end;
        return decodedSection;
      });
      return { index, offset: start, sections: decodedSections };
    });
    for (const { target, path } of this.#jumps) {
      const destination =
        decoded[target.scene]?.sections[target.section]?.body[target.index];
      if (!destination || destination.off !== target.off) {
        fail(
          path,
          `target byte ${target.off} does not match the destination body instruction`,
        );
      }
    }
    return {
      id: this.id,
      file,
      kind,
      scenario_index: scenarioIndex,
      version: [1, 2],
      tlv: [],
      scenes: decoded,
    };
  }

  section(
    value: unknown,
    index: number,
    offset: number,
    path: string,
  ): EexSection {
    const fail: Fail = this.fail;
    const source = object(value, path, fail);
    if (source.index !== index)
      fail(`${path}.index`, `expected section index ${index}`);
    if (source.offset !== offset)
      fail(`${path}.offset`, `expected byte offset ${offset}`);
    let cursor = offset + 2;
    const conditions = list(source.conditions, `${path}.conditions`, fail);
    if (!conditions.length)
      fail(`${path}.conditions`, 'expected a terminating END');
    const decodedConditions = conditions.map((value, pc) => {
      const at = `${path}.conditions[${pc}]`;
      const { instruction, next } = this.instruction(value, cursor, at, false);
      if ((instruction.op === 0) !== (pc === conditions.length - 1)) {
        fail(at, 'section condition END must be the final instruction');
      }
      cursor = next;
      return instruction;
    });
    const first = decodedConditions[0];
    const title = first.op === 2 ? (first.args[0] as string) : null;
    if (source.title !== title)
      fail(`${path}.title`, 'expected the leading comment or null');

    const bodyOffset = cursor + 2;
    if (source.body_off !== bodyOffset)
      fail(`${path}.body_off`, `expected byte offset ${bodyOffset}`);
    const bodyEnd = integer(
      source.body_end,
      bodyOffset + 2,
      Math.min(0xffffffff, offset + 2 + 0xffff),
      `${path}.body_end`,
      fail,
    );
    const body = list(source.body, `${path}.body`, fail);
    if (!body.length) fail(`${path}.body`, 'expected a terminating END');
    const blocks: Block[] = [{ end: body.length, endOffset: bodyEnd }];
    cursor = bodyOffset;
    const decodedBody = body.map((value, pc) => {
      const at = `${path}.body[${pc}]`;
      const block = blocks[blocks.length - 1];
      const { instruction, next } = this.instruction(value, cursor, at, true);
      cursor = next;
      if (instruction.cond) {
        const end = integer(
          instruction.end,
          pc + 2,
          block.end - 1,
          `${at}.end`,
          fail,
        );
        const endOffset = integer(
          instruction.end_off,
          cursor + 2,
          block.endOffset - 2,
          `${at}.end_off`,
          fail,
        );
        blocks.push({ end, endOffset });
      }
      if (instruction.op === 0) {
        if (pc + 1 !== block.end)
          fail(at, 'END precedes the declared block boundary');
        if (cursor !== block.endOffset)
          fail(at, `block ends at byte ${cursor}, expected ${block.endOffset}`);
        blocks.pop();
      } else if (pc + 1 === block.end || cursor >= block.endOffset) {
        fail(at, 'expected END at the declared block boundary');
      }
      return instruction;
    });
    return {
      index,
      offset,
      title,
      body_off: bodyOffset,
      body_end: bodyEnd,
      conditions: decodedConditions,
      body: decodedBody,
    };
  }

  instruction(
    value: unknown,
    off: number,
    path: string,
    allowIf: boolean,
  ): {
    instruction: EexInstruction;
    next: number;
  } {
    const fail: Fail = this.fail;
    const source = object(value, path, fail);
    const op = integer(
      source.op,
      0,
      EEX_OPCODES.length - 1,
      `${path}.op`,
      fail,
    );
    const spec = EEX_OPCODES[op];
    if (source.name !== spec.name)
      fail(`${path}.name`, `expected opcode name ${spec.name}`);
    if (
      (source.off !== undefined || op === 1 || op === 0x76) &&
      source.off !== off
    ) {
      fail(`${path}.off`, `expected byte offset ${off}`);
    }
    const rawArgs = list(source.args, `${path}.args`, fail);
    let next = off + 2;
    const tagged = (value: unknown, tag: number, at: string): EexArgument => {
      if (tag === 5) {
        if (typeof value !== 'string' || value.includes('\0'))
          fail(at, 'expected a GBK string without NUL');
        const bytes = this.gbk.encode(value);
        if (this.gbk.decode(bytes) !== value) {
          fail(
            at,
            'string contains characters outside the GBK source encoding',
          );
        }
        next += bytes.length + 3;
        return value;
      }
      next += tag === 4 ? 6 : 4;
      const indirect = tag === 2 || tag === 0x38 || tag === 0x39;
      const intIndirect = tag === 4 && op <= 0x6d;
      if ((indirect || intIndirect) && typeof value === 'object') {
        const ev = object(value, at, fail);
        if (Object.keys(ev).length !== 1)
          fail(at, 'expected an EV reference with one var field');
        return {
          var: integer(
            ev.var,
            intIndirect ? 1 : 0,
            EV_COUNT - 1,
            `${at}.var`,
            fail,
          ),
        };
      }
      if (op === 0x76) return integer(value, -0x80000000, 0x7fffffff, at, fail);
      const max = intIndirect ? 0x7fffffff : tag === 4 ? 0xffffffff : 0xffff;
      const number = integer(value, 0, max, at, fail);
      if (indirect && number >= 0xefff && number < 0xffff) {
        fail(at, 'encoded indirect operand must use a var reference');
      }
      return number;
    };
    const tuple = (args: readonly unknown[], at: string) => {
      if (args.length !== spec.tags.length)
        fail(at, `expected ${spec.tags.length} operands`);
      return args.map((arg, i) => tagged(arg, spec.tags[i], `${at}[${i}]`));
    };

    let args: readonly EexArgument[];
    if (op === 5) {
      if (rawArgs.length !== 2) fail(`${path}.args`, 'expected two flag lists');
      args = rawArgs.map((group, i) => {
        const at = `${path}.args[${i}]`;
        const flags = list(group, at, fail);
        if (flags.length > 0xffff) fail(at, 'flag count exceeds 16-bit width');
        next += 4 + 2 * flags.length;
        return flags.map((flag, n) =>
          integer(flag, 0, 0xffff, `${at}[${n}]`, fail),
        );
      });
    } else if (spec.repeat !== undefined) {
      if (rawArgs.length !== spec.repeat)
        fail(`${path}.args`, `expected ${spec.repeat} deployment rows`);
      args = rawArgs.map((row, i) => {
        const at = `${path}.args[${i}]`;
        return tuple(list(row, at, fail), at);
      });
    } else {
      args = tuple(rawArgs, `${path}.args`);
    }

    const instruction = { op, name: spec.name, args, off };
    for (const field of ['cond', 'end', 'end_off', 'target', 'ext'] as const) {
      const owner =
        field === 'target'
          ? op === 0x76
          : field === 'ext'
            ? op === 0x72 || op === 0x7b
            : op === 1;
      if (!owner && field in source)
        fail(`${path}.${field}`, 'unexpected field for this opcode');
    }
    if (op === 1) {
      if (!allowIf) fail(path, 'IF cannot appear in a condition');
      const cond = this.instruction(source.cond, next, `${path}.cond`, false);
      if (cond.instruction.op === 0)
        fail(`${path}.cond`, 'END cannot be an IF operand');
      const end = integer(source.end, 0, 0xffffffff, `${path}.end`, fail);
      const end_off = integer(
        source.end_off,
        0,
        0xffffffff,
        `${path}.end_off`,
        fail,
      );
      return {
        instruction: { ...instruction, cond: cond.instruction, end, end_off },
        next: cond.next + 2,
      };
    }
    if (op === 0x76) {
      const at = `${path}.target`;
      const rawTarget = object(source.target, at, fail);
      const target: EexTarget = {
        scene: integer(rawTarget.scene, 0, 0xffffffff, `${at}.scene`, fail),
        section: integer(rawTarget.section, 0, 0xffff, `${at}.section`, fail),
        index: integer(rawTarget.index, 0, 0xffff, `${at}.index`, fail),
        off: integer(rawTarget.off, 0, 0xffffffff, `${at}.off`, fail),
      };
      if (target.off !== next + (args[0] as number)) {
        fail(
          `${at}.off`,
          'target offset disagrees with the relative goto operand',
        );
      }
      this.#jumps.push({ target, path: at });
      return { instruction: { ...instruction, target }, next };
    }
    if (op === 0x71) {
      integer(args[0], 0, SPECIAL_FUNCTION_COUNT - 1, `${path}.args[0]`, fail);
    }
    if (op === 0x72 || op === 0x7b) {
      const at = `${path}.ext`;
      const ext = parseExtension(
        op,
        args[0] as number,
        args[1] as string,
        this.gbk,
        (reason) => fail(at, reason),
      );
      const sourceExt = object(source.ext, at, fail);
      if (sourceExt.sub !== ext.sub || sourceExt.fn !== ext.fn) {
        fail(at, 'extension subcommand or name disagrees with opcode operands');
      }
      const nums = sourceExt.nums;
      if (
        ext.nums === null
          ? nums !== null
          : !Array.isArray(nums) ||
            nums.length !== ext.nums.length ||
            ext.nums.some((expected, i) => !sameNumber(nums[i], expected))
      ) {
        fail(`${at}.nums`, 'extension numbers disagree with the raw operand');
      }
      if (sourceExt.text !== ext.text)
        fail(`${at}.text`, 'extension text disagrees with the raw operand');
      return { instruction: { ...instruction, ext }, next };
    }
    return { instruction, next };
  }
}

/** Decode parsed scenario JSON against the identity selected by the content index. */
export function decodeEex(
  id: string,
  document: unknown,
  gbk: GbkCodec,
): EexDocument {
  return new Decoder(id, gbk).document(document);
}
