import type { CommonEexProtocol } from '../../../core/xingai/eex/handlers/protocol';
import type { EncodedCampaignSave } from '../../../core/xingai/save/campaign-slot';
import type { ManualCheckpoint, SessionUpdate } from '../session/session';
import {
  AUTOSAVE_SLOT,
  MANUAL_SLOT_COUNT,
  type CampaignSlotStorage,
  type CampaignSlotSummary,
} from './campaign-slots';

const AUTOSAVE_INTERVAL_MS = 60_000;

interface TimeMetadata {
  readonly savedAt: string;
  readonly playTime: number;
}

export interface CampaignSaveSession {
  captureCheckpoint(metadata: TimeMetadata): EncodedCampaignSave | undefined;
  captureManualCheckpoint(metadata: TimeMetadata): ManualCheckpoint;
  restoreCheckpoint(
    body: string,
    canCommit: () => boolean,
  ): Promise<number | undefined>;
}

export interface CampaignSaveClock {
  now(): number;
  /** Start a recurring timer and return its cleanup function. */
  every(milliseconds: number, tick: () => void): () => void;
}

const systemClock: CampaignSaveClock = {
  now: () => Date.now(),
  every(milliseconds, tick) {
    const interval = setInterval(tick, milliseconds);
    return () => clearInterval(interval);
  },
};

export type CampaignSaveOperation =
  'capture' | 'autosave' | 'clear' | 'manual-save' | 'list' | 'load';

export interface CampaignSaveFailure {
  readonly kind: 'failed';
  readonly operation: CampaignSaveOperation;
  readonly error: unknown;
}

export interface CampaignSaveOptions {
  readonly clock?: CampaignSaveClock;
  readonly onError?: (failure: CampaignSaveFailure) => void;
}

type Saved = { readonly kind: 'saved' };
type FlushResult =
  Saved | { readonly kind: 'cleared' | 'clean' } | CampaignSaveFailure;
type ManualSaveResult =
  | Saved
  | { readonly kind: 'disabled' | 'unavailable' | 'closed' }
  | CampaignSaveFailure;
type LoadResult =
  | { readonly kind: 'loaded'; readonly playTime: number }
  | { readonly kind: 'empty' | 'stale' }
  | CampaignSaveFailure;
type ListResult =
  | { readonly kind: 'listed'; readonly slots: readonly CampaignSlotSummary[] }
  | CampaignSaveFailure;
type AutosaveChange =
  | { readonly kind: 'autosave'; readonly save: EncodedCampaignSave }
  | { readonly kind: 'clear' };

type Update = SessionUpdate<CommonEexProtocol>;

function checkpointKey(update: Update): string | undefined {
  const { generation, phase } = update;
  switch (phase.kind) {
    case 'waiting':
      if (phase.pending.request.kind === 'input' && !update.board)
        return `${generation}:input:${phase.pending.token.waitId}`;
      break;
    case 'idle':
      if (!update.board) {
        const { scene, section, instruction } = phase.location;
        return `${generation}:idle:${scene}:${section}:${instruction}`;
      }
      break;
    case 'battle-turn':
      if (!phase.turn.selection)
        return `${generation}:player:${update.board?.round}:${phase.turn.confirmEndPhase}`;
      break;
  }
}

/** Observes the live session and serializes changes to the campaign's save slots. */
export class CampaignSaveController {
  private readonly clock: CampaignSaveClock;
  private stopTimer: () => void;
  private checkpoint?: string;
  private dirty?: AutosaveChange;
  private flushing?: {
    readonly change: AutosaveChange;
    readonly result: Promise<FlushResult>;
  };
  private writes: Promise<void> = Promise.resolve();
  private loadRequest = 0;
  private startedAt?: number;
  private elapsed = 0;
  private closing?: Promise<FlushResult>;

  constructor(
    private readonly session: CampaignSaveSession,
    private readonly storage: CampaignSlotStorage,
    private readonly options: CampaignSaveOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.stopTimer = this.startTimer();
  }

