import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env, argv } from 'node:process';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { setTimeout as pause } from 'node:timers/promises';
import { until, withChrome } from './devtools.mjs';

const [base, out, count = '3', ...filter] = argv.slice(2);
const load = async (path) => JSON.parse(await readFile(path, 'utf8'));
const write = (file, value) =>
  writeFile(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n', {
    flag: 'wx',
  });
const digest = (data) => createHash('sha256').update(data).digest('hex');
const browser =
  env.CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// CDP-only equivalent of the Godot WG_START and WG_PARTY fixture.
// No changes to deployed scripts, stage selection, assets or rendering after entry.
async function install(index) {
  const { System } = globalThis;
  const [{ CampaignState }, { XingaiSession }] = await Promise.all(
    ['campaign2.ts', 'session.ts'].map((name) =>
      System.import('chunks:///_virtual/' + name),
    ),
  );
  const start = CampaignState.prototype.newGame;
  CampaignState.prototype.newGame = function (...args) {
    start.apply(this, args);
    this.scenario = index;
    for (let person = 0; person < 12; person++) this.joinParty(person);
    if (index % 2)
      [...this.partyIds().slice(0, 20), 0xffff].forEach((id, i) =>
        this.memory.w16(0x48b350 + 2 * i, id),
      );
  };
  const record = (globalThis.smokeResult = {
    entries: [],
    prompt: null,
    fault: null,
  });
  const emit = XingaiSession.prototype.emit;
  XingaiSession.prototype.emit = function (phase, details) {
    const entry = details?.entered;
    if (entry) {
      const id = entry.file.replace(/\.eex$/, '');
      if (record.entries.length)
        record.prompt ??= { kind: 'transition', next: id };
      record.entries.push({ id, index: entry.index });
    }
    record.phase = phase.kind;
    if (phase.kind === 'fault') record.fault = phase.message;
    if (phase.kind === 'transition' && phase.transition.kind === 'title')
      record.prompt ??= { kind: 'transition', next: 'title' };
    if (phase.kind === 'waiting') {
      const { kind, payload } = phase.pending.request;
      if (
        kind === 'input' ||
        (payload.kind === 'caption' && payload.text.trim())
      )
        record.prompt ??= { kind: payload.kind, text: payload.text };
    }
    return emit.apply(this, arguments);
  };
}
const clean = (prompt) =>
  prompt?.text === undefined
    ? prompt
    : { ...prompt, text: prompt.text.replace(/\r?\n/g, ' ').trim() };
async function check(row) {
  const { id, godot } = row;
  const raw = await readFile(godot.path);
  assert.equal(digest(raw), godot.sha256);
  const ref = JSON.parse(raw);
  assert.equal(ref.id, id);
  assert.ok(ref.prompt && !ref.error);
  const result = { id, godot, expected: ref.prompt, matched: false };
  try {
    await withChrome(
      browser,
      async ({ evaluate, send, errors, version, graphics }) => {
        Object.assign(result, { version, graphics, errors });
        await send('Runtime.enable');
        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', {
          width: 640,
          height: 480,
          deviceScaleFactor: 1,
          mobile: false,
        });
        // The Godot R_150 fixture includes the guide. Verify the player-facing
        // opening independently in main-story-start.mjs.
        const page = new globalThis.URL(base);
        if (id === 'R_150') page.searchParams.set('opening', 'original');
        result.url = page.href;
        await send('Page.navigate', { url: page.href });
        const title = "document.documentElement?.dataset.xingaiPhase==='title'";
        await until(
          () =>
            evaluate(
              '(' +
                title +
                ")||!!document.querySelector('[data-xingai-intro] button:last-of-type')",
            ),
          'intro',
        );
        await evaluate(
          "document.querySelector('[data-xingai-intro] button:last-of-type')?.click()",
        );
        await until(() => evaluate(title), 'title');
        const index = Number(id.slice(2)) * 2 + Number(id.startsWith('S'));
        await evaluate('(' + install + ')(' + index + ')');
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
          await send('Input.dispatchMouseEvent', {
            type,
            x: 520,
            y: 105,
            ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
          });
        try {
          await until(
            () => evaluate('Boolean(smokeResult.fault||smokeResult.prompt)'),
            'scenario prompt',
            60000,
            150,
          );
          await pause(1100);
        } finally {
          result.observed = await evaluate('smokeResult');
          result.screen = await evaluate(
            '({phase:document.documentElement.dataset.xingaiPhase,text:document.body.innerText.slice(0,500)})',
          );
          const frame = Buffer.from(
            (await send('Page.captureScreenshot', { format: 'png' })).data,
            'base64',
          );
          result.frame = digest(frame);
          await writeFile(join(out, id + '.png'), frame, { flag: 'wx' });
        }
        assert.deepEqual(result.observed.entries[0], { id, index });
        assert.deepEqual(clean(result.observed.prompt), clean(ref.prompt));
        assert.ok(!result.observed.fault, result.observed.fault);
        assert.deepEqual(errors, []);
      },
    );
    result.matched = true;
  } catch (error) {
    result.failure = error.message;
  }
  await write(id, result);
  globalThis.console.log(
    id,
    result.matched ? 'matched' : result.failure.slice(0, 180),
  );
  return result.matched;
}
const register = await load('docs/SCENARIO_TESTS.json');
const all = filter.length === 1 && filter[0] === '--all';
const ids =
  filter.length && !all
    ? filter
    : register.scenarios
        .filter((t) => all || ['blocked', 'untested'].includes(t.coverage))
        .map((t) => t.id);
const rows = (await load('docs/SCENARIO_OPENINGS.json')).scenarios.filter((t) =>
  ids.includes(t.id),
);
assert.ok(
  rows.length &&
    rows.length === ids.length &&
    Number.isInteger(+count) &&
    +count > 0,
);
await mkdir(out);
const script = await globalThis.fetch(
  new globalThis.URL('assets/main/index.js', base),
);
assert.ok(script.ok);
await write('run', {
  base,
  ids,
  main: digest(Buffer.from(await script.arrayBuffer())),
  started: new Date(),
});
let missed = 0;
await Promise.all(
  Array.from({ length: +count }, async () => {
    while (rows.length) if (!(await check(rows.shift()))) missed++;
  }),
);
if (missed) throw new Error(missed + ' scenarios need review');
