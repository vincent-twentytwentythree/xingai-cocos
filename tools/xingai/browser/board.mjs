import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until } from './devtools.mjs';

export function sameBattleCamera(actual, expected) {
  return (
    actual?.length === 2 &&
    expected?.length === 2 &&
    actual.every((value, axis) => Math.abs(value - expected[axis]) < 1e-6)
  );
}

export function readBoard(evaluate) {
  return evaluate(`(async () => {
    const cc = await System.import('cc');
    const world = cc.director.getScene().getChildByPath('Canvas/Xingai Title/Battle Viewport/Battle World');
    if (!world?.activeInHierarchy) return;
    const map = world.getChildByName('Battle Map');
    if (!map?.getComponent(cc.Sprite)?.spriteFrame) return;
    const transform = map.getComponent(cc.UITransform);
    const units = world.getChildByName('Battle Units').children
      .filter(n => n.activeInHierarchy && n.getComponent(cc.Sprite)?.spriteFrame)
      .map(n => ({name:n.name, x:n.position.x+world.position.x+320, y:240-world.position.y-n.position.y}));
    return {
      map: document.querySelector('[data-xingai-campaign]').dataset.battleMap,
      width:transform.width, height:transform.height,
      camera:[-320-world.position.x,world.position.y-240],
      units:units.length,
      visible:units.filter(n=>n.x>=0 && n.y>=0 && n.x<640 && n.y<480)
    };
  })()`);
}

export async function dragBattleBoard({ send, evaluate }, { logical, delta }) {
  const gesture = await evaluate(`(() => {
    const canvas = document.getElementById('GameCanvas');
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const scale = Math.min(r.width / 640, r.height / 480);
    if (!scale) return;
    const [dx, dy] = ${JSON.stringify(delta)};
    const [lx, ly] = ${JSON.stringify(logical)};
    const origin = [r.x + (r.width - 640 * scale) / 2, r.y + (r.height - 480 * scale) / 2];
    const bounds = [640, 480];
    const ranges = [dx, dy].map((d, i) => [Math.max(1, d + 1), Math.min(bounds[i] - 1, bounds[i] + d - 1)]);
    const candidates = (start, [min, max]) =>
      [start, Math.max(min, Math.min(max, start)), (min + max) / 2, min, max];
    for (const y of candidates(ly, ranges[1])) {
      for (const x of candidates(lx, ranges[0])) {
        if (x < ranges[0][0] || x > ranges[0][1] || y < ranges[1][0] || y > ranges[1][1]) continue;
        const from = [origin[0] + x * scale, origin[1] + y * scale];
        const to = [from[0] - dx * scale, from[1] - dy * scale];
        if (document.elementFromPoint(...from) === canvas && document.elementFromPoint(...to) === canvas)
          return { logicalStart: [x, y], from, to };
      }
    }
  })()`);
  if (!gesture) return null;
  const { from, to } = gesture;
  const [x, y] = from;
  const [endX, endY] = to;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'middle',
    buttons: 4,
    clickCount: 1,
  });
  try {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: endX,
      y: endY,
      buttons: 4,
    });
  } finally {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: endX,
      y: endY,
      button: 'middle',
      buttons: 0,
      clickCount: 1,
    });
  }
  return gesture;
}

