import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserRss,
  campaignMetrics,
  saveSizes,
  summarizeFrames,
} from './campaign-metrics.mjs';

test('browser RSS follows only the launched profile and its descendants', () => {
  const rows = '  4  3 128\n 11  1 256\n 3 2 32\n 2 1 8\n 5 2 4\n';
  assert.deepEqual(browserRss(2, rows), {
    processes: 4,
    rssBytes: 172 * 1024,
  });
  assert.throws(() => browserRss(9, rows), /Chrome missing/);
  assert.throws(() => browserRss(2, '2 1 -'), /Invalid process/);
});

test('reports bounded frame interval quantiles and long frames', () => {
  const milliseconds = new Uint32Array(1001);
  milliseconds[16] = 96;
  milliseconds[49] = 1;
  milliseconds[62] = 2;
  milliseconds[1000] = 1;
  assert.deepEqual(
    summarizeFrames({ milliseconds, count: 100, totalMs: 2739, maxMs: 1030 }),
    {
      count: 100,
      meanMs: 27.39,
      maxMs: 1030,
      p50MsFloor: 16,
      p95MsFloor: 16,
      p99MsFloor: 62,
      atLeast50Ms: 3,
      atLeast1000Ms: 1,
    },
  );
  assert.equal(
    summarizeFrames({ milliseconds, count: 0, totalMs: 0, maxMs: 0 })
      .p95MsFloor,
    null,
  );
});

test('measures UTF-8 bytes rather than string length', () => {
  assert.deepEqual(saveSizes({ body: '？', summary: '{}' }), {
    bodyBytes: 3,
    summaryBytes: 2,
    totalBytes: 5,
  });
});

test('collects a fresh-page timeline with CDP heap and successive visit timings', async () => {
  const sent = [];
  const marks = [
    { kind: 'title-ready', ms: 100 },
    { kind: 'stage-entry', file: 'R_028', visit: 0, ms: 250 },
    { kind: 'stage-exit', file: 'R_028', visit: 0, ms: 400 },
    { kind: 'stage-entry', file: 'R_028', visit: 1, ms: 425 },
  ];
  let ms = 0;
  const metrics = campaignMetrics({
    async send(method) {
      sent.push(method);
      return { usedSize: 500, totalSize: 900 };
    },
    async evaluate(expression) {
      return expression.endsWith('finish()')
        ? { runMs: 500, marks, frames: { milliseconds: [0], count: 0 } }
        : (ms += 25);
    },
  });
  await metrics.install();
  metrics.start();
  metrics.saved({ body: '測試', summary: '{}' });
  const report = await metrics.finish();
  assert.deepEqual(sent, [
    'Page.addScriptToEvaluateOnNewDocument',
    'Runtime.getHeapUsage',
    'Runtime.getHeapUsage',
  ]);
  assert.equal(report.titleReadyMs, 100);
  assert.deepEqual(report.stageTransitions, [
    { from: 'R_028', to: 'R_028', ms: 25 },
  ]);
  assert.deepEqual(report.marks, marks);
  assert.deepEqual(
    report.heap.map(({ usedSize }) => usedSize),
    [500, 500],
  );
  assert.equal(report.destinationSave.totalBytes, 8);
});
