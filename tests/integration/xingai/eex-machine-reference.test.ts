import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeEex } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import type { EexProtocol } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { GbkCodec } from '../../../assets/scripts/core/xingai/state/memory/gbk';

const source = process.env.XINGAI_GODOT_PROJECT;
const reference = process.env.XINGAI_EEX_REFERENCE_LOG;
const evidence = process.env.XINGAI_EEX_MACHINE_EVIDENCE;

interface Call {
  readonly scene: number;
  readonly section: number;
  readonly pc: number;
  readonly depth: number;
  readonly operation: string;
}

it.skipIf(!source)(
  'runs the decoded R_000 control flow independently of budgets and info acknowledgements',
  () => {
    const script = readFileSync(
      join(source!, 'assets/scripts/R_000.json'),
      'utf8',
    );
    const gbk = new GbkCodec(
      readFileSync(join(source!, 'assets/data/gbk.bin')),
    );
    const decoded = decodeEex('R_000', JSON.parse(script), gbk);
    const machine = new EexMachine<Call[], EexProtocol>(decoded, {
      handler: () => ({
        execute(calls, invocation) {
          const { scene, section, pc, depth, operation, block } =
            invocation.site;
          expect(block).toBe('body');
          calls.push({ scene, section, pc, depth, operation });
          return operation === 'info'
            ? {
                kind: 'wait',
                request: { kind: 'input', payload: 'acknowledge' },
              }
            : { kind: 'complete' };
        },
        resume() {
          return { kind: 'complete' };
        },
      }),
    });
    function run(budget: number) {
      const calls: Call[] = [];
      const generation = 1;
      let step = machine.advance(calls, machine.start(generation), {
        generation,
        budget,
      });
      let waits = 0;
      let yields = 0;
      for (
        let attempts = 0;
        attempts < 150 && (step.kind === 'yield' || step.kind === 'wait');
        attempts++
      ) {
        if (step.kind === 'wait') {
          waits++;
          expect(step.pending.token.waitId).toBe(waits);
          step = machine.advance(calls, step.cursor, {
            generation,
            budget,
            reply: { kind: 'input', payload: null, ...step.pending.token },
          });
        } else {
          expect(step.reason).toBe('budget');
          yields++;
          step = machine.advance(calls, step.cursor, { generation, budget });
        }
      }
      expect(step).toMatchObject({
        kind: 'finish',
        reason: 'scenes-exhausted',
      });
      expect(waits).toBe(18);
      expect(calls).toHaveLength(42);
      expect(calls[0]).toEqual({
        scene: 0,
        section: 0,
        pc: 1,
        depth: 1,
        operation: 'int_var_op',
      });
      expect(calls[41]).toEqual({
        scene: 0,
        section: 0,
        pc: 45,
        depth: 0,
        operation: 'goto_scenario',
      });
      return { calls, waits, yields };
    }
    const narrow = run(1);
    const wide = run(256);
    expect(narrow.calls).toEqual(wide.calls);
    expect(narrow.yields).toBeGreaterThan(0);
    expect(wide.yields).toBe(0);
    if (reference) {
      const rows = [
        ...readFileSync(reference, 'utf8').matchAll(
          /^\[R_000 (\d+)\.(\d+) #(\d+) d(\d+)\] (\w+) /gm,
        ),
      ];
      const expected = rows
        .map(([, scene, section, pc, depth, operation]) => ({
          scene: Number(scene),
          section: Number(section),
          pc: Number(pc),
          depth: Number(depth),
          operation,
        }))
        .filter(({ operation }) => operation !== 'if' && operation !== 'end');
      expect(narrow.calls).toEqual(expected);
    }
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(
        join(evidence, 'r-000-control-flow.json'),
        JSON.stringify(
          {
            referenceCompared: Boolean(reference),
            calls: narrow.calls,
            waits: narrow.waits,
            yields: { budget1: narrow.yields, budget256: wide.yields },
          },
          null,
          2,
        ) + '\n',
      );
    }
  },
);