export async function panBattleBoard(io, { logical, target, before }) {
  const gestures = [];
  let camera = before;
  let retried = false;
  let start = logical;
  const result = (gap) => ({ gestures, after: camera, ...(gap && { gap }) });
  if (!camera) return result('no_board_camera');

  for (let count = 0; count < 32; count++) {
    if (sameBattleCamera(camera, target)) return result();
    let delta = target.map((value, axis) => value - camera[axis]);
    let gesture = await dragBattleBoard(io, { logical: start, delta });
    while (!gesture && Math.max(...delta.map(Math.abs)) > 1) {
      // A native relative event can span more than the clear canvas.
      // Release between shorter drags so both endpoints stay on the board.
      delta = delta.map((value) => value / 2);
      gesture = await dragBattleBoard(io, { logical: start, delta });
    }
    if (!gesture) return result('no_clear_middle_drag_path');
    const after = (await readBoard(io.evaluate))?.camera;
    const recorded = { ...gesture, delta, before: camera, after };
    gestures.push(recorded);
    const expected = camera.map((value, axis) => value + delta[axis]);
    camera = after;
    if (sameBattleCamera(camera, expected)) continue;
    if (retried || !sameBattleCamera(camera, recorded.before))
      return result('observed_pan_delta_differs');

    // A released dialog can leave the first drag without any camera movement.
    // Verify its settled position before trying one alternate clear start.
    await io.evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    camera = (await readBoard(io.evaluate))?.camera;
    recorded.afterSettling = camera;
    if (sameBattleCamera(camera, expected)) continue;
    if (!sameBattleCamera(camera, recorded.before))
      return result('observed_pan_delta_differs');
    retried = true;
    start = logical.map((value) => value + 32);
  }
  return result(sameBattleCamera(camera, target) ? undefined : 'pan_limit');
}

export function readBattleTarget(evaluate, selector, excludeCell) {
  return evaluate(`(() => {
    for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
      const cell = el.dataset.battleCell;
      if (el.disabled || (cell && cell === ${JSON.stringify(excludeCell)})) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // A 38px target prompt can cover three quarters of a 48px top-row
      // cell. Check the remaining bands with real DOM hit tests as well.
      const points = cell
        ? [[0.5, 0.5], [0.5, 0.75], [0.5, 0.25], [0.1, 0.5], [0.9, 0.5],
           [0.1, 0.25], [0.9, 0.25], [0.1, 0.75], [0.9, 0.75],
           [0.5, 0.9], [0.5, 0.1], [0.1, 0.9], [0.9, 0.9], [0.1, 0.1], [0.9, 0.1]]
        : [[0.5, 0.5]];
      for (const [horizontal, vertical] of points) {
        const x = r.x + r.width * horizontal;
        const y = r.y + r.height * vertical;
        if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) continue;
        const top = document.elementFromPoint(x, y);
        if (el.contains(top) || (cell && top?.id === 'GameCanvas'))
          return { x, y, cell, slot: el.dataset.battleUnit, rect: [r.x, r.y, r.width, r.height] };
      }
    }
  })()`);
}

export async function verifyBoard(
  { send, evaluate, errors },
  output,
  controls,
) {
  const read = () => readBoard(evaluate);
  const first = await until(read, 'visible battle world');
  assert.equal(first.map, '108');
  assert.equal(first.units, 61);
  assert.deepEqual([first.width, first.height], [22 * 48, 22 * 48]);
  assert(first.visible.length > 0, 'Expected at least one on-screen sprite');
  const capture = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, name + '.png'),
      Buffer.from(shot.data, 'base64'),
    );
  };
  await capture('battle');
  assert(
    first.visible.some((u) => u.name === 'Battle Unit 0'),
    'Expected player-phase camera on the commander',
  );
  const key = first.camera[0] >= 48 ? 'ArrowLeft' : 'ArrowRight';
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', { type, key, code: key });
  const moved = await until(async () => {
    const board = await read();
    return board && board.camera[0] !== first.camera[0] && board;
  }, 'keyboard camera pan');
  const dx = key === 'ArrowLeft' ? -48 : 48;
  assert.equal(moved.camera[0], first.camera[0] + dx);
  assert.equal(moved.units, first.units);
  await capture('battle-pan');
  const gestures = process.argv.includes('--gestures')
    ? await dragAndTap({ send, evaluate }, read, capture, moved.camera)
    : undefined;
  const actions = controls
    ? await verifyActions({ send, evaluate, errors }, read, capture, output)
    : undefined;
  return { first, moved, gestures, actions };
}

