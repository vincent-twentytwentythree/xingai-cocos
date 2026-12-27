import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { verifyBoard } from './board.mjs';
import { verifyCampaignSaves } from './saves.mjs';
import { audioMeter, checkAudio } from './audio-meter.mjs';
import { until, withChrome } from './devtools.mjs';
import { runMainBattle, writeMainBattleEvidence } from './main-battle.mjs';

const root = resolve(import.meta.dirname, '../../..');
const audio = process.argv.includes('--audio');
const story = process.argv.includes('--story');
const windows = process.argv.includes('--windows');
const saves = process.argv.includes('--saves');
const mainBattle = process.argv.includes('--main-battle');
const battleTapeArg = process.argv.find((arg) =>
  arg.startsWith('--battle-tape='),
);
assert(!battleTapeArg || mainBattle, '--battle-tape requires --main-battle');
const captureSuccessorSave = process.argv.includes('--capture-successor-save');
assert(
  !captureSuccessorSave || battleTapeArg,
  '--capture-successor-save requires --main-battle and --battle-tape',
);
const dialogueHoldArg = process.argv.find((arg) =>
  arg.startsWith('--dialogue-hold-ms='),
);
const dialogueHoldMs = dialogueHoldArg && Number(dialogueHoldArg.split('=')[1]);
const messageHoldArg = process.argv.find((arg) =>
  arg.startsWith('--message-hold-ms='),
);
const messageHoldMs = messageHoldArg && Number(messageHoldArg.split('=')[1]);
assert(
  !dialogueHoldArg ||
    (battleTapeArg &&
      Number.isSafeInteger(dialogueHoldMs) &&
      dialogueHoldMs > 0),
  '--dialogue-hold-ms requires --battle-tape and a positive integer',
);
assert(
  !messageHoldArg ||
    (battleTapeArg &&
      !dialogueHoldArg &&
      Number.isSafeInteger(messageHoldMs) &&
      messageHoldMs > 0),
  '--message-hold-ms requires --battle-tape and a positive integer and excludes --dialogue-hold-ms',
);
if (
  process.argv.includes('--training-match') &&
  !process.argv.includes('--aftermath')
)
  throw new Error('--training-match requires --aftermath');
const controls = [
  '--controls',
  '--round',
  '--aftermath',
  '--motions',
  '--gestures',
  '--results',
  '--system',
].some((flag) => process.argv.includes(flag));
const board = controls || process.argv.includes('--board');
const poses = process.argv.includes('--poses');
const battleTurn =
  saves || poses || board || process.argv.includes('--battle-turn');
