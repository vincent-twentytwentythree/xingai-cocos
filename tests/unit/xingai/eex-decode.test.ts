import { describe, expect, it } from 'vitest';
import {
  decodeEex,
  EexDecodeError,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EexHandlerInventory } from '../../../assets/scripts/core/xingai/eex/decode/inventory';
import {
  GbkCodec,
  GBK_TABLE_SIZE,
} from '../../../assets/scripts/core/xingai/state/memory/gbk';

const mapping = new Uint8Array(GBK_TABLE_SIZE);
// Synthetic GBK entry for the multibyte fixture.
new DataView(mapping.buffer).setUint16(0, '中'.charCodeAt(0), true);
const gbk = new GbkCodec(mapping);
const END = { op: 0, name: 'end', args: [] };

function section(
  index: number,
  offset: number,
  body: unknown[],
  length: number,
) {
  const body_off = offset + 6;
  return {
    index,
    offset,
    title: null as string | null,
    body_off,
    body_end: body_off + length,
    conditions: [END] as unknown[],
    body,
  };
}

function fixture(...sections: ReturnType<typeof section>[]) {
  return {
    file: 'S_003.eex',
    kind: 'battle',
    scenario_index: 7,
    version: [1, 2],
    tlv: [],
    scenes: [{ index: 0, offset: 14, sections }],
  };
}

function read(document: unknown) {
  return decodeEex('S_003', document, gbk);
}

function checkBody(instruction: unknown, length: number) {
  return read(fixture(section(0, 16, [instruction, END], length + 2))).scenes[0]
    .sections[0].body[0];
}

function nested() {
  const branch = {
    op: 1,
    name: 'if',
    args: [],
    off: 22,
    cond: { op: 2, name: 'comment', args: ['中'] },
    end: 4,
    end_off: 43,
  };
  const otherwise = {
    op: 1,
    name: 'if',
    args: [],
    off: 33,
    cond: { op: 3, name: 'else', args: [] },
    end: 3,
    end_off: 41,
  };
  return { branch, otherwise };
}

function jump() {
  const transfer = {
    op: 0x76,
    name: 'goto',
    args: [8],
    off: 22,
    target: { scene: 0, section: 1, index: 0, off: 38 },
  };
  return { transfer, destination: section(1, 32, [END], 2) };
}

