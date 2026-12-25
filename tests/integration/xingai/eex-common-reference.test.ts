import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeEex } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import type { EexItem } from '../../../assets/scripts/core/xingai/eex/handlers/party';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type {
  EexReply,
  EexSite,
} from '../../../assets/scripts/core/xingai/eex/machine/host';
import { EexMachine } from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { SAVE_RANGES } from '../../../assets/scripts/core/xingai/state/memory/layout';
import {
  CampaignState,
  type CampaignData,
} from '../../../assets/scripts/core/xingai/state/records/campaign';

const source = process.env.XINGAI_GODOT_PROJECT;
const reference = process.env.XINGAI_EEX_PLAYER_REFERENCE;
const evidence = process.env.XINGAI_EEX_COMMON_EVIDENCE;
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const bytes = (data: string) => Buffer.from(data, 'base64');

interface SaveDump {
  readonly ranges: [string, string];
  readonly heap: string;
  readonly pages: Record<string, string>;
}

interface Capture {
  readonly scenario: string;
  readonly instruction: number | null;
  readonly kind: string;
  readonly data: {
    readonly checkpoint: string;
    readonly details: {
      index?: number;
      row?: number;
      register?: number;
      options?: string[];
      item?: number;
      levelArgument?: number;
    };
    readonly state: { memoryDump: string };
  };
}

function memory(path: string) {
  const dump = json(path) as SaveDump;
  return {
    ranges: dump.ranges.map(bytes),
    heap: bytes(dump.heap),
    pages: new Map(
      Object.entries(dump.pages).map(([key, data]) => [
        Number(key),
        bytes(data),
      ]),
    ),
  };
}

function intervals(game: CampaignState, expected: ReturnType<typeof memory>) {
  const actual = game.memory.snapshot();
  const compare = (a: Uint8Array, b: Uint8Array, base: number) => {
    const ranges: { start: string; length: number }[] = [];
    for (let p = 0; p < a.length;) {
      if (a[p] === b[p]) {
        p++;
        continue;
      }
      const start = p++;
      while (p < a.length && a[p] !== b[p]) p++;
      ranges.push({ start: (base + start).toString(16), length: p - start });
    }
    return ranges;
  };
  return {
    ranges: actual.ranges.flatMap((data, idx) =>
      compare(data, expected.ranges[idx], SAVE_RANGES[idx][0]),
    ),
    heap: compare(actual.heap, expected.heap, 0),
    pages:
      actual.pages.size === expected.pages.size &&
      Array.from(actual.pages).every(([key, value]) => {
        const other = expected.pages.get(key);
        return other !== undefined && Buffer.compare(value, other) === 0;
      }),
  };
}

