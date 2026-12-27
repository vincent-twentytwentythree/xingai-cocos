import { afterEach, expect, it, vi } from 'vitest';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import {
  CampaignSaveController,
  type CampaignSaveSession,
} from '../../../assets/scripts/application/xingai/storage/campaign-save-controller';
import { AUTOSAVE_SLOT } from '../../../assets/scripts/application/xingai/storage/campaign-slots';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import type { EncodedCampaignSave } from '../../../assets/scripts/core/xingai/save/campaign-slot';

type Update = SessionUpdate<CommonEexProtocol>;
const location = { index: 2, file: 'R_001.eex', scene: 0 };
const running = { kind: 'running', location } as const;
const idle = { kind: 'idle', location } as const;
const entry = {
  generation: 1,
  effects: [],
  phase: running,
  entered: location,
} as const;

function update(phase: Update['phase']): Update {
  return { generation: 1, effects: [], phase };
}

function save(body: string): EncodedCampaignSave {
  return { body, summary: '' };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T00:00:00.000Z'));
  const slots = new Map<number, EncodedCampaignSave>();
  const storage = {
    read: vi.fn(async (slot: number) => slots.get(slot)),
    replace: vi.fn(async (slot: number, value: EncodedCampaignSave) => {
      slots.set(slot, value);
    }),
    list: vi.fn(async () => []),
    clearAutosave: vi.fn(async () => {
      slots.delete(AUTOSAVE_SLOT);
    }),
  };
  const session = {
    captureCheckpoint: vi.fn<CampaignSaveSession['captureCheckpoint']>(
      ({ playTime }) => save(String(playTime)),
    ),
    captureManualCheckpoint: vi.fn<
      CampaignSaveSession['captureManualCheckpoint']
    >(({ playTime }) => ({ kind: 'captured', save: save(String(playTime)) })),
    restoreCheckpoint: vi.fn<CampaignSaveSession['restoreCheckpoint']>(
      async () => 10,
    ),
  };
  const onError = vi.fn();
  const controller = new CampaignSaveController(session, storage, { onError });
  return { controller, session, storage, slots, onError };
}

afterEach(() => vi.useRealTimers());