describe('EEX decoder', () => {
  it('recovers GBK offsets through nested IF and ELSE and records each context', () => {
    const { branch, otherwise } = nested();
    const decoded = read(
      fixture(section(0, 16, [branch, otherwise, END, END, END], 23)),
    );
    const { body } = decoded.scenes[0].sections[0];
    expect(body.map(({ off }) => off)).toEqual([22, 33, 39, 41, 43]);
    expect(body[0].cond?.off).toBe(24);
    expect(body[1].cond?.off).toBe(35);
    const register = new EexHandlerInventory();
    register.add(decoded);
    expect(register.report().opcodes[0].contexts).toEqual({
      'battle:section-condition': 1,
      'battle:nested-body': 2,
      'battle:body': 1,
    });
    expect(register.report().opcodes[3].first).toMatchObject({
      context: 'if-condition',
      depth: 1,
      off: 35,
    });
    expect(() => register.add(decoded)).toThrow('Duplicate EEX document');
  });

  it('validates a cross-section goto into an instruction without source offset metadata', () => {
    const { transfer, destination } = jump();
    const input = fixture(section(0, 16, [transfer, END], 10), destination);
    const decoded = read(input);
    expect(decoded.scenes[0].sections[0].body[0].target).toEqual(
      transfer.target,
    );
    expect(decoded.scenes[0].sections[1].body[0].off).toBe(38);

    transfer.target.index = 1;
    expect(() => read(input)).toThrow(
      'target byte 38 does not match the destination body instruction',
    );
    transfer.target.index = 0;
    transfer.target.off = 39;
    expect(() => read(input)).toThrow(
      'target offset disagrees with the relative goto operand',
    );
    transfer.args[0] = 9;
    expect(() => read(input)).toThrow(
      'target byte 39 does not match the destination body instruction',
    );
  });

  it('accepts signed backward relative addresses', () => {
    const transfer = {
      op: 0x76,
      name: 'goto',
      off: 28,
      args: [-14],
      target: { scene: 0, section: 0, index: 0, off: 22 },
    };
    const body = [{ op: 2, name: 'comment', args: ['x'] }, transfer, END];
    expect(
      read(fixture(section(0, 16, body, 16))).scenes[0].sections[0].body[1]
        .target?.off,
    ).toBe(22);
  });

  it('rejects malformed conditions, block indices and block byte offsets', () => {
    const { branch, otherwise } = nested();
    const contents = section(0, 16, [branch, otherwise, END, END, END], 23);
    const document = fixture(contents);
    expect(() =>
      read(fixture({ ...contents, conditions: [{ ...branch, off: 18 }, END] })),
    ).toThrow('IF cannot appear in a condition');
    expect(() =>
      read(fixture({ ...contents, conditions: [END, END] })),
    ).toThrow('section condition END must be the final instruction');
    expect(() =>
      read(
        fixture({
          ...contents,
          body: [{ ...branch, cond: END }, otherwise, END, END, END],
        }),
      ),
    ).toThrow('END cannot be an IF operand');
    otherwise.end = 4;
    expect(() => read(document)).toThrow('body[1].end: expected an integer');
    otherwise.end = 3;
    otherwise.end_off = 42;
    expect(() => read(document)).toThrow(
      'body[1].end_off: expected an integer',
    );
    otherwise.end_off = 41;
    branch.end_off = 44;
    expect(() => read(document)).toThrow(
      'body[0].end_off: expected an integer',
    );
    expect(() => read(fixture({ ...contents, body_off: 21 }))).toThrow(
      'body_off: expected byte offset 22',
    );
    expect(() => read(fixture({ ...contents, body: [] }))).toThrow(
      'expected a terminating END',
    );
    expect(() => read(fixture({ ...contents, title: 'changed' }))).toThrow(
      'title: expected the leading comment or null',
    );
  });

  it.each([
    ['file', 'S_004.eex'],
    ['kind', 'story'],
    ['scenario_index', 6],
    ['version', [1, 3]],
    ['tlv', [{ type: 1 }]],
  ])('rejects corrupt %s with scenario and field context', (key, value) => {
    expect(() =>
      read({ ...fixture(section(0, 16, [END], 2)), [key]: value }),
    ).toThrow(new RegExp(`S_003 ${key}:`));
  });

  it('checks opcode-specific argument widths and indirect operands', () => {
    const narrow = {
      op: 0x5e,
      name: 'test_action_pair',
      args: [{ var: 4095 }, 0xffff],
    };
    expect(checkBody(narrow, 10).args).toEqual(narrow.args);
    expect(() =>
      checkBody({ ...narrow, args: [{ var: 4096 }, 0xffff] }, 10),
    ).toThrow('.var');
    expect(() => checkBody({ ...narrow, args: [0x10000, 0] }, 10)).toThrow(
      '65535',
    );
    expect(() => checkBody({ ...narrow, args: [0xefff, 0] }, 10)).toThrow(
      'must use a var reference',
    );
    const early = {
      op: 0x6b,
      name: 'op_6b',
      args: [{ var: 1 }, 0x7fffffff, 0, 0],
    };
    expect(checkBody(early, 22).args).toEqual(early.args);
    expect(() => checkBody({ ...early, args: [-1, 0, 0, 0] }, 22)).toThrow(
      '2147483647',
    );
    const late = { op: 0x6e, name: 'test_random', args: [0xffffffff] };
    expect(checkBody(late, 8).args).toEqual(late.args);
    expect(() => checkBody({ ...late, args: [0x100000000] }, 8)).toThrow(
      '4294967295',
    );
    expect(() => checkBody({ ...late, args: [{ var: 1 }] }, 8)).toThrow(
      EexDecodeError,
    );
  });

  it('rejects unknown opcodes and mismatched names, arities and container shapes', () => {
    expect(() => checkBody({ ...END, op: 124 }, 2)).toThrow('body[0].op');
    expect(() => checkBody({ ...END, op: 3 }, 2)).toThrow(
      'expected opcode name else',
    );
    expect(() => checkBody({ op: 2, name: 'comment', args: [] }, 2)).toThrow(
      'expected 1 operands',
    );
    expect(() =>
      checkBody({ op: 2, name: 'comment', args: ['🙂'] }, 6),
    ).toThrow('outside the GBK source encoding');
    expect(() =>
      checkBody({ op: 5, name: 'test_flags', args: [[1]] }, 10),
    ).toThrow('expected two flag lists');
    expect(() =>
      checkBody({ op: 0x46, name: 'battle_allies', args: [] }, 2),
    ).toThrow('expected 20 deployment rows');
  });

  it('reconciles extension fields with raw byte separators, fixed fields and trailing text', () => {
    const raw = '-*5,\n7|9\n中';
    const ext = {
      sub: 5,
      fn: 'learn_skill',
      nums: [{ var: 5, neg: true }, 0, 7, 9],
      text: '中',
    };
    const instruction = { op: 0x72, name: 'ext_command', args: [5, raw], ext };
    expect(checkBody(instruction, 11 + raw.length + 1).ext).toEqual(ext);
    expect(() =>
      checkBody({ ...instruction, ext: { ...ext, text: 'changed' } }, 22),
    ).toThrow('extension text disagrees');
    expect(() =>
      checkBody({ ...instruction, ext: { ...ext, nums: [5, 0, 7, 9] } }, 22),
    ).toThrow('extension numbers disagree');
    expect(() =>
      checkBody({ ...instruction, ext: { ...ext, fn: 'changed' } }, 22),
    ).toThrow('extension subcommand or name disagrees');
    expect(() => checkBody({ ...instruction, args: [37, raw] }, 22)).toThrow(
      'unknown extension subcommand 37',
    );
    const extra = '1\n2\n3\n4\n5';
    expect(
      checkBody(
        {
          op: 0x72,
          name: 'ext_command',
          args: [6, extra],
          ext: { sub: 6, fn: 'learn_special', nums: [1, 2, 3, 4], text: '5' },
        },
        11 + extra.length,
      ).ext?.text,
    ).toBe('5');
  });

  it('validates unused extension test and special function selectors', () => {
    const ext = { sub: 4, fn: 'phase_is', nums: [2], text: '' };
    const test = { op: 0x7b, name: 'test_ext_command', args: [4, '2'], ext };
    expect(checkBody(test, 12).ext).toEqual(ext);
    expect(() => checkBody({ ...test, args: [6, '2'] }, 12)).toThrow(
      'unknown extension subcommand 6',
    );
    const special = { op: 0x71, name: 'special_func', args: [5] };
    expect(checkBody(special, 8).args).toEqual([5]);
    expect(() => checkBody({ ...special, args: [6] }, 8)).toThrow(
      'expected an integer in [0, 5]',
    );
  });
});