const battleEntry = battleTurn || process.argv.includes('--battle-entry');
const training = process.argv.includes('--training');
const sortie = training || battleEntry || process.argv.includes('--sortie');
const output = resolve(
  process.env.XINGAI_BROWSER_OUTPUT ??
    join(
      root,
      '.xingai/evidence',
      mainBattle
        ? 's000-main-battle'
        : saves
          ? 'campaign-saves'
          : story
            ? 't15'
            : 't14',
    ),
);
// These parity tapes include the original guide and alternate routes.
const replayUrl = new URL(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    'http://127.0.0.1:18765/',
);
replayUrl.searchParams.set('opening', 'original');
const url = replayUrl.href;
const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// R_110 section 0 instructions 40–44 walk actor 34 to (51,15), then (51,51).
async function verifyStory({ send, evaluate, errors }, click) {
  const frames = [];
  for (const [index, foot] of [
    [0, [600, 112]],
    [1, [312, 256]],
  ]) {
    let frame;
    for (let attempt = 0; attempt < 8; attempt++) {
      const stage = await until(async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        return evaluate(`(async () => {
          if(document.documentElement.dataset.xingaiPhase==='fault') throw new Error(document.querySelector('[data-xingai-campaign]').innerText);
          const panel=document.querySelector('[data-xingai-wait], [data-xingai-effect-wait]');
          const button=panel?.querySelector('button');
          if(!button)return;
          const cc=await System.import('cc');
          const actor=cc.director.getScene().getChildByPath('Canvas/Xingai Title/Story Stage/Story Viewport/Story World/Actors/Actor 34');
          const rect=actor?.activeInHierarchy && actor.getComponent(cc.Sprite).spriteFrame.rect;
          const r=button.getBoundingClientRect();
          return {foot:rect?[actor.position.x+320-24,240-actor.position.y+32]:null,crop:rect?[rect.x,rect.y,rect.width,rect.height]:null,
            input:panel.dataset.xingaiWait ?? panel.dataset.xingaiEffectWait,point:{x:r.x+r.width/2,y:r.y+r.height/2}};
        })()`);
      }, 'R_110 actor 34 pose ' + index);
      if (stage.foot?.[0] === foot[0] && stage.foot?.[1] === foot[1]) {
        frame = stage;
        break;
      }
      assert.ok(
        ['message', 'caption'].includes(stage.input),
        JSON.stringify(stage),
      );
      await click(stage.point);
    }
    assert.ok(frame, 'Expected story window at actor pose ' + index);
    assert.deepEqual(frame.foot, foot);
    assert.deepEqual(frame.crop, [0, 128, 48, 64]);
    if (!index) {
      assert.equal(frame.input, 'dialogue');
      const typing = await evaluate(
        `document.querySelector('[data-xingai-wait]').dataset.xingaiTextState === 'typing'`,
      );
      if (typing) {
        await click(frame.point);
        assert.equal(
          await evaluate(
            `document.querySelector('[data-xingai-wait="dialogue"]')?.dataset.xingaiTextState`,
          ),
          'ready',
          'first click should reveal the line',
        );
      }
      frame.revealedByClick = typing;
    } else assert.equal(frame.input, 'message');
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, 'actor-34-' + index + '.png'),
      Buffer.from(shot.data, 'base64'),
    );
    frames.push(frame);
    if (!index) await click(frame.point);
  }
  return frames;
}

async function reachIdle({ evaluate, errors }, click, file) {
  for (let i = 0; i < 220; i++) {
    const state = await until(
      async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        return evaluate(`(() => {
        const phase = document.documentElement.dataset.xingaiPhase;
        const campaign = document.querySelector('[data-xingai-campaign]');
        if (phase === 'fault') throw new Error(campaign.innerText);
        if (phase === 'idle') return {file:campaign.dataset.scenario};
        const wait = document.querySelector('[data-xingai-wait], [data-xingai-effect-wait]');
        const input = wait?.dataset.xingaiWait;
        if (input === 'yes-no') throw new Error('Unexpected yes/no prompt');
        if (input === 'choice' && wait.dataset.xingaiChoiceState !== 'ready') return;
        const next = wait?.querySelector('button[data-xingai-advance]:enabled, button[data-xingai-row]:enabled, [data-xingai-system] button:enabled');
        if (!next) return;
        const r = next.getBoundingClientRect();
        return {point:{x:r.x+r.width/2,y:r.y+r.height/2}};
      })()`);
      },
      file + ' idle input ' + i,
    ).catch(async (error) => {
      const state = await evaluate(`({
        phase: document.documentElement.dataset.xingaiPhase,
        input: document.querySelector('[data-xingai-wait]')?.dataset.xingaiWait
      })`);
      throw new Error(error.message + ' ' + JSON.stringify(state));
    });
    if (state.point) await click(state.point);
    else {
      assert.equal(state.file, file);
      return;
    }
  }
  throw new Error('Exceeded idle input budget for ' + file);
}

