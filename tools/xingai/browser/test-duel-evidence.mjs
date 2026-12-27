const { AbortController, Event, EventTarget } = globalThis;
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeDuelEvidence } from './duel-evidence.mjs';

test('isolates five painted duel pages and distinguishes typing, hold and close controls', async (t) => {
  let clock = 0;
  const site = { scene: 1, section: 18, pc: 5 };
  class View {
    canvas = { dataset: {} };
    options = { textSpeed: () => 1 };
    painted = [];
    fighters = [{ bubble: [] }, { bubble: [] }];
    context = {
      fillStyle: '#ffffff',
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 8, f: 84 }),
      fillRect: () => {},
      drawImage: () => {},
      fillText: (line) => this.painted.push(line),
    };
    apply(effect, signal) {
      this.canvas.dataset.duelCue = effect.cue;
      if (effect.cue === 'close') {
        return this.skippable(
          signal,
          (skip) =>
            new Promise((resolve) =>
              skip.addEventListener('abort', resolve, { once: true }),
            ),
        );
      }
      this.fighters[effect.side].bubble = effect.fighters[
        effect.side
      ].bubble.map(() => '');
      this.draw({ fighters: this.fighters });
      this.typing = new EventTarget();
      this.onAdvance(
        this.typing,
        () => {
          this.fighters[effect.side].bubble =
            effect.fighters[effect.side].bubble;
          this.draw({ fighters: this.fighters });
        },
        signal,
      );
    }
    draw({ fighters }) {
      const ctx = this.context;
      fighters.forEach(({ bubble }, side) => {
        if (!bubble.length) return;
        const x = side ? 184 : 144;
        const y = side ? 304 : 32;
        ctx.fillRect(x, y, 292, 64);
        ctx.drawImage({ width: 16, height: 64 }, x, y);
        ctx.drawImage({ width: 16, height: 64 }, x + 276, y);
        ctx.fillRect(x + 16, y, 261, 64);
        ctx.drawImage({ width: 16, height: 16 }, side ? 476 : 128, y + 24);
        for (const [index, line] of bubble.entries())
          ctx.fillText(line, x + 16, y + 5 + 20 * index);
      });
    }
    input(_text, signal, submit) {
      this.submit = submit;
      this.advance = new EventTarget();
      this.onAdvance(this.advance, submit, signal);
      return true;
    }
    skippable(signal, run) {
      const controller = new AbortController();
      this.skip = new EventTarget();
      this.onAdvance(this.skip, () => controller.abort(), signal);
      return run(controller.signal);
    }
    onAdvance(button, advance, signal) {
      for (const type of ['contextmenu', 'click'])
        button.addEventListener(type, advance, { signal });
    }
    close() {}
  }

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', {
    value: { now: () => clock },
    configurable: true,
  });
  globalThis.System = {
    import: async (module) =>
      module.endsWith('duel-view.ts')
        ? { ScriptedDuelView: View }
        : { duelPageHoldMs: (speed) => [500, 1200, 2000][speed] },
  };
  globalThis.xingaiEvidence = [{ id: 'S_067', lastSite: site }];
  t.after(() => {
    Object.defineProperty(globalThis, 'performance', previous);
    delete globalThis.System;
    delete globalThis.xingaiEvidence;
    delete globalThis.xingaiDuelEvidence;
  });
  // The browser runner injects this function by itself.
  await (0, eval)(`(${observeDuelEvidence.toString()})('S_067')`);
  const view = new View();
  const drawImage = view.context.drawImage;
  const signal = new AbortController().signal;
  const pointers = [
    [5, 1, 3, ['First line', 'Second line']],
    [6, 0, 134, ['Reply', 'Second line']],
    [9, 1, 3, ['Challenge']],
    [15, 0, 134, ['Defeat']],
    [20, 1, 3, ['Victory']],
  ];
  for (const [pc, side, person, bubble] of pointers) {
    site.pc = pc;
    clock += 100;
    view.apply(
      {
        cue: 'speech',
        side,
        page: 0,
        mode: 1,
        fighters: side ? [{}, { person, bubble }] : [{ person, bubble }, {}],
      },
      signal,
    );
    clock += 50;
    if (pc === 5) view.typing.dispatchEvent(new Event('contextmenu'));
    else {
      view.fighters[side].bubble = bubble;
      view.draw({ fighters: view.fighters });
    }
    view.input(bubble.join('\n'), signal, () => true);
    clock += 600;
    if (pc === 6) view.advance.dispatchEvent(new Event('contextmenu'));
    else view.submit();
  }
  site.pc = 21;
  const close = view.apply(
    { cue: 'close', skippableMilliseconds: 3000 },
    signal,
  );
  clock += 20;
  view.skip.dispatchEvent(new Event('contextmenu'));
  await close;

  const { pages, closes } = globalThis.xingaiDuelEvidence;
  assert.deepEqual(
    pages.map((page) => [
      page.instruction,
      page.side,
      page.speaker,
      page.paintedLines,
    ]),
    pointers,
  );
  assert.deepEqual(
    pages.map((page) => page.holdEnd),
    ['timer', 'input', 'timer', 'timer', 'timer'],
  );
  assert.deepEqual(
    pages.map((page) => page.typingEnd),
    ['input', 'complete', 'complete', 'complete', 'complete'],
  );
  assert.deepEqual(
    pages.map((page) => page.finishedAtMs - page.holdStartedAtMs),
    Array(5).fill(600),
  );
  assert.deepEqual(pages[0].geometry, {
    body: [192, 388, 292, 64],
    fill: [208, 388, 261, 64],
    pieces: {
      left: [192, 388, 16, 64],
      right: [468, 388, 16, 64],
      tail: [484, 412, 16, 16],
    },
    textOrigins: [
      [208, 393],
      [208, 413],
    ],
  });
  assert.deepEqual(pages[1].geometry.body, [152, 116, 292, 64]);
  assert.deepEqual(
    pages[0].inputs.map(({ phase, control }) => [phase, control]),
    [['typing', 'right-click']],
  );
  assert.deepEqual(
    pages[1].inputs.map(({ phase, control }) => [phase, control]),
    [['hold', 'right-click']],
  );
  assert.equal(pages[0].nominalHoldMs, 1200);
  assert.equal(closes[0].nominalHoldMs, 3000);
  assert.equal(closes[0].holdEnd, 'input');
  assert.equal(closes[0].inputs[0].phase, 'close');
  assert.equal(view.context.drawImage, drawImage);
});
