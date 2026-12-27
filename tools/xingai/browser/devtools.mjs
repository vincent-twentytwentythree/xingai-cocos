import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';

export async function until(check, label, timeout = 20_000, interval = 75) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await wait(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export async function withChrome(executable, run) {
  const graphics = env.XINGAI_CHROME_GRAPHICS ?? 'swiftshader';
  if (!['default', 'swiftshader'].includes(graphics))
    throw new Error('XINGAI_CHROME_GRAPHICS must be default or swiftshader');
  const profile = await mkdtemp(join(tmpdir(), 'xingai-title-'));
  const chrome = spawn(
    executable,
    [
      '--headless',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      ...(graphics === 'default'
        ? []
        : [
            '--enable-webgl',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
          ]),
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let failure;
  chrome.once('error', (error) => {
    failure = error;
  });
  const exited = new Promise((done) => chrome.once('close', done));
  let socket;
  try {
    const port = await until(async () => {
      if (failure) throw failure;
      try {
        return (
          await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
        ).split('\n')[0];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }, 'Chrome DevTools');
    const endpoint = `http://127.0.0.1:${port}`;
    const profiles = await globalThis
      .fetch(endpoint + '/json/list')
      .then((response) => response.json());
    socket = new globalThis.WebSocket(
      profiles.find(({ type }) => type === 'page').webSocketDebuggerUrl,
    );
    await new Promise((done, fail) => {
      socket.addEventListener('open', done, { once: true });
      socket.addEventListener('error', fail, { once: true });
    });
    const requests = new Map();
    const errors = [];
    const warnings = [];
    let sequence = 0;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const done = requests.get(message.id);
      if (done) {
        requests.delete(message.id);
        done(message);
      }
      if (message.method === 'Runtime.exceptionThrown') {
        errors.push(
          message.params.exceptionDetails.exception?.description ??
            message.params.exceptionDetails.text,
        );
      }
      if (message.method === 'Runtime.consoleAPICalled') {
        const target = { error: errors, warning: warnings }[
          message.params.type
        ];
        target?.push(
          message.params.args
            .map(({ value, description }) => value ?? description)
            .join(' '),
        );
      }
    });
    async function send(method, params = {}, timeoutMs = 20_000) {
      const id = ++sequence;
      const message = await new Promise((done, fail) => {
        const timeout = globalThis.setTimeout(() => {
          requests.delete(id);
          fail(new Error(`No Chrome response for ${method}`));
        }, timeoutMs);
        requests.set(id, (reply) => {
          globalThis.clearTimeout(timeout);
          done(reply);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
    async function evaluate(expression, timeoutMs) {
      const result = await send(
        'Runtime.evaluate',
        {
          expression,
          awaitPromise: true,
          returnByValue: true,
        },
        timeoutMs,
      );
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ??
            result.exceptionDetails.text,
        );
      }
      return result.result.value;
    }
    const version = await globalThis
      .fetch(endpoint + '/json/version')
      .then((response) => response.json());
    return await run({
      chromePid: chrome.pid,
      graphics,
      send,
      evaluate,
      errors,
      warnings,
      version: version.Browser,
    });
  } finally {
    socket?.close();
    chrome.kill();
    await exited;
    // Chrome helpers can finish writing a profile after the main process exits.
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
