import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { until, withChrome } from './devtools.mjs';

// Run against an existing Web candidate. withChrome gives this probe its own profile.
const url = process.argv[2] ?? 'http://127.0.0.1:18786/';
const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const output =
  process.env.XINGAI_BROWSER_OUTPUT ?? '.xingai/evidence/t26-retry';
const picker = '[data-xingai-slot-picker="title-load"][open]';
const slots = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const damaged = [2, 7];

// Invoked in the isolated browser. Seed only from the game's own opening save.
async function probeDatabase(action) {
  const database = await new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open('xingai.campaign-slots');
    request.onupgradeneeded = () => request.transaction.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    if (action !== 'seed' || error.name !== 'AbortError') throw error;
  });
  if (!database) return;
  try {
    const transaction = database.transaction(
      'slots',
      ['seed', 'damage'].includes(action) ? 'readwrite' : 'readonly',
    );
    const store = transaction.objectStore('slots');
    return await new Promise((resolve, reject) => {
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error);
      const read = store.getAll();
      read.onsuccess = () => {
        const records = read.result;
        if (action === 'seed') {
          if (records.length !== 1 || records[0].slot !== -1) return;
          const seed = records[0];
          const summary = JSON.parse(seed.summary);
          if (summary.scenario !== 300) return;
          for (let slot = 0; slot < 10; slot++) store.add({ ...seed, slot });
          result = summary;
        } else if (action === 'damage') {
          for (const [slot, field] of [
            [2, 'body'],
            [7, 'summary'],
          ]) {
            const record = records.find((entry) => entry.slot === slot);
            store.put({ ...record, [field]: '{' });
          }
          // Keep the original autosave to confirm the rejected load cannot replace it.
          globalThis.titleSlotSeed = records[0];
        } else {
          const seed = globalThis.titleSlotSeed;
          result = {
            autosave:
              records[0]?.body === seed.body &&
              records[0]?.summary === seed.summary,
            unchanged: records
              .filter(
                ({ slot, body, summary }) =>
                  slot < 0 ||
                  (body === (slot === 2 ? '{' : seed.body) &&
                    summary === (slot === 7 ? '{' : seed.summary)),
              )
              .map(({ slot }) => slot),
          };
        }
      };
    });
  } finally {
    database.close();
  }
}

await mkdir(output, { recursive: true });
await withChrome(chrome, async ({ send, evaluate, errors, version }) => {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 960,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const db = (action) =>
    evaluate(`(${probeDatabase})(${JSON.stringify(action)})`);
  const wait = (expression, label) =>
    until(() => evaluate(expression), label).catch(async (error) => {
      const state =
        await evaluate(`({ phase: document.documentElement.dataset.xingaiPhase,
        scenario: document.querySelector('[data-xingai-campaign]')?.dataset.scenario })`);
      throw new Error(`${error.message}: ${JSON.stringify({ state, errors })}`);
    });
  const click = async (point) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        ...point,
        button: 'left',
        clickCount: 1,
      });
  };
  const control = (selector) =>
    wait(
      `(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled) return;
      button.scrollIntoView({ block: 'nearest' });
      const r = button.getBoundingClientRect();
      if (r.width && r.height) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`,
      selector,
    ).then(click);
  const titleCommand = async (y) => {
    await click(
      await evaluate(`(() => {
      const r = document.getElementById('GameCanvas').getBoundingClientRect();
      const scale = Math.min(r.width / 640, r.height / 480);
      return { x: r.x + r.width / 2 + 200 * scale, y: r.y + r.height / 2 + ${y} * scale };
    })()`),
    );
  };
  const enterTitle = async () => {
    await control('[data-xingai-intro] button:last-child');
    await wait(
      "document.documentElement.dataset.xingaiPhase === 'title'",
      'title',
    );
  };
  const openPicker = async () => {
    await titleCommand(-70);
    return wait(
      `(() => {
      const dialog = document.querySelector('${picker}[aria-busy="false"]');
      if (dialog) return [...dialog.querySelectorAll('[data-xingai-slot]')].map(button => ({
        slot: Number(button.dataset.xingaiSlot),
        enabled: !button.disabled,
        label: button.children[1].textContent,
        savedAt: button.querySelector('time')?.dateTime ?? null,
      }));
    })()`,
      'title slots',
    );
  };
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, name + '.png'),
      Buffer.from(shot.data, 'base64'),
    );
  };
  const restore = async (slot) => {
    await control(`${picker} [data-xingai-slot="${slot}"]`);
    await wait(
      `!document.querySelector('${picker}') &&
      document.querySelector('[data-xingai-campaign]')?.dataset.scenario === 'R_150.eex'`,
      'restored opening',
    );
  };

  await send('Page.navigate', { url });
  await enterTitle();
  await titleCommand(-134);
  await wait(
    "document.querySelector('[data-xingai-campaign]')?.dataset.scenario === 'R_150.eex'",
    'new opening',
  );
  const seed = await until(() => db('seed'), 'committed opening autosave');
  await send('Page.reload');
  await enterTitle();

  const full = await openPicker();
  const label = seed.chapterTitle.trim() || `劇本 ${seed.scenario}`;
  assert.deepEqual(
    full,
    slots.map((slot) => ({
      slot,
      enabled: true,
      label,
      savedAt: seed.savedAt,
    })),
  );
  await screenshot('title-slots-full');

  await db('damage');
  await control(`${picker} [data-xingai-slot="${damaged[0]}"]`);
  await wait(
    `document.querySelector('${picker}[aria-busy="false"] [data-xingai-slot-status]')?.textContent === '無法讀取這個進度。'`,
    'rejected load with stale listing',
  );
  assert.equal(
    await evaluate('document.documentElement.dataset.xingaiPhase'),
    'title',
  );
  assert.deepEqual(await db('verify'), { autosave: true, unchanged: slots });

  await control(`${picker} [data-xingai-slot-close]`);
  const partial = await openPicker();
  assert.deepEqual(
    partial,
    full.map((row) =>
      damaged.includes(row.slot)
        ? { ...row, enabled: false, label: '——空——', savedAt: null }
        : row,
    ),
  );
  await screenshot('title-slots-damaged');
  await restore(9);
  assert.deepEqual((await db('verify')).unchanged, slots);

  await send('Page.reload');
  await enterTitle();
  const reopened = await openPicker();
  assert.deepEqual(reopened.slice(1), partial.slice(1));
  assert.equal(reopened[0].slot, -1);
  assert.equal(reopened[0].enabled, true);
  await restore(-1);
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, 'title-slots.json'),
    JSON.stringify(
      {
        browser: version,
        url,
        full,
        partial,
        restored: [9, -1],
      },
      null,
      2,
    ) + '\n',
  );
});
