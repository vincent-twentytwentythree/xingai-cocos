import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { promisify } from 'node:util';
import { until, withChrome } from './devtools.mjs';
import { observeSessionEvidence } from './session-evidence.mjs';
import { profileAutosave, saveFiles } from './connected-story.mjs';
import {
  loadedResources,
  watchResources,
  verifyServedExport,
} from './served-export.mjs';

const root = resolve(import.meta.dirname, '../../..');
const build = resolve(
  process.env.XINGAI_WEB_BUILD ?? join(root, 'build/xingai-web'),
);
const scenario = process.argv[2];
const postOpening = JSON.parse(
  await readFile(join(root, 'tools/xingai/story-replays.json')),
);
const replay = scenario && postOpening[scenario];
const openingReplay = scenario === 'R_150';
assert(
  process.argv.length === (scenario ? 3 : 2) && (!scenario || replay),
  'Specify a supported player replay scenario ID or omit it for the opening',
);
const output = resolve(
  process.env.XINGAI_BROWSER_OUTPUT ??
    join(
      root,
      replay
        ? `.xingai/t28/chrome-${scenario.toLowerCase().replace('_', '')}${openingReplay ? '-main' : ''}-paired`
        : '.xingai/t28/chrome-r150-paired',
    ),
);
const url = new URL(
  process.env.XINGAI_BROWSER_URL ?? 'http://127.0.0.1:18765/',
);
if (!scenario || openingReplay) url.searchParams.set('opening', 'original');
const chrome =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const routes = {
  accept: { choices: [0], destination: 'R_107' },
  decline: { choices: [1, 0, 0], destination: 'R_110' },
};
const entryRoute = process.env.XINGAI_OPENING_ENTRY_ROUTE;
assert(
  !entryRoute || (!replay && Object.hasOwn(routes, entryRoute)),
  'Invalid opening entry route',
);
async function identifyBuild() {
  const { stdout } = await promisify(execFile)(
    'python3',
    ['-m', 'tools.xingai.report', '--identify-build', '--build', build],
    { cwd: root },
  );
  return JSON.parse(stdout).build;
}

