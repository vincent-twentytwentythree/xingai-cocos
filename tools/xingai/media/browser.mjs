/* global URL, WebSocket, fetch */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';

const [directory, executable] = process.argv.slice(2);
if (!directory || !executable)
  throw new Error('Pass a fixture directory and Chrome executable');
const root = resolve(directory);
const profile = await mkdtemp(join(tmpdir(), 'xingai-media-chrome-'));
const server = createServer(async (request, response) => {
  try {
    let pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') {
      response.setHeader('Content-Type', 'text/html');
      response.end(
        '<!doctype html><button>Run test</button><video></video><script type="module" src="/probe.mjs"></script>',
      );
      return;
    }
    if (!extname(pathname)) pathname += '.js';
    const path =
      pathname === '/probe.mjs'
        ? join(import.meta.dirname, 'probe.mjs')
        : join(root, pathname);
    if (['.js', '.mjs'].includes(extname(path)))
      response.setHeader('Content-Type', 'text/javascript');
    response.end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(
  executable,
  [
    '--headless',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    origin,
  ],
  { stdio: 'ignore' },
);
const exited = new Promise((resolve) => chrome.once('close', resolve));

async function until(action, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const value = await action();
    if (value) return value;
    await wait(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

let socket;
try {
  const port = await until(async () => {
    try {
      return (
        await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      ).split('\n')[0];
    } catch {
      return undefined;
    }
  }, 'Chrome');
  const pages = await (
    await fetch(`http://127.0.0.1:${port}/json/list`)
  ).json();
  const page = pages.find(({ url }) => url.startsWith(origin));
  assert(page);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  const errors = [];
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown')
      errors.push(message.params.exceptionDetails.exception?.description);
    const finish = pending.get(message.id);
    if (finish) {
      pending.delete(message.id);
      finish(message);
    }
  });
  async function send(method, params = {}) {
    const id = ++sequence;
    const message = await new Promise((resolve) => {
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (message.error) throw new Error(message.error.message);
    return message.result;
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
    });
    return result.result.value;
  }
  await send('Runtime.enable');
  await until(async () => {
    if (errors.length) throw new Error(errors.join('\n'));
    return evaluate('globalThis.mediaReady');
  }, 'test module');
  const [x, y] = await evaluate(
    '(() => { const r = document.querySelector("button").getBoundingClientRect(); return [r.x + 3, r.y + 3]; })()',
  );
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  const result = await until(
    () => evaluate('globalThis.mediaResult'),
    'media result',
  );
  assert.equal(result.status, 'ok', result.reason);
  assert.deepEqual(errors, []);
  const version = await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json();
  process.stdout.write(
    JSON.stringify({ browser: version.Browser, ...result }, null, 2) + '\n',
  );
} finally {
  socket?.close();
  server.close();
  chrome.kill();
  await exited;
  await rm(profile, { recursive: true, force: true });
}
