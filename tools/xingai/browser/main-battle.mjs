import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { URL } from 'node:url';
import {
  battleOverviewOpen,
  panBattleBoard,
  readBattleTarget,
  readBoard,
  sameBattleCamera,
} from './board.mjs';
import { primeNativeAutosave } from './connected-story.mjs';
import { until } from './devtools.mjs';
import { observeDuelEvidence } from './duel-evidence.mjs';
import { observeSessionEvidence } from './session-evidence.mjs';
import {
  hashServedFile,
  loadedResources,
  watchResources,
  verifyServedExport,
} from './served-export.mjs';
import { tacticalObserverExpression } from './tactical-evidence.mjs';

const command = (name) => `[data-battle-command="${name}"]`;
const selectable = '[data-battle-unit][data-battle-selectable]';
const moveCell = '[data-battle-highlight="move"][data-battle-cell]';
const waitPanel = '[data-xingai-wait], [data-xingai-effect-wait]';
const advanceControl =
  'button[data-xingai-advance], [data-xingai-effect-wait] button, [data-xingai-wait] [data-xingai-system] button';
const isReadyBattleMessage = ({ kind, state }) =>
  (['dialogue', 'dialogue-three', 'strategy-popup'].includes(kind) &&
    state === 'ready') ||
  kind === 'message' ||
  kind === 'grant';
const slotPicker = (mode) => `[data-xingai-slot-picker="${mode}"][open]`;

export const battleTestStrides = Object.freeze({
  full: 1,
  half: 2,
  quarter: 4,
  eighth: 8,
});

export function sampledPanHold(ready, current, minimum) {
  if (ready && current && !sameBattleCamera(ready, current))
    return Math.max(600, minimum);
  return minimum;
}

export function sampleIdleInspection(sampling, event, stride) {
  if (sampling.eligibleEvents.at(-1) === event) return false;
  sampling.eligibleEvents.push(event);
  sampling.eligible += 1;
  return (sampling.eligible - 1) % stride === 0;
}

export function measureAbilityMenu(kind, id) {
  const { document } = globalThis;
  const hud = document.querySelector('[data-battle-hud]');
  const panel = hud?.querySelector('[data-battle-actions]');
  const list = panel?.querySelector('[data-battle-choices]');
  const canvas = document.getElementById('GameCanvas');
  if (!list || !canvas) return;
  const viewport = canvas.getBoundingClientRect();
  const scale = Math.min(viewport.width / 640, viewport.height / 480);
  const left = viewport.x + (viewport.width - 640 * scale) / 2;
  const top = viewport.y + (viewport.height - 480 * scale) / 2;
  const logical = (x, y) => [(x - left) / scale, (y - top) / scale];
  const box = ({ x, y, width, height }) => [
    ...logical(x, y),
    width / scale,
    height / scale,
  ];
  const listRect = list.getBoundingClientRect();
  const rows = [...list.querySelectorAll(`button[data-battle-${kind}]`)];
  const measured = rows.map((button, row) => {
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    return {
      visible: rect.top >= listRect.top && rect.bottom <= listRect.bottom,
      id: Number(button.getAttribute(`data-battle-${kind}`)),
      label: button.textContent.trim(),
      enabled: !button.disabled,
      row,
      box: box(rect),
      hit:
        !button.disabled && button.contains(document.elementFromPoint(x, y))
          ? logical(x, y)
          : null,
    };
  });
  const chosen = measured.find((row) => row.id === id);
  const choiceRect = rows[chosen?.row]?.getBoundingClientRect();
  const deltaY = choiceRect
    ? choiceRect.bottom > listRect.bottom
      ? choiceRect.bottom - listRect.bottom
      : Math.min(0, choiceRect.top - listRect.top)
    : 0;
  return {
    slot: Number(hud.dataset.battleSelected),
    title: panel.querySelector('p')?.textContent.replaceAll('　', ' ').trim(),
    box: box(panel.getBoundingClientRect()),
    controls: measured.filter(({ visible }) => visible),
    scrollTop: list.scrollTop / scale,
    chosen,
    scroll: deltaY && {
      x: listRect.x + listRect.width / 2,
      y: listRect.y + listRect.height / 2,
      deltaY,
    },
  };
}

export async function observeAbilityPickers() {
  const { BattleTurnPhases } = await globalThis.System.import(
    'chunks:///_virtual/phases.ts',
  );
  const options = BattleTurnPhases.prototype.options;
  BattleTurnPhases.prototype.options = function () {
    const view = options.call(this);
    const { selection } = view;
    globalThis.xingaiAbilityPicker = (kind, id, cell) => {
      if (!selection || selection.mode !== 'action') return;
      const choice =
        kind === 'strategy'
          ? selection.strategies?.find(({ strategy }) => strategy.id === id)
          : kind === 'skill'
            ? selection.skills?.choices.find((skill) => skill.id === id)
            : selection.items?.find((item) => item.id === id);
      if (!choice) return;
      const type = kind === 'item' ? this.rules.items.get(id)?.type : undefined;
      const itemMode =
        kind !== 'item'
          ? 0
          : type === 0x41
            ? 1
            : type >= 0x3e && type <= 0x40
              ? 2
              : 0;
      const mode =
        kind === 'strategy'
          ? { enemy: 2, ally: 3, cell: 4 }[choice.pick]
          : kind === 'skill'
            ? 1
            : itemMode === 1
              ? 2
              : 4;
      const occupant = ({ x, y }) => {
        const slot = this.movement.map.slotAt({ x, y });
        return slot === 255
          ? undefined
          : { slot, cell: [x, y], hp: this.game.unit(slot).hp };
      };
      const occupants = choice.cells.map(occupant).filter(Boolean);
      const cells =
        kind === 'skill'
          ? occupants.map(({ cell }) => cell)
          : choice.cells.map(({ x, y }) => [x, y]);
      return {
        slot: selection.slot,
        mode,
        itemMode,
        cells,
        occupants,
        chosen: {
          cell,
          target: occupant({ x: cell[0], y: cell[1] })?.slot ?? 254,
        },
      };
    };
    return view;
  };
}

export function replaysExtraMove(connected, planned, round) {
  return Boolean(
    connected && planned?.round === round && planned.command.kind === 'move',
  );
}

export function walkBeforePrompt(events, round, slot, cell) {
  const movementIndex = events.findLastIndex(
    ({ kind }) => kind === 'player-movement',
  );
  if (movementIndex < 0) return false;
  const movement = events[movementIndex];
  const walk = events
    .slice(movementIndex + 1)
    .findLast(
      ({ kind, data }) =>
        kind === 'walk' && data.round === round && data.slot === slot,
    );
  return (
    movement.data.round === round &&
    movement.data.slot === slot &&
    walk?.data.path.at(-1)?.join(',') === cell
  );
}