async function capture({ send, evaluate, errors, version }, route, identity) {
  const { choices, destination } = openingReplay ? replay : routes[route];
  const inputs = [];
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: watchResources,
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 640,
    height: 480,
    deviceScaleFactor: 1,
    mobile: false,
  });
  async function wait(expression, label) {
    let previousProgress;
    while (true) {
      const result = await until(
        async () => {
          if (errors.length) throw new Error(errors.join('\n'));
          const fault = await evaluate(
            "document.documentElement?.dataset.xingaiPhase==='fault' && document.querySelector('[data-xingai-campaign]')?.innerText",
          );
          if (fault) throw new Error(fault);
          const result = await evaluate(expression);
          if (
            result?.progress !== undefined &&
            result.progress === previousProgress
          )
            return undefined;
          return result;
        },
        route + ' ' + label,
      );
      if (result.progress === undefined) return result;
      previousProgress = result.progress;
    }
  }

  async function click(action, point, file = null, details = {}) {
    assert(point, `Missing click point for ${action}`);
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        ...point,
        button: 'left',
        clickCount: 1,
      });
    inputs.push({ ordinal: inputs.length, action, file, ...details, ...point });
  }
  function buttonPoint(selector, row = 0) {
    return evaluate(`(() => {
      const button = document.querySelectorAll(${JSON.stringify(selector)})[${row}];
      const rect = button?.getBoundingClientRect();
      return rect && { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
  }

  await send('Page.navigate', { url: url.href });
  const title = "document.documentElement?.dataset.xingaiPhase === 'title'";
  const needsGesture =
    "document.querySelector('[data-xingai-intro]')?.dataset.xingaiIntro === 'waiting-for-gesture'";
  const intro = await wait(
    `(${title}) ? 'title' : (${needsGesture}) && 'play'`,
    'intro or title',
  );
  if (intro === 'play')
    await click('play_intro', await buttonPoint('[data-xingai-intro] button'));
  await wait(title, 'title');
  await evaluate(
    `(${observeSessionEvidence.toString()})(${JSON.stringify({ entrySaves: Boolean(entryRoute) })})`,
  );
  const point = await evaluate(`(() => {
    const rect = document.getElementById('GameCanvas').getBoundingClientRect();
    const scale = Math.min(rect.width / 640, rect.height / 480);
    return { x: rect.x + rect.width / 2 + 200 * scale,
      y: rect.y + rect.height / 2 - 134 * scale };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  inputs.push({
    ordinal: inputs.length,
    action: 'new_game_hover',
    file: null,
    ...point,
  });
  await click('new_game', point);

  let chosen = 0;
  let setupChosen = 0;
  let sortieOpened = false;
  const inputBudget = replay ? 300 : 100;
  for (let count = 0; count < inputBudget; count++) {
    const state = await wait(
      `(() => {
      const file = xingaiEvidence.at(-1)?.id;
      if (!file || file === 'R_000' || file === 'R_001') return;
      const target = xingaiEvidence.find(({ id }) => id === ${JSON.stringify(scenario ?? null)});
      if (target?.destination) return { destination: target.destination };
      if (file !== 'R_150' && file !== ${JSON.stringify(scenario ?? null)})
        return { destination: file };
      return xingaiPlayerWindow(file, ${!!replay?.sortie && !sortieOpened})
        ?? { progress: file + ':' + xingaiEvidence.at(-1).events.length };
    })()`,
      'campaign input or destination',
    );
    if (state.destination) {
      assert.equal(state.destination, replay?.destination ?? destination);
      assert.equal(chosen, choices.length);
      if (replay) {
        assert.equal(setupChosen, openingReplay ? 0 : replay.choices.length);
        assert.equal(sortieOpened, replay.sortie);
      }
      let destinationSave;
      if (entryRoute) {
        const saved = await until(
          () => evaluate('xingaiEvidence.at(-1).entrySave'),
          'opening entry checkpoint',
        );
        const persisted = await until(
          async () =>
            (await evaluate(`(${profileAutosave})()`)).find(
              ({ body, summary }) =>
                body === saved?.body && summary === saved?.summary,
            ),
          'persisted opening entry autosave',
        );
        destinationSave = await saveFiles(
          join(output, route + '-entry'),
          persisted,
        );
      }
      const resources = await evaluate(loadedResources);
      const servedFiles = await verifyServedExport(resources, build, url);
      return {
        route,
        browser: version,
        url: url.href,
        build: identity,
        servedFiles,
        inputs,
        ...(destinationSave && { destinationSave }),
      };
    }
    const choice = state.kind === 'choice';
    const opening = state.file === 'R_150';
    const row = !choice
      ? 0
      : opening
        ? choices[chosen]
        : replay.choices[setupChosen];
    assert(
      Number.isInteger(row),
      'Opening route requested an unplanned choice',
    );
    const confirm = state.modal && state.selected === row;
    const target = confirm ? state.targets.length - 1 : row;
    const { x, y, hit } = state.targets[target];
    assert.equal(
      hit,
      target,
      `Chrome did not hit the ${state.kind} target at ${x},${y}`,
    );
    await evaluate(
      `xingaiEvidence.at(-1).windows.push(${JSON.stringify({ ...state, hit })})`,
    );
    const action = state.modal
      ? confirm
        ? 'setup-confirm'
        : 'setup-option'
      : state.kind;
    await click(action, { x, y }, state.file, {
      location: state.location,
      ready: state.ready,
      ...(choice && { row }),
    });
    if (choice && (!state.modal || confirm)) {
      if (opening) chosen++;
      else setupChosen++;
    }
    if (state.kind === 'sortie-open') sortieOpened = true;
  }
  throw new Error('Exceeded opening input budget');
}

await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const identity = await identifyBuild();
for (const route of replay
  ? [replay.route]
  : entryRoute
    ? [entryRoute]
    : Object.keys(routes)) {
  await withChrome(chrome, async (browser) => {
    let result;
    try {
      result = await capture(browser, route, identity);
    } catch (error) {
      result = { route, failure: String(error.stack ?? error) };
      throw error;
    } finally {
      const segments = await browser.evaluate(
        'globalThis.xingaiEvidence?.length ?? 0',
      );
      result.errors = browser.errors;
      result.segments = [];
      for (let index = 0; index < segments; index++) {
        const segment = await browser.evaluate(`xingaiEvidence[${index}]`);
        delete segment.entrySave;
        const prefix = route + '-' + segment.id;
        const file = result.segments.includes(prefix + '.json')
          ? prefix + '-' + index + '.json'
          : prefix + '.json';
        result.segments.push(file);
        await writeFile(join(output, file), JSON.stringify(segment) + '\n');
      }
      await writeFile(
        join(output, route + '.json'),
        JSON.stringify(result, null, 2) + '\n',
      );
    }
  });
  process.stdout.write(`Captured Chrome route: ${route}\n`);
}
assert.deepEqual(
  await identifyBuild(),
  identity,
  'Build changed during capture',
);
