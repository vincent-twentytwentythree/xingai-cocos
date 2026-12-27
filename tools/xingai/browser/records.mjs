import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { until, withChrome } from './devtools.mjs';

const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const url = process.argv[2] ?? 'http://127.0.0.1:18765/';
const output =
  process.env.XINGAI_BROWSER_OUTPUT ?? '.xingai/evidence/t24-records';
await mkdir(output, { recursive: true });
await withChrome(chrome, async ({ send, evaluate, errors, version }) => {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 960,
    height: 720,
    mobile: false,
    deviceScaleFactor: 1,
  });
  const wait = (expression, label) =>
    until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(expression);
    }, label);
  const click = async (point) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        ...point,
        button: 'left',
        clickCount: 1,
      });
  };
  const control = async (selector, fx = 0.5) =>
    click(
      await wait(
        `(()=>{
    const node=document.querySelector('${selector}');
    const r=node?.getBoundingClientRect();
    if(!r?.width||!r.height||node.disabled)return;
    return {x:r.left+r.width*${fx},y:r.top+r.height/2};
  })()`,
        selector,
      ),
    );
  const open = async () => {
    await click({ x: 780, y: 348 });
    return wait(
      "document.querySelector('[data-xingai-title-settings][open] input[name=volume]')?.value",
      'settings open',
    );
  };
  const close = async (mode) => {
    await control('[data-xingai-settings-' + mode + ']');
    await wait(
      "!document.querySelector('[data-xingai-title-settings]')",
      'settings closed',
    );
  };
  const start = async (sequence) => {
    await send('Page.navigate', { url: url + '?record=' + sequence });
    await click(
      await wait(
        `(()=>{const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Skip intro');
      if(!button)return; const r=button.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};})()`,
        'skip intro',
      ),
    );
    await wait(
      "document.documentElement.dataset.xingaiPhase==='title'",
      'title',
    );
    return evaluate('document.documentElement.dataset.xingaiEndings');
  };
  const stored = () =>
    evaluate("JSON.parse(localStorage.getItem('xingai.player-record'))");
  assert.equal(await start(0), '0');
  const initial = await open();
  assert.equal(initial, '100');
  await control('[data-xingai-settings] input[name=volume]', 0.4);
  const selected = await evaluate(
    "document.querySelector('[data-xingai-settings] input[name=volume]').value",
  );
  assert(Number(selected) > 0 && Number(selected) < 100);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    join(output, 'title-settings.png'),
    Buffer.from(shot.data, 'base64'),
  );
  await close('save');
  const record = await stored();
  assert.equal(record.version, 1);
  assert.equal(record.bytes.length, 271);
  assert.equal(record.bytes[7], Number(selected));
  await start(1);
  assert.equal(await open(), selected);
  await control('[data-xingai-settings-defaults]');
  await close('cancel');
  assert.deepEqual(await stored(), record);
  // Only this temporary Chrome profile is used to verify legacy migration.
  await evaluate(
    "localStorage.removeItem('xingai.player-record');localStorage.setItem('xingai.ending-emblems','5')",
  );
  assert.equal(await start(2), '5');
  assert.deepEqual((await stored()).bytes.slice(0, 3), [1, 0, 1]);
  await writeFile(
    join(output, 'record-review.json'),
    JSON.stringify(
      {
        version,
        initial,
        selected,
        reloaded: true,
        cancelled: true,
        migrated: 5,
      },
      null,
      2,
    ) + '\n',
  );
});
