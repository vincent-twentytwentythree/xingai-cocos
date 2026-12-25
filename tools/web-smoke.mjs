import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';

class DevTools {
  requests = new Map();
  errors = [];
  sequence = 0;

  constructor(socket) {
    this.socket = socket;
    socket.addEventListener('message', ({ data }) => {
      const reply = JSON.parse(data);
      const request = this.requests.get(reply.id);
      if (request) {
        this.requests.delete(reply.id);
        if (reply.error) request.reject(new Error(reply.error.message));
        else request.resolve(reply.result);
      }
      if (reply.method === 'Runtime.exceptionThrown') {
        const details = reply.params.exceptionDetails;
        this.errors.push(details.exception?.description ?? details.text);
      }
      if (
        reply.method === 'Runtime.consoleAPICalled' &&
        reply.params.type === 'error'
      ) {
        this.errors.push(
          reply.params.args
            .map((arg) => arg.value ?? arg.description)
            .join(' '),
        );
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(code) {
    const reply = await this.send('Runtime.evaluate', {
      expression: `(async () => {
        if (!globalThis.System) return null;
        const cc = await System.import('cc');
        const canvas = cc.director.getScene()?.getChildByName('Canvas');
        const game = canvas?.getComponent('RelayGame');
        if (!game?.current) return null;
        const dom = document.getElementById('GameCanvas');
        const find = (node, name) => {
          if (!node?.activeInHierarchy) return null;
          if (node.name === name) return node;
          for (const child of node.children) {
            const hit = find(child, name);
            if (hit) return hit;
          }
          return null;
        };
        const screen = (position) => {
          const point = canvas.getComponent(cc.Canvas).cameraComponent.worldToScreen(position);
          const bounds = dom.getBoundingClientRect();
          return { x: bounds.left + point.x * bounds.width / dom.width,
            y: bounds.bottom - point.y * bounds.height / dom.height };
        };
        return await (async () => { ${code} })();
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (reply.exceptionDetails)
      throw new Error(
        reply.exceptionDetails.exception?.description ??
          reply.exceptionDetails.text,
      );
    return reply.result.value;
  }

  async until(code, description) {
    for (let step = 0; step < 80; step++) {
      const result = await this.evaluate(code);
      if (result) return result;
      if (this.errors.length) throw new Error(this.errors.join('\n'));
      await wait(100);
    }
    throw new Error('Timed out waiting for ' + description);
  }

  async pointer(point, touch = false) {
    if (touch) {
      await this.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [point],
      });
      await this.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
    } else {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        ...point,
      });
      await this.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...point,
        button: 'left',
        clickCount: 1,
      });
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...point,
        button: 'left',
        clickCount: 1,
      });
    }
  }

  async click(name, touch = false) {
    const point = await this.until(
      `const node = find(canvas, ${JSON.stringify(name)});
      return node ? screen(node.worldPosition) : null;`,
      name,
    );
    await this.pointer(point, touch);
    await wait(60);
  }

  async cell(x, y, touch = false) {
    const point = await this.until(
      `const board = game.board;
      return !game.busy && board?.surface.active ? screen(board.field.getComponent(cc.UITransform)
        .convertToWorldSpaceAR(board.position({ x: ${x}, y: ${y} }))) : null;`,
      'board cell',
    );
    await this.pointer(point, touch);
  }

  resize(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
}

async function run(dev, url) {
  await dev.send('Runtime.enable');
  await dev.send('Page.enable');
  await dev.resize(1280, 800);
  await dev.send('Page.navigate', { url });
  await dev.until('return game.current.mode === "menu";', 'title screen');
  await dev.click('Start expedition');
  await dev.click('Inventory');
  await dev.click('Equip pike');
  await dev.click('Close panel');
  assert.equal(
    await dev.evaluate(
      'return game.current.state.party.members[0].equipment.weapon;',
    ),
    'pike',
  );
  await dev.click('Continue story');
  await dev.click('Choice quiet');
  for (let step = 0; step < 3; step++) await dev.click('Continue story');
  await dev.until('return game.current.mode === "battle";', 'battle');
  await dev.cell(0, 1);
  await dev.cell(1, 1);
  await dev.until(
    'return !game.busy && game.current.state.battle.units[0].cell.x === 1;',
    'movement',
  );
  assert.equal(
    await dev.evaluate('return game.audio.source.clip.name;'),
    'move',
  );

  await dev.resize(480, 820);
  await dev.send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 1,
  });
  await dev.until(
    'return dom.getBoundingClientRect().width === 480;',
    'narrow canvas',
  );
  await dev.click('Settings', true);
  await dev.click('Audio setting', true);
  assert.equal(await dev.evaluate('return game.muted;'), true);
  await dev.click('Audio setting', true);
  await dev.click('Close panel', true);
  await dev.cell(1, 1, true);
  assert.equal(await dev.evaluate('return game.selected;'), 'mara');
  await dev.click('Skill spark', true);
  await dev.cell(4, 1, true);
  await dev.until(
    'return !game.busy && game.current.state.battle.units[2].hp === 2;',
    'skill attack',
  );
  assert.equal(
    await dev.evaluate('return game.audio.source.clip.name;'),
    'attack',
  );

  await dev.click('End turn', true);
  const mode = await dev.until(
    `return game.current.mode === 'result' ? 'result' :
    !game.busy && game.current.state.battle?.faction === 'player' ? 'player' : null;`,
    'AI turn completion',
  );
  if (mode === 'player') {
    await dev.cell(1, 1, true);
    await dev.click('Skill spark', true);
    await dev.cell(4, 1, true);
  }
  await dev.until('return game.current.mode === "result";', 'battle result');
  assert.equal(
    await dev.evaluate('return game.current.state.battle.outcome;'),
    'victory',
  );
  await dev.click('Continue from result', true);
  await dev.click('Continue story', true);
  await dev.until(
    'return game.current.state.scenario.rewards.includes("relay-coil");',
    'reward',
  );
  await dev.click('Save and load', true);
  await dev.click('Save manual', true);
  await dev.until(
    'return !game.busy && JSON.parse(localStorage.getItem("signal-bridge/save/manual") ?? "null")?.state.scenario.rewards.includes("relay-coil");',
    'manual save',
  );

  await dev.send('Page.reload', { ignoreCache: true });
  await dev.until(
    'return game.current.mode === "menu";',
    'reloaded title screen',
  );
  await dev.click('Save and load', true);
  await dev.click('Load manual', true);
  await dev.until(
    'return !game.busy && game.current.request?.id === "tower";',
    'restored checkpoint',
  );
  assert.deepEqual(
    await dev.evaluate(`return {
    level: game.current.state.party.members[0].level,
    rewards: game.current.state.scenario.rewards,
    result: game.current.state.scenario.variables['crossing-result'],
  };`),
    { level: 2, rewards: ['relay-coil'], result: 'victory' },
  );
  await dev.click('Continue story', true);
  await dev.until(
    'return game.current.state.scenario.scene === "tower" && game.current.request?.id === "signal";',
    'next story scene',
  );
  await dev.click('Continue story', true);
  await dev.until(
    'return game.current.mode === "complete";',
    'campaign completion',
  );
  assert.deepEqual(dev.errors, []);
  console.log(
    'PASS: title, story choice, movement, skill, AI turn, victory, reward, save, reload, load, next scene and completion. Desktop mouse and narrow touch verified.',
  );
}

const [url, chrome] = process.argv.slice(2);
if (!url || !chrome)
  throw new Error(
    'Usage: node tools/web-smoke.mjs <served Web Desktop URL> <Chrome executable>',
  );
const profile = await mkdtemp(join(tmpdir(), 'signal-bridge-smoke-'));
const browser = spawn(
  chrome,
  [
    '--headless',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    '--enable-webgl',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let browserError;
browser.on('error', (error) => {
  browserError = error;
});
const closed = new Promise((resolve) => browser.once('close', resolve));
try {
  let port;
  for (let retry = 0; retry < 80 && !port; retry++) {
    if (browserError) throw browserError;
    try {
      [port] = (
        await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      ).split('\n');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await wait(100);
    }
  }
  if (!port) throw new Error('Chrome did not start');
  const targets = await (
    await globalThis.fetch('http://127.0.0.1:' + port + '/json/list')
  ).json();
  const socket = new globalThis.WebSocket(
    targets.find((target) => target.type === 'page').webSocketDebuggerUrl,
  );
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  try {
    await run(new DevTools(socket), url);
  } finally {
    socket.close();
  }
} finally {
  browser.kill();
  await closed;
  await rm(profile, { recursive: true, force: true });
}
