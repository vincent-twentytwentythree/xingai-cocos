import { expect, it } from 'vitest';
import { GameSession } from '../../assets/scripts/application/session';
import type { Update } from '../../assets/scripts/application/session';
import { validateGameState } from '../../assets/scripts/core/state/game';
import {
  beginBattle,
  campaign,
  confirm,
  reachGate,
  setup,
} from '../fixtures/campaign';

it('SLICE-01 completes the original campaign through the application entry points', async () => {
  const { session, slots } = setup();
  const events: string[] = [];
  const collect = (update: Update) => {
    expect(update.error).toBeUndefined();
    if (update.view.state)
      expect(validateGameState(update.view.state, campaign.catalog)).toEqual(
        update.view.state,
      );
    events.push(...update.events.map((event) => event.type));
    return update.view;
  };
  expect(session.view().mode).toBe('menu');
  reachGate(session, 'bell');
  expect(session.view().state?.scenario.variables.warned).toBe(true);
  expect(collect(beginBattle(session)).mode).toBe('battle');
  collect(session.command({ type: 'move', unit: 'mara', to: { x: 1, y: 1 } }));
  const attack = {
    type: 'skill',
    unit: 'mara',
    skill: 'spark',
    target: 'scout',
  } as const;
  collect(session.command(attack));
  collect(session.command({ type: 'end-turn' }));
  for (let step = 0; step < 30 && session.view().mode === 'battle'; step++) {
    if (session.view().state?.battle?.faction === 'player')
      collect(session.command(attack));
    else collect(session.advanceAI());
  }
  expect(session.view().state?.battle?.outcome).toBe('victory');
  expect(session.view().mode).toBe('result');
  expect(collect(session.continueBattle()).request?.op).toBe('reward');
  expect(collect(confirm(session)).request?.op).toBe('scene');
  expect(collect(await session.save()).state?.scenario.rewards).toEqual([
    'relay-coil',
  ]);
  expect(session.menu().view.mode).toBe('menu');
  const reloaded = new GameSession(campaign, slots);
  const resumed = collect(await reloaded.load('manual'));
  expect(resumed.state?.scenario.variables['crossing-result']).toBe('victory');
  expect(resumed.state?.inventory.stacks).toContainEqual({
    id: 'relay',
    quantity: 1,
  });
  const tower = collect(confirm(reloaded));
  expect(tower.state?.scenario.scene).toBe('tower');
  expect(tower.request).toMatchObject({ op: 'say', id: 'signal' });
  expect(collect(confirm(reloaded)).mode).toBe('complete');
  expect(events.filter((type) => type === 'battle-ended')).toHaveLength(1);
  expect(events.filter((type) => type === 'reward-granted')).toHaveLength(1);
});
