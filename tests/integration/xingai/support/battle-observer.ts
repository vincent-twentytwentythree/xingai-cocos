import { vi } from 'vitest';
import { PhysicalBattleAi } from '../../../../assets/scripts/core/xingai/battle/ai/physical';
import {
  BATTLE_STATE,
  maximumResource,
} from '../../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMap } from '../../../../assets/scripts/core/xingai/battle/map/map';
import { BattleActions } from '../../../../assets/scripts/core/xingai/battle/rules/actions';
import { BattleStrategies } from '../../../../assets/scripts/core/xingai/battle/rules/strategies';
import { BattleTurnMovement } from '../../../../assets/scripts/core/xingai/battle/turns/movement';
import {
  BATTLE_PHASE,
  BattleTurnPhases,
} from '../../../../assets/scripts/core/xingai/battle/turns/phases';
import type { CampaignState } from '../../../../assets/scripts/core/xingai/state/records/campaign';
import { UNIT_COUNT } from '../../../../assets/scripts/core/xingai/state/records/layout';
import {
  createBattleObserver,
  type ReplaceMethod,
} from './battle-observer-shared';

export { cell, fieldCheckpoints } from './battle-observer-shared';

const replace: ReplaceMethod = (target, key, replacement) => {
  type Method = (...args: never[]) => unknown;
  const methods = target as unknown as Record<PropertyKey, Method>;
  const spy = vi
    .spyOn(methods, key as PropertyKey)
    .mockImplementation(replacement as Method);
  return () => spy.mockRestore();
};

export function observeCampaignBattle(
  state: () => CampaignState,
  extended?: { readonly scene: () => number; readonly victory?: boolean },
) {
  const observer = createBattleObserver(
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
    },
    replace,
    state,
    extended,
  );
  const decisions: object[] = [];
  const ai = new PhysicalBattleAi();
  const decide = ai.decide.bind(ai);
  ai.decide = (turn, context) => {
    const decision = decide(turn, context);
    decisions.push({
      round: turn.round,
      phase: turn.phase,
      pass: turn.pass,
      slot: turn.slot,
      decision,
    });
    return decision;
  };

  function seedBattle(fixedSeed?: number) {
    const random = state().random;
    // Override the battlefield's first seed write before the EEX starts.
    const seed = vi.spyOn(random, 'seed', 'set').mockImplementation((value) => {
      seed.mockRestore();
      random.seed = fixedSeed ?? value;
      observer.noteSeed(random.seed);
    });
    observer.observeRandomDraws();
  }

  return { ...observer, ai, decisions, seedBattle };
}
