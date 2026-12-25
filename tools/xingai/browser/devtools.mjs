import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export async function until(check, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await wait(75);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export async function withChrome(executable, run) {
  const profile = await mkdtemp(join(tmpdir(), 'xingai-title-'));
  const chrome = spawn(
    executable,
    [
      '--headless',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      '--enable-webgl',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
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
      if (
        message.method === 'Runtime.consoleAPICalled' &&
        message.params.type === 'error'
      ) {
        errors.push(
          message.params.args
            .map(({ value, description }) => value ?? description)
            .join(' '),
        );
      }
    });
    async function send(method, params = {}) {
      const id = ++sequence;
      const message = await new Promise((done, fail) => {
        const timeout = globalThis.setTimeout(() => {
          requests.delete(id);
          fail(new Error(`No Chrome response for ${method}`));
        }, 20_000);
        requests.set(id, (reply) => {
          globalThis.clearTimeout(timeout);
          done(reply);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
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
    return await run({ send, evaluate, errors, version: version.Browser });
  } finally {
    socket?.close();
    chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true });
  }
}
