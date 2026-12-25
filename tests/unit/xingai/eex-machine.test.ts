import { describe, expect, it } from 'vitest';
import type {
  EexDocument,
  EexInstruction,
  EexTarget,
} from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import type {
  EexHandler,
  EexInvocation,
  EexReply,
} from '../../../assets/scripts/core/xingai/eex/machine/host';
import {
  EexMachine,
  type EexCursor,
  type EexStep,
} from '../../../assets/scripts/core/xingai/eex/machine/machine';

interface Protocol {
  readonly effect: string;
  readonly effectReply: boolean;
  readonly input: string;
  readonly inputReply: number;
  readonly continuation: string;
  readonly transition: 'title' | 'game-over';
}

interface State {
  readonly calls: string[];
}

type Handler = EexHandler<State, Protocol>;
type Execute = Handler['execute'];
type Resume = NonNullable<Handler['resume']>;

const go = { generation: 5 };
const ins = (
  op: number,
  off: number,
  ...args: EexInstruction['args']
): EexInstruction => ({
  op,
  name: EEX_OPCODES[op].name,
  args,
  off,
});
const end = (off: number) => ins(0, off);
const mark = (off: number, name: string) => ins(0x16, off, name);
const check = (off: number, flag: number) => ins(0x13, off, flag);
const branch = (
  off: number,
  cond: EexInstruction,
  end: number,
  end_off: number,
): EexInstruction => ({
  ...ins(1, off),
  cond,
  end,
  end_off,
});
const jump = (off: number, target: EexTarget): EexInstruction => ({
  ...ins(0x76, off, target.off - off - 8),
  target,
});
const section = (
  body: readonly EexInstruction[],
  conditions: readonly EexInstruction[] = [end(10)],
) => ({
  offset: 0,
  title: null,
  body_off: body[0].off,
  body_end: body[body.length - 1].off + 2,
  conditions,
  body,
});

function document(
  ...scenes: (readonly ReturnType<typeof section>[])[]
): EexDocument {
  return {
    id: 'S_003',
    file: 'S_003.eex',
    kind: 'battle',
    scenario_index: 7,
    version: [1, 2],
    tlv: [],
    scenes: scenes.map((sections, index) => ({
      index,
      offset: 0,
      sections: sections.map((item, index) => ({ ...item, index })),
    })),
  };
}

const complete = { kind: 'complete' } as const;

function testHost(
  script: EexDocument,
  execute: Execute = (state, invocation) => {
    const { instruction } = invocation;
    state.calls.push(String(instruction.args[0] ?? instruction.name));
    return instruction.op === 0x13
      ? { kind: 'complete', test: instruction.args[0] !== 0 }
      : complete;
  },
  resume?: Resume,
) {
  return new EexMachine<State, Protocol>(script, {
    handler: () => ({ execute, resume }),
  });
}

function untilBoundary(
  machine: EexMachine<State, Protocol>,
  state: State,
  startingCursor: EexCursor<Protocol>,
  budget = 1,
): EexStep<Protocol> {
  let cursor = startingCursor;
  for (let attempts = 0; attempts < 500; attempts++) {
    const step = machine.advance(state, cursor, { ...go, budget });
    if (step.kind !== 'yield' || step.reason !== 'budget') return step;
    cursor = step.cursor;
  }
  throw new Error('VM did not reach a polling boundary');
}

function state(): State {
  return { calls: [] };
}

