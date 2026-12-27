import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  battleOverviewOpen,
  cancelCommanderSelection,
  readBoard,
} from './board.mjs';
import { until } from './devtools.mjs';

const campaign = '[data-xingai-campaign]';
const battleCommand = (name) => `[data-battle-command="${name}"]`;
const campToolbar = '[data-xingai-sortie-toolbar]:enabled:not([hidden])';
const picker = (mode) => `[data-xingai-slot-picker="${mode}"][open]`;
const row = (mode, slot) => `${picker(mode)} [data-xingai-slot="${slot}"]`;
const pickerStatus = '[data-xingai-slot-status]';

export async function verifyCampaignSaves(
  { send, evaluate, errors },
  output,
  click,
  { reachCamp, startBattle, observe },
) {
  const wait = (expression, label) =>
    until(async () => {
      assert.deepEqual(errors, [], 'Chrome runtime and console errors');
      const fault = await evaluate(`(() => {
        const page = document.documentElement;
        return document.querySelector('[data-xingai-fault]')?.innerText ||
          page.dataset.xingaiSaveError;
      })()`);
      assert.equal(fault, undefined, 'Campaign fault or storage error');
      return evaluate(expression);
    }, label);
  const control = async (selector, label = selector, canvas = false) => {
    const point = await wait(
      `(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled) return;
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = r.x + r.width / 2;
      // A battle tile can be partially covered by the toolbar.
      for (const fraction of ${canvas ? '[0.5, 0.75]' : '[0.5]'}) {
        const y = r.y + r.height * fraction;
        const target = document.elementFromPoint(x, y);
        if (button.contains(target) || (${canvas} && target?.id === 'GameCanvas'))
          return {x, y};
      }
    })()`,
      label,
    );
    await click(point);
  };
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, name + '.png'),
      Buffer.from(shot.data, 'base64'),
    );
  };

  const savedRow = (mode, slot) =>
    wait(
      `(() => {
    const button = document.querySelector('${row(mode, slot)}');
    const time = button?.querySelector('time');
    if (time && !button.disabled)
      return {label: button.children[1].textContent, savedAt: time.dateTime};
  })()`,
      `${mode} slot ${slot} timestamp and label`,
    );
  const save = async (where, slot) => {
    const battle = where === 'battle';
    await control(
      battle ? battleCommand('system-menu') : '[data-xingai-window-menu]',
    );
    await control(
      battle
        ? '[data-battle-system-command="save"]'
        : '[data-xingai-camp-system-command="save"]',
    );
    await control(row('save', slot), `${where} manual save slot ${slot}`);
    await wait(
      `document.querySelector('${picker('save')} ${pickerStatus}')?.textContent === '進度已保存。'`,
      `${where} slot ${slot} save confirmation`,
    );
    const summary = await savedRow('save', slot);
    await screenshot(`${where}-save-slot-${slot}`);
    await control(`${picker('save')} [data-xingai-slot-close]`);
    return summary;
  };
  const load = async (mode, slot) => {
    await control(row(mode, slot), `${mode} slot ${slot}`);
    await wait(
      `(() => {
      const dialog = document.querySelector('${picker(mode)}');
      if (!dialog) return true;
      const status = dialog.querySelector('${pickerStatus}').textContent;
      if (status === '這個存檔是空的。' || status === '無法讀取這個進度。')
        throw new Error(status);
    })()`,
      `${mode} slot ${slot} dismissal after load`,
    );
  };
  const coldTitle = async () => {
    const priorDocument = await evaluate('performance.timeOrigin');
    await send('Page.reload', { ignoreCache: true });
    await wait(
      `performance.timeOrigin !== ${priorDocument} &&
      (document.querySelector('[data-xingai-intro]') ||
        document.documentElement.dataset.xingaiPhase === 'title')`,
      'fresh document',
    );
    if (await evaluate("!!document.querySelector('[data-xingai-intro]')")) {
      const point = await evaluate(`(() => {
        const skip = [...document.querySelectorAll('button')].find(b => b.textContent === 'Skip intro');
        const r = skip.getBoundingClientRect();
        return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`);
      await click(point);
    }
    await wait(
      "document.documentElement.dataset.xingaiPhase === 'title'",
      'reloaded title',
    );
    await observe();
    const loadPoint = await evaluate(`(() => {
      const r = document.getElementById('GameCanvas').getBoundingClientRect();
      const scale = Math.min(r.width / 640, r.height / 480);
      return {x:r.x+r.width/2+200*scale,y:r.y+r.height/2-70*scale};
    })()`);
    await click(loadPoint);
    await wait(
      `!!document.querySelector('${picker('title-load')}[aria-busy="false"]')`,
      'title slot list',
    );
  };
  const camp = () =>
    wait(
      `(() => {
    const screen = document.querySelector('${campaign}');
    if (screen?.dataset.scenario !== 'R_107.eex' ||
        document.documentElement.dataset.xingaiPhase !== 'idle') return;
    const toolbar = screen.querySelector('${campToolbar}');
    const menu = screen.querySelector('[data-xingai-window-menu]:enabled:not([hidden])');
    if (toolbar?.getClientRects().length && menu?.getClientRects().length)
      return {scenario: screen.dataset.scenario, phase: 'idle', sortie: toolbar.textContent};
  })()`,
      'R_107 camp and usable sortie toolbar',
    );
  const battle = async () => {
    const phase = await wait(
      `(() => {
      const screen = document.querySelector('${campaign}');
      if (screen?.dataset.scenario === 'S_107.eex' && screen.dataset.battlePhase === 'player' &&
          document.documentElement.dataset.xingaiPhase === 'battle-turn' &&
          screen.querySelector('${battleCommand('end-phase')}:enabled'))
        return {scenario: screen.dataset.scenario, side: screen.dataset.battlePhase,
          round: Number(screen.dataset.battleRoundNumber)};
    })()`,
      'S_107 idle player phase',
    );
    const board = await until(
      () => readBoard(evaluate),
      'rendered S_107 board',
    );
    assert.equal(board.map, '108');
    assert.equal(board.units, 61);
    assert.deepEqual([board.width, board.height], [22 * 48, 22 * 48]);
    assert(board.visible.some((unit) => unit.name === 'Battle Unit 0'));
    return { ...phase, board };
  };

  await reachCamp();
  const initialCamp = await camp();
  await screenshot('camp-before-save');
  const campSlot = await save('camp', 0);
  const lifecycle = await backgroundAndRestore({ send, evaluate }, wait);
  await coldTitle();
  assert.deepEqual(await savedRow('title-load', 0), campSlot);
  const autosave = await savedRow('title-load', -1);
  assert.equal(autosave.label, campSlot.label);
  await screenshot('title-continue');
  await load('title-load', -1);
  assert.deepEqual(await camp(), initialCamp);
  await screenshot('camp-after-continue');

  const sortie = await startBattle();
  const initialBattle = await battle();
  const overviewOpen = await battleOverviewOpen(evaluate);
  await screenshot('battle-before-save');
  const battleSlot = await save('battle', 9);
  await coldTitle();
  assert.deepEqual(await savedRow('title-load', 9), battleSlot);
  assert.deepEqual(await savedRow('title-load', 0), campSlot);
  await screenshot('title-manual-slots');
  await load('title-load', 9);
  const restoredBattle = await battle();
  assert.deepEqual(restoredBattle, initialBattle);
  assert.equal(await battleOverviewOpen(evaluate), overviewOpen);
  await screenshot('battle-after-manual-load');

  const keyboard = await verifyKeyboardPan(
    { send, evaluate },
    output,
    screenshot,
  );
  const commander = '[data-battle-unit="0"]';
  await control(
    commander + '[data-battle-selectable]',
    'on-screen selectable commander',
    true,
  );
  await wait(
    `!!document.querySelector('${commander}[data-battle-highlight="selected"]') &&
      !!document.querySelector('[data-battle-hud="move"]')`,
    'restored battle accepts commander selection',
  );
  await screenshot('battle-after-legal-input');
  await cancelCommanderSelection({ send, evaluate });
  assert.deepEqual(await battle(), restoredBattle);

  await control(battleCommand('system-menu'));
  await control('[data-battle-system-command="load"]');
  assert.deepEqual(await savedRow('load', 0), campSlot);
  await screenshot('battle-in-game-load');
  await load('load', 0);
  assert.deepEqual(await camp(), initialCamp);
  await wait(
    `document.querySelectorAll('${campaign}').length === 1 &&
    !document.querySelector('[data-battle-command], [data-battle-unit], [data-battle-system-menu], ' +
      '[data-battle-fast-forward], [data-battle-map], [data-xingai-slot-picker], [data-xingai-wait]')`,
    'camp replaces battle controls and picker',
  );
  assert.equal(
    await readBoard(evaluate),
    undefined,
    'Old battle world is gone',
  );
  await screenshot('camp-after-in-game-load');
  assert.deepEqual(errors, []);
  return {
    initialCamp,
    campSlot,
    lifecycle,
    autosave,
    sortie,
    battleSlot,
    restoredBattle,
    overviewOpen,
    keyboard,
    legalInput: 'commander selection and cancel',
    inGameLoad: 0,
  };
}

