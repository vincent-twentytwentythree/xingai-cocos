import type {
  BATTLE_STATE,
  maximumResource,
  DeploymentRules,
} from '../../../../assets/scripts/core/xingai/battle/map/deployment';
import type { BattleMap } from '../../../../assets/scripts/core/xingai/battle/map/map';
import type { BattleMoveStep } from '../../../../assets/scripts/core/xingai/battle/map/movement';
import type { BattleActions } from '../../../../assets/scripts/core/xingai/battle/rules/actions';
import type { BattleStrategies } from '../../../../assets/scripts/core/xingai/battle/rules/strategies';
import type { BattleTurnMovement } from '../../../../assets/scripts/core/xingai/battle/turns/movement';
import type {
  BATTLE_PHASE,
  BattleTurnPhases,
} from '../../../../assets/scripts/core/xingai/battle/turns/phases';
import type { CampaignState } from '../../../../assets/scripts/core/xingai/state/records/campaign';
import type { UNIT_COUNT } from '../../../../assets/scripts/core/xingai/state/records/layout';
import type {
  UnitPosition,
  UnitView,
} from '../../../../assets/scripts/core/xingai/state/records/unit';
import type { ObserveBattleResult } from '../../../../assets/scripts/core/xingai/battle/results';
import type { Checkpoint, UnitRow } from './city-reference';

const MAP_ID = 0x510cfe;
const AI_PASS = 0x500c47;
export const cell = ({ x, y }: UnitPosition) => [x, y];

export function legalDestinations(
  cells: readonly { readonly cell: UnitPosition; readonly legal: boolean }[],
) {
  return cells
    .filter(({ legal }) => legal)
    .map(({ cell: destination }) => cell(destination))
    .sort(([ax, ay], [bx, by]) => ay - by || ax - bx);
}

// Observe existing checkpoints without exposing extra runtime APIs for the comparison.
interface PhaseHooks {
  playerPhase(): Generator<'player', void, void>;
  aiPhase(phase: 'ally' | 'enemy'): Generator<string, boolean, void>;
  computeOrder(start: number, end: number): void;
  prepareActor(unit: UnitView): void;
  refresh(): void;
  readonly actions: BattleActions;
  readonly rules: DeploymentRules;
}

interface MovementHooks {
  followPath(
    unit: UnitView,
    path: readonly BattleMoveStep[],
  ): ReturnType<BattleTurnMovement['walk']>;
}

export const fieldCheckpoints = new Set([
  'deployment',
  'phase-start',
  'phase-ready',
  'phase-end',
  'player-end',
  'player-input',
]);

export type BattleObserverDependencies = {
  BATTLE_PHASE: typeof BATTLE_PHASE;
  BATTLE_STATE: typeof BATTLE_STATE;
  maximumResource: typeof maximumResource;
  BattleMap: typeof BattleMap;
  BattleActions: typeof BattleActions;
  BattleStrategies: typeof BattleStrategies;
  BattleTurnMovement: typeof BattleTurnMovement;
  BattleTurnPhases: typeof BattleTurnPhases;
  UNIT_COUNT: typeof UNIT_COUNT;
};

export type ReplaceMethod = <T, K extends keyof T>(
  target: T,
  key: K,
  replacement: T[K],
) => () => void;