export function walkToRemoval(events, round, slot, cell) {
  const [walk, removal] = events
    .filter(
      ({ kind, data }) =>
        (kind === 'walk' || kind === 'remove-unit') &&
        data.round === round &&
        data.slot === slot,
    )
    .slice(-2);
  return (
    walk?.kind === 'walk' &&
    walk.data.path.at(-1)?.join(',') === cell &&
    removal?.kind === 'remove-unit' &&
    removal.data.units.some(
      ([unitSlot, , , , , x, y, hp]) =>
        unitSlot === slot && [x, y].join(',') === cell && hp === 0,
    )
  );
}

export function interruptedWalk(events, round, slot, cell, actualCell) {
  if (!walkBeforePrompt(events, round, slot, cell)) return false;
  const walkIndex = events.findLastIndex(
    ({ kind, data }) =>
      kind === 'walk' && data.round === round && data.slot === slot,
  );
  const walked = events[walkIndex].data.path;
  if (!walked.some((point) => point.join(',') === actualCell)) return false;
  return events
    .slice(walkIndex + 1)
    .some(
      ({ kind, data }) =>
        kind === 'effect' &&
        data.round === round &&
        data.hpLoss > 0 &&
        data.units.some(
          ([unitSlot, , , , , x, y]) =>
            unitSlot === slot && [x, y].join(',') === actualCell,
        ),
    );
}

export function singleGlyphDialogue(wait, site) {
  const payload = wait?.request?.payload;
  return (
    payload?.kind === 'dialogue' &&
    typeof payload.text === 'string' &&
    [...payload.text].length === 1 &&
    wait.location.file === site?.file &&
    wait.location.scene === site.scene &&
    wait.location.section === site.section &&
    wait.location.instruction === site.pc
  );
}