describe('EEX machine control flow', () => {
  it('checks every section in order, short-circuits false conditions and runs the last qualifying section', () => {
    const script = document([
      section([mark(40, 'first'), end(50)], [check(20, 1), end(30)]),
      section([mark(80, 'second'), end(90)], [check(60, 2), end(70)]),
      section(
        [mark(140, 'third'), end(150)],
        [check(100, 0), check(110, 3), end(120)],
      ),
    ]);
    const machine = testHost(script);
    const campaign = state();
    const first = machine.advance(campaign, machine.start(go.generation), {
      ...go,
      budget: 1,
    });
    expect(first).toMatchObject({ kind: 'yield', reason: 'budget' });
    expect(campaign.calls).toEqual(['1']);
    const step = untilBoundary(machine, campaign, first.cursor);
    expect(step).toMatchObject({
      kind: 'yield',
      reason: 'poll-complete',
      cursor: { scene: 0 },
    });
    expect(campaign.calls).toEqual(['1', '2', '0', 'second']);
  });

  it('returns idle with a fresh poll and reports advancement through empty and linear scenes', () => {
    const active = state();
    const blocked = testHost(
      document([section([end(30)], [check(10, 0), end(20)])]),
    );
    const idle = blocked.advance(active, blocked.start(go.generation), go);
    expect(idle).toMatchObject({
      kind: 'yield',
      reason: 'idle',
      cursor: { phase: { kind: 'select', pc: 0 } },
    });
    const machine = testHost(
      document([], [section([end(30)])], [section([end(40)])]),
    );
    const empty = machine.advance(active, machine.start(go.generation), go);
    expect(empty).toMatchObject({
      kind: 'yield',
      reason: 'scene-advanced',
      previousScene: 0,
      ranBody: false,
    });
    const linear = machine.advance(active, empty.cursor, go);
    expect(linear).toMatchObject({
      kind: 'yield',
      reason: 'scene-advanced',
      previousScene: 1,
      ranBody: true,
    });
    expect(machine.advance(active, linear.cursor, go)).toMatchObject({
      kind: 'finish',
      reason: 'scenes-exhausted',
    });
  });

  it('maintains independent IF results per level and leaves the result unchanged across ELSE', () => {
    const body = [
      branch(20, check(22, 1), 5, 48),
      branch(30, check(32, 0), 4, 46),
      mark(40, 'skipped child'),
      end(44),
      end(46),
      branch(48, ins(3, 50), 8, 60),
      mark(54, 'skipped root else'),
      end(58),
      branch(60, check(62, 0), 11, 74),
      mark(70, 'skipped root if'),
      end(72),
      branch(74, ins(3, 76), 14, 88),
      mark(80, 'first else'),
      end(86),
      branch(88, ins(3, 90), 17, 100),
      mark(94, 'second else'),
      end(98),
      end(100),
    ];
    const machine = testHost(document([section(body)]));
    const campaign = state();
    expect(
      untilBoundary(machine, campaign, machine.start(go.generation)),
    ).toMatchObject({ kind: 'finish' });
    expect(campaign.calls).toEqual([
      '1',
      '0',
      '0',
      'first else',
      'second else',
    ]);
  });

  it('applies next-scene and scenario-end at the END of their own block', () => {
    const script = document(
      [
        section([
          branch(20, ins(2, 22, 'test'), 5, 60),
          ins(0x11, 32, 1),
          ins(0x0d, 40),
          mark(42, 'child after marks'),
          end(58),
          mark(60, 'parent'),
          end(70),
        ]),
      ],
      [section([end(80)])],
    );
    const machine = testHost(script);
    const campaign = state();
    const step = untilBoundary(machine, campaign, machine.start(go.generation));
    expect(step).toMatchObject({
      kind: 'yield',
      reason: 'scene-advanced',
      ranBody: true,
    });
    expect(campaign.calls).toEqual(['1', 'next_scene', 'child after marks']);

    const fileEnd = testHost(
      document(
        [
          section([
            branch(20, ins(2, 22, 'test'), 4, 60),
            ins(0x11, 32, 7),
            mark(42, 'child before finish'),
            end(58),
            mark(60, 'parent'),
            end(70),
          ]),
        ],
        [section([end(80)])],
      ),
    );
    expect(
      untilBoundary(fileEnd, campaign, fileEnd.start(go.generation)),
    ).toMatchObject({
      kind: 'finish',
      reason: 'scenario-end',
      cursor: { scene: 0 },
    });
    expect(campaign.calls.slice(-2)).toEqual(['7', 'child before finish']);
  });

  it.each([3, 0x0c])(
    'ends the section immediately on top-level opcode %i',
    (op) => {
      const machine = testHost(
        document([section([ins(op, 20), mark(22, 'skipped'), end(28)])]),
      );
      const campaign = state();
      const step = machine.advance(campaign, machine.start(go.generation), go);
      expect(step).toMatchObject({
        kind: 'yield',
        reason: 'poll-complete',
        cursor: { scene: 0 },
      });
      expect(campaign.calls).toEqual([]);
    },
  );

  it('keeps an in-block forward jump at depth and preserves pending flow at that level', () => {
    const body = [
      branch(20, ins(2, 22, 'test'), 6, 68),
      ins(0x0d, 34),
      jump(36, { scene: 0, section: 0, index: 4, off: 54 }),
      mark(44, 'skipped'),
      mark(54, 'landed'),
      end(66),
      mark(68, 'skipped parent'),
      end(80),
    ];
    const machine = testHost(document([section(body)], [section([end(90)])]));
    const campaign = state();
    expect(
      untilBoundary(machine, campaign, machine.start(go.generation)),
    ).toMatchObject({ kind: 'yield', reason: 'scene-advanced' });
    expect(campaign.calls).toEqual(['next_scene', 'landed']);
  });

  it('pops only the current level when jumping beyond its end and drops its pending flags', () => {
    const body = [
      branch(20, ins(2, 22, 'test'), 7, 90),
      branch(34, ins(2, 36, 'test'), 5, 66),
      ins(0x0d, 48),
      jump(50, { scene: 0, section: 0, index: 5, off: 66 }),
      end(64),
      mark(66, 'outer continued'),
      end(88),
      end(90),
    ];
    const campaign = state();
    const machine = testHost(
      document([section(body), section([end(130)], [check(110, 0), end(120)])]),
      (s, invocation) => {
        s.calls.push(
          `${invocation.site.depth}:${invocation.instruction.args[0] ?? invocation.instruction.name}`,
        );
        return { kind: 'complete', test: invocation.instruction.args[0] !== 0 };
      },
    );
    expect(
      untilBoundary(machine, campaign, machine.start(go.generation)),
    ).toMatchObject({ kind: 'yield', reason: 'poll-complete' });
    expect(campaign.calls).toEqual([
      '0:0',
      '2:next_scene',
      '1:outer continued',
    ]);
  });

  it('preserves the active scene and section count on cross-scene targets and handles IF goto operands', () => {
    const target = { scene: 1, section: 0, index: 0, off: 100 };
    const script = document(
      [
        section(
          [
            branch(30, jump(32, target), 3, 54),
            mark(42, 'skipped child'),
            end(52),
            end(54),
          ],
          [jump(10, target), end(18)],
        ),
        section([end(80)], [check(60, 0), end(70)]),
      ],
      [section([mark(100, 'destination'), end(112)])],
    );
    const seen: EexInvocation[] = [];
    const machine = testHost(script, (_state, invocation) => {
      seen.push(invocation);
      return { kind: 'complete', test: invocation.instruction.args[0] !== 0 };
    });
    expect(
      untilBoundary(machine, state(), machine.start(go.generation)),
    ).toMatchObject({
      kind: 'yield',
      reason: 'poll-complete',
      cursor: { scene: 0 },
    });
    expect(seen.map(({ instruction }) => instruction.op)).toEqual([0x13, 0x16]);
    expect(seen[1]).toMatchObject({
      site: { scene: 1, activeScene: 0, section: 0 },
      nextOp: 0,
    });
  });

  it('lets source-style back jumps leave one dynamic level and stops at the end of the body', () => {
    const outer = branch(20, ins(2, 22, 'test'), 7, 86);
    const inner = branch(34, ins(2, 36, 'test'), 6, 84);
    const deepest = branch(48, check(50, 1), 5, 82);
    const body = [
      outer,
      inner,
      deepest,
      jump(64, { scene: 0, section: 0, index: 1, off: 34 }),
      end(80),
      end(82),
      end(84),
      end(86),
    ];
    let checks = 0;
    const depths: number[] = [];
    const machine = testHost(
      document([section(body), section([end(140)], [check(120, 0), end(130)])]),
      (_state, invocation) => {
        if (invocation.site.block === 'section-condition')
          return { kind: 'complete', test: false };
        depths.push(invocation.site.depth);
        return { kind: 'complete', test: checks++ < 2, changed: true };
      },
    );
    expect(
      untilBoundary(machine, state(), machine.start(go.generation)),
    ).toMatchObject({
      kind: 'yield',
      reason: 'poll-complete',
      cursor: { scene: 0 },
    });
    expect(depths).toEqual([2, 3, 4]);
  });
});

