import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { rolldown } from 'rolldown';
import { until, withChrome } from './devtools.mjs';

// Run with node tools/xingai/browser/test-campaign-slots.mjs --chrome /path/to/chrome
const { values } = parseArgs({ options: { chrome: { type: 'string' } } });
const chrome =
  values.chrome ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');
const bundle = await rolldown({
  input: join(import.meta.dirname, 'test-campaign-slots-page.mjs'),
  platform: 'browser',
});
const {
  output: [entry],
} = await bundle.generate({ format: 'esm' });
await bundle.close();

const server = createServer((request, response) => {
  if (request.url === '/test.mjs') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    response.end(entry.code);
  } else {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Campaign slot storage test</title>');
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

try {
  await withChrome(chrome, async ({ send, evaluate, errors, version }) => {
    await send('Page.enable');
    await send('Runtime.enable');
    const run = (test) =>
      evaluate(`import('/test.mjs').then(tests => tests.${test}())`);
    const load = () =>
      until(async () => {
        try {
          return await evaluate(
            `location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`,
          );
        } catch (error) {
          if (/context|navigated/i.test(error.message)) return false;
          throw error;
        }
      }, 'campaign slot test page');
    await send('Page.navigate', { url: origin });
    await load();
    console.log(
      `${version}: stored ${await run('populate')} bytes across 11 campaign slots in call order`,
    );
    await run('corrupt');
    await run('interrupt');
    await send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
    try {
      const adjusted = await send('Storage.getUsageAndQuota', { origin });
      assert.equal(adjusted.quota, 1, JSON.stringify(adjusted));
      // Chromium caches available IndexedDB quota for up to 30 seconds.
      await wait(31_000);
      await run('quota');
    } finally {
      await send('Storage.overrideQuotaForOrigin', { origin });
    }
    console.log(
      'Passed malformed metadata, native transaction abort and native quota error',
    );

    const timeOrigin = await evaluate('performance.timeOrigin');
    await send('Page.reload');
    await until(async () => {
      await load();
      return (await evaluate('performance.timeOrigin')) !== timeOrigin;
    }, 'new document after reload');
    await run('verify');
    await run('clear');
    await run('versionChange');
    await run('blockedOpen');
    assert.deepEqual(errors, []);
    console.log(
      'Passed reload, autosave clear, native versionchange and blocked open',
    );
  });
} finally {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
