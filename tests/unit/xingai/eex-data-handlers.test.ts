import { describe, expect, it } from 'vitest';
import type {
  EexDocument,
  EexInstruction,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import { eexDataHandler } from '../../../assets/scripts/core/xingai/eex/handlers/data';
import { readEexInteger } from '../../../assets/scripts/core/xingai/eex/handlers/operands';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  EV,
  FLAGS,
  PT,
} from '../../../assets/scripts/core/xingai/state/records/layout';

function campaign() {
  return new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
}
const args = (
  op: number,
  ...values: EexInstruction['args']
): EexInstruction => ({
  op,
  name: EEX_OPCODES[op].name,
  args: values,
  off: 22,
});
function execute(game: CampaignState, instruction: EexInstruction) {
  return eexDataHandler(instruction)!.execute(game, {
    instruction,
    site: {
      file: 'R_001.eex',
      scenarioIndex: 2,
      scenarioKind: 'story',
      activeScene: 0,
      scene: 0,
      section: 0,
      pc: 0,
      block: 'body',
      depth: 0,
      offset: 22,
      opcode: instruction.op,
      operation: instruction.name,
    },
  });
}
const operate = (game: CampaignState, ...operands: number[]) =>
  execute(game, args(0x77, ...operands));
const compare = (game: CampaignState, ...operands: number[]) =>
  execute(game, args(0x79, ...operands));

function script(
  instructions: readonly EexInstruction[],
  conditions: readonly EexInstruction[] = [],
): EexDocument {
  const end = args(0);
  return {
    id: 'R_001',
    file: 'R_001.eex',
    kind: 'story',
    scenario_index: 2,
    version: [1, 2],
    tlv: [],
    scenes: [
      {
        index: 0,
        offset: 14,
        sections: [
          {
            index: 0,
            offset: 16,
            body_off: 22,
            body_end: 30,
            title: null,
            conditions: [...conditions, end],
            body: [...instructions, end],
          },
        ],
      },
    ],
  };
}
const machine = (document: EexDocument) =>
  new EexMachine<CampaignState>(document, { handler: eexDataHandler });