describe('EEX machine waits and faults', () => {
  it('keeps effects, input waits and chained acknowledgements ordered without re-executing an opcode', () => {
    const machine = testHost(
      document([section([mark(20, 'dialogue'), end(32)])]),
      (s) => {
        s.calls.push('execute');
        return {
          kind: 'wait',
          request: { kind: 'effect', payload: 'display' },
          effects: ['show dialogue'],
          continuation: 'displaying',
        };
      },
      (s, _invocation, pending, reply) => {
        if (pending.continuation === 'displaying') {
          s.calls.push('shown');
          return {
            kind: 'wait',
            request: { kind: 'input', payload: 'choose' },
            continuation: 'choosing',
          };
        }
        if (reply.kind !== 'input' || reply.payload !== 1)
          return { kind: 'reject', reason: 'Invalid selection' };
        s.calls.push('chosen');
        return { kind: 'complete', effects: ['hide dialogue'] };
      },
    );
    const campaign = state();
    const wait = machine.advance(campaign, machine.start(go.generation), go);
    expect(wait).toMatchObject({
      kind: 'wait',
      effects: ['show dialogue'],
      pending: {
        token: { generation: 5, waitId: 1 },
        request: { kind: 'effect' },
      },
    });
    expect(machine.advance(campaign, wait.cursor, go)).toMatchObject({
      kind: 'wait',
      effects: [],
    });
    const shown: EexReply<Protocol> = {
      kind: 'effect',
      generation: 5,
      waitId: 1,
      payload: true,
    };
    const request = machine.advance(campaign, wait.cursor, {
      ...go,
      reply: shown,
    });
    expect(request).toMatchObject({
      kind: 'wait',
      pending: { token: { waitId: 2 }, request: { kind: 'input' } },
    });
    for (const reply of [
      shown,
      { ...shown, waitId: 2 },
      { kind: 'input', generation: 4, waitId: 2, payload: 1 },
    ] as const) {
      const stale = machine.advance(campaign, request.cursor, { ...go, reply });
      expect(stale).toMatchObject({
        kind: 'fault',
        effects: [],
        fault: { code: 'stale-reply', recoverable: true },
      });
      expect(stale.cursor).toBe(request.cursor);
    }
    const reply = {
      kind: 'input',
      generation: 5,
      waitId: 2,
      payload: 0,
    } as const;
    const rejected = machine.advance(campaign, request.cursor, {
      ...go,
      reply,
    });
    expect(rejected).toMatchObject({
      kind: 'fault',
      fault: { code: 'invalid-reply', recoverable: true },
    });
    expect(rejected.cursor).toBe(request.cursor);
    expect(campaign.calls).toEqual(['execute', 'shown']);
    const accepted = { ...reply, payload: 1 };
    const finished = machine.advance(campaign, request.cursor, {
      ...go,
      reply: accepted,
    });
    expect(finished).toMatchObject({
      kind: 'finish',
      effects: ['hide dialogue'],
    });
    expect(
      machine.advance(campaign, finished.cursor, { ...go, reply: accepted }),
    ).toMatchObject({ kind: 'fault', fault: { code: 'stale-reply' } });
    expect(campaign.calls).toEqual(['execute', 'shown', 'chosen']);
  });

  it('resumes a section condition and an IF operand using the saved selection and level', () => {
    const script = document([
      section(
        [
          branch(40, check(42, 2), 3, 70),
          mark(50, 'skipped'),
          end(68),
          end(70),
        ],
        [check(20, 1), end(30)],
      ),
    ]);
    const machine = testHost(
      script,
      (s, invocation) => {
        s.calls.push(`ask:${invocation.site.block}`);
        return { kind: 'wait', request: { kind: 'effect', payload: 'check' } };
      },
      (s, invocation, _pending, reply) => {
        s.calls.push(`resume:${invocation.site.block}`);
        return { kind: 'complete', test: reply.payload === true };
      },
    );
    const campaign = state();
    const beforeSection = machine.advance(
      campaign,
      machine.start(go.generation),
      go,
    );
    const beforeIf = machine.advance(campaign, beforeSection.cursor, {
      ...go,
      reply: { kind: 'effect', generation: 5, waitId: 1, payload: true },
    });
    expect(beforeIf).toMatchObject({
      kind: 'wait',
      cursor: { lastIf: 40 },
      pending: { token: { waitId: 2 } },
    });
    expect(
      machine.advance(campaign, beforeIf.cursor, {
        ...go,
        reply: { kind: 'effect', generation: 5, waitId: 2, payload: false },
      }),
    ).toMatchObject({ kind: 'finish' });
    expect(campaign.calls).toEqual([
      'ask:section-condition',
      'resume:section-condition',
      'ask:if-condition',
      'resume:if-condition',
    ]);
  });

  it('cancels outstanding waits on generation change or explicit cancellation', () => {
    const machine = testHost(
      document([section([mark(20, 'wait'), end(30)])]),
      () => ({ kind: 'wait', request: { kind: 'input', payload: 'pick' } }),
      (s) => {
        s.calls.push('unexpected');
        return complete;
      },
    );
    const campaign = state();
    const waiting = machine.advance(campaign, machine.start(go.generation), go);
    const reply = {
      kind: 'input',
      generation: 5,
      waitId: 1,
      payload: 1,
    } as const;
    expect(
      machine.advance(campaign, waiting.cursor, { generation: 6, reply }),
    ).toMatchObject({
      kind: 'finish',
      reason: 'cancelled',
      cursor: { pending: undefined },
    });
    const cancelled = machine.cancel(waiting.cursor);
    expect(machine.advance(campaign, cancelled, go)).toMatchObject({
      kind: 'finish',
      reason: 'cancelled',
    });
    expect(
      machine.advance(campaign, cancelled, { ...go, reply }),
    ).toMatchObject({ kind: 'fault', fault: { code: 'stale-reply' } });
    expect(campaign.calls).toEqual([]);
  });

  it('faults with precise location for missing handlers and forwards host exceptions and transitions', () => {
    const ext = {
      ...ins(0x72, 20, 34, 'raw'),
      ext: { sub: 34, fn: 'choice_menu', nums: [0, 0], text: '' },
    };
    const script = document([section([ext, end(34)])]);
    const missing = new EexMachine<State, Protocol>(script, {
      handler: () => undefined,
    });
    expect(
      missing.advance(state(), missing.start(go.generation), go),
    ).toMatchObject({
      kind: 'fault',
      fault: {
        code: 'missing-handler',
        recoverable: false,
        file: 'S_003.eex',
        site: {
          scene: 0,
          section: 0,
          pc: 0,
          offset: 20,
          opcode: 0x72,
          operation: 'ext_command',
          extension: 34,
        },
      },
    });
    const throwing = testHost(script, () => {
      throw new Error('state read failed');
    });
    expect(
      throwing.advance(state(), throwing.start(go.generation), go),
    ).toMatchObject({
      kind: 'fault',
      fault: { code: 'handler-fault', reason: 'state read failed' },
    });
    const waiting = testHost(script, () => ({
      kind: 'wait',
      request: { kind: 'effect', payload: 'start' },
    }));
    expect(
      waiting.advance(state(), waiting.start(go.generation), go),
    ).toMatchObject({
      kind: 'fault',
      fault: { code: 'missing-handler', reason: 'Wait has no resume handler' },
    });
    const transition = testHost(script, () => ({
      kind: 'transition',
      transition: 'title',
      effects: ['clear stage'],
    }));
    expect(
      transition.advance(state(), transition.start(go.generation), go),
    ).toMatchObject({
      kind: 'transition',
      transition: 'title',
      effects: ['clear stage'],
    });
  });

  it('applies cumulative progress limits independently of per-step budget', () => {
    const loop = jump(30, { scene: 0, section: 0, index: 0, off: 20 });
    const script = document([section([mark(20, 'loop'), loop, end(38)])]);
    const limits = { maxWorkPerPoll: 7, maxBackJumpsWithoutProgress: 2 };
    const stalled = new EexMachine<State, Protocol>(
      script,
      {
        handler: () => ({ execute: () => complete }),
      },
      limits,
    );
    for (const budget of [1, 100]) {
      expect(
        untilBoundary(stalled, state(), stalled.start(go.generation), budget),
      ).toMatchObject({
        kind: 'fault',
        fault: { code: 'non-progress', site: { pc: 1, opcode: 0x76 } },
      });
    }
    const changing = new EexMachine<State, Protocol>(
      script,
      {
        handler: () => ({
          execute: () => ({ kind: 'complete', changed: true }),
        }),
      },
      limits,
    );
    expect(
      untilBoundary(changing, state(), changing.start(go.generation)),
    ).toMatchObject({
      kind: 'fault',
      fault: { code: 'work-limit' },
      cursor: { workSinceBoundary: 7 },
    });
  });
});