it.skipIf(!source || !reference).each(['accept', 'decline'])(
  'replays T02 %s opening grants, choices and exits through the common host',
  (route) => {
    const input = join(reference!, route);
    const capture = json(join(input, 'trace.json')) as {
      sourceRevision: string;
      inventoryDigest: string;
      checkpoints: Capture[];
    };
    const states = capture.checkpoints.filter((row) => row.kind === 'state');
    const data = join(source!, 'assets/data');
    const game = new CampaignState({
      image: readFileSync(join(data, 'exe_image.bin')),
      gbk: readFileSync(join(data, 'gbk.bin')),
      people: json(join(data, 'persons.json')) as CampaignData['people'],
      shops: json(join(data, 'shops.json')) as CampaignData['shops'],
    });
    const host = createCommonEexHost({
      items: json(join(data, 'items.json')) as EexItem[],
    });
    const dispatched: EexSite[] = [];
    const tracing: typeof host = {
      handler(instruction) {
        const handler = host.handler(instruction);
        if (!handler) return undefined;
        return {
          execute(state, invocation) {
            dispatched.push(invocation.site);
            return handler.execute(state, invocation);
          },
          resume: handler.resume,
        };
      },
    };
    const exact = { ranges: [], heap: [], pages: true };
    const observed: {
      file: string;
      checkpoint: string;
      pc: number | null;
      difference: ReturnType<typeof intervals>;
    }[] = [];
    function compare(row: Capture) {
      const expected = memory(join(input, row.data.state.memoryDump));
      const difference = intervals(game, expected);
      expect(
        difference,
        `${row.scenario} ${row.data.checkpoint} ${row.instruction}`,
      ).toEqual(exact);
      observed.push({
        file: row.scenario,
        checkpoint: row.data.checkpoint,
        pc: row.instruction,
        difference,
      });
      return expected;
    }
    const entries = states.filter(
      (row) => row.data.checkpoint === 'scenario-entry',
    );
    const fresh = intervals(
      game,
      memory(join(input, entries[0].data.state.memoryDump)),
    );
    expect(fresh, 'fresh CampaignState at R_000 entry').toEqual(exact);
    const boundaries: {
      from: string;
      to: string;
      difference: ReturnType<typeof intervals>;
    }[] = [];
    let destination = 0;
    for (const [index, file] of ['R_000', 'R_001', 'R_150'].entries()) {
      const relevant = states.filter((row) => row.scenario === file);
      const decoded = decodeEex(
        file,
        json(join(source!, 'assets/scripts', `${file}.json`)),
        game.codec,
      );
      const vm = new EexMachine<CampaignState, CommonEexProtocol>(
        decoded,
        tracing,
      );
      const generation = 1;
      let step = vm.advance(game, vm.start(generation), { generation });
      const expectedWaits = relevant.filter((row) =>
        ['grant', 'choice'].includes(row.data.checkpoint),
      );
      let waits = 0;
      for (
        let attempts = 0;
        attempts < 2000 && (step.kind === 'wait' || step.kind === 'yield');
        attempts++
      ) {
        if (step.kind === 'yield') {
          expect(step.reason, file).not.toBe('idle');
          step = vm.advance(game, step.cursor, { generation });
          continue;
        }
        const { token, request } = step.pending;
        let reply: EexReply<CommonEexProtocol>;
        let checkpoint: Capture | undefined;
        if (request.kind === 'effect')
          reply = { ...token, kind: 'effect', payload: { kind: 'done' } };
        else if (request.payload.kind === 'choice') {
          checkpoint = expectedWaits[waits++];
          expect(checkpoint?.data.checkpoint, file).toBe('choice');
          expect(request.payload.options).toEqual(
            checkpoint.data.details.options,
          );
          reply = {
            ...token,
            kind: 'input',
            payload: {
              kind: 'choice',
              selected: [checkpoint.data.details.row!],
            },
          };
        } else if (request.payload.kind === 'yes-no') {
          throw new Error(`Unexpected yes/no request in ${file}`);
        } else {
          if (request.payload.kind === 'grant') {
            checkpoint = expectedWaits[waits++];
            expect(checkpoint?.data.checkpoint, file).toBe('grant');
            expect([request.payload.item, request.payload.level]).toEqual([
              checkpoint.data.details.item,
              checkpoint.data.details.levelArgument,
            ]);
          }
          reply = { ...token, kind: 'input', payload: { kind: 'ack' } };
        }
        if (checkpoint)
          expect(step.cursor.phase).toMatchObject({
            kind: 'body',
            pc: checkpoint.instruction,
          });
        step = vm.advance(game, step.cursor, {
          generation,
          reply,
          budget: checkpoint ? 1 : 256,
        });
        if (checkpoint) {
          compare(checkpoint);
          if (checkpoint.data.checkpoint === 'choice')
            expect(game.memory.r32s(0x494fc8)).toBe(
              checkpoint.data.details.register,
            );
        }
      }
      if (step.kind === 'fault')
        throw new Error(`${file} ${JSON.stringify(step.fault)}`);
      expect(step.kind, file).toBe('finish');
      expect(waits, file).toBe(expectedWaits.length);
      const exit = relevant.find(
        (row) => row.data.checkpoint === 'scenario-exit',
      )!;
      const expected = compare(exit);
      expect(game.scenario, file).toBe(
        expected.ranges[0].readUInt16LE(0x4b0776 - SAVE_RANGES[0][0]),
      );
      destination = (game.scenario + 1) & 0xffff;
      game.scenario = destination;
      const next = entries[index + 1];
      const difference = intervals(
        game,
        memory(join(input, next.data.state.memoryDump)),
      );
      expect(difference, `${file} → ${next.scenario}`).toEqual(exact);
      boundaries.push({ from: file, to: next.scenario, difference });
    }
    expect(destination).toBe(route === 'accept' ? 214 : 220);
    const log = readFileSync(join(input, 'godot.log'), 'utf8');
    const dispatchedCounts: Record<string, number> = {};
    const bodySites = new Map<string, string[]>();
    for (const site of dispatched) {
      const key = `${site.operation}${site.extension === undefined ? '' : `:${site.extension}`}`;
      dispatchedCounts[key] = (dispatchedCounts[key] ?? 0) + 1;
      if (site.block === 'body') {
        const rows = bodySites.get(site.file) ?? [];
        rows.push(
          `${site.scene}.${site.section} #${site.pc} d${site.depth} ${key}`,
        );
        bodySites.set(site.file, rows);
      }
    }
    const compared: Record<string, number> = {};
    for (const [file, actual] of bodySites) {
      const id = file.slice(0, -4);
      const rows = Array.from(
        log.matchAll(/^\[(R_\d{3}) (\d+\.\d+ #\d+ d\d+)\] (\w+) \[(.*)/gm),
      )
        .filter(
          (row) =>
            row[1] === id &&
            !['if', 'end', 'comment', 'goto', 'else', 'exit_section'].includes(
              row[3],
            ),
        )
        .map(
          (row) =>
            `${row[2]} ${row[3]}${row[3] === 'ext_command' ? `:${Number(row[4].split(',')[0])}` : ''}`,
        );
      expect(rows.length, file).toBeGreaterThan(0);
      expect(actual.slice(0, rows.length), file).toEqual(rows);
      if (id !== 'R_001') expect(actual.length, file).toBe(rows.length);
      compared[id] = rows.length;
    }
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(
        join(evidence, `${route}.json`),
        JSON.stringify(
          {
            sourceRevision: capture.sourceRevision,
            inventoryDigest: capture.inventoryDigest,
            route,
            destination,
            fresh,
            boundaries,
            observed,
            dispatchedCounts,
            compared,
          },
          null,
          2,
        ) + '\n',
      );
    }
  },
  30_000,
);
