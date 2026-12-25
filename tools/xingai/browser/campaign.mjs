import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { until, withChrome } from './devtools.mjs';

const root = resolve(import.meta.dirname, '../../..');
const story = process.argv.includes('--story');
const windows = process.argv.includes('--windows');
const battleTurn = process.argv.includes('--battle-turn');
const battleEntry = battleTurn || process.argv.includes('--battle-entry');
const sortie = battleEntry || process.argv.includes('--sortie');
const output = resolve(
  process.env.XINGAI_BROWSER_OUTPUT ??
    join(root, '.xingai/evidence', story ? 't15' : 't14'),
);
const url = process.argv[2] ?? 'http://127.0.0.1:18765/';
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

async function verifySortie(browser, click, route) {
  const { send, evaluate } = browser;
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
  const control = (selector) => clickControl(evaluate, click, selector);
  await control(toolbar);
  const roster = await until(
    () =>
      evaluate(`(async () => {
        const modal = document.querySelector(${JSON.stringify(modal)});
        if (!modal) return;
        const art = [document.querySelector('${toolbar}'), ...modal.querySelectorAll('[data-xingai-sortie-roster], [data-xingai-sortie-lineup], [data-xingai-sortie-sprite]')];
        if (art.some(el => !el.style.backgroundImage)) return;
        await Promise.all(art.map(async el => {
          const img = new Image();
          img.src = el.style.backgroundImage.slice(5, -2);
          await img.decode();
        }));
        return {
          candidates: [...modal.querySelectorAll('[data-xingai-sortie-candidate]')].map(el => ({
            person: Number(el.dataset.xingaiSortieCandidate), disabled: el.disabled, chosen: el.getAttribute('aria-pressed')
          })),
          selected: [...modal.querySelectorAll('[data-xingai-sortie-selected]')].map(el => Number(el.dataset.xingaiSortieSelected)),
          confirmEnabled: !modal.querySelector('[data-xingai-sortie-confirm]').disabled,
        };
      })()`),
    'R_107 sortie artwork and roster',
  );
  assert.deepEqual(roster, {
    candidates: [{ person: 157, disabled: true, chosen: 'true' }],
    selected: [157],
    confirmEnabled: true,
  });
  const readSort = () =>
    evaluate(`[...document.querySelectorAll('[data-xingai-sortie-sort]')].map(el => ({
    label:el.textContent, active:el.getAttribute('aria-pressed') === 'true'
  }))`);
  const sort = [];
  if (battleEntry) {
    const sequence = [
      [null, '順', '等級', true],
      ['right', '順', '等級', false],
      ['right', '順', '攻擊', false],
      ['left', '順', '攻擊', true],
      ['left', '武將名', '攻擊', true],
    ];
    for (const [side, left, right, leftActive] of sequence) {
      if (side) await control(`[data-xingai-sortie-sort="${side}"]`);
      const state = await readSort();
      assert.deepEqual(state, [
        { label: `<${left}>`, active: leftActive },
        { label: `<${right}>`, active: !leftActive },
      ]);
      sort.push(state);
    }
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(
    join(output, 'accept-sortie.png'),
    Buffer.from(shot.data, 'base64'),
  );
  await control('[data-xingai-sortie-cancel]');
  assert.deepEqual(
    await evaluate(`({
      phase: document.documentElement.dataset.xingaiPhase,
      modal: !!document.querySelector(${JSON.stringify(modal)}),
      toolbar: !document.querySelector('${toolbar}').hidden
    })`),
    { phase: 'idle', modal: false, toolbar: true },
  );
  await control(toolbar);
  if (battleEntry) assert.deepEqual(await readSort(), sort.at(-1));
  assert.equal(
    await evaluate(
      `document.querySelector('[data-xingai-sortie-selected]').dataset.xingaiSortieSelected`,
    ),
    '157',
  );
  await control('[data-xingai-sortie-confirm]');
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
    'R_107 continuation after confirming sortie',
  );
  assert.equal(confirmed.file, 'R_107.eex');
  assert.equal(confirmed.toolbar, false);
  assert.equal(confirmed.modal, false);
  return {
    camp,
    roster,
    sort: battleEntry ? sort : undefined,
    cancelled: true,
    confirmed,
    battle: battleEntry ? await verifyBattleEntry(browser, click) : undefined,
  };
}

async function verifyBattleEntry({ evaluate, errors }, click) {
  const rows = [6, 6, 1, 1, 1, 0];
  for (let i = 0; i < (battleTurn ? 100 : 40); i++) {
    const state = await until(async () => {
      if (errors.length) throw new Error(errors.join('\n'));
      return evaluate(`(() => {
        const phase = document.documentElement.dataset.xingaiPhase;
        const entered = observed.some(({file, kind}) => file === 'S_107.eex' && !kind);
        const choices = observed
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
          if (next) return {point:point(next)};
        }
      })()`);
    }, 'S_107 entry input ' + i);
    if (state.entered) {
      assert.deepEqual(state.choices, rows);
      return state;
    }
    await click(state.point);
  }
  throw new Error('Exceeded R_107 battle setup input budget');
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
  await click(
    await evaluate(`(() => {
    globalThis.observed=[];
    window.addEventListener('xingai-session',({detail:{entered,accepted}})=>{
      if(entered)observed.push({file:entered});
      if(!accepted)return;
      const file=accepted.location.file;
      const {kind,item,level,options}=accepted.request.payload;
      if(kind==='grant') observed.push({file,kind,item,level});
      if(kind==='choice') observed.push({file,kind,options,selected:accepted.reply.payload.selected});
    });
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

await mkdir(output, { recursive: true });
await withChrome(chrome, async (browser) => {
  await browser.send('Runtime.enable');
  await browser.send('Page.enable');
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 960,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const results = [];
  for (const route of ['accept', 'decline'])
    results.push(await run(browser, route));
  await writeFile(
    join(output, 'campaign.json'),
    JSON.stringify({ browser: browser.version, url, results }, null, 2) + '\n',
  );
});