// Use only rendered controls, then verify the unit's logical position in Cocos.
async function verifyActions(
  { send, evaluate, errors },
  read,
  capture,
  outputDirectory,
) {
  const click = async (selector, excludeCell, button = 'left') => {
    if (
      /^\[data-battle-(?:unit|highlight)=/u.test(selector) &&
      !(await readBattleTarget(evaluate, selector, excludeCell)) &&
      (await battleOverviewOpen(evaluate))
    )
      await click('[data-battle-command=close-overview]');
    const point = await until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      const fault = await evaluate(
        "document.querySelector('[data-xingai-fault]')?.innerText",
      );
      if (fault) throw new Error(fault);
      return readBattleTarget(evaluate, selector, excludeCell);
    }, 'clickable ' + selector);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        ...(type === 'mouseMoved' ? {} : { button, clickCount: 1 }),
      });
    }
    return point.cell;
  };
  const leadCell = async () => {
    const b = await read();
    const lead = b.visible.find((u) => u.name === 'Battle Unit 0');
    if (!lead) return;
    return [
      Math.floor((lead.x + b.camera[0]) / 48),
      Math.floor((lead.y + b.camera[1]) / 48),
    ].join(',');
  };
  const command = (name) => '[data-battle-command="' + name + '"]';
  const inspect = async (query) =>
    until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(`(() => {
      const fault=document.querySelector('[data-xingai-fault]');
      if(fault)throw new Error(fault.textContent);
      return document.querySelector(${JSON.stringify(query)})?.outerHTML.slice(0,140);
    })()`);
    }, query);
  const extended =
    process.argv.includes('--results') ||
    process.argv.includes('--motions') ||
    process.argv.includes('--round') ||
    process.argv.includes('--aftermath');
  const info =
    extended || process.argv.includes('--system')
      ? await panels({ send, evaluate }, inspect, click, capture)
      : undefined;
  const origin = await until(leadCell, 'on-screen commander');
  const commander = '[data-battle-unit="0"]';
  const moveMode = '[data-battle-hud="move"][data-battle-selected="0"]';
  const stay = `[data-battle-highlight="move"][data-battle-cell="${origin}"]`;
  await click(commander);
  await inspect(moveMode);
  assert.equal(
    await evaluate(`!!document.querySelector('${command('wait')}')`),
    false,
  );
  await capture('battle-select');
  const highlighted = await evaluate(
    "Array.from(document.querySelectorAll('[data-battle-highlight=move]'), el => el.dataset.battleCell)",
  );
  const destinations = highlighted.filter((cell) => cell !== origin);
  const count = destinations.length;
  await writeFile(
    join(outputDirectory, 'move-cells.json'),
    JSON.stringify({ origin, highlighted, destinations }),
  );
  // S_107 city opening: the observer has 6 movement points but no legal landings.
  if (origin === '11,0' && !count) {
    await click(stay, undefined, 'right');
    await inspect(command('end-phase'));
    await click(command('end-phase'));
    await inspect(command('confirm-end-phase'));
    await capture('battle-confirmation');
    await click(command('back'));
    await inspect(command('end-phase'));
    await click(commander);
    await inspect(moveMode);
    await click(stay);
    await inspect(command('wait'));
    await click(command('wait'));
    for (let i = 0; i < 20; i++) {
      const next = await until(
        () =>
          evaluate(`(() => {
          const fault = document.querySelector('[data-xingai-fault]');
          if (fault) throw new Error(fault.innerText);
          if (document.querySelector('${command('confirm-end-phase')}')) return 'confirm';
          if (document.querySelector('[data-xingai-wait="dialogue"] [data-xingai-advance]:enabled'))
            return 'dialogue';
        })()`),
        'confirmation after the last actor waits',
      );
      if (next === 'confirm') break;
      await click(
        '[data-xingai-wait="dialogue"] [data-xingai-advance]:enabled',
      );
    }
    await inspect(command('confirm-end-phase'));
    assert.equal(
      await evaluate(
        "document.querySelectorAll('[data-battle-selectable]').length",
      ),
      0,
    );
    await capture('battle-wait');
    await click(command('confirm-end-phase'));
    await until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(`(() => {
        const fault=document.querySelector('[data-xingai-fault]');
        if(fault)throw new Error(fault.innerText);
        return !!document.querySelector('[data-xingai-wait]') || document.documentElement.dataset.xingaiPhase!=='battle-turn';
      })()`);
    }, 'battle response after committing wait');
    await capture('battle-committed');
    return {
      origin,
      moveCount: count,
      cancelled: true,
      phaseCancelled: true,
      waitResponse: 'confirm',
      info,
      progression: extended
        ? await nextRound({ send, evaluate, errors }, capture)
        : undefined,
    };
  }
  assert(count > 0);
  const cell = await click(
    '[data-battle-highlight="move"][data-battle-cell]',
    origin,
  );
  assert(cell && cell !== origin);
  await until(async () => (await leadCell()) === cell, 'move to ' + cell);
  await capture('battle-moved');
  await click('[data-battle-command="undo"]');
  await until(async () => (await leadCell()) === origin, 'restore ' + origin);
  await capture('battle-undo');
  return { origin, cell, undo: await leadCell() };
}