describe('EEX data handlers', () => {
  it('preserves unsigned operands and applies signed views after EV resolution', () => {
    const { variables } = campaign();
    variables.setEv(23, 0xf81280fe);
    const indirect = { var: 23 };
    expect(readEexInteger(variables, indirect)).toBe(0xf81280fe);
    expect(readEexInteger(variables, indirect, 'u8')).toBe(254);
    expect(readEexInteger(variables, indirect, 'i8')).toBe(-2);
    expect(readEexInteger(variables, indirect, 'u16')).toBe(0x80fe);
    expect(readEexInteger(variables, indirect, 'i16')).toBe(-32514);
    expect(readEexInteger(variables, indirect, 'i32')).toBe(
      0xf81280fe - 0x100000000,
    );
    expect(readEexInteger(variables, -1, 'u32')).toBe(0xffffffff);
    expect(readEexInteger(variables, { var: 23, neg: true })).toBe(-0xf81280fe);
    expect(readEexInteger(variables, undefined)).toBe(0);
    expect(readEexInteger(variables, 'caption')).toBe(0);
    expect(() => readEexInteger(variables, [1])).toThrow('Expected a scalar');
  });

  it('sets low-word flag indices and tests required-set and required-clear lists', () => {
    const game = campaign();
    game.variables.setEv(4, 0x12340007);
    expect(execute(game, args(0x0b, { var: 4 }, 1))).toEqual({
      kind: 'complete',
      changed: true,
    });
    expect(execute(game, args(0x0b, 0x10007, 1))).toEqual({
      kind: 'complete',
      changed: false,
    });
    expect(game.memory.r8(FLAGS)).toBe(1);
    expect(execute(game, args(0x05, [7], [0]))).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(execute(game, args(0x05, [0], [7]))).toEqual({
      kind: 'complete',
      test: false,
    });
    expect(execute(game, args(0x05, [7], [7]))).toEqual({
      kind: 'complete',
      test: false,
    });
    expect(execute(game, args(0x05, [], []))).toEqual({
      kind: 'complete',
      test: true,
    });
    execute(game, args(0x0b, 7, 0));
    expect(game.variables.flag(7)).toBe(false);
  });

  it('clears the source local ranges and expires only temporary skill grants', () => {
    const game = campaign();
    const { memory, variables } = game;
    variables.setFlag(0, true);
    variables.setFlag(255, true);
    variables.setFlag(256, true);
    memory.w8(0x501b00, 7);
    memory.w8(0x501fff, 8);
    memory.w8(0x502000, 9);
    memory.w32(0x501aac, 0xffffffff);
    memory.w32(0x501ab0, 0x12345678);
    memory.w8(0x510c7f, 10);
    memory.w8(0x510c80, 11);
    memory.write(
      0x512dc0,
      Uint8Array.of(
        0xff,
        5,
        7,
        1,
        2,
        0,
        9,
        100,
        3,
        0,
        8,
        99,
        4,
        0,
        0xff,
        6,
        1,
        255,
        2,
        0,
        0xff,
        0xff,
      ),
    );
    expect(execute(game, args(0x0a))).toEqual({
      kind: 'complete',
      changed: true,
    });
    expect([
      variables.flag(0),
      variables.flag(255),
      variables.flag(256),
    ]).toEqual([false, false, true]);
    expect([
      memory.r8(0x501b00),
      memory.r8(0x501fff),
      memory.r8(0x502000),
    ]).toEqual([0, 0, 9]);
    expect([memory.r32(0x501aac), memory.r32(0x501ab0)]).toEqual([
      0, 0x12345678,
    ]);
    expect([memory.r8(0x510c7f), memory.r8(0x510c80)]).toEqual([0, 11]);
    expect([...memory.slice(0x512dc0, 22)]).toEqual([
      0xff, 5, 9, 100, 3, 0, 0xff, 6, 1, 255, 2, 0, 0xff, 0xff, 0, 0, 0, 0, 0,
      0, 0, 0,
    ]);
    expect(execute(game, args(0x0a))).toEqual({
      kind: 'complete',
      changed: false,
    });
  });

  it('wraps subtraction and addition within the selected width and preserves the upper EV bytes', () => {
    const game = campaign();
    const { variables } = game;
    variables.setEv(10, 0x123456ff);
    variables.setEv(4076, 0x101);
    operate(game, 2, 10, 0, 0, 1);
    expect(variables.ev(10)).toBe(0x12345600);
    operate(game, 2, 10, 1, 0, 1);
    expect(variables.ev(10)).toBe(0x123456ff);
    variables.setEv(10, 0x1234ffff);
    variables.setEv(4076, 2);
    operate(game, 2, 10, 0, 0, 2);
    expect(variables.ev(10)).toBe(0x12340001);
    variables.setEv(4076, 0);
    operate(game, 2, 10, 2, 0, 0);
    operate(game, 2, 10, 1, 0, 1);
    expect(variables.ev(10)).toBe(0xffffffff);
    expect(operate(game, 2, 10, 2, 0, 0xffffffff)).toEqual({
      kind: 'complete',
      changed: false,
    });
  });

  it('resolves all six source forms and uses full-width transfers for PT records and address operands', () => {
    const game = campaign();
    const { variables, memory } = game;
    const pointer = 0x2023400;
    variables.setEv(4076, 1);
    variables.setPt(3, pointer);
    variables.setEv(17, 0xaabbccdd);
    memory.w32(pointer, 0x11223344);
    operate(game, 1, 4, 2, 0, 0x12345678);
    expect(variables.pt(4)).toBe(0x12345678);
    operate(game, 2, 10, 2, 1, 3);
    expect(variables.ev(10)).toBe(0x44);
    operate(game, 2, 10, 2, 2, 3);
    expect(variables.ev(10)).toBe(pointer);
    operate(game, 2, 10, 2, 3, 3);
    expect(variables.ev(10)).toBe(PT + 12);
    operate(game, 2, 10, 2, 4, 17);
    expect(variables.ev(10)).toBe(0xaabbccdd);
    operate(game, 2, 10, 2, 5, 17);
    expect(variables.ev(10)).toBe(EV + 17 * 4);
    operate(game, 0, 3, 2, 4, 17);
    expect(memory.r32(pointer)).toBe(0xaabbccdd);
  });

  it('uses full unsigned operands for multiply, divide, percent and modulo before the width-limited store', () => {
    const game = campaign();
    const { variables } = game;
    variables.setEv(1, 0xfc123456);
    operate(game, 2, 1, 3, 0, 0x8f123457);
    expect(variables.ev(1)).toBe(0x14dd413a);
    variables.setEv(1, 0xffffffff);
    operate(game, 2, 1, 4, 0, 2);
    expect(variables.ev(1)).toBe(0x7fffffff);
    variables.setEv(1, 0xffffffff);
    operate(game, 2, 1, 5, 0, 2);
    expect(variables.ev(1)).toBe(42_949_672);
    variables.setEv(1, 19);
    operate(game, 2, 1, 6, 0, 4);
    expect(variables.ev(1)).toBe(3);
    variables.setEv(1, 19);
    operate(game, 2, 1, 0x106, 0, 4);
    expect(variables.ev(1)).toBe(4);
    variables.setEv(1, 0x102);
    variables.setEv(4076, 1);
    operate(game, 2, 1, 4, 0, 2);
    expect(variables.ev(1)).toBe(0x181);
  });

  it('journals patch metadata only for writes through the patch pointer range', () => {
    const game = campaign();
    const { memory, variables } = game;
    const pointer = 0x2023400;
    const original = 0x5068c8 + 4 * 200;
    const latest = 0x506464 + 4 * 200;
    const width = 0x506f84 + 200;
    memory.w32(pointer, 0xaabbccdd);
    variables.setEv(4076, 2);
    variables.setPt(200, pointer);
    variables.setPt(199, pointer);
    operate(game, 0, 199, 2, 0, 0x1234);
    expect(memory.r32(latest - 4)).toBe(0);
    operate(game, 0, 200, 2, 0, 0x5555);
    expect([
      memory.r32(pointer),
      memory.r32(latest),
      memory.r32(original),
      memory.r8(width),
    ]).toEqual([0xaabb5555, 0xaabb5555, 0xaabb1234, 2]);
    operate(game, 0, 200, 2, 0, 0x6789);
    expect(memory.r32(original)).toBe(0xaabb1234);
    expect(memory.r32(latest)).toBe(0xaabb6789);
  });

  it('masks dereference tests by width, compares unsigned values and implements all six comparison outcomes', () => {
    const game = campaign();
    const { memory, variables } = game;
    variables.setPt(0, 0x2023400);
    variables.setEv(2, 0xffffffff);
    variables.setEv(4076, 2);
    memory.w32(0x2023400, 0xabcdef01);
    expect(compare(game, 1, 0, 0, 0, 0xef01)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 2, 0, 0, 0, 0x2023400)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 3, 0, 0, 0, PT)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 4, 2, 5, 0, 1)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 5, 2, 0, 0, EV + 8)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 1, 481, 0, 0, 481)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(compare(game, 4, 4096, 0, 0, 4096)).toEqual({
      kind: 'complete',
      test: true,
    });
    expect(
      [0, 1, 2, 3, 4, 5].map((mode) => compare(game, 0, 5, mode, 0, 5)),
    ).toEqual(
      [true, true, true, false, false, false].map((test) => ({
        kind: 'complete',
        test,
      })),
    );
  });

  it('dispatches through the machine and reports bounds and zero-divisor faults before mutation', () => {
    const game = campaign();
    game.variables.setFlag(3, true);
    const generation = 4;
    const good = machine(
      script([args(0x77, 2, 1, 2, 0, 9)], [args(0x05, [3], [])]),
    );
    expect(
      good.advance(game, good.start(generation), { generation }),
    ).toMatchObject({ kind: 'finish' });
    expect(game.variables.ev(1)).toBe(9);

    for (const bad of [
      args(0x77, 2, 1, 4, 0, 0),
      args(0x77, 2, 1, 2, 4, 4096),
      args(0x77, 0, 481, 2, 0, 7),
    ]) {
      const vm = machine(script([bad]));
      expect(
        vm.advance(game, vm.start(generation), { generation }),
      ).toMatchObject({
        kind: 'fault',
        fault: {
          code: 'handler-fault',
          site: { opcode: 0x77, operation: 'int_var_op' },
        },
      });
      expect(game.variables.ev(1)).toBe(9);
    }
    expect(eexDataHandler(args(0x78))).toBeUndefined();
  });
});
