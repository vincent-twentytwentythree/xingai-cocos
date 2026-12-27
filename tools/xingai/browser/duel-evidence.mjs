/** Passively observe duel pages, paint calls and controls in the loaded export. */
export async function observeDuelEvidence(scenario = 'S_067') {
  if (globalThis.xingaiDuelEvidence) return;
  const [{ ScriptedDuelView }, { duelPageHoldMs }] = await Promise.all([
    globalThis.System.import('chunks:///_virtual/duel-view.ts'),
    globalThis.System.import('chunks:///_virtual/duel-playback.ts'),
  ]);
  const { prototype } = ScriptedDuelView;
  const evidence = { pages: [], closes: [] };
  const pages = new WeakMap();
  const closes = new WeakMap();
  const closingDelay = new WeakMap();
  const now = () => globalThis.performance.now();
  const current = () => globalThis.xingaiEvidence?.at(-1);
  const wrap = (name, observe) => {
    const original = prototype[name];
    if (typeof original !== 'function')
      throw new TypeError('Published duel observer target is missing: ' + name);
    prototype[name] = function (...args) {
      return observe.call(this, original, args);
    };
  };

  function finish(active, reason) {
    if (!active || active.record.finishedAtMs !== undefined) return;
    active.record.finishedAtMs = now();
    active.record.holdEnd = reason;
  }

  wrap('apply', function (original, [effect, signal]) {
    const segment = current();
    if (!signal.aborted && segment?.id === scenario && effect.cue === 'close')
      closingDelay.set(this, effect.skippableMilliseconds);
    if (
      !signal.aborted &&
      segment?.id === scenario &&
      effect.cue === 'speech' &&
      effect.mode !== 0
    ) {
      const speaker = effect.fighters[effect.side];
      if (speaker.bubble.length) {
        const site = segment.lastSite;
        const record = {
          scenario,
          scene: site?.scene,
          section: site?.section,
          instruction: site?.pc,
          side: effect.side,
          speaker: speaker.person,
          page: effect.page,
          mode: effect.mode,
          lines: [...speaker.bubble],
          startedAtMs: now(),
          inputs: [],
        };
        pages.set(this, { record, phase: 'typing' });
        evidence.pages.push(record);
      }
    }
    return original.call(this, effect, signal);
  });

  wrap('input', function (original, [text, signal, submit]) {
    const active = pages.get(this);
    if (!active) return original.call(this, text, signal, submit);
    const { record } = active;
    record.holdStartedAtMs = now();
    record.speed = this.options.textSpeed?.() ?? 1;
    record.nominalHoldMs = duelPageHoldMs(record.speed);
    record.typingEnd = record.inputs.some(({ phase }) => phase === 'typing')
      ? 'input'
      : 'complete';
    active.phase = 'hold';
    const started = original.call(this, text, signal, () => {
      const accepted = submit();
      if (accepted) {
        finish(active, active.control ? 'input' : 'timer');
        if (pages.get(this) === active) pages.delete(this);
      }
      return accepted;
    });
    if (!started) {
      finish(active, 'cancelled');
      pages.delete(this);
    }
    return started;
  });

  wrap('skippable', function (original, [signal, run]) {
    const segment = current();
    if (
      signal.aborted ||
      segment?.id !== scenario ||
      this.canvas.dataset.duelCue !== 'close'
    )
      return original.call(this, signal, run);
    const site = segment.lastSite;
    const record = {
      scenario,
      scene: site?.scene,
      section: site?.section,
      instruction: site?.pc,
      startedAtMs: now(),
      nominalHoldMs: closingDelay.get(this),
      inputs: [],
    };
    closingDelay.delete(this);
    const active = { record, phase: 'close' };
    closes.set(this, active);
    evidence.closes.push(record);
    const end = () => {
      finish(
        active,
        signal.aborted ? 'cancelled' : record.inputs.length ? 'input' : 'timer',
      );
      if (closes.get(this) === active) closes.delete(this);
    };
    const result = original.call(this, signal, run);
    result.then(end, end);
    return result;
  });

  wrap('close', function (original, args) {
    finish(pages.get(this), 'cancelled');
    finish(closes.get(this), 'cancelled');
    pages.delete(this);
    closes.delete(this);
    return original.apply(this, args);
  });

  wrap('onAdvance', function (original, [button, advance, signal]) {
    // The callback runs synchronously from an app control or has no DOM event.
    let event;
    let key;
    const remember = (value) => {
      event = value;
      if (value.type === 'keydown') key = value.key;
      globalThis.queueMicrotask(() => {
        if (event === value) event = undefined;
      });
    };
    for (const type of ['click', 'contextmenu', 'keydown'])
      button.addEventListener(type, remember, { capture: true, signal });
    return original.call(
      this,
      button,
      () => {
        const active = closes.get(this) ?? pages.get(this);
        if (!event || !active) return advance();
        const control =
          event.type === 'contextmenu'
            ? 'right-click'
            : event.type === 'click' && event.detail
              ? 'left-click'
              : 'key';
        active.control = { phase: active.phase, atMs: now(), control };
        if (control === 'key') active.control.key = event.key ?? key ?? null;
        active.record.inputs.push(active.control);
        try {
          return advance();
        } finally {
          active.control = undefined;
        }
      },
      signal,
    );
  });

  function readPaint(context, draw) {
    const painted = [];
    let bubble;
    const point = (x, y) => {
      const { a, b, c, d, e, f } = context.getTransform();
      return [a * x + c * y + e, b * x + d * y + f];
    };
    const rect = (x, y, w, h) => [...point(x, y), w, h];
    const methods = {};
    const intercept = (name, observe) => {
      methods[name] = Object.getOwnPropertyDescriptor(context, name);
      const original = context[name];
      context[name] = function (...args) {
        observe(...args);
        return original.apply(this, args);
      };
    };
    try {
      intercept('fillRect', (x, y, w, h) => {
        if (h !== 64 || context.fillStyle !== '#ffffff') return;
        if (!bubble || bubble.geometry.fill) {
          bubble = {
            geometry: { body: rect(x, y, w, h), pieces: {}, textOrigins: [] },
            paintedLines: [],
          };
          painted.push(bubble);
        } else {
          bubble.geometry.fill = rect(x, y, w, h);
        }
      });
      intercept('drawImage', (image, x, y, ...other) => {
        if (!bubble || other.length) return;
        const [left] = bubble.geometry.body;
        const pos = rect(x, y, image.width, image.height);
        const part = bubble.geometry.fill
          ? 'tail'
          : pos[0] === left
            ? 'left'
            : 'right';
        bubble.geometry.pieces[part] = pos;
      });
      intercept('fillText', (line, x, y) => {
        if (!bubble?.geometry.fill) return;
        bubble.paintedLines.push(line);
        bubble.geometry.textOrigins.push(point(x, y));
      });
      draw();
    } finally {
      for (const [name, descriptor] of Object.entries(methods)) {
        if (descriptor) Object.defineProperty(context, name, descriptor);
        else delete context[name];
      }
    }
    return painted;
  }

  wrap('draw', function (original, [frame]) {
    const active = pages.get(this);
    if (!active) return original.call(this, frame);
    const painted = readPaint(this.context, () => original.call(this, frame));
    const sides = frame.fighters.flatMap((fighter, side) =>
      fighter.bubble.length ? [side] : [],
    );
    const { record } = active;
    const match = painted[sides.indexOf(record.side)];
    if (!match?.geometry.fill) return;
    Object.assign(record, match);
    const timestamp = now();
    record.firstPaintAtMs ??= timestamp;
    if (
      record.lines.every((line, index) => line === record.paintedLines[index])
    )
      record.fullTextPaintAtMs ??= timestamp;
  });

  globalThis.xingaiDuelEvidence = evidence;
}