async function panels({ send, evaluate }, inspect, click, capture) {
  const key = async (key) => {
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', {
        type,
        key,
        code: key === 'Escape' ? key : 'Key' + key.toUpperCase(),
      });
  };
  if (!(await battleOverviewOpen(evaluate)))
    await click('[data-battle-minimap]');
  await inspect('[data-battle-overview]:not([hidden])');
  await capture('battle-overview');
  await click('[data-battle-command=close-overview]');
  // The old thumbnail intercepted board input in this part of the viewport.
  await until(
    () =>
      evaluate(`(() => {
      if (!document.querySelector('[data-battle-overview]')?.hidden) return false;
      const canvas = document.getElementById('GameCanvas');
      const { x, y, width, height } = canvas.getBoundingClientRect();
      const scale = Math.min(width / 640, height / 480);
      return document.elementFromPoint(
        x + width / 2 + (608 - 320) * scale,
        y + height / 2 + (106 - 240) * scale,
      ) === canvas;
    })()`),
    'board under the closed minimap is clickable',
  );
  const info = {};
  for (const [shortcut, view] of [
    ['v', 'objective'],
    ['u', 'status'],
    ['t', 'terrain'],
  ]) {
    await key(shortcut);
    const query = '[data-battle-panel=' + view + ']';
    await inspect(query);
    info[view] = await evaluate(`document.querySelector('${query}').innerText`);
    assert(info[view].length > 4);
    await capture('battle-' + view);
    await key('Escape');
    await inspect('[data-battle-command=end-phase]');
  }
  if (process.argv.includes('--system')) {
    info.system = await systemMenu({ evaluate }, inspect, click, capture, key);
  }
  return info;
}

export function battleOverviewOpen(evaluate) {
  return evaluate(
    'document.querySelector("[data-battle-overview]")?.hidden === false',
  );
}

export async function cancelCommanderSelection({ send, evaluate }) {
  const escape = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
      });
  };
  if (await battleOverviewOpen(evaluate)) {
    await escape();
    await until(
      () =>
        evaluate(`document.querySelector('[data-battle-overview]')?.hidden &&
        !!document.querySelector('[data-battle-selected="0"]')`),
      'closing the overview keeps the commander selected',
    );
  }
  await escape();
}

async function systemMenu({ evaluate }, inspect, click, capture, key) {
  const menu = '[data-battle-system-menu]';
  const open = async () => {
    if (!(await evaluate(`!!document.querySelector('${menu}')`)))
      await click('[data-battle-command=system-menu]');
    await inspect(menu);
  };
  await open();
  const commands = await evaluate(
    `Array.from(document.querySelectorAll('[data-battle-system-command]'), button=>button.dataset.battleSystemCommand)`,
  );
  assert.deepEqual(commands, [
    'end-phase',
    'next-unit',
    'roster',
    'inventory',
    'history',
    'objective',
    'overview',
    'settings',
    'save',
    'load',
    'return-title',
  ]);
  await capture('battle-system');
  await key('Escape');
  await inspect('[data-battle-command=end-phase]');
  for (const [name, view, close] of [
    ['roster', '[data-xingai-party-mode=roster]', '[data-xingai-party-done]'],
    [
      'inventory',
      '[data-xingai-party-mode=inventory]',
      '[data-xingai-party-done]',
    ],
    [
      'history',
      '[data-xingai-window-modal=history]',
      '[data-xingai-window-modal=history] button',
    ],
    ['settings', '[data-battle-panel=settings]'],
    ['save', '[data-xingai-slot-picker=save]', '[data-xingai-slot-close]'],
    ['load', '[data-xingai-slot-picker=load]', '[data-xingai-slot-close]'],
  ]) {
    await open();
    await click('[data-battle-system-command=' + name + ']');
    await inspect(view);
    if (name === 'settings') {
      for (const id of ['show-health', 'show-status', 'fast-forward']) {
        const input = '[data-battle-setting=' + id + ']';
        const checked = () =>
          evaluate(`document.querySelector('${input}').checked`);
        const before = await checked();
        await click(input);
        assert.equal(await checked(), !before);
        await click(input);
        assert.equal(await checked(), before);
      }
    }
    await capture('battle-system-' + name);
    if (close) await click(close);
    else await key('Escape');
    await until(
      () => evaluate(`!document.querySelector('${view}')`),
      'close battle ' + name,
    );
  }
  if (await evaluate(`!!document.querySelector('${menu}')`))
    await key('Escape');
  await inspect('[data-battle-command=end-phase]');
  return commands;
}