it('writes entry and restored metadata immediately, then only dirty safe boundaries on minute ticks', async () => {
  const { controller, session, slots, storage } = fixture();
  controller.observe({
    ...entry,
    restored: { playTime: 38.5, chapterTitle: 'Existing chapter' },
  });
  await controller.flush();
  expect(slots.get(AUTOSAVE_SLOT)).toEqual(save('38.5'));

  await vi.advanceTimersByTimeAsync(10_000);
  controller.observe(update(idle));
  controller.observe(update(running));
  controller.observe(update(idle));
  controller.observe(
    update({
      kind: 'waiting',
      location,
      pending: {
        request: { kind: 'effect', payload: { kind: 'frame' } },
        token: { generation: 1, waitId: 1 },
      },
    }),
  );
  expect(session.captureCheckpoint).toHaveBeenCalledTimes(2);
  expect(storage.replace).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(49_000);
  expect(storage.replace).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(slots.get(AUTOSAVE_SLOT)).toEqual(save('48.5'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(storage.replace).toHaveBeenCalledTimes(2);
  expect(await controller.dispose()).toEqual({ kind: 'clean' });
  expect(vi.getTimerCount()).toBe(0);
});

it('flushes the newest story input or top-level player snapshot and preserves it on title and defeat', async () => {
  const { controller, session, storage, slots } = fixture();
  controller.observe(entry);
  await controller.flush();
  const input = update({
    kind: 'waiting',
    location,
    pending: {
      token: { generation: 1, waitId: 2 },
      request: {
        kind: 'input',
        payload: { kind: 'message', text: 'Wait here', style: 2 },
      },
    },
  });
  controller.observe(input);
  controller.observe(input);
  expect(session.captureCheckpoint).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2000);
  const turn = { generation: 1, selectable: [1] };
  const topLevel = update({ kind: 'battle-turn', location, turn });
  controller.observe(topLevel);
  controller.observe(
    update({
      kind: 'battle-turn',
      location,
      turn: {
        ...turn,
        selection: { slot: 1, mode: 'action', moveCells: [], attackCells: [] },
      },
    }),
  );
  controller.observe(topLevel);
  expect(session.captureCheckpoint).toHaveBeenCalledTimes(3);

  controller.observe(
    update({ kind: 'transition', location, transition: { kind: 'exit' } }),
  );
  expect(await controller.list()).toEqual({ kind: 'listed', slots: [] });
  controller.observe(update({ kind: 'title' }));
  expect(slots.get(AUTOSAVE_SLOT)).toEqual(save('2'));
  expect(storage.clearAutosave).not.toHaveBeenCalled();
  await controller.dispose();
});

it('retries failed dirty saves without replacing the last valid slot and clears only the autosave at campaign end', async () => {
  const { controller, session, storage, slots, onError } = fixture();
  controller.observe(entry);
  await controller.flush();
  await vi.advanceTimersByTimeAsync(4000);
  controller.observe(update(idle));
  const error = Error('quota');
  storage.replace.mockRejectedValueOnce(error);
  expect(await controller.flush()).toEqual({
    kind: 'failed',
    operation: 'autosave',
    error,
  });
  expect(onError).toHaveBeenCalledWith({
    kind: 'failed',
    operation: 'autosave',
    error,
  });
  expect(slots.get(AUTOSAVE_SLOT)).toEqual(save('0'));

  session.captureManualCheckpoint.mockReturnValueOnce({ kind: 'disabled' });
  expect(await controller.saveManual(0)).toEqual({ kind: 'disabled' });
  expect(await controller.saveManual(0)).toEqual({ kind: 'saved' });
  expect(slots.get(0)).toEqual(save('4'));
  await vi.advanceTimersByTimeAsync(56_000);
  expect(slots.get(AUTOSAVE_SLOT)).toEqual(save('4'));

  storage.clearAutosave.mockRejectedValueOnce(error);
  controller.observe(update({ kind: 'ended' }));
  expect(await controller.flush()).toEqual({
    kind: 'failed',
    operation: 'clear',
    error,
  });
  expect(slots.has(AUTOSAVE_SLOT)).toBe(true);
  expect(await controller.flush()).toEqual({ kind: 'cleared' });
  expect(slots.has(AUTOSAVE_SLOT)).toBe(false);
  expect(slots.get(0)).toEqual(save('4'));
  await controller.dispose();
});

it('serializes immediately captured manual and autosave writes before clearing the autosave', async () => {
  const { controller, storage, slots } = fixture();
  const blocked = deferred<void>();
  const replace = storage.replace.getMockImplementation()!;
  storage.replace.mockImplementationOnce(async (slot, value) => {
    await blocked.promise;
    await replace(slot, value);
  });
  controller.observe(entry);
  await vi.advanceTimersByTimeAsync(5000);
  const manual = controller.saveManual(3);
  controller.observe(update({ kind: 'ended' }));
  expect(storage.replace).toHaveBeenCalledTimes(1);
  expect(storage.clearAutosave).not.toHaveBeenCalled();

  blocked.resolve();
  expect(await manual).toEqual({ kind: 'saved' });
  expect(await controller.dispose()).toEqual({ kind: 'cleared' });
  expect(slots.get(3)).toEqual(save('5'));
  expect(slots.has(AUTOSAVE_SLOT)).toBe(false);
});

it('discards stale reads, decodes superseded by a new request, and loads closed during validation', async () => {
  const { controller, session, storage, slots } = fixture();
  const slowRead = deferred<EncodedCampaignSave>();
  storage.read.mockReturnValueOnce(slowRead.promise);
  const first = controller.load(0);
  await Promise.resolve();
  expect(storage.read).toHaveBeenCalledWith(0);
  expect(await controller.load(1)).toEqual({ kind: 'empty' });
  slowRead.resolve(save('old read'));
  expect(await first).toEqual({ kind: 'stale' });
  expect(session.restoreCheckpoint).not.toHaveBeenCalled();

  const dismissedRead = deferred<EncodedCampaignSave>();
  storage.read.mockReturnValueOnce(dismissedRead.promise);
  const dismissed = controller.load(0);
  await Promise.resolve();
  controller.cancelLoad();
  dismissedRead.resolve(save('dismissed picker'));
  expect(await dismissed).toEqual({ kind: 'stale' });
  expect(session.restoreCheckpoint).not.toHaveBeenCalled();

  slots.set(0, save('old decode'));
  slots.set(2, save('latest'));
  const ready = deferred<void>();
  const decode = deferred<void>();
  session.restoreCheckpoint.mockImplementationOnce(async (_body, current) => {
    ready.resolve();
    await decode.promise;
    return current() ? 5 : undefined;
  });
  const old = controller.load(0);
  await ready.promise;
  expect(await controller.load(2)).toEqual({ kind: 'loaded', playTime: 10 });
  decode.resolve();
  expect(await old).toEqual({ kind: 'stale' });

  const closing = deferred<void>();
  const validation = deferred<void>();
  session.restoreCheckpoint.mockImplementationOnce(async (_body, current) => {
    closing.resolve();
    await validation.promise;
    return current() ? 7 : undefined;
  });
  const pending = controller.load(2);
  await closing.promise;
  await controller.dispose();
  validation.resolve();
  expect(await pending).toEqual({ kind: 'stale' });
});

it('shows active load errors and keeps the live checkpoint usable', async () => {
  const { controller, session, slots, onError } = fixture();
  slots.set(4, save('bad body'));
  controller.observe(entry);
  const error = Error('corrupt checkpoint');
  session.restoreCheckpoint.mockRejectedValueOnce(error);
  expect(await controller.load(4)).toEqual({
    kind: 'failed',
    operation: 'load',
    error,
  });
  expect(onError).toHaveBeenCalledWith({
    kind: 'failed',
    operation: 'load',
    error,
  });
  controller.observe(update(idle));
  expect(await controller.dispose()).toEqual({ kind: 'saved' });
});
