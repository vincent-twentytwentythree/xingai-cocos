import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import ts from 'typescript';

const sharedObserver = new URL(
  '../../../tests/integration/xingai/support/battle-observer-shared.ts',
  import.meta.url,
);

export async function tacticalObserverExpression() {
  const source = await readFile(sharedObserver, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  return `(() => {
    const exports = {};
    ${outputText}
    return (${createTacticalCapture.toString()})(exports);
  })()`;
}

async function createTacticalCapture({
  createBattleObserver,
  legalDestinations,
}) {
  const { System } = globalThis;
  const dependencies = Object.assign(
    {},
    ...(await Promise.all(
      [
        'deployment',
        'map',
        'actions',
        'strategies',
        'movement2',
        'phases',
        'layout2',
      ].map((module) => System.import(`chunks:///_virtual/${module}.ts`)),
    )),
  );

  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function changes(previous, current) {
    return Object.entries(current).filter(
      ([key, value]) => !equal(previous[key], value),
    );
  }
  function replace(target, key, replacement) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (typeof target[key] !== 'function')
      throw new TypeError(
        'Published tactical observer target is missing: ' + key,
      );
    target[key] = replacement;
    return () => {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else delete target[key];
    };
  }

  return (game, segment, scene, observePlayerPrompts = false) => {
    const trace = { version: 2, events: [] };
    segment.tactical = trace;
    let units = {};
    let grid = [];
    let memory = {};
    let playerRound = 0;
    const position = (slot) => {
      const { x, y } = game.unit(slot).position;
      return [x, y];
    };
    const restore = new Set();
    const observer = createBattleObserver(
      dependencies,
      (target, key, replacement) => {
        const undo = replace(target, key, replacement);
        restore.add(undo);
        return () => {
          undo();
          restore.delete(undo);
        };
      },
      () => game,
      {
        scene,
        victory: true,
        randomEvents: false,
        record({
          kind,
          units: nextUnits,
          data: { grid: nextGrid, memory: nextMemory, dimensions, ...data },
        }) {
          if (nextUnits) {
            data.units = changes(units, nextUnits).map(([, row]) => row);
            for (const slot of Object.keys(units))
              if (!(slot in nextUnits)) data.units.push([Number(slot)]);
            units = nextUnits;
          }
          if (nextGrid) {
            trace.dimensions ??= dimensions;
            data.grid = changes(grid, nextGrid).map(([, row]) => row);
            // The reference records the campaign join order, which survives saves.
            const orderedMemory = { ...nextMemory, party: game.party };
            data.memory = Object.fromEntries(changes(memory, orderedMemory));
            grid = nextGrid;
            memory = orderedMemory;
          }
          trace.events.push({ kind, site: segment.lastSite, data });
        },
      },
    );

    observer.observeRandomDraws();
    // Observe the same result callback the browser already uses for its action panels.
    const actions = dependencies.BattleActions.prototype;
    const reportResult = actions.reportResult;
    restore.add(
      replace(actions, 'reportResult', function (...args) {
        const original = this.observeResult;
        if (!original) return reportResult.apply(this, args);
        this.observeResult = (event) => {
          original.call(this, event);
          observer.observeResult(event);
        };
        try {
          return reportResult.apply(this, args);
        } finally {
          this.observeResult = original;
        }
      }),
    );
    const controller = dependencies.BattleTurnPhases.prototype;
    const execute = controller.execute;
    restore.add(
      replace(controller, 'execute', function (command) {
        const selection = command.kind === 'move' && this.options().selection;
        if (selection)
          observer.snapshot('player-movement', {
            slot: selection.slot,
            ...(observePlayerPrompts && {
              from: position(selection.slot),
              reachedCells: selection.moveCells.map(({ cell }) => [
                cell.x,
                cell.y,
              ]),
            }),
            legalDestinations: legalDestinations(selection.moveCells),
          });
        return execute.call(this, command);
      }),
    );
    return {
      phase(phase) {
        if (phase.kind !== 'battle-turn') return;
        if (observePlayerPrompts) {
          if (phase.turn.selection || phase.turn.confirmEndPhase) return;
          observer.snapshot('player-input', {
            selectable: phase.turn.selectable.map((slot) => ({
              slot,
              cell: position(slot),
            })),
          });
        } else if (playerRound !== observer.round()) {
          playerRound = observer.round();
          observer.snapshot('player-input');
        }
      },
      close() {
        for (const undo of Array.from(restore).reverse()) undo();
      },
    };
  };
}