export function createBattleObserver(
  {
    BATTLE_PHASE,
    BATTLE_STATE,
    maximumResource,
    BattleMap,
    BattleActions,
    BattleStrategies,
    BattleTurnMovement,
    BattleTurnPhases,
    UNIT_COUNT,
  }: BattleObserverDependencies,
  replace: ReplaceMethod,
  state: () => CampaignState,
  extended?: {
    readonly scene: () => number;
    readonly victory?: boolean;
    readonly record?: (point: Checkpoint) => void;
    readonly randomEvents?: boolean;
  },
) {
  const PLAYER_INPUT = BATTLE_STATE + 0x520;
  const checkpoints: Checkpoint[] = [];
  const battleResults: Checkpoint[] = [];
  const effects: Record<string, number> = {};
  let drawCount = 0;
  let rules: DeploymentRules | undefined;
  let checkingScript = false;
  const result = () => state().memory.r8(BATTLE_STATE + 1);
  const field = () => {
    const { memory, variables } = state();
    const grid = new BattleMap(memory);
    const { width, height } = grid;
    return {
      dimensions: { width, height },
      grid: Array.from({ length: width * height }, (_, index) => {
        const cell = { x: index % width, y: Math.floor(index / width) };
        return [index, grid.rawTerrainAt(cell), grid.slotAt(cell)];
      }),
      memory: {
        gold: state().gold,
        party: state().partyIds(),
        weather: grid.weather,
        turnLimit: memory.r8(BATTLE_STATE + 3),
        lastAction: memory.r8(0x501bf9),
        playerPhaseActive: memory.r8(PLAYER_INPUT),
        eventSide: variables.ev(4077),
        aiPass: memory.r8(AI_PASS),
      },
    };
  };
  const currentActors = new WeakMap<BattleActions, number>();
  let currentPhase = '';
  let phaseReady = '';
  const record =
    extended?.record ?? ((point: Checkpoint) => checkpoints.push(point));
  const push = (kind: string, data: Checkpoint['data']) =>
    record({ kind, data });
  const map = () => state().memory.r16(MAP_ID);
  const round = () => state().memory.r8(BATTLE_STATE + 2) + 1;
  const phase = () => state().memory.r8(BATTLE_PHASE);
  const phaseKey = () => `${round()}:${phase()}`;
  const countEffect = (kind: string) => {
    effects[kind] = (effects[kind] ?? 0) + 1;
  };
  const snapshot = (
    kind: string,
    data: Checkpoint['data'] = {},
    observedRules = rules,
  ) => {
    const units: Record<string, UnitRow> = {};
    for (let slot = 0; slot < UNIT_COUNT; slot++) {
      const unit = state().unit(slot);
      if (unit.personId < 0 || unit.state === 0) continue;
      const person = state().person(unit.personId);
      units[slot] = [
        slot,
        unit.personId,
        unit.kind,
        unit.ai,
        unit.state,
        ...cell(unit.position),
        unit.hp,
        unit.mp,
        person.sp,
        unit.flags,
        unit.status,
        Array.from({ length: 6 }, (_, i) => unit.buff(i)),
        person.classId,
        person.level,
        ...(extended && observedRules
          ? [
              unit.facing,
              maximumResource(state(), person, observedRules, 5),
              maximumResource(state(), person, observedRules, 6),
              unit.target,
              unit.order,
            ]
          : []),
      ];
    }
    record({
      kind,
      units,
      data: {
        map: map(),
        round: round(),
        phase: phase(),
        rngDraws: drawCount,
        rngState: state().random.seed,
        ...(extended
          ? {
              result: result(),
              vmScene: extended.scene(),
              ...(fieldCheckpoints.has(kind) || kind === 'battle-loop-exit'
                ? field()
                : {}),
            }
          : {}),
        ...data,
      },
    });
  };

  const controller = BattleTurnPhases.prototype;
  const next = controller.next;
  replace(controller, 'next', function (this: BattleTurnPhases) {
    if (!this.current) {
      rules = (this as unknown as PhaseHooks).rules;
      snapshot('deployment');
    }
    const boundary = next.call(this);
    if (boundary === 'checkpoint' && currentPhase !== phaseKey()) {
      currentPhase = phaseKey();
      snapshot('phase-start');
    }
    if (extended?.victory && boundary === 'aftermath')
      snapshot('battle-loop-exit');
    return boundary;
  });
  const execute = controller.execute;
  replace(controller, 'execute', function (this: BattleTurnPhases, command) {
    const slot =
      command.kind === 'wait' ? this.options().selection?.slot : undefined;
    const accepted = execute.call(this, command);
    if (accepted && slot !== undefined) snapshot('player-wait', { slot });
    return accepted;
  });
  const hooks = controller as unknown as PhaseHooks;
  if (extended) {
    const finishCheckpoint = controller.finishCheckpoint;
    replace(
      controller,
      'finishCheckpoint',
      function (this: BattleTurnPhases, sceneAdvanced) {
        checkingScript = true;
        try {
          finishCheckpoint.call(this, sceneAdvanced);
        } finally {
          checkingScript = false;
        }
      },
    );
    const refresh = hooks.refresh;
    replace(hooks, 'refresh', function (this: PhaseHooks) {
      refresh.call(this);
      if (checkingScript) {
        checkingScript = false;
        snapshot('script-checkpoint');
      }
    });
  }
  const playerPhase = hooks.playerPhase;
  replace(hooks, 'playerPhase', function* (this: PhaseHooks) {
    snapshot('player-ready');
    if (!extended) {
      yield* playerPhase.call(this);
      snapshot('player-end');
      return;
    }
    const { memory } = state();
    const write = memory.w8.bind(memory);
    // Godot records player-end after input returns, before clearing this byte.
    const restore = replace(memory, 'w8', (address, value) => {
      if (address === PLAYER_INPUT && value === 0) snapshot('player-end');
      write(address, value);
    });
    try {
      yield* playerPhase.call(this);
    } finally {
      restore();
    }
  });
  const aiPhase = hooks.aiPhase;
  replace(hooks, 'aiPhase', function* (this: PhaseHooks, side) {
    let unavailable = false;
    try {
      unavailable = yield* aiPhase.call(this, side);
      return unavailable;
    } finally {
      // An EEX scene change closes the running phase at its checkpoint.
      if (!unavailable && phaseReady === phaseKey()) snapshot('phase-end');
    }
  });
  const computeOrder = hooks.computeOrder;
  replace(hooks, 'computeOrder', function (this: PhaseHooks, start, end) {
    if (phaseReady !== phaseKey()) {
      phaseReady = phaseKey();
      snapshot('phase-ready');
    }
    computeOrder.call(this, start, end);
  });
  const prepareActor = hooks.prepareActor;
  replace(hooks, 'prepareActor', function (this: PhaseHooks, unit) {
    prepareActor.call(this, unit);
    currentActors.set(this.actions, unit.slot);
    snapshot('ai-start', {
      slot: unit.slot,
      order: unit.order,
      pass: state().memory.r8(AI_PASS),
    });
  });
  const postAction = BattleActions.prototype.postAction;
  replace(
    BattleActions.prototype,
    'postAction',
    function (this: BattleActions) {
      postAction.call(this);
      const slot = currentActors.get(this);
      if (slot !== undefined) {
        // EEX handlers may run their own cleanup inside the AI checkpoint.
        currentActors.delete(this);
        snapshot('ai-end', { slot });
      }
    },
  );
  if (extended) {
    const retreat = BattleActions.prototype.retreat;
    replace(
      BattleActions.prototype,
      'retreat',
      function (this: BattleActions, unit, silent, animated) {
        const { slot } = unit;
        if (rules) snapshot('remove-unit', { slot });
        else
          push('remove-unit', {
            map: map(),
            round: round(),
            phase: phase(),
            slot,
          });
        retreat.call(this, unit, silent, animated);
      },
    );
  }
  const attack = BattleActions.prototype.attack;
  replace(
    BattleActions.prototype,
    'attack',
    function (this: BattleActions, attacker, target, preempt) {
      snapshot('attack', { slot: attacker.slot, target: target.slot });
      return attack.call(this, attacker, target, preempt);
    },
  );
  const cast = BattleStrategies.prototype.cast;
  replace(
    BattleStrategies.prototype,
    'cast',
    function (this: BattleStrategies, caster, strategy, center) {
      snapshot('cast', {
        slot: caster.slot,
        strategy,
        cell: cell(center ?? caster.position),
        presetTarget: 255,
      });
      return cast.call(this, caster, strategy, center);
    },
  );
  const castForPlayer = BattleStrategies.prototype.castForPlayer;
  replace(
    BattleStrategies.prototype,
    'castForPlayer',
    function* (this: BattleStrategies, caster, strategy, center) {
      snapshot('cast', {
        slot: caster.slot,
        strategy,
        cell: cell(center ?? caster.position),
        presetTarget: 255,
      });
      return yield* castForPlayer.call(this, caster, strategy, center);
    },
  );
  const castAt = BattleStrategies.prototype.castAt;
  replace(
    BattleStrategies.prototype,
    'castAt',
    function (this: BattleStrategies, caster, target, strategy) {
      snapshot('cast', {
        slot: caster.slot,
        strategy,
        cell: cell(target.position),
        presetTarget: target.slot,
      });
      return castAt.call(this, caster, target, strategy);
    },
  );
  const movement = BattleTurnMovement.prototype as unknown as MovementHooks;
  const followPath = movement.followPath;
  replace(movement, 'followPath', function (this: MovementHooks, unit, path) {
    if (path.length)
      snapshot('walk', {
        slot: unit.slot,
        path: path.map((step) => cell(step.cell)),
      });
    return followPath.call(this, unit, path);
  });
  if (extended) {
    const scriptedPaths = new WeakMap<
      BattleTurnMovement,
      readonly BattleMoveStep[]
    >();
    const plan = BattleTurnMovement.prototype.planScriptedMove;
    replace(
      BattleTurnMovement.prototype,
      'planScriptedMove',
      function (this: BattleTurnMovement, unit, goal) {
        const move = plan.call(this, unit, goal);
        if (move) scriptedPaths.set(this, move.path);
        return move;
      },
    );
    const begin = BattleTurnMovement.prototype.beginScriptedWalk;
    replace(
      BattleTurnMovement.prototype,
      'beginScriptedWalk',
      function (this: BattleTurnMovement, unit, destination, steps) {
        const saved = begin.call(this, unit, destination, steps);
        const path = scriptedPaths.get(this);
        scriptedPaths.delete(this);
        if (path?.length) {
          // Scripted walks can precede the first turn controller. The move
          // already has the battle's rules, including the current equipment.
          const { actions } = this as unknown as {
            actions: { rules: DeploymentRules };
          };
          snapshot(
            'walk',
            {
              slot: unit.slot,
              path: path.map((step) => cell(step.cell)),
            },
            rules ?? actions.rules,
          );
        }
        return saved;
      },
    );
  }

  const noteSeed = (seed: number) => push('battle-seed', { seed, map: map() });

  function observeRandomDraws() {
    const random = state().random;
    const draw = random.draw.bind(random);
    replace(random, 'draw', (bound, purpose) => {
      const before = random.seed;
      const consumed = bound >= 2;
      if (consumed) drawCount++;
      const value = draw(bound, purpose);
      if (extended && extended.randomEvents !== false)
        push('random', {
          ordinal: consumed ? drawCount : null,
          bound,
          value,
          before,
          after: random.seed,
          consumed,
          purpose,
        });
      return value;
    });
  }

  const observeResult: ObserveBattleResult = (event) => {
    const { kind, slot } = event;
    const position = { map: map(), round: round(), phase: phase(), slot };
    if (kind === 'remove-unit') {
      battleResults.push({ kind, data: position });
    } else {
      const { effectKind, hpLoss, mpLoss, expGain, weaponExp, armourExp } =
        event;
      const details = {
        slot,
        effectKind,
        hpLoss,
        mpLoss,
        expGain,
        weaponExp,
        armourExp,
      };
      battleResults.push({ kind, data: { ...position, ...details } });
      if (extended) snapshot('effect', details);
    }
  };

  return {
    battleResults,
    checkpoints,
    countEffect,
    effects,
    observeRandomDraws,
    observeResult,
    phase,
    push,
    result,
    round,
    noteSeed,
    snapshot,
  };
}