function findBattleClock(source, url, { seed, scenario }) {
  // Match the exact call site in the served bundle before supplying the tape seed.
  const matches = [
    ...source.matchAll(
      /\bresetBattlefield\s*:\s*function\b[^{}]*\{[^{}]*?\bperformance\.now\(\)/g,
    ),
  ];
  assert.equal(
    matches.length,
    1,
    'Could not identify the export battle reset clock',
  );
  const match = matches[0];
  const offset = match.index + match[0].lastIndexOf('performance.now()');
  const line = source.slice(0, offset).split('\n').length;
  const column = offset - source.lastIndexOf('\n', offset);
  return { url, seed, scenario, line, column };
}

export async function writeMainBattleEvidence({ evaluate }, output, log) {
  const build = resolve(
    process.env.XINGAI_WEB_BUILD ??
      join(import.meta.dirname, '../../..', 'build/xingai-web'),
  );
  if (!log.failure) {
    const resources = await evaluate(loadedResources);
    const servedFiles = await verifyServedExport(resources, build, log.url);
    for (const [file, digest] of Object.entries(log.servedHashes))
      assert.equal(
        servedFiles[file],
        digest,
        `Served file changed during capture: ${file}`,
      );
    log.servedFiles = servedFiles;
  }
  if (log.captureSuccessorSave) {
    const save = await evaluate('globalThis.xingaiSuccessorSave');
    if (save || !log.failure) {
      assert(save, 'Native successor entry checkpoint was not captured');
      const visit = log.tape.expected.successor;
      const checkpoint = JSON.parse(JSON.parse(save.body).payload);
      assert.equal(checkpoint.summary.scenario, visit.index);
      assert.equal(checkpoint.checkpoint.stage.kind, 'entry');
      assert.deepEqual(JSON.parse(save.summary), checkpoint.summary);
      const body = 'autosave.json';
      const summary = 'autosave.info.json';
      await writeFile(join(output, body), save.body, { flag: 'wx' });
      await writeFile(join(output, summary), save.summary, { flag: 'wx' });
      log.successorSave = {
        ...visit,
        body,
        bodySha256: hashServedFile(Buffer.from(save.body)),
        summary,
        summarySha256: hashServedFile(Buffer.from(save.summary)),
      };
    }
  }
  log.clockReads = await evaluate('globalThis.xingaiBattleClockReads ?? []');
  const duels = await evaluate('globalThis.xingaiDuelEvidence');
  if (duels) log.duels = duels;
  const count = await evaluate('globalThis.xingaiEvidence?.length ?? 0');
  for (let index = 0; index < count; index++) {
    const segment = await evaluate(
      `(() => {
        const { instructions, ...segment } = xingaiEvidence[${index}];
        return { ...segment, hasInstructions: Boolean(instructions) };
      })()`,
    );
    const { hasInstructions, ...observation } = segment;
    if (hasInstructions) {
      observation.instructions = [];
      for (let start = 0; start < segment.instructionCount; start += 4096) {
        const rows = await evaluate(
          `xingaiEvidence[${index}].instructions.slice(${start}, ${start + 4096})`,
        );
        observation.instructions.push(...rows);
      }
    }
    const filename = `segment-${index}-${segment.id}.json`;
    const body = JSON.stringify(observation) + '\n';
    await writeFile(join(output, filename), body);
    (log.segments ??= []).push({
      filename,
      sha256: hashServedFile(Buffer.from(body)),
      file: segment.id,
      index: segment.index,
      destination: segment.destination,
      entry: segment.entry.battle,
      exit: segment.exit?.battle,
      instructions: segment.instructionCount,
      draws: segment.random.filter(({ consumed }) => consumed).length,
    });
  }
}

export async function runMainBattle(
  browser,
  { output, url, replay, log, tape, connected },
) {
  const { send, evaluate, errors } = browser;
  const destination = (tape?.scenario ?? replay.destination) + '.eex';
  const testStride = battleTestStrides[log.testMode ?? 'full'];
  const readScreen = () =>
    evaluate(`(() => {
      const screen = document.querySelector('[data-xingai-campaign]');
      const prompt = document.querySelector(${JSON.stringify(waitPanel)});
      const hud = screen?.querySelector('[data-battle-hud]');
      const terrain = screen?.querySelector('[data-battle-terrain]:not([hidden])');
      return {
        file: screen?.dataset.scenario,
        phase: document.documentElement.dataset.xingaiPhase,
        side: screen?.dataset.battlePhase,
        round: screen?.dataset.battleRoundNumber,
        map: screen?.dataset.battleMap,
        fadeOpacity: Number(getComputedStyle(screen?.querySelector('[data-xingai-fade]') ?? document.documentElement).opacity),
        fastForward: document.querySelector('[data-battle-fast-forward]:not([inert])')?.getAttribute('aria-pressed'),
        site: globalThis.xingaiEvidence?.at(-1)?.lastSite,
        motion: screen?.dataset.battleMotion && {
          kind: screen.dataset.battleMotion,
          actor: screen.dataset.battleMotionActor,
          target: screen.dataset.battleMotionTarget,
          sequence: screen.dataset.battleMotionSequence
        },
        prompt: prompt && {
          kind: prompt.dataset.xingaiWait ?? prompt.dataset.xingaiEffectWait,
          state: prompt.dataset.xingaiTextState ?? prompt.dataset.xingaiChoiceState,
          battleGoal: prompt.hasAttribute('data-xingai-battle-goal'),
          ...(${Boolean(connected)} ? {
            gameOver: prompt.innerText.includes('再玩一次'),
            duelPage: !!prompt.querySelector('[data-xingai-duel-advance]')
          } : {}),
          text: prompt.innerText
        },
        hud: hud && {
          mode: hud.dataset.battleHud,
          selected: hud.dataset.battleSelected,
          turnLabel: hud.querySelector('[data-battle-round]')?.innerText,
          reachable: [...hud.querySelectorAll(${JSON.stringify(moveCell)})].map(el => el.dataset.battleCell),
          ...(${Boolean(connected)} ? {
            attackCells: [...hud.querySelectorAll('[data-battle-highlight="attack"]')].map(el => el.dataset.battleCell),
            attackOccupants: [...hud.querySelectorAll('[data-battle-attack-occupant]')].map(el => ({
              slot: Number(el.dataset.battleAttackOccupant),
              cell: el.dataset.battleCell
            })),
          } : {}),
          units: [...hud.querySelectorAll('[data-battle-unit]')].map(el => {
            const hp = el.querySelector('[data-battle-unit-hp]');
            return {
              slot: Number(el.dataset.battleUnit),
              cell: el.dataset.battleCell,
              selectable: el.hasAttribute('data-battle-selectable'),
              hp: hp?.value,
              maxHp: hp?.max,
              status: el.querySelector('[data-battle-unit-status]')?.textContent
            };
          }),
          commands: [...hud.querySelectorAll('button[data-battle-command]:enabled')].map(el => el.dataset.battleCommand),
          detail: hud.querySelector('[data-battle-detail]:not([hidden])')?.innerText,
          detailTerrain: hud.querySelector('[data-battle-detail]:not([hidden]) [data-battle-terrain-detail]')?.innerText
        },
        terrain: terrain && { cell: terrain.dataset.battleTerrain, text: terrain.innerText },
        fault: screen?.querySelector('[data-xingai-fault]')?.innerText
          || document.documentElement.dataset.xingaiSaveError
      };
    })()`);
  const wait = (check, label, timeout) => {
    log.lastWait = { label };
    return until(
      async () => {
        if (errors.length) throw new Error(errors.join('\n'));
        const screen = await readScreen();
        log.lastWait.screen = screen;
        if (screen.fault) throw new Error(screen.fault);
        return check(screen);
      },
      label,
      connected?.clockRun ? Math.max(timeout ?? 0, 360_000) : timeout,
      // Poll for the next enabled control sooner. Authored holds still run in full.
      testStride > 1 ? 20 : undefined,
    );
  };
  const capture = async (name) => {
    const state = await readScreen();
    const board = state.map ? await readBoard(evaluate) : undefined;
    const overviewOpen = state.hud
      ? await battleOverviewOpen(evaluate)
      : undefined;
    const screenshot = name + '.png';
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, screenshot), Buffer.from(shot.data, 'base64'));
    log.states.push({
      name,
      after: log.inputs.length,
      screenshot,
      ...state,
      board,
      overviewOpen,
    });
    return log.states.at(-1);
  };
  const input = async (
    action,
    { x, y, ...details },
    state,
    button = 'left',
  ) => {
    const event = {
      ordinal: log.inputs.length,
      action,
      file: state?.file,
      phase: state?.phase,
      side: state?.side,
      round: state?.round,
      site: state?.site,
      wait: state?.prompt,
      x,
      y,
      ...details,
    };
    log.inputs.push(event);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      if (type === 'mousePressed' && event.dialogueTiming) {
        const timing = event.dialogueTiming;
        timing.actionAtMs = performance.now();
        timing.heldMs = timing.actionAtMs - timing.readyAtMs;
      }
      if (type === 'mousePressed' && event.messageTiming) {
        const timing = event.messageTiming;
        timing.actionCamera = (await readBoard(evaluate))?.camera;
        timing.actionAtMs = performance.now();
        timing.heldMs = timing.actionAtMs - timing.readyAtMs;
      }
      await send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        ...(type === 'mouseMoved' ? {} : { button, clickCount: 1 }),
      });
    }
  };
  const pan = async (key) => {
    log.inputs.push({ ordinal: log.inputs.length, action: 'pan', key });
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', { type, key, code: key });
  };
  const control = async (
    action,
    selector,
    excludeCell,
    panCell,
    beforeClick,
    details,
  ) => {
    const boardInput =
      panCell && connected?.boardInputs?.get(log.command?.index);
    let cameraReceipt;
    if (boardInput) {
      assert.equal(boardInput.action, action);
      cameraReceipt = {
        index: log.command.index,
        action,
        nativeInput: boardInput.nativeInput,
        nativeClickCamera: boardInput.camera,
        before: (await readBoard(evaluate))?.camera,
        fallbackKeys: [],
      };
      (log.boardControlCameras ??= []).push(cameraReceipt);
      if (boardInput.closeOverview) {
        cameraReceipt.closeOverviewInput = log.inputs.length;
        await control(
          'close-overview',
          command('close-overview'),
          undefined,
          undefined,
          undefined,
          { nativeInput: boardInput.closeOverview.ordinal },
        );
        await wait(
          () =>
            evaluate(
              '!document.querySelector("[data-battle-overview]:not([hidden])")',
            ),
          'closed battle overview',
        );
      }
      if (boardInput.drag) {
        const native = boardInput.drag;
        const record = {
          ordinal: log.inputs.length,
          action: 'pan-board',
          event: 'middle_drag',
          commandIndex: log.command.index,
          nativeInput: native.ordinal,
          requestedDelta: native.delta,
          nativeLogicalStart: native.logical,
          nativeBefore: boardInput.camera.map(
            (value, axis) => value - native.delta[axis],
          ),
          before: cameraReceipt.before,
        };
        log.inputs.push(record);
        cameraReceipt.panInput = record.ordinal;
        Object.assign(
          record,
          await panBattleBoard(
            { send, evaluate },
            {
              logical: native.logical,
              target: boardInput.camera,
              before: record.before,
            },
          ),
        );
        if (record.before && record.after)
          record.observedDelta = record.after.map(
            (value, axis) => value - record.before[axis],
          );
        assert(
          !record.gap && sameBattleCamera(record.after, boardInput.camera),
          `Native board pan at command ${log.command.index} expected ${boardInput.camera}, observed ${record.after} (${record.gap})`,
        );
      }
    }
    if (
      panCell &&
      !boardInput?.drag &&
      (!boardInput ||
        !(await readBattleTarget(evaluate, selector, excludeCell)))
    ) {
      if (cameraReceipt) cameraReceipt.fallbackReason = 'cell_not_clickable';
      const board = await readBoard(evaluate);
      const [x, y] = panCell;
      if (board) {
        const [left, top] = board.camera;
        const axes = [
          [x * 48 + 24 - left, 640, 'Left', 'Right'],
          [y * 48 + 24 - top, 480, 'Up', 'Down'],
        ];
        for (const [at, size, before, after] of axes) {
          const steps =
            at < 24
              ? Math.ceil((24 - at) / 48)
              : at >= size - 24
                ? -Math.ceil((at - size + 25) / 48)
                : 0;
          const key = 'Arrow' + (steps > 0 ? before : after);
          for (let step = 0; step < Math.abs(steps); step++) {
            cameraReceipt?.fallbackKeys.push(key);
            await pan(key);
          }
        }
      }
    }
    if (
      connected &&
      ['wait', 'attack', 'strategy', 'item', 'skill'].includes(action)
    ) {
      // The action menu follows the selected unit and can extend below the viewport.
      for (let step = 0; step < 3; step++) {
        if (await readBattleTarget(evaluate, selector)) break;
        const clipped = await evaluate(`(() => {
          const button = document.querySelector(${JSON.stringify(selector)});
          if (!button || button.disabled || button.getBoundingClientRect().bottom <= innerHeight) return;
          const hud = button.closest('[data-battle-hud]');
          const selected = hud?.dataset.battleSelected;
          const unit = hud?.querySelector('[data-battle-unit="' + selected + '"]');
          const rectangle = (node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return [x, y, width, height];
          };
          return { slot: Number(selected), cell: unit?.dataset.battleCell,
            menu: rectangle(button.closest('[data-battle-actions]')), button: rectangle(button),
            viewport: [innerWidth, innerHeight] };
        })()`);
        if (!clipped) break;
        if (step === 0) {
          const name = 'clipped-' + action + '-' + log.inputs.length;
          await capture(name);
          (log.clippedControls ??= []).push({
            action,
            command: log.command,
            ...clipped,
            screenshot: name + '.png',
          });
        }
        await pan('ArrowDown');
      }
    }
    const target = await wait(
      async (state) => {
        const point = await readBattleTarget(evaluate, selector, excludeCell);
        return point && { point, state };
      },
      action,
      connected ? 12_000 : undefined,
    );
    if (cameraReceipt) {
      cameraReceipt.atClick = (await readBoard(evaluate))?.camera;
      cameraReceipt.matches = sameBattleCamera(
        cameraReceipt.atClick,
        cameraReceipt.nativeClickCamera,
      );
      if (!cameraReceipt.matches) {
        cameraReceipt.gap = 'click_camera_differs';
        assert(
          !boardInput.drag,
          `Native camera changed before command ${log.command.index}`,
        );
      }
    }
    const observed = await beforeClick?.(target.state, target.point);
    await input(
      action,
      { ...target.point, ...details, ...observed },
      target.state,
    );
    return target.point;
  };
  const canvasLogical = ({ x, y }) =>
    evaluate(`(() => {
      const r = document.getElementById('GameCanvas').getBoundingClientRect();
      const scale = Math.min(r.width / 640, r.height / 480);
      return [320 + (${x} - r.x - r.width / 2) / scale, 240 + (${y} - r.y - r.height / 2) / scale];
    })()`);
  const useAbility = async (action, index, state) => {
    const { kind, id, cell } = action;
    const native = connected.abilityInputs.get(index);
    assert(native, 'No reference ability inputs for command ' + index);
    connected.checkActionMenu(index, state);
    const logicalClick = async (_screen, point) => ({
      logical: await canvasLogical(point),
    });
    await control(kind, command(kind), undefined, undefined, logicalClick, {
      id,
    });
    const measure = () =>
      evaluate(
        `(${measureAbilityMenu.toString()})(${JSON.stringify(kind)}, ${id})`,
      );
    let menu = await wait(measure, kind + ' list');
    const opening = { ...menu };
    delete opening.scroll;
    for (
      let attempt = 0;
      (!menu.chosen?.visible || !menu.chosen.hit) && menu.scroll && attempt < 8;
      attempt++
    ) {
      assert(menu.chosen.enabled, 'Selected ability is disabled');
      const { x, y, deltaY } = menu.scroll;
      const before = menu.scrollTop;
      const event = { type: 'mouseWheel', x, y, deltaY, deltaX: 0 };
      await send('Input.dispatchMouseEvent', event);
      menu = await wait(async () => {
        const next = await measure();
        return next && next.scrollTop !== before && next;
      }, kind + ' list scroll');
      log.inputs.push({
        ordinal: log.inputs.length,
        action: 'scroll-ability-menu',
        index,
        kind,
        id,
        x,
        y,
        deltaY,
        before,
        after: menu.scrollTop,
      });
    }
    assert(
      menu.chosen?.visible && menu.chosen.hit,
      `Ability ${kind} ${id} has no fully visible clickable row`,
    );
    delete menu.scroll;
    (log.abilityMenus ??= []).push({ index, kind, ...menu, opening });
    await control(
      'choose-' + kind,
      `${command('choose-' + kind)}[data-battle-${kind}="${id}"]`,
      undefined,
      undefined,
      logicalClick,
      {
        id,
        row: menu.chosen.row,
        label: menu.chosen.label,
        slot: menu.slot,
        title: menu.title,
      },
    );
    const markers = `[data-battle-highlight="${kind}"][data-battle-cell]`;
    await wait(
      () =>
        evaluate(
          '!!document.querySelector(\'[data-battle-actions][data-mode="target"]\')',
        ),
      kind + ' target picker',
    );
    await control(
      kind + '-target',
      `${markers}[data-battle-cell="${cell.join(',')}"]`,
      undefined,
      cell,
      async (screen, point) => {
        const { camera } = await readBoard(evaluate);
        const cells = await evaluate(
          `[...document.querySelectorAll(${JSON.stringify(markers)})].map((node) => node.dataset.battleCell.split(',').map(Number))`,
        );
        const actual = await evaluate(
          `globalThis.xingaiAbilityPicker(${JSON.stringify(kind)}, ${id}, ${JSON.stringify(cell)})`,
        );
        assert(actual, 'Ability absent from active Web battle options');
        assert.equal(actual.slot, Number(screen.hud.selected));
        assert.equal(actual.chosen.target, native.target.target);
        const visible = new Set(cells.map((point) => point.join(',')));
        const occupants = actual.occupants.filter(({ cell }) =>
          visible.has(cell.join(',')),
        );
        (log.abilityTargets ??= []).push({
          index,
          kind,
          id,
          camera,
          ...actual,
          legalCells: actual.cells,
          cells,
          occupants,
        });
        return {
          ...(await logicalClick(screen, point)),
          target: actual.chosen.target,
          slot: actual.slot,
        };
      },
      { id },
    );
  };
  const titlePoint = (offset) =>
    evaluate(`(() => {
    const r = document.getElementById('GameCanvas').getBoundingClientRect();
    const scale = Math.min(r.width / 640, r.height / 480);
    return {x:r.x+r.width/2+200*scale,y:r.y+r.height/2+${offset}*scale};
  })()`);
  const title = async () => {
    const state = await wait(async (state) => {
      if (state.phase === 'title') return state;
      const skip = await readBattleTarget(
        evaluate,
        '[data-xingai-intro] button:last-of-type',
      );
      return skip && { skip };
    }, 'intro or title');
    if (state.skip) await input('skip-intro', state.skip);
    await wait((state) => state.phase === 'title', 'title');
  };
  const fastForward = async (state) => {
    log.inputs.push({
      ordinal: log.inputs.length,
      action: 'fast-forward',
      key: 'F',
      file: state.file,
      round: state.round,
    });
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'f',
        code: 'KeyF',
        windowsVirtualKeyCode: 70,
      });
    if (state.phase === 'battle-turn')
      await wait((screen) => screen.fastForward === 'true', 'F fast-forward');
  };
  const observeWindow = async ({ state }) => {
    const id = state.file?.replace(/\.eex$/, '');
    const geometry = await evaluate(
      `globalThis.xingaiPlayerWindow(${JSON.stringify(id)}, false, false, ${id === tape?.scenario})`,
    );
    if (geometry) {
      if (id === tape?.scenario && geometry.ready)
        geometry.camera = (await readBoard(evaluate))?.camera;
      (log.windows ??= []).push({ ...geometry, input: log.inputs.length });
      if (
        id === tape?.scenario &&
        geometry.ready &&
        geometry.kind === 'dialogue' &&
        !log.states.some(({ name }) => name === 'battle-dialogue-first')
      )
        await capture('battle-dialogue-first');
    }
    return geometry;
  };
  let timedMessage = 0;
  const holdText = async (
    next,
    holdMs = log.messageHoldMs || log.dialogueHoldMs,
  ) => {
    const { state, readyAtMs } = next;
    if (readyAtMs === undefined) return next;
    const readyCamera = (await readBoard(evaluate))?.camera;
    // Shortening a moving dialogue can carry an unfinished pan into the next
    // window. Preserve that recorded minimum while sampling stationary waits.
    const nativePan = log.nativePanHolds?.[timedMessage++] ?? 0;
    const waitUntil = async (deadline) => {
      while (performance.now() < deadline)
        await setTimeout(Math.ceil(deadline - performance.now()));
    };
    const minimum = Math.max(holdMs, nativePan);
    await waitUntil(readyAtMs + minimum);
    // Chrome can still be moving even if Godot settled before its ready event.
    if (testStride > 1 && minimum < 600 && readyCamera) {
      const camera = (await readBoard(evaluate))?.camera;
      const interval = sampledPanHold(readyCamera, camera, minimum);
      if (interval > minimum) {
        (log.webPanHolds ??= []).push({
          message: timedMessage - 1,
          interval,
          camera,
        });
        await waitUntil(readyAtMs + interval);
      }
    }
    await connected?.beforeMessage?.(timedMessage - 1);
    const current = await readScreen();
    assert.equal(current.file, state.file, 'Scenario changed during text hold');
    assert.deepEqual(
      current.site,
      state.site,
      'Script site changed during text hold',
    );
    assert.deepEqual(
      current.prompt,
      state.prompt,
      'Prompt changed during text hold',
    );
    const point = await readBattleTarget(evaluate, advanceControl);
    assert.ok(point, 'Advance control disappeared during text hold');
    return {
      ...next,
      state: current,
      point,
      timing: log.messageHoldMs
        ? { messageTiming: { requestedMs: holdMs, readyAtMs, readyCamera } }
        : { dialogueTiming: { readyAtMs, readyCamera } },
    };
  };
  const nextInput = (allowExit, minimumRound = 0) =>
    wait(
      async (state) => {
        if (
          state.file &&
          state.file !== destination &&
          (allowExit || state.file.startsWith('S_'))
        )
          return { state, exit: true };
        if (connected && state.prompt?.gameOver)
          return { state, gameOver: true };
        if (
          tape &&
          state.file === destination &&
          ((state.phase === 'running' && state.motion) ||
            (state.phase === 'battle-turn' && state.hud)) &&
          state.fastForward === 'false'
        )
          return { state, fastForward: true };
        if (
          state.file === destination &&
          state.phase === 'battle-turn' &&
          state.hud &&
          Number(state.round) >= minimumRound
        )
          return { state, turn: true };
        if (
          !state.prompt ||
          state.prompt.duelPage ||
          state.prompt.state === 'opening' ||
          state.prompt.state === 'selected'
        )
          return;
        // A single glyph may finish typing between the DOM read and mouse-down.
        // Let it finish naturally so the first click cannot dismiss it unseen.
        if (
          connected &&
          state.file === destination &&
          state.prompt.kind === 'dialogue' &&
          state.prompt.state === 'typing'
        ) {
          const current = await evaluate('xingaiEvidence[0].waits.at(-1)');
          if (singleGlyphDialogue(current, state.site)) return false;
        }
        const choice = state.prompt.kind === 'choice';
        const planned = choice && tape?.choices[log.choices.length];
        const row =
          choice &&
          (tape ? planned?.selected[0] : replay.choices[log.choices.length]);
        if (choice) {
          assert(Number.isInteger(row), 'Unplanned main-route choice');
          assert.equal(
            state.file,
            (planned?.file ?? 'R_150') + '.eex',
            'Unexpected battle choice',
          );
          if (planned)
            assert.equal(
              state.site?.scene,
              planned.scene,
              'Choice scene does not match tape',
            );
          if (connected) await connected.checkChoice(state, planned);
        }
        const selectors = choice
          ? `[data-xingai-wait="choice"] button[data-xingai-row]:nth-of-type(${row + 1})`
          : advanceControl;
        const readyAtMs =
          state.file === destination &&
          (log.messageHoldMs
            ? isReadyBattleMessage(state.prompt)
            : log.dialogueHoldMs &&
              state.prompt.kind === 'dialogue' &&
              state.prompt.state === 'ready' &&
              !state.prompt.battleGoal)
            ? performance.now()
            : undefined;
        const point = await readBattleTarget(evaluate, selectors);
        if (point) return { state, point, readyAtMs, ...(choice && { row }) };
      },
      allowExit ? 'battle continuation' : 'campaign input or first player turn',
      // The authored opening and AI turns can run without input for over 20 seconds.
      180_000,
    );

  // Inspect the current objective through the same empty-cell gesture as Godot.
  // Keep all three physical inputs distinct from commands in the combat tape.
  async function inspectIdle(state) {
    const prompt = await evaluate(`(() => {
      const events = xingaiEvidence[0].tactical.events;
      const index = events.findLastIndex(row => row.kind === 'player-input');
      const data = events[index]?.data;
      return data && { index, round: data.round, inspected: Boolean(data.menuInput) };
    })()`);
    assert.equal(
      prompt?.round,
      Number(state.round),
      'Missing corresponding idle state',
    );
    if (
      prompt.inspected ||
      !sampleIdleInspection(
        log.idleInspectionSampling,
        prompt.index,
        testStride,
      )
    )
      return;
    const board = await readBoard(evaluate);
    const [left, top] = board.camera;
    const point = await evaluate(`(() => {
      const canvas = document.getElementById('GameCanvas');
      const r = canvas.getBoundingClientRect();
      const scale = Math.min(r.width/640, r.height/480);
      const occupied = new Set([...document.querySelectorAll('[data-battle-unit]')]
        .map(el => el.dataset.battleCell));
      for (let j = 0; j < ${board.height}/48; j++) {
        const dy = j*48 + 24 - ${top};
        if (dy < 60 || dy > 420) continue;
        for (let i = 0; i < ${board.width}/48; i++) {
          const dx = i*48 + 24 - ${left};
          const cell = i + ',' + j;
          if (dx < 60 || dx > 580 || occupied.has(cell)) continue;
          const x = r.x + r.width/2 + (dx-320)*scale;
          const y = r.y + r.height/2 + (dy-240)*scale;
          if (document.elementFromPoint(x,y) === canvas) return {x,y,cell};
        }
      }
    })()`);
    assert(point, 'No visible empty cell for the system menu');
    const menuInput = 'right-click-empty-cell';
    await input(menuInput, point, state, 'right');
    const commands = await evaluate(`[...document.querySelectorAll(
      '[data-battle-system-menu] [data-battle-system-command]:enabled'
    )].map(el => el.dataset.battleSystemCommand)`);
    assert(commands.includes('end-phase'), 'System menu did not open');
    await control(
      'inspect-objective',
      '[data-battle-system-command="objective"]',
    );
    const content = await evaluate(`document.querySelector(
      '[data-battle-panel="objective"] p:last-child'
    )?.innerText`);
    assert(content, 'Missing visible objective');
    const objectives = content.replace(/\n回合限制：\d+ 回合$/u, '');
    await control('close-objective', command('back'));
    const receipt = { camera: board.camera, objectives, menuInput };
    await evaluate(`Object.assign(
      xingaiEvidence[0].tactical.events[${prompt.index}].data,
      ${JSON.stringify(receipt)}
    )`);
    (log.idleInspections ??= []).push({
      event: prompt.index,
      ...receipt,
      commands,
      point,
    });
    log.idleInspectionSampling.sampled += 1;
  }

  async function playTape() {
    const reads = await evaluate('xingaiBattleClockReads');
    assert.deepEqual(
      reads.map(({ supplied }) => supplied),
      [tape.seed],
      'Battle reset did not read the isolated tape clock',
    );
    let index = 0;
    let minimumRound = 0;
    let lastPlayerRound;
    let playerRounds = 0;
    for (let count = 0; count < (connected ? connected.budget : 600); count++) {
      let next = await nextInput(true, minimumRound);
      if (log.dialogueHoldMs || log.messageHoldMs) next = await holdText(next);
      const { state } = next;
      if (next.exit || next.gameOver) {
        assert.equal(
          index,
          tape.commands.length,
          'Battle exited before the tape finished',
        );
        if (connected) {
          await connected.finish(next);
          await capture(next.gameOver ? 'game-over' : 'battle-exit');
          return;
        }
        assert.equal(state.file, tape.expected.successor.file + '.eex');
        log.outcome = await evaluate(`(() => {
          const successor = xingaiEvidence.at(-1);
          const battle = xingaiEvidence.at(-2);
          return {
            ...battle.exit?.battle,
            successor: { file: successor.id, index: successor.index }
          };
        })()`);
        assert.deepEqual(log.outcome, tape.expected);
        const aftermath = await wait(
          async (screen) => {
            if (screen.file !== state.file)
              throw new Error(
                'Scenario changed before the first aftermath input',
              );
            if (
              screen.phase !== 'waiting' ||
              screen.fadeOpacity !== 0 ||
              !screen.prompt ||
              ['opening', 'selected'].includes(screen.prompt.state)
            )
              return;
            const point = await readBattleTarget(
              evaluate,
              screen.prompt.kind === 'choice'
                ? '[data-xingai-wait="choice"] button[data-xingai-row]'
                : advanceControl,
            );
            if (point) return { state: screen, point };
          },
          'first visible aftermath input',
          180_000,
        );
        const window = await observeWindow(aftermath);
        assert.equal(window?.file, tape.expected.successor.file);
        assert.equal(window.kind, aftermath.state.prompt.kind);
        assert.ok(window.targets.some(({ hit }) => hit >= 0));
        log.aftermath = { window, target: aftermath.point };
        await capture('battle-exit');
        return;
      }
      if (next.fastForward) {
        await fastForward(state);
        continue;
      }
      if (!next.turn) {
        await observeWindow(next);
        if (state.prompt.battleGoal && state.prompt.state === 'ready')
          await capture('objective-' + count);
        await input(
          state.prompt.kind,
          {
            ...next.point,
            row: next.row,
            ...next.timing,
          },
          state,
        );
        if (next.row !== undefined) log.choices.push(next.row);
        continue;
      }
      const round = Number(state.round);
      if (lastPlayerRound !== round) {
        playerRounds += 1;
        if ((playerRounds - 1) % testStride === 0)
          await capture('player-round-' + round);
        lastPlayerRound = round;
      }
      const planned = tape.commands[index];
      if (
        state.hud.mode === 'extra-move' &&
        !replaysExtraMove(connected, planned, round)
      ) {
        await control('finish-extra-move', command('wait'));
        continue;
      }
      if (!planned && connected && tape.expected.reason === 'player-idle') {
        assert.equal(round, tape.expected.round);
        assert.equal(state.hud.mode, 'select');
        assert(!state.hud.commands.includes('confirm-end-phase'));
        assert.deepEqual(
          log.choices,
          tape.choices.map(({ selected }) => selected[0]),
        );
        if (testStride > 1) await inspectIdle(state);
        log.diagnosticStop = { reason: 'player-idle', round };
        await capture('diagnostic-stop');
        return;
      }
      assert(
        planned,
        'Unexpected player input after finishing the victory tape',
      );
      assert.equal(
        round,
        planned.round,
        'Player round does not match tape command ' + index,
      );
      const action = planned.command;
      if (connected) log.command = { index, ...planned };
      if (connected) await connected.beforeCommand(index);
      if (
        connected &&
        (testStride > 1 || process.env.XINGAI_INSPECT_IDLE === '1') &&
        state.hud.mode === 'select' &&
        !state.hud.commands.includes('confirm-end-phase')
      )
        await inspectIdle(state);
      let moveScreen;
      if (action.kind === 'select') {
        const cell = state.hud.units.find(
          ({ slot }) => slot === action.slot,
        )?.cell;
        await control(
          'select-unit',
          `${selectable}[data-battle-unit="${action.slot}"]`,
          undefined,
          connected && (action.cell ?? cell?.split(',').map(Number)),
        );
        await wait(
          (screen) => screen.hud?.selected === String(action.slot),
          'tape unit selection',
        );
        if (!connected) await capture('selected-' + index);
      } else if (action.kind === 'move') {
        const position = Array.isArray(action.cell)
          ? action.cell
          : [action.cell.x, action.cell.y];
        const cell = position.join(',');
        await control(
          'move',
          `${moveCell}[data-battle-cell="${cell}"]`,
          undefined,
          connected && position,
          (screen) => {
            moveScreen = screen;
          },
        );
        await wait(async (screen) => {
          const slot = Number(state.hud.selected);
          // A scripted conversation can replace the HUD on the last step.
          if (
            connected &&
            screen.prompt &&
            !screen.hud &&
            (!screen.motion || screen.motion.kind === 'retreat-dialogue')
          ) {
            const events = await evaluate(
              'xingaiEvidence[0].tactical.events.slice(-64)',
            );
            return walkBeforePrompt(events, round, slot, cell);
          }
          if (screen.motion) return false;
          const unit = screen.hud?.units.find(
            (candidate) => candidate.slot === slot,
          );
          if (unit?.cell === cell) return true;
          if (connected && screen.hud?.mode === 'select') {
            const events = await evaluate(
              'xingaiEvidence[0].tactical.events.slice(-64)',
            );
            return unit
              ? interruptedWalk(events, round, slot, cell, unit.cell)
              : walkToRemoval(events, round, slot, cell);
          }
          return false;
        }, 'tape unit at ' + cell);
        if (!connected) await capture('moved-' + index);
      } else if (action.kind === 'wait') {
        connected?.checkActionMenu(index, state);
        await control('wait', command('wait'));
      } else if (connected && action.kind === 'attack') {
        connected.checkActionMenu(index, state);
        await control('attack', command('attack'));
      } else if (connected && action.kind === 'target') {
        await control(
          'attack-target',
          `[data-battle-highlight="attack"][data-battle-cell="${action.cell.join(',')}"]`,
          undefined,
          action.cell,
          (screen) => connected.checkTargets(index, screen),
        );
      } else if (
        connected &&
        ['strategy', 'item', 'skill'].includes(action.kind)
      ) {
        await useAbility(action, index, state);
      } else if (action.kind === 'end-phase') {
        if (!state.hud.commands.includes('confirm-end-phase'))
          await control('end-phase', command('end-phase'));
        await wait(
          (screen) => screen.hud?.commands.includes('confirm-end-phase'),
          'end-phase confirmation for round ' + round,
        );
        await capture('confirm-round-' + round);
        await control('confirm-end-phase', command('confirm-end-phase'));
        minimumRound = round + 1;
      } else {
        throw new Error('Unsupported tape battle command ' + action.kind);
      }
      if (connected && action.kind === 'move')
        await connected.checkMove(index, moveScreen);
      index++;
      if (connected) log.completedCommands = index;
    }
    throw new Error('Exceeded victory tape input budget');
  }

  let battleClock;
  log.servedHashes = Object.fromEntries(
    await Promise.all(
      ['index.html', 'assets/main/index.js'].map(async (file) => {
        const response = await globalThis.fetch(new URL(file, url));
        assert(response.ok, `Published Web file unavailable: ${file}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (tape && file === 'assets/main/index.js')
          battleClock = findBattleClock(bytes.toString(), response.url, tape);
        return [file, hashServedFile(bytes)];
      }),
    ),
  );
  if (tape)
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: watchResources,
    });
  await send('Page.navigate', { url });
  await title();
  if (tape)
    await evaluate(
      `(${observeSessionEvidence.toString()})(${JSON.stringify({
        battleClock,
        captureInstructions: !connected,
        observePlayerPrompts: Boolean(connected),
        successorSave: log.captureSuccessorSave
          ? tape.expected.successor
          : undefined,
      })}, ${await tacticalObserverExpression()})`,
    );
  if (connected) {
    await evaluate(
      `(${observeDuelEvidence.toString()})(${JSON.stringify(tape.scenario)})`,
    );
    if (connected.abilityInputs.size)
      await evaluate(`(${observeAbilityPickers.toString()})()`);
  }
  log.viewport = await evaluate('[innerWidth, innerHeight]');
  if (connected) {
    await connected.prepareTimers?.();
    await primeNativeAutosave(evaluate, connected.save);
    await input('title-load', await titlePoint(-70));
    await control(
      'continue-autosave',
      `${slotPicker('title-load')} [data-xingai-slot="-1"]`,
    );
    await connected.checkEntry();
  } else {
    await input('new-game', await titlePoint(-134));
  }
  let openingHeld = false;
  for (let count = 0; count < 400; count++) {
    let next = await nextInput(false);
    if (log.dialogueHoldMs || log.messageHoldMs) next = await holdText(next);
    if (
      log.openingDialogueHoldMs &&
      !openingHeld &&
      next.state.file === destination &&
      next.state.prompt?.kind === 'dialogue' &&
      next.state.prompt.state === 'ready' &&
      !next.state.prompt.battleGoal
    ) {
      next = await holdText(
        { ...next, readyAtMs: performance.now() },
        log.openingDialogueHoldMs,
      );
      openingHeld = true;
    }
    assert(
      !next.exit,
      `Main route entered ${next.state.file}, expected ${destination}`,
    );
    if (next.turn) break;
    if (next.fastForward) {
      await fastForward(next.state);
      continue;
    }
    if (
      next.state.prompt.battleGoal &&
      next.state.prompt.state === 'ready' &&
      !log.states.some(({ name }) => name === 'battle-goal')
    )
      await capture('battle-goal');
    if (tape) await observeWindow(next);
    await input(
      next.state.prompt.kind,
      { ...next.point, row: next.row, ...next.timing },
      next.state,
    );
    if (next.row !== undefined) log.choices.push(next.row);
  }
  if (!connected)
    assert.deepEqual(
      log.choices,
      tape ? tape.choices.map(({ selected }) => selected[0]) : replay.choices,
    );
  await wait(() => readBoard(evaluate), 'rendered battle map and sprites');
  const first = await capture('first-player-input');
  assert.deepEqual(
    [first.file, first.phase, first.side],
    [destination, 'battle-turn', 'player'],
  );
  assert(first.board.visible.length, 'Expected visible battle sprites');
  if (connected) await connected.checkFirstTurn(first);
  if (tape) {
    await playTape();
    return;
  }

  if (first.overviewOpen && !(await readBattleTarget(evaluate, selectable)))
    await control('close-overview', command('close-overview'));
  const unit = await control('select-unit', selectable);
  await wait(
    (state) => state.hud?.selected === unit.slot && state.hud.mode === 'move',
    'selected unit controls',
  );
  const selected = await capture('selected-reachable-cells');
  assert(
    selected.hud.reachable.some((cell) => cell !== unit.cell),
    'Expected a visible legal movement cell',
  );
  if (
    selected.overviewOpen &&
    !(await readBattleTarget(evaluate, moveCell, unit.cell))
  )
    await control('close-overview', command('close-overview'));
  const target = await wait(
    () => readBattleTarget(evaluate, moveCell, unit.cell),
    'reachable destination',
  );
  assert(
    selected.hud.detailTerrain,
    'Expected terrain text for the selected unit',
  );
  await input('move', target, selected);
  await wait(async (state) => {
    if (
      !state.hud?.units.some(
        ({ slot, cell }) => String(slot) === unit.slot && cell === target.cell,
      )
    )
      return;
    const board = await readBoard(evaluate);
    const sprite = board?.visible.find(
      ({ name }) => name === 'Battle Unit ' + unit.slot,
    );
    return (
      sprite &&
      [sprite.x, sprite.y]
        .map((value, i) => Math.floor((value + board.camera[i]) / 48))
        .join(',') === target.cell
    );
  }, 'selected unit sprite at ' + target.cell);
  const moved = await capture('moved-unit');
  assert(moved.hud.detailTerrain, 'Expected terrain text at the destination');

  await control('wait', command('wait'));
  for (let count = 0; count < 80; count++) {
    const next = await nextInput(true);
    if (next.exit) {
      await capture('battle-exit');
      return;
    }
    if (next.turn) {
      if (next.state.hud.commands.includes('confirm-end-phase')) {
        await capture('confirm-end-phase');
        await control('confirm-end-phase', command('confirm-end-phase'));
        continue;
      }
      if (next.state.hud.mode === 'extra-move') {
        await capture('wait-extra-move');
        await control('finish-extra-move', command('wait'));
        continue;
      }
      break;
    }
    await input(next.state.prompt.kind, next.point, next.state);
  }
  const after = await capture('next-player-input');
  assert(
    after.hud?.commands.includes('end-phase'),
    'Player input did not resume after Wait',
  );
  assert.equal(after.hud.selected, undefined, 'Wait left the actor selected');
  const actorAfterWait = after.hud.units.find(
    ({ slot }) => String(slot) === unit.slot,
  );
  if (after.round === first.round)
    assert.deepEqual(
      [actorAfterWait?.cell, actorAfterWait?.selectable],
      [target.cell, false],
    );

  await control('open-system-menu', command('system-menu'));
  await control('open-battle-save', '[data-battle-system-command="save"]');
  await control('save-slot-1', `${slotPicker('save')} [data-xingai-slot="1"]`);
  await wait(
    () =>
      evaluate(
        `document.querySelector('${slotPicker('save')} [data-xingai-slot-status]')?.textContent === '進度已保存。'`,
      ),
    'save confirmation',
  );
  await capture('saved-slot');
  const priorDocument = await evaluate('performance.timeOrigin');
  log.inputs.push({
    ordinal: log.inputs.length,
    action: 'reload-page',
    file: destination,
  });
  await send('Page.reload', { ignoreCache: true });
  await until(
    () => evaluate(`performance.timeOrigin !== ${priorDocument}`),
    'fresh document',
  );
  await title();
  await input('title-load', await titlePoint(-70));
  await control(
    'load-slot-1',
    `${slotPicker('title-load')} [data-xingai-slot="1"]`,
  );
  await wait(
    (state) =>
      state.file === destination &&
      state.phase === 'battle-turn' &&
      state.hud?.commands.includes('end-phase'),
    'restored player input',
  );
  const loaded = await capture('loaded-player-input');
  assert.deepEqual(
    [loaded.map, loaded.side, loaded.round],
    [after.map, after.side, after.round],
  );
  assert.equal(
    loaded.overviewOpen,
    first.overviewOpen,
    'Restore changed the initial overview setting',
  );
  const loadedUnits = new Map(
    loaded.hud.units.map((entry) => [entry.slot, entry]),
  );
  const restoredActor = loadedUnits.get(Number(unit.slot));
  assert.deepEqual(restoredActor, actorAfterWait);
}
