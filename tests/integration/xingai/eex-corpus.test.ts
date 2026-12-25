import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeEex } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import { EexHandlerInventory } from '../../../assets/scripts/core/xingai/eex/decode/inventory';
import { EEX_OPCODES } from '../../../assets/scripts/core/xingai/eex/decode/opcodes';
import { GbkCodec } from '../../../assets/scripts/core/xingai/state/memory/gbk';

const source = process.env.XINGAI_GODOT_PROJECT;
const inventory = process.env.XINGAI_EEX_INVENTORY;
const evidence = process.env.XINGAI_EEX_EVIDENCE;
type Counts = Record<string, number>;
interface Baseline {
  digest: string;
  files: Record<string, { bytes: number; sha256: string }>;
  scenarios: {
    id: string;
    key: string;
    index: number;
    scenes: number;
    sections: number;
    instructions: number;
    operations: Counts;
    extensions: Counts;
  }[];
}

const parse = (text: string): unknown => JSON.parse(text);
const sha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

it.skipIf(!source)(
  'validates and reconciles the complete local EEX corpus',
  () => {
    const scripts = join(source!, 'assets/scripts');
    const files = readdirSync(scripts)
      .filter((file) => /^[RS]_\d{3}\.json$/.test(file))
      .sort();
    expect(files).toHaveLength(249);
    const gbk = new GbkCodec(
      readFileSync(join(source!, 'assets/data/gbk.bin')),
    );
    const reference = parse(
      readFileSync(join(scripts, 'opcodes.json'), 'utf8'),
    ) as Record<
      string,
      {
        name: string;
        params:
          | string
          | [number, string][]
          | { repeat: number; entry: [number, string][] };
      }
    >;
    expect(EEX_OPCODES).toHaveLength(Object.keys(reference).length);
    for (const [op, { name, params }] of Object.entries(reference)) {
      const spec = EEX_OPCODES[Number(op)];
      expect(spec.name, op).toBe(name);
      if (typeof params === 'string') {
        expect(Number(op)).toBe(5);
        expect(spec.tags).toEqual([]);
      } else if (Array.isArray(params)) {
        expect(spec.tags, op).toEqual(params.map(([tag]) => tag));
      } else {
        expect(spec.repeat, op).toBe(params.repeat);
        expect(spec.tags, op).toEqual(params.entry.map(([tag]) => tag));
      }
    }
    const baseline = inventory
      ? (parse(readFileSync(inventory, 'utf8')) as Baseline)
      : undefined;
    const registered = new EexHandlerInventory();
    const identities = new Set<number>();
    let gotos = 0;
    let crossSectionGotos = 0;
    let maxDepth = 0;
    for (const file of files) {
      const id = file.slice(0, -5);
      const key = `scripts/${file}`;
      const bytes = readFileSync(join(scripts, file));
      if (baseline)
        expect({ bytes: bytes.length, sha256: sha256(bytes) }, key).toEqual(
          baseline.files[key],
        );
      const decoded = decodeEex(id, parse(bytes.toString('utf8')), gbk);
      expect(identities.has(decoded.scenario_index), file).toBe(false);
      identities.add(decoded.scenario_index);
      registered.add(decoded);
      for (const scene of decoded.scenes) {
        for (const section of scene.sections) {
          const ends: number[] = [];
          section.body.forEach((instruction, pc) => {
            if (ends[ends.length - 1] === pc) ends.pop();
            if (instruction.end !== undefined) {
              ends.push(instruction.end);
              maxDepth = Math.max(maxDepth, ends.length);
            }
            if (instruction.target) {
              gotos++;
              if (
                instruction.target.scene !== scene.index ||
                instruction.target.section !== section.index
              ) {
                crossSectionGotos++;
              }
            }
          });
        }
      }
    }
    const report = registered.report();
    const summarize = (
      rows: { op: number; instructions: number; sub?: number }[],
    ) =>
      Object.fromEntries(
        rows
          .filter((row) => row.instructions > 0)
          .map(({ op, sub, instructions }) => [sub ?? op, instructions]),
      );
    const sum = (counts: Counts[]) => {
      const result: Counts = {};
      for (const count of counts) {
        for (const [key, value] of Object.entries(count))
          result[key] = (result[key] ?? 0) + value;
      }
      return result;
    };
    const opcodes = summarize(report.opcodes);
    const extensions = summarize(report.extensions);
    if (baseline) {
      expect(report.scenarios).toEqual(
        baseline.scenarios.map(
          ({ id, index, scenes, sections, instructions }) => ({
            id,
            index,
            kind: id[0] === 'R' ? 'story' : 'battle',
            scenes,
            sections,
            instructions,
          }),
        ),
      );
      expect(opcodes).toEqual(
        sum(baseline.scenarios.map((row) => row.operations)),
      );
      expect(extensions).toEqual(
        sum(baseline.scenarios.map((row) => row.extensions)),
      );
    }
    expect(report.scenarios.filter((row) => row.kind === 'story')).toHaveLength(
      126,
    );
    expect(report.scenarios.reduce((total, row) => total + row.scenes, 0)).toBe(
      1094,
    );
    expect(
      report.scenarios.reduce((total, row) => total + row.sections, 0),
    ).toBe(8012);
    expect(
      report.scenarios.reduce((total, row) => total + row.instructions, 0),
    ).toBe(670689);
    expect(Object.keys(opcodes)).toHaveLength(113);
    expect(report.opcodes[0x76].instructions).toBe(228);
    expect(gotos).toBe(228);
    expect(maxDepth).toBe(11);
    expect(extensions).toEqual({
      0: 26,
      1: 865,
      2: 16,
      4: 20,
      5: 9236,
      6: 3924,
      8: 27,
      10: 705,
      12: 83,
      14: 74,
      17: 2,
      18: 65,
      21: 547,
      24: 20,
      26: 60,
      34: 21,
      35: 123,
      36: 2464,
    });
    expect(report.specialFunctions.every((row) => row.instructions === 0)).toBe(
      true,
    );
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      const revision = execFileSync(
        'git',
        ['-C', source!, 'rev-parse', 'HEAD'],
        { encoding: 'utf8' },
      ).trim();
      writeFileSync(
        join(evidence, 'handler-inventory.json'),
        JSON.stringify(
          {
            version: 1,
            revision,
            inventoryDigest: baseline?.digest ?? null,
            gotos,
            crossSectionGotos,
            maxDepth,
            handlerTests: [],
            runtimeHits: [],
            ...report,
          },
          null,
          2,
        ) + '\n',
      );
    }
  },
  30_000,
);
