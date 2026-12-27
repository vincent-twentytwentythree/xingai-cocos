/** Exercise actual board controls against a round-four S_000 manual checkpoint. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { setTimeout as pause } from 'node:timers/promises';
import { until, withChrome } from './devtools.mjs';
import { profileAutosave } from './connected-story.mjs';

const [base, checkpoint, output] = argv.slice(2);
const slot = JSON.parse(await readFile(checkpoint, 'utf8'));
assert.equal(slot.slot, 1);
const chrome =
  env.CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Observe the actual Cocos sprites on drawn frames. A command receipt alone
// does not mean its artwork made it to the board.
async function observe() {
  const { director, Director, Sprite } = await globalThis.System.import('cc');
  function find(node, name) {
    if (node.name === name) return node;
    for (const child of node.children) {
      const found = find(child, name);
      if (found) return found;
    }
  }
  const actor = find(director.getScene(), 'Battle Unit 0');
  const enemy = find(director.getScene(), 'Battle Unit 69');
  if (!actor || !enemy) throw Error('S_000 actors missing');
  const a = actor.getComponent(Sprite),
    b = enemy.getComponent(Sprite);
  const home = enemy.position.y;
  const frames = (globalThis.combatFrames = []);
  const record = () => {
    const attack = a.spriteFrame.rect;
    const hit = b.spriteFrame.rect;
    const row = {
      weapon: attack.width === 64 ? attack.y / 64 : null,
      hurt: hit.width === 48 && hit.y === 144 && b.color.g < 255,
      displacement: Math.round(enemy.position.y - home),
      visible: actor.activeInHierarchy && enemy.activeInHierarchy,
    };
    const last = frames.at(-1);
    if (!last || Object.keys(row).some((key) => row[key] !== last[key]))
      frames.push({ ...row, at: globalThis.performance.now() });
  };
  director.on(Director.EVENT_AFTER_DRAW, record);
}

async function exercise({ send, evaluate, errors, version }, action, fast) {
  const dir = join(output, action + (fast ? '-fast' : '-normal'));
  await mkdir(dir);
  const wait = (expression) =>
    until(() => evaluate(expression), expression, 30000, 40);
  const mouse = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
      });
  };
  const click = async (sel) => {
    const point = await wait(
      `(()=>{const r=document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r?.width&&[r.x+r.width/2,r.y+r.height/2]})()`,
    );
    await mouse(...point);
    await pause(60);
  };
  const capture = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(dir, name + '.png'), Buffer.from(data, 'base64'));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 640,
    height: 480,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', { url: base });
  const title = "document.documentElement?.dataset.xingaiPhase==='title'";
  await wait(
    `(${title})||!!document.querySelector('[data-xingai-intro] button:last-of-type')`,
  );
  await evaluate(
    "document.querySelector('[data-xingai-intro] button:last-of-type')?.click()",
  );
  await wait(title);
  await evaluate('(' + profileAutosave + ')(' + JSON.stringify(slot) + ')');
  await mouse(520, 170);
  await wait('!!document.querySelector(\'[data-xingai-slot="1"]\')');
  await pause(200);
  await click('[data-xingai-slot="1"]');
  await wait('!!document.querySelector(\'[data-battle-unit="0"]\')');
  if (fast) await click('[data-battle-fast-forward]');
  assert.equal(
    await evaluate(
      "document.querySelector('[data-battle-fast-forward]').getAttribute('aria-pressed')",
    ),
    String(fast),
  );
  await click('[data-battle-unit="0"]');
  await click('[data-battle-highlight="move"][data-battle-cell="8,10"]');
  await click('[data-battle-command="' + action + '"]');
  if (action === 'strategy') await click('[data-battle-strategy="12"]');
  await capture('target');
  await evaluate('(' + observe + ')()');
  await click(
    '[data-battle-highlight="' + action + '"][data-battle-cell="8,11"]',
  );
  await wait('combatFrames.some(f=>f.weapon!==null)');
  await capture('action');
  await wait('combatFrames.some(f=>f.hurt)');
  await capture('reaction');
  await wait(
    'combatFrames.some((f,i,all)=>i>0&&all[i-1].hurt&&!f.hurt&&f.displacement===0)',
  );
  const frames = await evaluate('combatFrames');
  await writeFile(
    join(dir, 'frames.json'),
    JSON.stringify({ version, base, action, fast, frames, errors }, null, 2) +
      '\n',
  );
  const firstHit = frames.findIndex((f) => f.hurt);
  const swings = frames
    .slice(0, firstHit)
    .filter((f) => f.visible && f.weapon !== null)
    .map((f) => f.weapon);
  assert.deepEqual(
    swings.slice(-4),
    [0, 1, 2, 3],
    'Expected all four down-facing frames before impact',
  );
  assert.ok(
    frames.some((f) => f.visible && f.hurt && f.displacement < 0),
    'Target must recoil away from Cao Cao',
  );
  assert.deepEqual(errors, []);
  globalThis.console.log(
    action,
    fast ? 'fast' : 'normal',
    'passed',
    frames.length,
    'changes',
  );
}
await mkdir(output, { recursive: true });
for (const action of ['attack', 'strategy'])
  for (const fast of [false, true])
    await withChrome(chrome, (browser) => exercise(browser, action, fast));
