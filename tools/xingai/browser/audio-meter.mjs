import assert from 'node:assert/strict';
import { until } from './devtools.mjs';

// Sample the mixer immediately before the browser output. This probe runs in
// the test tab only. No sound is recorded and the audible graph is unchanged.
export const audioMeter = `(() => {
  const taps = new Map();
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination, ...ports) {
    const result = connect.call(this, destination, ...ports);
    if (destination === this.context.destination && !taps.has(this)) {
      const tap = this.context.createAnalyser();
      connect.call(this, tap);
      taps.set(this, tap);
    }
    return result;
  };
  const levels = globalThis.xingaiLevels = {};
  const samples = new Float32Array(2048);
  setInterval(() => {
    const key = document.querySelector('[data-xingai-campaign]')?.dataset.scenario ??
      document.documentElement?.dataset.xingaiPhase;
    if (!key) return;
    const level = levels[key] ??= {samples:0, active:0, peak:0};
    let peak = 0;
    for (const meter of taps.values()) {
      if (meter.context.state !== 'running') continue;
      meter.getFloatTimeDomainData(samples);
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    }
    level.samples++;
    if (peak > 0.001) level.active++;
    level.peak = Math.max(level.peak, peak);
  }, 50);
})();`;

export async function checkAudio(evaluate, stage) {
  const levels = await until(
    () =>
      evaluate(
        `globalThis.xingaiLevels?.[${JSON.stringify(stage)}]?.active >= 3 && globalThis.xingaiLevels`,
      ),
    'audio output at ' + stage,
  );
  assert(levels[stage].peak > 0.001);
  return levels;
}
