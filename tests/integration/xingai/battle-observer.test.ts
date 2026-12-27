import { expect, it, vi } from 'vitest';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMap } from '../../../assets/scripts/core/xingai/battle/map/map';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import { BattleTurnPhases } from '../../../assets/scripts/core/xingai/battle/turns/phases';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { observeCampaignBattle } from './support/battle-observer';

it('records AI start before target cleanup and completion after script cleanup', () => {
  const game = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const rules: DeploymentRules = {
    classes: new Map(),
    items: new Map(),
    families: new Map(),
  };
  new BattleMap(game.memory).load({
    id: 0,
    width: 2,
    height: 1,
    imageKey: '',
    terrain: new Uint8Array(2),
  });
  const actor = game.unit(0);
  actor.personId = 0;
  actor.state = 2;
  actor.ai = 0;
  actor.target = 2;
  actor.hp = 100;
  const casualty = game.unit(1);
  casualty.personId = 1;
  casualty.position = { x: 1, y: 0 };
  casualty.hp = 100;
  casualty.state = 2;
  casualty.ai = 7;
  try {
    const observer = observeCampaignBattle(() => game, { scene: () => 1 });
    const phases = new BattleTurnPhases(
      game,
      rules,
      {
        decide: () => {
          expect(actor.ai).toBe(1);
          expect(actor.target).toBe(0xff);
          return { kind: 'wait' };
        },
      },
      [],
      undefined,
      undefined,
      false,
      { completedAction: false },
    );
    expect(phases.next()).toBe('player');
    expect(phases.next()).toBe('checkpoint');
    phases.finishCheckpoint();
    expect(phases.current).toBe('ai-actor');
    expect(phases.next()).toBe('checkpoint');
    const actorAtStart = observer.checkpoints.find(
      ({ kind }) => kind === 'ai-start',
    )?.units?.[actor.slot];
    expect(actorAtStart?.[3]).toBe(0);
    expect(actorAtStart?.[18]).toBe(2);

    const start = observer.checkpoints.length;
    casualty.hp = 0;
    new BattleActions(game, rules).postAction();
    phases.finishCheckpoint();
    const checkpoints = observer.checkpoints.slice(start);
    expect(checkpoints.map(({ kind }) => kind)).toEqual([
      'remove-unit',
      'script-checkpoint',
      'ai-end',
    ]);
    expect(checkpoints[0].units?.[1]?.[4]).toBe(2);
    expect(checkpoints[1].units?.[1]?.[4]).toBe(3);
    expect(checkpoints[2].units).toEqual(checkpoints[1].units);
    expect(checkpoints[2].data.slot).toBe(actor.slot);
  } finally {
    vi.restoreAllMocks();
  }
});
