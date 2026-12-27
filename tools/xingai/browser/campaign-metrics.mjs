import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { platform } from 'node:process';
import { clearInterval, setInterval } from 'node:timers';
import { promisify } from 'node:util';

function observeCampaignTimings() {
  const { document, MutationObserver, performance } = globalThis;
  const marks = [];
  const milliseconds = new Uint32Array(1001);
  let previous;
  let count = 0;
  let totalMs = 0;
  let maxMs = 0;
  let animation;
  const frame = (now) => {
    if (previous !== undefined) {
      const interval = now - previous;
      milliseconds[Math.min(1000, Math.floor(interval))]++;
      count++;
      totalMs += interval;
      maxMs = Math.max(maxMs, interval);
    }
    previous = now;
    animation = globalThis.requestAnimationFrame(frame);
  };
  const mark = (kind, data) =>
    marks.push({ kind, ms: performance.now(), ...data });
  const observer = new MutationObserver(() => {
    if (document.documentElement?.dataset.xingaiPhase === 'title') {
      mark('title-ready');
      observer.disconnect();
    }
  });
  observer.observe(document, {
    attributes: true,
    attributeFilter: ['data-xingai-phase'],
    childList: true,
    subtree: true,
  });
  animation = globalThis.requestAnimationFrame(frame);
  globalThis.xingaiCampaignMetrics = {
    mark,
    finish() {
      globalThis.cancelAnimationFrame(animation);
      observer.disconnect();
      const [nav] = performance.getEntriesByType('navigation');
      return {
        runMs: performance.now(),
        navigation: nav?.toJSON(),
        marks,
        frames: {
          milliseconds: Array.from(milliseconds),
          count,
          totalMs,
          maxMs,
        },
      };
    },
  };
}

export function summarizeFrames({ milliseconds, count, totalMs, maxMs }) {
  const quantile = (p) => {
    if (!count) return null;
    const rank = Math.ceil(count * p);
    let seen = 0;
    return milliseconds.findIndex((entries) => (seen += entries) >= rank);
  };
  return {
    count,
    meanMs: count ? totalMs / count : null,
    maxMs: count ? maxMs : null,
    p50MsFloor: quantile(0.5),
    p95MsFloor: quantile(0.95),
    p99MsFloor: quantile(0.99),
    atLeast50Ms: milliseconds
      .slice(50)
      .reduce((sum, entries) => sum + entries, 0),
    atLeast1000Ms: milliseconds.at(-1),
  };
}

export function saveSizes({ body, summary }) {
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  const summaryBytes = Buffer.byteLength(summary, 'utf8');
  return { bodyBytes, summaryBytes, totalBytes: bodyBytes + summaryBytes };
}

// Summed RSS includes shared pages once per process. Keep it separate from
// CDP's page heap and exclude other Chrome profiles running on this host.
export function browserRss(root, snapshot) {
  const sizes = new Map();
  const children = new Map();
  for (const row of snapshot.trim().split('\n')) {
    const [pid, parent, kib] = row.trim().split(/\s+/).map(Number);
    if (![pid, parent, kib].every(Number.isSafeInteger) || kib < 0)
      throw new Error('Invalid process RSS sample');
    sizes.set(pid, kib);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  if (!sizes.has(root)) throw new Error('Chrome missing from RSS sample');
  const tree = new Set([root]);
  let rssBytes = 0;
  for (const pid of tree) {
    rssBytes += sizes.get(pid) * 1024;
    for (const child of children.get(pid) ?? []) tree.add(child);
  }
  return { processes: tree.size, rssBytes };
}

const run = promisify(execFile);

export function campaignMetrics({ send, evaluate, chromePid }) {
  const heap = [];
  const browserMemory = [];
  let memoryError;
  async function sampleMemory() {
    if (!chromePid || memoryError) return;
    try {
      if (!['darwin', 'linux'].includes(platform))
        throw new Error('RSS sampling requires macOS or Linux');
      const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,rss='], {
        timeout: 2000,
      });
      return browserRss(chromePid, stdout);
    } catch (error) {
      memoryError = error.message;
    }
  }
  let interval;
  let pending;
  let heapError;
  let destinationSave;
  const sample = () => {
    if (pending || heapError) return pending;
    pending = Promise.all([
      send('Runtime.getHeapUsage'),
      evaluate('globalThis.xingaiCampaignMetrics && performance.now()'),
      sampleMemory(),
    ])
      .then(([used, ms, memory]) => {
        if (typeof ms !== 'number') return;
        heap.push({ ms, ...used });
        if (memory) browserMemory.push({ ms, ...memory });
      })
      .catch((error) => {
        heapError = error.message;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
  return {
    async install() {
      await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(${observeCampaignTimings})()`,
      });
    },
    start() {
      void sample();
      interval = setInterval(sample, 2000);
    },
    saved(save) {
      destinationSave = saveSizes(save);
    },
    async finish() {
      clearInterval(interval);
      await pending;
      await sample();
      const timeline = await evaluate(
        'globalThis.xingaiCampaignMetrics?.finish()',
      );
      if (!timeline)
        return {
          heap,
          heapError,
          browserMemory,
          memoryError,
          destinationSave,
          error: 'No page timing measurements',
        };
      const { frames, marks, ...page } = timeline;
      const stageTransitions = [];
      let exit;
      for (const mark of marks) {
        if (mark.kind === 'stage-exit') exit = mark;
        if (mark.kind === 'stage-entry' && exit) {
          stageTransitions.push({
            from: exit.file,
            to: mark.file,
            ms: mark.ms - exit.ms,
          });
          exit = undefined;
        }
      }
      return {
        ...page,
        titleReadyMs: marks.find(({ kind }) => kind === 'title-ready')?.ms,
        marks,
        stageTransitions,
        frameIntervals: summarizeFrames(frames),
        heap,
        heapError,
        browserMemory,
        memoryError,
        destinationSave,
      };
    },
  };
}