// Advance through the S_107 betting sequence with actual rendered inputs.
// Optionally keep observing the match until the campaign resumes.
async function nextRound({ send, evaluate, errors }, capture) {
  const checkMotions = process.argv.includes('--motions');
  const checkResults = process.argv.includes('--results');
  const results = {};
  const rewards = [];
  const normalSpeed = process.argv.includes('--normal-speed');
  const motions = new Set();
  let fast = false;
  const aftermath = process.argv.includes('--aftermath');
  const deadline = Date.now() + (aftermath ? 3600_000 : 240_000);
  let checkpoint;
  let round = 1;
  let changed = Date.now();
  let previous;
  const phases = new Set();
  const actions = [];
  const rows = [1, 1, 0];
  let last;
  while (Date.now() < deadline) {
    if (errors.length) throw new Error(errors.join('\n'));
    last = await evaluate(`(() => {
      const c=document.querySelector('[data-xingai-campaign]');
      const fault=c?.querySelector('[data-xingai-fault]');
      if(fault)throw new Error(fault.innerText);
      const panel=c?.querySelector('[data-xingai-wait],[data-xingai-effect-wait]');
      const panelResult=document.querySelector('[data-battle-result-panel]');
      const result=panelResult && {slot:Number(panelResult.dataset.battleResultPanel),
        width:panelResult.offsetWidth,height:panelResult.offsetHeight,mode:panelResult.dataset.resultMode,
        header:Array.from(panelResult.querySelectorAll('span')).slice(0,3).map(el=>{
          const r=el.getBoundingClientRect(); return [r.left,r.right];
        }),
        gauges:Array.from(panelResult.querySelectorAll('[data-result-gauge]'), el=>el.dataset.resultGauge)};
      const reward=document.querySelector('[data-battle-reward]')?.innerText;
      const record={result,reward,round:Number(c?.dataset.battleRoundNumber),side:c?.dataset.battlePhase,phase:document.documentElement.dataset.xingaiPhase,
        input:panel?.dataset.xingaiWait, motion:c?.dataset.battleMotion,
        sequence:c?.dataset.battleMotionSequence,
        fast:c?.querySelector('[data-battle-fast-forward]')?.getAttribute('aria-pressed')};
      const files=observed.filter(v=>!v.kind).map(v=>v.file);
      if(files.at(-1)!=='S_107.eex')return {...record,files};
      if(record.round>=2 && !${aftermath})return record;
      if(!panel){
        if(record.round<2 || record.side!=='player')return record;
        const control=c.querySelector('[data-battle-command=confirm-end-phase]:enabled') ?? c.querySelector('[data-battle-command=end-phase]:enabled');
        if(!control)return record;
        const rect=control.getBoundingClientRect();
        return {...record,input:control.dataset.battleCommand,x:rect.x+rect.width/2,y:rect.y+rect.height/2};
      }
      let button;
      if(record.input==='choice'){
        const controls=panel.querySelectorAll('[data-system-option],[data-xingai-row]');
        const options=Array.from(controls).map(el=>el.innerText);
        if(!controls.length||panel.dataset.xingaiChoiceState==='selected')return record;
        const row=${JSON.stringify(rows)}[observed.filter(v=>v.file==='S_107.eex'&&v.kind==='choice').length];
        const option=controls[row];
        if(!option)return {...record,unhandled:options};
        button=option.getAttribute('aria-pressed')==='true' ? panel.querySelector('[data-xingai-system] button:not([data-system-option]):enabled') : option;
      } else {
        button=panel.querySelector('button[data-xingai-advance]:enabled,[data-xingai-system] button:enabled');
      }
      if(!button||button.disabled)return record;
      const r=button.getBoundingClientRect();
      return {...record,x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    if (last.side) phases.add(last.side);
    if (last.reward !== undefined && !rewards.includes(last.reward)) {
      rewards.push(last.reward);
      if (rewards.length <= 3) await capture('battle-reward-' + rewards.length);
    }
    if (
      checkResults &&
      last.result &&
      !Object.hasOwn(results, last.result.mode)
    ) {
      const { mode, width, height, gauges } = last.result;
      assert(['sp', 'exp'].includes(mode));
      assert.deepEqual([width, height], [192, 144]);
      assert.deepEqual(gauges, ['hp', 'mp', mode]);
      const [name, level, unitClass] = last.result.header;
      assert(
        name[1] <= level[0] && level[1] <= unitClass[0],
        'battle result labels overlap',
      );
      results[mode] = last.result;
      await capture('battle-panel-' + mode);
    }
    if (checkMotions && last.motion && !motions.has(last.motion)) {
      motions.add(last.motion);
      await capture('battle-' + last.motion);
    }
    if (
      checkMotions &&
      (!checkResults || Object.keys(results).length > 0) &&
      !normalSpeed &&
      !fast &&
      last.fast === 'false' &&
      last.motion &&
      motions.has('walk') &&
      (motions.has('strike') || motions.has('strategy')) &&
      (motions.size >= 3 || Number(last.sequence) >= 25)
    ) {
      // The button is detached as soon as the current animation is skipped.
      if (
        await evaluate(
          "!!(globalThis.fastButton = document.querySelector('[data-battle-fast-forward]'))",
        )
      ) {
        for (const type of ['keyDown', 'keyUp'])
          await send('Input.dispatchKeyEvent', {
            type,
            key: 'f',
            code: 'KeyF',
          });
        fast = await evaluate(
          "fastButton.getAttribute('aria-pressed')==='true'",
        );
      }
    }
    if (last.fast === 'true') fast = true;
    if (last.files) {
      assert(checkpoint);
      assert.deepEqual(last.files.slice(-2), ['S_107.eex', 'R_107.eex']);
      const resumed = await until(async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        return evaluate(`(() => {
          const root=document.querySelector('[data-xingai-campaign]');
          const fault=root?.querySelector('[data-xingai-fault]');
          if(fault)throw new Error(fault.innerText);
          if(root?.dataset.scenario!=='R_107.eex')return;
          const input=root.querySelector('[data-xingai-wait],[data-xingai-effect-wait]');
          const phase=document.documentElement.dataset.xingaiPhase;
          if(input || phase==='idle')return {phase,input:input?.dataset.xingaiWait ?? input?.dataset.xingaiEffectWait};
        })()`);
      }, 'interactive scene after S_107');
      await capture('battle-aftermath');
      return {
        ...checkpoint,
        aftermath: {
          round,
          files: last.files,
          actions,
          resumed,
          rewards,
          motions: Array.from(motions),
          sequence: last.sequence,
        },
      };
    }
    const signature = JSON.stringify(last);
    if (signature !== previous) {
      previous = signature;
      changed = Date.now();
      if (aftermath) process.stdout.write(signature + '\n');
    }
    if (Date.now() - changed > 240_000) break;
    if (last.round > round) round = last.round;
    if (!checkpoint && last.round >= 2) {
      await capture('battle-round-2');
      const choices = await evaluate(
        "observed.filter(v=>v.file==='S_107.eex'&&v.kind==='choice').map(v=>v.selected[0])",
      );
      assert.deepEqual(choices, rows);
      assert(phases.has('ally') && phases.has('enemy'));
      if (checkMotions) {
        assert(
          motions.has('walk') &&
            (motions.has('strike') || motions.has('strategy')),
          'expected movement and combat',
        );
        assert.equal(fast, !normalSpeed, 'battle playback speed');
      }
      if (checkResults)
        assert(
          Object.keys(results).length > 0,
          'expected an animated battle result panel',
        );
      checkpoint = {
        results,
        motions: Array.from(motions),
        fast,
        round: last.round,
        phases: [...phases],
        actions: actions.slice(),
        choices,
      };
      if (!aftermath) return checkpoint;
      continue;
    }
    if (last.unhandled)
      throw new Error('Unhandled battle choice: ' + JSON.stringify(last));
    if (last.x !== undefined) {
      const { x, y } = last;
      for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          clickCount: 1,
        });
      actions.push(last.input);
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 100));
  }
  await capture('battle-stalled');
  throw new Error(
    'Battle stalled: ' + JSON.stringify({ last, actions, phases: [...phases] }),
  );
}

// Exercise canvas pointer capture and hit testing, including the side margins
// on a landscape phone. Use the same battle without resetting the session.
async function dragAndTap({ send, evaluate }, read, capture, origin) {
  const x = 480,
    y = 360;
  for (const [type, clientX] of [
    ['mousePressed', x],
    ['mouseMoved', x - 72],
    ['mouseReleased', x - 72],
  ]) {
    await send('Input.dispatchMouseEvent', {
      type,
      x: clientX,
      y,
      button: 'middle',
      buttons: type === 'mouseReleased' ? 0 : 4,
      clickCount: 1,
    });
  }
  const mouse = await until(async () => {
    const { camera } = await read();
    return camera[0] === origin[0] + 48 && camera;
  }, 'middle drag 48px');
  const resize = async (width, height, mobile) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      mobile,
      deviceScaleFactor: 1,
    });
    await until(
      () =>
        evaluate(
          `Math.abs(innerWidth-${width})<2 && Math.abs(innerHeight-${height})<2`,
        ),
      'viewport resize',
    );
    await evaluate(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))',
    );
  };
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await resize(844, 390, true);
  const touch = async (type, x, y) =>
    send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
    });
  await touch('touchStart', 422, 195);
  await touch('touchMove', 461, 195);
  await touch('touchEnd');
  const restored = await until(async () => {
    const { camera } = await read();
    return Math.abs(camera[0] - origin[0]) < 1 && camera;
  }, 'touch pan back');
  const tapCommander = async () => {
    const point = await until(
      () => readBattleTarget(evaluate, '[data-battle-unit="0"]'),
      'touchable commander cell',
    );
    await touch('touchStart', point.x, point.y);
    await touch('touchEnd');
  };
  await tapCommander();
  await until(
    () =>
      evaluate(
        '!!document.querySelector(\'[data-battle-hud="move"][data-battle-selected="0"]\')',
      ),
    'touch movement selection',
  );
  await tapCommander();
  const menu = await until(
    () =>
      evaluate(`(() => {
    const buttons=document.querySelectorAll('[data-battle-actions] [data-battle-command]');
    if(!buttons.length || !document.querySelector('[data-battle-selected="0"]'))return;
    return Array.from(buttons,b=>({command:b.dataset.battleCommand,disabled:b.disabled,bottom:b.getBoundingClientRect().bottom}));
  })()`),
    'touch unit commands',
  );
  assert(menu.every(({ bottom }) => bottom <= 390));
  assert(menu.find((b) => b.command === 'siege')?.disabled);
  for (const command of ['skill', 'exchange', 'wait', 'cancel'])
    assert(menu.some((b) => b.command === command));
  await capture('battle-touch');
  await cancelCommanderSelection({ send, evaluate });
  await until(
    () =>
      evaluate('!!document.querySelector("[data-battle-command=end-phase]")'),
    'cancel mobile selection',
  );
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await resize(960, 720, false);
  return { mouse, restored, menu };
}