async function clickControl(evaluate, click, selector, label) {
  const point = await evaluate(`(() => {
    const controls = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const button = controls.find(el =>
      ${label === undefined ? 'true' : `el.textContent === ${JSON.stringify(label)}`}
    );
    const r = button?.getBoundingClientRect();
    if (!r?.width || !r.height || button.disabled)
      throw new Error('Unavailable control: ' + ${JSON.stringify(label ?? selector)});
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  await click(point);
}

async function verifyCampWindows({ evaluate }, click) {
  const control = (selector, label) =>
    clickControl(evaluate, click, selector, label);
  const tradeTab = '[data-xingai-trade-tab]';
  const tradeState = () =>
    evaluate(`(() => {
    const modal = document.querySelector('[data-xingai-window-modal="trade"]');
    return {
      mode: modal.dataset.xingaiTradeMode,
      tab: modal.querySelector('${tradeTab}[aria-pressed="true"]').dataset.xingaiTradeTab,
      gold: Number(modal.querySelector('[data-xingai-trade-gold]').textContent.split(' ').at(-1)),
      empty: modal.querySelector('[data-xingai-trade-list]').textContent.includes('没有可交易的物品。'),
      rows: [...modal.querySelectorAll('[data-xingai-trade-row]')].map(row => {
        const [name, price, stock] = [...row.children].map(cell => cell.textContent);
        return {id:Number(row.dataset.xingaiTradeRow), name, price, stock:Number(stock), enabled:!row.disabled};
      }),
      transaction: !modal.querySelector('[data-xingai-trade-transaction]').hidden,
    };
  })()`);
  const trade = {};
  for (const mode of ['buy', 'sell']) {
    await control(`[data-xingai-trade-toolbar="${mode}"]`);
    const equipment = await tradeState();
    assert.deepEqual(
      [equipment.mode, equipment.tab, equipment.gold],
      [mode, 'equipment', 0],
    );
    await control('[data-xingai-trade-tab="items"]');
    const items = await tradeState();
    assert.deepEqual([items.mode, items.tab, items.gold], [mode, 'items', 0]);
    if (mode === 'buy') {
      assert.ok(equipment.rows.length);
      assert.ok(equipment.rows.every(({ enabled }) => !enabled));
      assert.equal(items.empty, true);
      assert.deepEqual(items.rows, []);
    } else {
      assert.deepEqual(equipment.rows, []);
      assert.deepEqual(
        items.rows.map(({ id, stock }) => [id, stock]),
        [[171, 2]],
      );
      if (items.rows[0].enabled) {
        await control('[data-xingai-trade-row="171"]');
        const quantity = await evaluate(`(() => {
          const input = document.querySelector('[data-xingai-trade-quantity]');
          return {value:input.valueAsNumber, min:Number(input.min), max:Number(input.max)};
        })()`);
        assert.deepEqual(quantity, { value: 1, min: 1, max: 2 });
        await control('[data-xingai-trade-cancel]');
        assert.deepEqual(await tradeState(), items);
        trade.sellQuantity = quantity;
      }
    }
    await control('[data-xingai-trade-tab="equipment"]');
    assert.deepEqual(await tradeState(), equipment);
    await control('[data-xingai-trade-done]');
    trade[mode] = { equipment, items };
  }

  const done = '[data-xingai-party-done]';
  await control('[data-xingai-equipment-toolbar]');
  const equipment = await evaluate(`(() => {
    const panel = document.querySelector('[data-xingai-party-mode="equipment"]');
    return {
      people: [...panel.querySelectorAll('select option')].map(el => Number(el.value)),
      slots: [...panel.querySelectorAll('[data-xingai-equipment-slot]')].map(el => el.disabled),
      warehouse: panel.querySelectorAll('[data-xingai-warehouse-slot]').length,
    };
  })()`);
  assert.deepEqual(equipment, {
    people: [157],
    slots: [true, true, true],
    warehouse: 0,
  });
  await control(done);

  const openParty = async (label) => {
    await control('[data-xingai-window-menu]');
    await control('[data-xingai-window-modal="main"] button', label);
  };
  await openParty('持有道具一覽');
  const inventoryRows = () =>
    evaluate(
      `[...document.querySelectorAll('[data-xingai-party-mode="inventory"] tbody tr')].map(row => [...row.cells].map(cell => cell.textContent))`,
    );
  assert.deepEqual(await inventoryRows(), []);
  await control('[data-xingai-party-mode="inventory"] nav button', '道具一覽');
  const inventory = await inventoryRows();
  assert.deepEqual(inventory, [[trade.sell.items.rows[0].name, '2']]);
  await control(done);

  await openParty('武將一覽');
  const level = '[data-xingai-party-sort="level"]';
  const rosterState = () =>
    evaluate(`({
    people: [...document.querySelectorAll('[data-xingai-party-person]')].map(row => Number(row.dataset.xingaiPartyPerson)),
    order: document.querySelector('${level}').parentElement.getAttribute('aria-sort'),
  })`);
  const roster = [];
  for (const order of ['ascending', 'descending']) {
    await control(level);
    const state = await rosterState();
    assert.deepEqual(state, { people: [157], order });
    roster.push(state);
  }
  await control(done);
  return { trade, equipment, inventory, roster };
}

// At the first R_107 camp the only member is at the party average and the
// treasury is empty. Exercise real menu replies without granting test funds.
async function verifyTraining({ send, evaluate, errors }, click) {
  const results = [];
  const wait = async (expression, label) =>
    until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(`(() => {
      const fault=document.querySelector('[data-xingai-fault]');
      if(fault)throw new Error(fault.innerText);
      return ${expression};
    })()`);
    }, label);
  const capture = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, 'training-' + name + '.png'),
      Buffer.from(shot.data, 'base64'),
    );
  };
  for (const row of [3, 0, 2, 1]) {
    await clickControl(evaluate, click, '[data-xingai-window-menu]');
    await clickControl(evaluate, click, '[data-xingai-open-training]');
    const mode = ['normal', 'duel', 'auto', 'cancel'][row];
    const selector = '[data-xingai-training-mode=' + mode + ']';
    await wait(
      `document.querySelectorAll('[data-xingai-training-mode]').length===4`,
      'training options',
    );
    if (row === 3) await capture('modes');
    await clickControl(evaluate, click, selector);
    let message;
    if (row !== 3) {
      message = await wait(
        `document.querySelector('[data-xingai-wait=message]')?.innerText`,
        'training response ' + row,
      );
      assert.match(
        message,
        row === 1 ? /[资資]金不足/ : /目前无需练武了|目前無需練武了/,
      );
      await capture(row);
      await clickControl(
        evaluate,
        click,
        '[data-xingai-wait=message] [data-xingai-advance]:enabled, [data-xingai-wait=message] [data-xingai-system] button:enabled',
      );
    }
    await wait(
      `document.documentElement.dataset.xingaiPhase==='idle' && !document.querySelector('[data-xingai-wait]')`,
      'training menu closed',
    );
    results.push({ row, mode, message });
  }
  return results;
}

// A paid training match is only available with a sufficient post-battle balance.
// Run it through the same menu as the player, including the fee confirmation.
async function verifyTrainingMatch(browser, click) {
  const { send, evaluate, errors } = browser;
  await reachIdle(browser, click, 'R_107.eex');
  const control = (selector, label) =>
    clickControl(evaluate, click, selector, label);
  await control('[data-xingai-window-menu]');
  await control('[data-xingai-open-training]');
  await until(
    () =>
      evaluate("!!document.querySelector('[data-xingai-training-mode=duel]')"),
    'duel option',
  );
  await control('[data-xingai-training-mode=duel]');
  const commands = [];
  const capture = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      join(output, 'training-' + name + '.png'),
      Buffer.from(data, 'base64'),
    );
  };
  let payment;
  for (let i = 0; i < 32; i++) {
    const state = await until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(`(() => {
        const fault=document.querySelector('[data-xingai-fault]');
        if(fault)throw new Error(fault.innerText);
        const ready = selector => document.querySelector(selector+':enabled')?.getBoundingClientRect()?.width;
        const dialog=document.querySelector('[data-xingai-wait]');
        if(ready('[data-xingai-training-ack]'))return {ack:true};
        if(ready('[data-xingai-training-command=start]'))return {command:'start'};
        if(ready('[data-xingai-training-command=attack]'))return {command:'attack'};
        if(dialog?.dataset.xingaiWait==='yes-no')return {payment:dialog.innerText};
        if(dialog?.dataset.xingaiWait==='message')return {message:dialog.innerText};
        if(document.documentElement.dataset.xingaiPhase==='idle' && !document.querySelector('[data-xingai-training]'))return {idle:true};
      })()`);
    }, 'next training command');
    if (state.idle) {
      assert(commands.includes('attack'), 'expected training combat');
      return { commands, payment };
    }
    if (state.payment) {
      assert(!payment);
      payment = state.payment;
      await capture('payment');
      await control('[data-xingai-wait=yes-no] button', '是');
    } else if (state.command) {
      if (!commands.includes(state.command)) await capture(state.command);
      commands.push(state.command);
      await control('[data-xingai-training-command=' + state.command + ']');
    } else if (state.ack) {
      await capture('ack');
      await control('[data-xingai-training-ack]');
    } else {
      if (!payment)
        throw new Error('Training fee unavailable: ' + state.message);
      await control('[data-xingai-wait=message] button:enabled');
    }
  }
  throw new Error('Training match exceeded input budget');
}

async function verifySortie(browser, click, route) {
  const { evaluate } = browser;
  const toolbar = '[data-xingai-sortie-toolbar]';
  await reachIdle(
    browser,
    click,
    route === 'accept' ? 'R_107.eex' : 'R_110.eex',
  );
  if (route === 'decline') {
    assert.equal(
      await evaluate(`document.querySelector('${toolbar}').hidden`),
      true,
    );
    return { idle: 'R_110.eex' };
  }
  const modal = '[data-xingai-window-modal="sortie"]';
  const camp = battleEntry
    ? await verifyCampWindows(browser, click)
    : undefined;
  const trainingResults = training
    ? await verifyTraining(browser, click)
    : undefined;
  const priorInputs = await evaluate('observed.length');
  await clickControl(evaluate, click, toolbar);
  const confirmed = await until(
    () =>
      evaluate(`(() => {
        const phase = document.documentElement.dataset.xingaiPhase;
        const campaign = document.querySelector('[data-xingai-campaign]');
        if (phase === 'fault') throw new Error(campaign.innerText);
        const wait = document.querySelector('[data-xingai-wait]');
        if (phase === 'waiting' && wait)
          return {file:campaign.dataset.scenario, input:wait.dataset.xingaiWait,
            toolbar: !document.querySelector('${toolbar}').hidden,
            modal: !!document.querySelector(${JSON.stringify(modal)})};
      })()`),
    'R_107 continuation after forced sortie',
  );
  assert.equal(confirmed.file, 'R_107.eex');
  assert.equal(confirmed.toolbar, false);
  assert.equal(confirmed.modal, false);
  return {
    camp,
    trainingResults,
    confirmed,
    battle: battleEntry
      ? await verifyBattleEntry(browser, click, priorInputs)
      : undefined,
  };
}

async function verifyBattleEntry(
  { send, evaluate, errors },
  click,
  priorInputs,
) {
  const rows = [6, 6, 1, 1, 1, 0];
  let goalSeen = false;
  const seen = new Set();
  for (let i = 0; i < (battleTurn ? 100 : 40); i++) {
    const state = await until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      if (poses && seen.size < 2) {
        const state = await evaluate(`(() => {
          if (document.querySelector('[data-battle-start-banner]')?.innerText==='开始作战')return 'start';
          if (document.querySelector('[data-battle-scripted-pose="1"][data-battle-scripted-actor="0"]'))return 'cheer';
        })()`);
        if (state && !seen.has(state)) {
          if (state === 'cheer')
            await new Promise((resolve) => globalThis.setTimeout(resolve, 450));
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          await writeFile(
            join(output, 'battle-script-' + state + '.png'),
            Buffer.from(shot.data, 'base64'),
          );
          seen.add(state);
        }
      }
      return evaluate(`(() => {
        const phase = document.documentElement.dataset.xingaiPhase;
        const entered = observed.some(({file, kind}) => file === 'S_107.eex' && !kind);
        const choices = observed.slice(${priorInputs})
          .filter(({file, kind}) => file === 'R_107.eex' && kind === 'choice')
          .map(({selected}) => selected[0]);
        const campaign = document.querySelector('[data-xingai-campaign]');
        if (phase === 'fault') {
          const fault = campaign.querySelector('[data-xingai-fault]').firstChild.textContent;
          if (!entered || ${battleTurn}) throw new Error(fault);
          return {entered, choices, fault};
        }
        if (entered && (!${battleTurn} || phase === 'battle-turn'))
          return {entered, choices, phase};

        const panel = document.querySelector('[data-xingai-wait], [data-xingai-effect-wait]');
        if (!panel) return;
        const point = button => {
          const r = button.getBoundingClientRect();
          return {x:r.x+r.width/2,y:r.y+r.height/2};
        };
        if (panel.dataset.xingaiWait === 'choice') {
          const row = ${JSON.stringify(rows)}[choices.length];
          const options = panel.querySelectorAll('[data-system-option], [data-xingai-row]');
          const option = options[row];
          if (!option) throw new Error('Missing R_107 setup choice ' + choices.length);
          if (option.disabled || panel.dataset.xingaiChoiceState === 'selected') return;
          if (option.getAttribute('aria-pressed') === 'true') {
            const confirm = panel.querySelector('[data-xingai-system] button:not([data-system-option]):enabled');
            if (confirm) return {point:point(confirm)};
          } else return {point:point(option)};
        } else {
          const next = panel.querySelector('button[data-xingai-advance]:enabled, [data-xingai-system] button:enabled');
          if (next) return {
            point:point(next),
            goal: entered && panel.hasAttribute('data-xingai-battle-goal') &&
              panel.dataset.xingaiTextState === 'ready' &&
              ['戰鬥分出勝負。', '失败条件', '回合限制'].every(text => panel.textContent.includes(text))
          };
        }
      })()`);
    }, 'S_107 entry input ' + i);
    if (state.entered) {
      assert.deepEqual(state.choices, rows);
      if (battleTurn) assert.equal(goalSeen, true);
      if (poses) assert.deepEqual([...seen], ['cheer', 'start']);
      return { ...state, goalSeen, poses: Array.from(seen) };
    }
    if (state.goal) goalSeen = true;
    await click(state.point);
  }
  throw new Error('Exceeded R_107 battle setup input budget');
}

function observeCampaign(evaluate) {
  return evaluate(`(() => {
    globalThis.observed=[];
    window.addEventListener('xingai-session',({detail:{entered,accepted}})=>{
      if(entered)observed.push({file:entered});
      if(!accepted)return;
      const file=accepted.location.file;
      const {kind,item,level,options}=accepted.request.payload;
      if(kind==='grant') observed.push({file,kind,item,level});
      if(kind==='choice') observed.push({file,kind,options,selected:accepted.reply.payload.selected});
    });
  })()`);
}

async function run({ send, evaluate, errors }, route) {
  const reference = JSON.parse(
    await readFile(
      join(root, '.xingai/reference/player', route, 'trace.json'),
      'utf8',
    ),
  );
  const expected = [];
  for (const row of reference.checkpoints) {
    if (row.kind !== 'state') continue;
    const { checkpoint, details } = row.data;
    const file = row.scenario + '.eex';
    if (checkpoint === 'scenario-entry') expected.push({ file });
    if (expected.length && expected.filter((entry) => !entry.kind).length === 4)
      break;
    if (checkpoint === 'grant')
      expected.push({
        file,
        kind: 'grant',
        item: details.item,
        level: details.levelArgument,
      });
    if (checkpoint === 'choice')
      expected.push({
        file,
        kind: 'choice',
        options: details.options,
        selected: [details.row],
      });
  }
  assert.equal(expected.filter((entry) => !entry.kind).length, 4);
  const wait = (expression, label) =>
    until(
      async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        const error = await evaluate(
          "document.documentElement.dataset.xingaiPhase==='fault' && document.querySelector('[data-xingai-campaign]').innerText",
        );
        if (
          error &&
          !(await evaluate(
            'globalThis.observed?.filter(entry=>!entry.kind).length===4',
          ))
        )
          throw new Error(error);
        return evaluate(expression);
      },
      route + ' ' + label,
    );
  const click = async (point) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        ...point,
        button: 'left',
        clickCount: 1,
      });
  };
  await send('Page.navigate', { url });
  await wait("!!document.querySelector('[data-xingai-intro]')", 'intro');
  await click(
    await evaluate(`(() => {
    const r=Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Skip intro').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`),
  );
  await wait("document.documentElement.dataset.xingaiPhase==='title'", 'title');
  if (audio) await checkAudio(evaluate, 'title');
  await observeCampaign(evaluate);
  await click(
    await evaluate(`(() => {
    const r=document.getElementById('GameCanvas').getBoundingClientRect();
    const scale=Math.min(r.width/640,r.height/480);
    return {x:r.x+r.width/2+200*scale,y:r.y+r.height/2-134*scale};
  })()`),
  );
  const clicks = [];
  const windowFrames = [];
  for (let i = 0; i < 100; i++) {
    const state = await wait(
      `(() => {
      const panel=document.querySelector('[data-xingai-wait]');
      const caption=document.querySelector('[data-xingai-effect-wait]');
      if(observed.filter(entry=>!entry.kind).length===4 || caption || (panel && panel.dataset.xingaiChoiceState !== 'opening' && panel.dataset.xingaiChoiceState !== 'selected'))
        return {observed,kind:panel?.dataset.xingaiWait ?? caption?.dataset.xingaiEffectWait};
    })()`,
      'response ' + i,
    ).catch(async (error) => {
      const ui = await evaluate(
        `({phase:document.documentElement.dataset.xingaiPhase,panel:document.querySelector('[data-xingai-wait]')?.dataset.xingaiChoiceState,observed,caption:document.querySelector('[data-xingai-caption]')?.textContent})`,
      );
      throw new Error(error.message + ' ' + JSON.stringify(ui));
    });
    assert.deepEqual(state.observed, expected.slice(0, state.observed.length));
    if (saves && state.observed.length === expected.length) {
      const browser = { send, evaluate, errors };
      return verifyCampaignSaves(browser, output, click, {
        async reachCamp() {
          await reachIdle(browser, click, 'R_107.eex');
        },
        async startBattle() {
          const priorInputs = await evaluate('observed.length');
          await clickControl(evaluate, click, '[data-xingai-sortie-toolbar]');
          return verifyBattleEntry(browser, click, priorInputs);
        },
        observe: () => observeCampaign(evaluate),
      });
    }
    if (state.observed.length === expected.length)
      return {
        route,
        clicks,
        windowFrames,
        story:
          story && route === 'decline'
            ? await verifyStory({ send, evaluate, errors }, click)
            : undefined,
        sortie: sortie
          ? await verifySortie({ send, evaluate, errors }, click, route)
          : undefined,
        board:
          board && route === 'accept'
            ? await verifyBoard({ send, evaluate, errors }, output, controls)
            : undefined,
        trainingMatch:
          route === 'accept' && process.argv.includes('--training-match')
            ? await verifyTrainingMatch({ send, evaluate, errors }, click)
            : undefined,
        audio: audio
          ? await checkAudio(
              evaluate,
              route === 'accept'
                ? battleTurn
                  ? 'S_107.eex'
                  : 'R_107.eex'
                : 'R_110.eex',
            )
          : undefined,
        observed: state.observed,
        afterEntry: await evaluate(
          `({phase:document.documentElement.dataset.xingaiPhase, fault:document.documentElement.dataset.xingaiPhase==='fault' ? document.querySelector('[data-xingai-campaign] section')?.textContent : undefined})`,
        ),
        sourceRevision: reference.sourceRevision,
        inventoryDigest: reference.inventoryDigest,
      };
    if (windows && state.kind === 'choice') {
      const next = await wait(
        `(async () => {
        const panel = document.querySelector('[data-xingai-wait="choice"]');
        const box = panel?.querySelector('[data-xingai-choice-box]');
        if (!box) return;
        const arts = [...panel.querySelectorAll('[data-xingai-art]')].filter(el => el !== box);
        if (!arts.length || arts.some(el => !el.style.backgroundImage)) return;
        await Promise.all(arts.map(async el => {
          const img = new Image();
          img.src = el.style.backgroundImage.slice(5, -2);
          await img.decode();
        }));
        await document.fonts.ready;
        const logical = (el) => ['left', 'top', 'width', 'height'].map(key => parseFloat(el.style[key]));
        return {box: logical(box), portrait: logical(arts[0]), rows: [...panel.querySelectorAll('button')].map(logical)};
      })()`,
        'choice artwork',
      );
      assert.deepEqual(next.portrait, [88, 200, 120, 120]);
      assert.deepEqual(next.box, [240, 226, 288, 64]);
      assert.deepEqual(
        next.rows.map((row) => row.slice(1)),
        next.rows.map((_row, i) => [229 + i * 19, 288, 18]),
      );
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 5,
        y: 70,
      });
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const filename = route + '-choice-' + windowFrames.length + '.png';
      await writeFile(join(output, filename), Buffer.from(shot.data, 'base64'));
      windowFrames.push({ ...next, filename });
    }
    const choice =
      state.kind === 'choice' ? expected[state.observed.length].selected[0] : 0;
    const point = await evaluate(`(() => {
      const button=document.querySelectorAll('[data-xingai-wait] button, [data-xingai-effect-wait] button')[${choice}];
      button.scrollIntoView({block:'center'});
      const r=button.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await click(point);
    clicks.push({ kind: state.kind, choice, ...point });
  }
  throw new Error('Exceeded input budget');
}

if (captureSuccessorSave) {
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
} else {
  await mkdir(output, { recursive: true });
}
await withChrome(chrome, async (browser) => {
  await browser.send('Runtime.enable');
  if (audio)
    await browser.send('Page.addScriptToEvaluateOnNewDocument', {
      source: audioMeter,
    });
  await browser.send('Page.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 960,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const report = { browser: browser.version, url, results: [] };
  if (mainBattle) {
    const replay = JSON.parse(
      await readFile(join(root, 'tools/xingai/story-replays.json'), 'utf8'),
    ).R_150;
    const tape = battleTapeArg
      ? JSON.parse(
          await readFile(
            resolve(battleTapeArg.slice('--battle-tape='.length)),
            'utf8',
          ),
        )
      : undefined;
    if (tape) {
      assert.equal(tape.version, 2, 'Expected a version 2 battle tape');
      assert(
        /^[SR]_\d{3}$/.test(tape.scenario),
        'Invalid battle tape scenario',
      );
      assert(
        Number.isInteger(tape.seed) &&
          tape.seed >= 0 &&
          tape.seed <= 0x7fffffff,
        'Invalid battle tape seed',
      );
      assert(
        Array.isArray(tape.choices) && Array.isArray(tape.commands),
        'Invalid battle tape inputs',
      );
    }
    const log = {
      browser: browser.version,
      url,
      replay,
      tape,
      dialogueHoldMs,
      messageHoldMs,
      ...(captureSuccessorSave && { captureSuccessorSave }),
      inputs: [],
      choices: [],
      states: [],
    };
    try {
      await runMainBattle(browser, { output, url, replay, log, tape });
    } catch (error) {
      log.failure = String(error.stack ?? error);
      try {
        const shot = await browser.send('Page.captureScreenshot', {
          format: 'png',
        });
        await writeFile(
          join(output, 'failure.png'),
          Buffer.from(shot.data, 'base64'),
        );
      } catch (captureError) {
        log.captureFailure = String(captureError);
      }
      throw error;
    } finally {
      log.errors = browser.errors;
      log.warnings = browser.warnings;
      if (tape) {
        try {
          await writeMainBattleEvidence(browser, output, log);
        } catch (error) {
          log.evidenceFailure = String(error.stack ?? error);
          if (!log.failure) process.exitCode = 1;
        }
      }
      await writeFile(
        join(output, 'main-battle.json'),
        JSON.stringify(log, null, 2) + '\n',
      );
    }
    return;
  }
  try {
    for (const route of saves ? ['accept'] : ['accept', 'decline'])
      report.results.push(await run(browser, route));
  } catch (error) {
    report.failure = String(error.stack ?? error);
    if (!saves) throw error;
    try {
      const shot = await browser.send('Page.captureScreenshot', {
        format: 'png',
      });
      await writeFile(
        join(output, 'failure.png'),
        Buffer.from(shot.data, 'base64'),
      );
    } catch (captureError) {
      report.captureFailure = String(captureError);
    }
    throw error;
  } finally {
    if (saves) report.errors = browser.errors;
    if (saves || !report.failure)
      await writeFile(
        join(output, saves ? 'saves.json' : 'campaign.json'),
        JSON.stringify(report, null, 2) + '\n',
      );
  }
});
