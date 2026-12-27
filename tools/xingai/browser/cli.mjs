import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { until, withChrome } from './devtools.mjs';

const root = resolve(import.meta.dirname, '../../..');
const commands = ['new-game', 'load', 'settings', 'exit'];
const installAudioProbe = `(() => {
  globalThis.xingaiAudio = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const result = start.apply(this, args);
    if (this.buffer) {
      const sample = this.buffer.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < sample.length; i += Math.max(1, Math.floor(sample.length / 4000))) {
        peak = Math.max(peak, Math.abs(sample[i]));
      }
      xingaiAudio.push({ loop: this.loop, seconds: this.buffer.duration, context: this.context.state, peak });
    }
    return result;
  };
})();`;

const canvas = `(() => {
  const {x,y,width,height} = document.getElementById('GameCanvas').getBoundingClientRect();
  const scale = Math.min(width / 640, height / 480);
  return { x:x+(width-640*scale)/2, y:y+(height-480*scale)/2, width:640*scale, height:480*scale, scale };
})()`;

async function verify(browser, name, url, output) {
  const { send, evaluate, errors } = browser;
  const inputs = [];
  const resize = (width, height, mobile = false) =>
    send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  const waitFor = (expression, label) =>
    until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      const value = await evaluate(expression);
      const failure =
        await evaluate(`document.documentElement.dataset.xingaiPhase === 'error' &&
      System.import('cc').then(cc => cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Xingai Status')?.getChildByName('Message')?.getComponent(cc.Label)?.string)`);
      if (failure) throw new Error(failure);
      return value;
    }, `${name} ${label}`);
  const key = async (value, type) => {
    inputs.push({ type, key: value });
    await send('Input.dispatchKeyEvent', { type, key: value, code: value });
  };
  const mouse = async (type, point) => {
    inputs.push({ type, ...point });
    await send(
      'Input.dispatchMouseEvent',
      type === 'mouseMoved'
        ? { type, ...point }
        : { type, ...point, button: 'left', clickCount: 1 },
    );
  };
  const clip = async () => {
    const { x, y, width, height } = await evaluate(canvas);
    assert(
      Math.abs(width - 960) < 1 && Math.abs(height - 720) < 1,
      `unexpected ${name} crop ${width}×${height}`,
    );
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: 960,
      height: 720,
      scale: 1,
    };
  };
  const screenshot = async (suffix) => {
    const bounds = await clip();
    const image = await send('Page.captureScreenshot', {
      format: 'png',
      clip: bounds,
    });
    await writeFile(
      join(output, name + suffix + '.png'),
      Buffer.from(image.data, 'base64'),
    );
    return bounds;
  };
  const logical = async (x, y) => {
    const area = await evaluate(canvas);
    return { x: area.x + x * area.scale, y: area.y + y * area.scale };
  };
  const state = () => evaluate(`globalThis.xingaiProbe()`);
  async function previewDevice(device) {
    await evaluate(
      `Array.from(document.querySelectorAll('[data-device]')).find(item => item.dataset.device === ${JSON.stringify(device)})?.click()`,
    );
    await waitFor(
      `document.querySelector('#view-select')?.getAttribute('value') === ${JSON.stringify(device)}`,
      `Creator device ${device}`,
    );
    await evaluate(`document.getElementById('GameCanvas').focus()`);
  }
  await resize(960, 720);
  await send('Page.navigate', { url });
  await waitFor(
    `Boolean(document.querySelector('[data-xingai-intro]'))`,
    'intro',
  );
  const skip = await evaluate(`(() => {
    const r = Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Skip intro').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await mouse('mousePressed', skip);
  await mouse('mouseReleased', skip);
  await waitFor(
    `document.documentElement.dataset.xingaiPhase === 'title'`,
    'title',
  );
  if (name === 'preview') {
    await previewDevice('WebpageFullScreen');
    // Wait for the Creator wrapper to finish applying the previous device.
    await evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    if (
      !(await evaluate(
        `${canvas}.width === 960 && document.getElementById('GameCanvas').width === 960`,
      ))
    ) {
      await previewDevice('Apple iPhone 14 Pro');
      await waitFor(`${canvas}.width < 500`, 'reset preview device');
      await previewDevice('WebpageFullScreen');
    }
  }
  await waitFor(
    `${canvas}.width === 960 && ${canvas}.height === 720 &&
    document.getElementById('GameCanvas').width === 960 && document.getElementById('GameCanvas').height === 720`,
    '960×720 capture geometry',
  );
  await evaluate(`(async () => {
    const cc = await System.import('cc');
    cc.profiler?.hideStats();
    const scene = cc.director.getScene();
    const title = scene.getChildByName('Canvas').getChildByName('Xingai Title');
    const art = title.getChildByName('Title Artwork');
    const emitted = globalThis.xingaiCommands = [];
    title.on('xingai-title-command', (command) => emitted.push(command));
    globalThis.xingaiProbe = () => ({
      scene:scene.name, logo:document.documentElement.dataset.xingaiLogo, emitted,
      emblems:art.children.filter(node=>node.name.startsWith('Emblem ')).map(node=>node.active),
      bounds: ${JSON.stringify(commands)}.map(key => {
        const node = art.getChildByName(key);
        const { width, height } = node.getComponent(cc.UITransform).contentSize;
        return [node.position.x + 320 - width/2,240 - node.position.y - height/2,width,height];
      }),
      frames: ${JSON.stringify(commands)}.map(key=>art.getChildByName(key).getComponent(cc.Sprite).spriteFrame.rect.y),
      message:title.getChildByName('Title message').getComponent(cc.Label).string,
      audio:globalThis.xingaiAudio,
    });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`);
  const initial = await waitFor(
    `xingaiProbe().audio.some(event=>event.loop) && xingaiProbe()`,
    'looping title music',
  );
  assert.equal(initial.scene, 'Xingai');
  assert.equal(initial.logo, 'skipped');
  assert.equal(initial.message, '');
  assert.deepEqual(initial.emitted, []);
  assert.deepEqual(initial.emblems, [false, false, false]);
  assert.deepEqual(
    initial.bounds,
    Array.from({ length: 4 }, (_, index) => [432, 88 + index * 64, 176, 44]),
  );
  assert.deepEqual(initial.frames, [0, 44, 88, 132]);
  const crop = await screenshot('');
  const sample = await logical(520, 105);
  await mouse('mouseMoved', sample);
  await waitFor(
    `xingaiProbe().frames[0] === 176 && xingaiProbe().audio.filter(event=>!event.loop).length === 1`,
    'first highlight and hover sound',
  );
  await screenshot('-hover');
  await mouse('mouseMoved', await logical(538, 114));
  assert.equal((await state()).audio.filter((event) => !event.loop).length, 1);
  const settingsPoint = await logical(520, 232);
  await mouse('mousePressed', settingsPoint);
  assert.deepEqual((await state()).emitted, []);
  await mouse('mouseReleased', settingsPoint);
  await waitFor(`xingaiProbe().emitted[0] === 'settings'`, 'mouse command');
  await waitFor(
    "!!document.querySelector('[data-xingai-title-settings][open]')",
    'title settings',
  );
  await screenshot('-settings');
  const cancel = await evaluate(`(() => {
    const r = document.querySelector('[data-xingai-settings-cancel]').getBoundingClientRect();
    return {x:r.x+r.width/2, y:r.y+r.height/2};
  })()`);
  await mouse('mousePressed', cancel);
  await mouse('mouseReleased', cancel);
  await waitFor(
    "!document.querySelector('[data-xingai-title-settings]')",
    'settings closed',
  );

  if (name === 'web') {
    await resize(1280, 800);
    await waitFor(`${canvas}.width > 1000`, 'wide viewport');
  }
  const blank = await logical(0, 0);
  const margin =
    name === 'web'
      ? { x: blank.x - 2, y: blank.y + 190 }
      : { x: blank.x + 5, y: blank.y + 5 };
  await mouse('mouseMoved', margin);
  await mouse('mousePressed', margin);
  await mouse('mouseReleased', margin);
  assert.deepEqual((await state()).emitted, ['settings']);
  await evaluate(`document.getElementById('GameCanvas').focus()`);
  await key('ArrowUp', 'keyDown');
  await key('ArrowUp', 'keyUp');
  await waitFor(`xingaiProbe().frames[3] === 308`, 'keyboard highlight');
  await key('Enter', 'keyDown');
  assert.deepEqual((await state()).emitted, ['settings']);
  await key('Enter', 'keyUp');
  await waitFor(`xingaiProbe().emitted[1] === 'exit'`, 'keyboard command');
  assert.equal((await state()).message, '請關閉此分頁離開遊戲');
  const load = await logical(513, 170);
  await mouse('mousePressed', load);
  await mouse('mouseReleased', load);
  await waitFor(`xingaiProbe().emitted[2] === 'load'`, 'wide mouse command');
  const slots = '[data-xingai-slot-picker="title-load"]';
  await waitFor(
    `document.querySelector('${slots}[aria-busy="false"]') &&
      document.querySelectorAll('${slots} [data-xingai-slot]:not([data-xingai-slot="-1"])').length === 10`,
    'ten title save slots',
  );
  await key('Escape', 'keyDown');
  await key('Escape', 'keyUp');
  await waitFor(
    `!document.querySelector('${slots}')`,
    'close title save slots',
  );

  if (name === 'preview') await previewDevice('Apple iPhone 14 Pro');
  else await resize(480, 820, true);
  await send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 1,
  });
  await waitFor(`${canvas}.width < 500`, 'touch viewport');
  const touchViewport = await evaluate(canvas);
  const touch = async (type, point) => {
    inputs.push({ type, ...point });
    await send('Input.dispatchTouchEvent', {
      type,
      touchPoints: point ? [point] : [],
    });
  };
  const setting = await logical(527, 232);
  await touch('touchStart', setting);
  await touch('touchMove', await logical(400, 230));
  await touch('touchEnd');
  assert.deepEqual((await state()).emitted, ['settings', 'exit', 'load']);
  const result = await state();
  const startGame = await logical(520, 105);
  await touch('touchStart', startGame);
  assert.equal((await state()).emitted.length, 3);
  await touch('touchEnd');
  result.emitted = await waitFor(
    `xingaiCommands[3] === 'new-game' && document.querySelector('[data-xingai-campaign]') && xingaiCommands`,
    'touch release starts campaign',
  );
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  assert.deepEqual(result.emitted, ['settings', 'exit', 'load', 'new-game']);
  assert.deepEqual(result.frames, initial.frames);
  assert.equal(result.audio.filter((event) => event.loop).length, 1);
  assert(
    result.audio.every(
      ({ context, peak }) => context === 'running' && peak > 0,
    ),
  );
  if (name === 'preview') await previewDevice('WebpageFullScreen');
  const renderer = await evaluate(`(() => {
    const canvas = document.querySelector('#GameCanvas');
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  })()`);
  return { name, url, crop, touchViewport, inputs, state: result, renderer };
}

try {
  const { values } = parseArgs({
    options: {
      web: { type: 'string', default: 'http://127.0.0.1:18765/' },
      preview: { type: 'string' },
      output: { type: 'string' },
      chrome: { type: 'string' },
    },
  });
  if (!values.preview)
    throw new Error(
      'Pass --preview with the URL printed by npm run xingai:preview.',
    );
  const output = resolve(values.output ?? join(root, '.xingai/evidence/t08'));
  await mkdir(output, { recursive: true });
  const chrome =
    values.chrome ??
    process.env.CHROME ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const report = await withChrome(chrome, async (browser) => {
    await browser.send('Runtime.enable');
    await browser.send('Page.enable');
    await browser.send('Page.addScriptToEvaluateOnNewDocument', {
      source: installAudioProbe,
    });
    return {
      browser: browser.version,
      graphics: browser.graphics,
      runs: [
        await verify(browser, 'web', values.web, output),
        await verify(browser, 'preview', values.preview, output),
      ],
    };
  });
  await writeFile(
    join(output, 'browser-events.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  const result = spawnSync(
    'python3',
    [join(import.meta.dirname, 'compare.py'), output],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Image comparison failed with status ${result.status}`);
  console.log(`Browser review saved in ${output}`);
} catch (error) {
  console.error(error.stack ?? error);
  process.exitCode = 1;
}
