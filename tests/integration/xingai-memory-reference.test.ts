import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { GbkCodec } from '../../assets/scripts/core/xingai/state/memory/gbk';
import {
  type MemorySnapshot,
  XingaiMemory,
} from '../../assets/scripts/core/xingai/state/memory/memory';

const source = process.env.XINGAI_GODOT_PROJECT;
const hash = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');

function saveHashes({ ranges, heap, pages }: MemorySnapshot) {
  return {
    ranges: ranges.map(hash),
    heap: hash(heap),
    pages: Object.fromEntries(
      [...pages].map(([key, bytes]) => [key, hash(bytes)]),
    ),
  };
}

function captureReference(source: string) {
  const isolated = mkdtempSync(join(tmpdir(), 'xingai-memory-'));
  try {
    mkdirSync(join(isolated, 'data'));
    for (const file of ['gbk.bin', 'exe_image.bin']) {
      copyFileSync(
        join(source, 'assets/data', file),
        join(isolated, 'data', file),
      );
    }
    for (const file of ['gbk.gd', 'mem.gd']) {
      copyFileSync(join(source, 'src/core', file), join(isolated, file));
    }
    copyFileSync(
      resolve('tests/fixtures/xingai-memory.gd'),
      join(isolated, 'compare.gd'),
    );
    writeFileSync(
      join(isolated, 'project.godot'),
      'config_version=5\n\n[application]\nrun/main_scene="res://compare.tscn"\n\n[autoload]\nAssets="*res://assets.gd"\n',
    );
    writeFileSync(
      join(isolated, 'assets.gd'),
      'extends Node\n\nfunc path(key: String) -> String:\n\treturn "res://" + key\n',
    );
    writeFileSync(
      join(isolated, 'compare.tscn'),
      '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://compare.gd" id="1"]\n\n[node name="Compare" type="Node"]\nscript = ExtResource("1")\n',
    );
    const output = execFileSync(
      process.env.XINGAI_GODOT_BIN ?? 'godot',
      ['--headless', '--path', isolated],
      { encoding: 'utf8', timeout: 15_000 },
    );
    const prefix = 'MEMORY_COMPARISON ';
    const comparison = output
      .split('\n')
      .find((line) => line.startsWith(prefix));
    if (!comparison)
      throw new Error(`Godot did not produce memory observations:\n${output}`);
    return JSON.parse(comparison.slice(prefix.length));
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
}

it.skipIf(!source)(
  'matches isolated Godot memory mutations and the supplied GBK mapping',
  () => {
    const project = resolve(source!);
    const mem = new XingaiMemory(
      readFileSync(join(project, 'assets/data/exe_image.bin')),
    );
    const samples = [
      mem.r32(0x400000),
      mem.r32(0x4cea00),
      mem.r32(0x4cea04),
      mem.r32(0x4cea08),
      mem.r8(0x48b140),
      mem.r32(0x48b144),
      mem.r32(0x48b14c),
    ];
    const initial = saveHashes(mem.snapshot());
    mem.journalStart();
    for (const address of [
      0x400001, 0x5427fe, 0x1000001, 0x10133fe, 0x2000fff, -2, 0x48b003,
      0x530ffe,
    ]) {
      mem.w32(address, 0x1807f80ff);
      samples.push(
        mem.r8s(address),
        mem.r16s(address),
        mem.r32s(address),
        mem.r8(address),
        mem.r16(address),
        mem.r32(address),
      );
    }
    mem.w32(0x4cea00, 0x2000123);
    mem.w16(mem.r32(0x4cea00), -12);
    mem.copy(0x2000fff, 0x2000ffe, 5);
    mem.fill(0x2001000, 2, -3);
    mem.w32(0x48b14c, 0x2000123);
    samples.push(mem.r16(mem.r32(0x48b14c)));
    const journal = Object.fromEntries(mem.journalStopDiff());
    const changed = saveHashes(mem.snapshot());
    const snapshot = mem.snapshot();
    mem.reset();
    const reset = saveHashes(mem.snapshot());
    mem.restore(snapshot);
    const restored = saveHashes(mem.snapshot());
    const restoredSamples = [
      mem.r32(0x4cea00),
      mem.r32(0x48b14c),
      mem.r16(0x5427ff),
      mem.r32(0xfffffffe),
    ];
    const codec = new GbkCodec(
      readFileSync(join(project, 'assets/data/gbk.bin')),
    );
    const pairs = [];
    for (let lead = 0x81; lead < 0xff; ++lead) {
      for (let trail = 0x40; trail < 0xff; ++trail) pairs.push(lead, trail);
    }
    const decoded = codec.decode(Uint8Array.from(pairs));
    const gbk = [
      hash(decoded),
      hash(codec.encode(decoded)),
      codec.decode(
        Uint8Array.of(0x80, 0x81, 0x3f, 0x81, 0x7f, 0xff, 0xd6, 0xd0, 0, 0x41),
      ),
      Buffer.from(codec.encode('A中文🙂')).toString('hex'),
    ];
    expect({
      samples,
      initial,
      changed,
      reset,
      restored,
      restoredSamples,
      gbk,
      journal,
    }).toEqual(captureReference(project));
  },
);