async function verifyKeyboardPan({ send, evaluate }, output, screenshot) {
  const initial = (await readBoard(evaluate)).camera;
  const focus = await evaluate(`(() => {
    globalThis.panKeys = [];
    window.addEventListener('keydown', (event) => {
      panKeys.push({
        key: event.key, code: event.code, trusted: event.isTrusted,
        prevented: event.defaultPrevented, target: event.target.nodeName,
      });
    }, {capture: true});
    return {active: document.activeElement?.outerHTML.slice(0, 180),
      focused: document.hasFocus(), visibility: document.visibilityState};
  })()`);
  const key = initial[0] >= 48 ? 'ArrowLeft' : 'ArrowRight';
  const opposite = key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
  const dx = key === 'ArrowLeft' ? -48 : 48;
  const result = { initial, key, opposite, focus };
  const press = async (key) => {
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', { type, key, code: key });
  };
  try {
    await press(key);
    result.immediate = (await readBoard(evaluate)).camera;
    result.panned = await until(async () => {
      const camera = (await readBoard(evaluate)).camera;
      return camera[0] !== initial[0] && camera;
    }, 'keyboard camera pan after cold battle load');
    assert.deepEqual(result.panned, [initial[0] + dx, initial[1]]);
    await screenshot('battle-keyboard-panned');
    await press(opposite);
    result.restored = await until(async () => {
      const camera = (await readBoard(evaluate)).camera;
      return camera[0] === initial[0] && camera;
    }, 'keyboard camera return after cold battle load');
    assert.deepEqual(result.restored, initial);
    return result;
  } finally {
    result.last = (await readBoard(evaluate)).camera;
    result.events = await evaluate('panKeys');
    await writeFile(
      join(output, 'keyboard.json'),
      JSON.stringify(result, null, 2) + '\n',
    );
  }
}

async function backgroundAndRestore({ send, evaluate }, wait) {
  const {
    targetInfo: { targetId },
  } = await send('Target.getTargetInfo');
  await evaluate(`(() => {
    globalThis.saveLifecycle = [];
    document.addEventListener('visibilitychange', (event) => {
      if (event.isTrusted) saveLifecycle.push(document.visibilityState);
    });
  })()`);
  const background = await send('Target.createTarget', { url: 'about:blank' });
  try {
    await send('Target.activateTarget', background);
    await wait(
      "saveLifecycle.includes('hidden')",
      'real hidden visibility event',
    );
    await send('Target.activateTarget', { targetId });
    await wait(
      "saveLifecycle.includes('visible')",
      'real visible visibility event',
    );
    return await evaluate('saveLifecycle');
  } finally {
    await send('Target.closeTarget', background);
  }
}