  /** Call synchronously from the session's publish callback, before handing off the update. */
  observe(update: Update): void {
    if (this.closing) return;
    const { entered, restored, phase } = update;
    if (phase.kind === 'ended') {
      this.stopCampaign();
      this.dirty = { kind: 'clear' };
      void this.flush();
      return;
    }
    if (
      phase.kind === 'title' ||
      phase.kind === 'transition' ||
      phase.kind === 'fault' ||
      (phase.kind === 'loading' && phase.index === undefined)
    ) {
      this.stopCampaign();
      void this.flush();
      return;
    }

    const key = checkpointKey(update);
    if (entered) {
      if (restored || this.startedAt === undefined) {
        this.elapsed = restored?.playTime ?? 0;
        this.startedAt = this.clock.now();
      }
      this.checkpoint = undefined;
      this.stopTimer();
      this.stopTimer = this.startTimer();
    } else {
      if (this.startedAt === undefined) return;
      // A battle action can change state while returning to the same player phase.
      if (phase.kind === 'running' && update.board) this.checkpoint = undefined;
      if (key === undefined || key === this.checkpoint) return;
    }

    try {
      const save = this.session.captureCheckpoint(this.metadata());
      if (!save) return;
      this.checkpoint = key;
      this.dirty = { kind: 'autosave', save };
      if (entered) void this.flush();
    } catch (error) {
      this.failure('capture', error);
    }
  }

  async saveManual(slot: number): Promise<ManualSaveResult> {
    if (this.closing) return { kind: 'closed' };
    try {
      if (!Number.isInteger(slot) || slot < 0 || slot >= MANUAL_SLOT_COUNT)
        throw new RangeError('Invalid manual save slot');
      const result = this.session.captureManualCheckpoint(this.metadata());
      if (result.kind !== 'captured') return result;
      await this.enqueue(() => this.storage.replace(slot, result.save));
      return { kind: 'saved' };
    } catch (error) {
      return this.failure('manual-save', error);
    }
  }

  async list(): Promise<ListResult> {
    try {
      await this.writes;
      return { kind: 'listed', slots: await this.storage.list() };
    } catch (error) {
      return this.failure('list', error);
    }
  }

  async load(slot: number): Promise<LoadResult> {
    const request = ++this.loadRequest;
    const current = () => this.loadRequest === request && !this.closing;
    try {
      await this.writes;
      if (!current()) return { kind: 'stale' };
      if (
        !Number.isInteger(slot) ||
        slot < AUTOSAVE_SLOT ||
        slot >= MANUAL_SLOT_COUNT
      )
        throw new RangeError('Invalid campaign load slot');
      const save = await this.storage.read(slot);
      if (!current()) return { kind: 'stale' };
      if (!save) return { kind: 'empty' };
      const playTime = await this.session.restoreCheckpoint(save.body, current);
      return playTime === undefined
        ? { kind: 'stale' }
        : { kind: 'loaded', playTime };
    } catch (error) {
      return current() ? this.failure('load', error) : { kind: 'stale' };
    }
  }

  /** Cancel a pending load when its picker is dismissed. */
  cancelLoad(): void {
    this.loadRequest += 1;
  }

  flush(): Promise<FlushResult> {
    const change = this.dirty;
    if (!change) return Promise.resolve({ kind: 'clean' });
    if (this.flushing?.change === change) return this.flushing.result;

    const result = this.enqueue(async () => {
      if (change.kind === 'clear') await this.storage.clearAutosave();
      else await this.storage.replace(AUTOSAVE_SLOT, change.save);
    })
      .then(
        (): FlushResult => {
          if (this.dirty === change) this.dirty = undefined;
          return { kind: change.kind === 'clear' ? 'cleared' : 'saved' };
        },
        (error: unknown) => this.failure(change.kind, error),
      )
      .finally(() => {
        if (this.flushing?.change === change) this.flushing = undefined;
      });

    this.flushing = { change, result };
    return result;
  }

  dispose(): Promise<FlushResult> {
    if (this.closing) return this.closing;
    this.stopTimer();
    this.stopCampaign();
    const flushed = this.flush();
    this.closing = this.writes.then(() => flushed);
    return this.closing;
  }

  private stopCampaign(): void {
    this.cancelLoad();
    this.startedAt = undefined;
    this.elapsed = 0;
    this.checkpoint = undefined;
  }

  private metadata(): TimeMetadata {
    const now = this.clock.now();
    return {
      savedAt: new Date(now).toISOString(),
      playTime:
        this.elapsed + Math.max(0, now - (this.startedAt ?? now)) / 1000,
    };
  }

  private startTimer(): () => void {
    return this.clock.every(AUTOSAVE_INTERVAL_MS, () => {
      void this.flush();
    });
  }

  private enqueue(write: () => Promise<void>): Promise<void> {
    const result = this.writes.then(write);
    this.writes = result.catch(() => undefined);
    return result;
  }

  private failure(
    operation: CampaignSaveOperation,
    error: unknown,
  ): CampaignSaveFailure {
    const failure = { kind: 'failed', operation, error } as const;
    this.options.onError?.(failure);
    return failure;
  }
}
