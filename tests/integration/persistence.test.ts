import { describe, expect, it } from 'vitest';
import { GameSession } from '../../assets/scripts/application/session';
import { SaveSlots } from '../../assets/scripts/application/save-slots';
import { decodeSave } from '../../assets/scripts/core/save/codec';
import {
  beginBattle,
  campaign,
  confirm,
  MemorySlots,
  reachGate,
  setup,
} from '../fixtures/campaign';

const move = { type: 'move', unit: 'mara', to: { x: 1, y: 1 } } as const;
const spark = {
  type: 'skill',
  unit: 'mara',
  target: 'scout',
  skill: 'spark',
} as const;

describe('SAVE-01 manual and automatic save continuity', () => {
  it('restores story data and rejects confirmations from the old session', async () => {
    const { session, slots } = setup();
    reachGate(session, 'bell');
    expect(await session.autosaveStatus()).toBeUndefined();
    expect((await session.save()).error).toBeUndefined();
    const oldRequest = session.view().request;
    const restored = new GameSession(campaign, slots);
    expect((await restored.load('manual')).view.state).toEqual(
      session.view().state,
    );
    expect(restored.view().state?.party.members[0].equipment.weapon).toBe(
      'pike',
    );
    expect(restored.view().state?.scenario.variables.warned).toBe(true);
    expect(restored.view().state?.scenario.actors.mara).toEqual({ x: 2, y: 1 });
    expect(oldRequest?.op).toBe('wait');
    expect(
      restored.respond({
        kind: 'event',
        token: oldRequest?.token ?? '',
        event: 'gate-open',
      }).error,
    ).toContain('response');
    expect(beginBattle(restored).view.mode).toBe('battle');
    const auto = await slots.read('auto');
    const manual = await slots.read('manual');
    expect(auto && decodeSave(auto, campaign).mode).toBe('battle');
    expect(manual && decodeSave(manual, campaign).mode).toBe('story');
  });

  it('rehydrates a live battle and produces the same RNG, events and state', async () => {
    const { session, slots } = setup();
    reachGate(session);
    beginBattle(session);
    expect(session.command(move).error).toBeUndefined();
    expect((await session.save()).error).toBeUndefined();
    const restored = new GameSession(campaign, slots);
    expect((await restored.load('manual')).error).toBeUndefined();
    expect(restored.command(spark).events).toEqual(
      session.command(spark).events,
    );
    expect(restored.view().state).toEqual(session.view().state);
  });

  it('persists progression and applies a reward only once', async () => {
    const { session, slots } = setup();
    reachGate(session);
    beginBattle(session);
    session.command(move);
    session.command(spark);
    session.command({ type: 'end-turn' });
    for (
      let count = 0;
      count < 16 &&
      session.view().state?.battle?.faction !== 'player' &&
      session.view().mode === 'battle';
      count++
    ) {
      expect(session.advanceAI().error).toBeUndefined();
    }
    if (session.view().mode === 'battle')
      expect(session.command(spark).error).toBeUndefined();
    expect(session.view().mode).toBe('result');
    expect(session.continueBattle().view.request?.op).toBe('reward');
    const old = session.view().request;
    expect(confirm(session).events).toContainEqual({
      type: 'reward-granted',
      reward: 'relay-coil',
      xp: 50,
    });
    expect(
      session.respond({ kind: 'confirm', token: old?.token ?? '' }).error,
    ).toContain('response');
    expect((await session.save()).error).toBeUndefined();
    const restored = new GameSession(campaign, slots);
    const result = await restored.load('manual');
    expect(result.view.state?.scenario.rewards).toEqual(['relay-coil']);
    expect(result.view.state?.party.members[0]).toMatchObject({
      xp: 50,
      level: 2,
      equipment: { weapon: 'pike' },
    });
    expect(result.view.state?.inventory.stacks).toContainEqual({
      id: 'relay',
      quantity: 1,
    });
    expect(confirm(restored).view.state?.scenario.scene).toBe('tower');
  });
});

describe('SAVE-02 versioning and storage failures', () => {
  it('upgrades a v1 record and fails closed on malformed, future or incompatible data', async () => {
    const { session, backend, slots } = setup();
    session.start();
    await session.save();
    const original = await slots.read('manual');
    if (!original) throw new Error('Expected a slot');
    const saved = decodeSave(original, campaign);
    backend.data.set(
      'manual',
      JSON.stringify({
        version: 1,
        contentId: campaign.catalog.id,
        contentVersion: campaign.catalog.version,
        scriptId: campaign.script.id,
        ...saved,
      }),
    );
    expect((await session.load('manual')).error).toBeUndefined();
    await session.save();
    expect(await slots.read('manual')).toContain('"version":2');
    for (const bad of [
      '{',
      '{"version":3}',
      original.replace('"signal-bridge"', '"incompatible"'),
    ]) {
      backend.data.set('manual', bad);
      const baseline = session.view();
      expect((await session.load('manual')).error).toContain('Load failed');
      expect(session.view()).toEqual(baseline);
    }
  });

  it('preserves the last successful save on a quota error', async () => {
    const { session, backend, slots } = setup();
    session.start();
    await session.save();
    const baseline = await slots.read('manual');
    backend.fail = true;
    expect((await session.save()).error).toContain('Quota exceeded');
    expect(await slots.read('manual')).toBe(baseline);
    confirm(session);
    expect(await session.autosaveStatus()).toContain('Quota exceeded');
  });

  it('serializes overlapping writes and recovers after a failed attempt', async () => {
    const backend = new MemorySlots();
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slots = new SaveSlots({
      read: (slot) => backend.read(slot),
      write: async (slot, contents) => {
        calls.push(contents);
        if (contents === 'first') {
          await barrier;
          throw new Error('First write failed');
        }
        await backend.write(slot, contents);
      },
    });
    const first = slots.write('manual', 'first');
    const second = slots.write('manual', 'second');
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(['first']);
    release();
    await expect(first).rejects.toThrow('First write failed');
    await second;
    expect(calls).toEqual(['first', 'second']);
    expect(await slots.read('manual')).toBe('second');
  });
});
