import type { EexKind } from '../eex/decode/decode';
import type { EexProtocol } from '../eex/machine/host';
import type { EexCursor } from '../eex/machine/machine';
import {
  HEAP_SIZE,
  IMAGE_BASE,
  PAGE_SIZE,
  PERSON_COUNT,
  SAVE_RANGES,
  isImageChangeRange,
  isSparsePage,
} from '../state/memory/layout';
import type { MemorySnapshot } from '../state/memory/memory';
import type { CampaignState } from '../state/records/campaign';
import { GS, RNG_SEED } from '../state/records/layout';
import type { RandomSnapshot } from '../state/records/random';
import { checksum, decodeBytes, encodeBytes } from './bytes';

export const CAMPAIGN_SAVE_VERSION = 1;
const FORMAT = 'xingai-campaign';
const MAX_BODY_LENGTH = 32 * 1024 * 1024;

interface SaveMetadata {
  readonly savedAt: string;
  readonly chapterTitle: string;
}

export interface CampaignSaveSummary extends SaveMetadata {
  readonly version: typeof CAMPAIGN_SAVE_VERSION;
  readonly scenario: number;
}

export interface CampaignCheckpoint<P extends EexProtocol, Stage> {
  readonly kind: EexKind;
  readonly cursor: EexCursor<P>;
  readonly stage: Stage;
}

export interface CampaignSaveCapture<
  P extends EexProtocol,
  Stage,
> extends SaveMetadata {
  /** Elapsed play time in seconds. */
  readonly playTime: number;
  readonly checkpoint: CampaignCheckpoint<P, Stage>;
}

export interface EncodedCampaignSave {
  readonly body: string;
  readonly summary: string;
}

export interface SavedCheckpoint {
  readonly kind: EexKind;
  readonly cursor: unknown;
  readonly stage: unknown;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError(`Invalid save ${label}`);
  return value as Record<string, unknown>;
}

function integer(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new RangeError(`Invalid save ${label}`);
  return value;
}

function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length > max)
    throw new TypeError(`Invalid save ${label}`);
  return value;
}

function parse(input: string, max: number): unknown {
  if (typeof input !== 'string' || input.length > max)
    throw new RangeError('Invalid save text length');
  return JSON.parse(input) as unknown;
}

function version(value: unknown): typeof CAMPAIGN_SAVE_VERSION {
  if (value !== CAMPAIGN_SAVE_VERSION)
    throw new RangeError('Unsupported campaign save version');
  return value;
}

function readSummary(value: unknown): CampaignSaveSummary {
  const fields = object(value, 'summary');
  return {
    version: version(fields.version),
    scenario: integer(fields.scenario, 0, 0xffff, 'scenario'),
    savedAt: text(fields.savedAt, 64, 'timestamp'),
    chapterTitle: text(fields.chapterTitle, 1024, 'chapter title'),
  };
}

export function decodeCampaignSaveSummary(
  summary: string,
): CampaignSaveSummary {
  return readSummary(parse(summary, 8192));
}

function readPlayTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new RangeError('Invalid save play time');
  return value;
}

// Checkpoint payloads can contain plain JSON data and optional object fields.
function copyData(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new RangeError('Save checkpoint exceeds nesting limit');
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    for (let i = 0; i < value.length; ++i) {
      const entry = Object.getOwnPropertyDescriptor(value, i);
      if (!entry || !('value' in entry))
        throw new TypeError('Invalid save checkpoint array entry');
      copy.push(copyData(entry.value, depth + 1));
    }
    return copy;
  }

  if (typeof value === 'object' && value !== null) {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype === Object.prototype || prototype === null) {
      const copy: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(
        Object.getOwnPropertyDescriptors(value),
      )) {
        if (!field.enumerable) continue;
        if (
          !('value' in field) ||
          ['__proto__', 'constructor', 'prototype'].includes(key)
        )
          throw new TypeError('Invalid save checkpoint field');
        if (field.value !== undefined)
          copy[key] = copyData(field.value, depth + 1);
      }
      return copy;
    }
  }
  throw new TypeError('Save checkpoint must contain plain data');
}

function isStageEntry(stage: unknown) {
  return (
    typeof stage === 'object' &&
    stage !== null &&
    'kind' in stage &&
    stage.kind === 'entry'
  );
}

function readCheckpoint(value: unknown): SavedCheckpoint {
  const data = object(copyData(value), 'checkpoint');
  if (data.kind !== 'story' && data.kind !== 'battle')
    throw new TypeError('Invalid save stage kind');
  const cursor = object(data.cursor, 'EEX cursor');
  if (text(cursor.id, 256, 'EEX document id').length === 0)
    throw new TypeError('Invalid save EEX document id');
  integer(cursor.scene, 0, Number.MAX_SAFE_INTEGER, 'EEX scene');
  const phase = object(cursor.phase, 'EEX phase');
  if (
    typeof phase.kind !== 'string' ||
    !['select', 'body', 'finish', 'transition', 'fault'].includes(phase.kind)
  )
    throw new TypeError('Invalid save EEX phase');
  if (!('stage' in data)) throw new TypeError('Missing save stage data');
  return { kind: data.kind, cursor, stage: data.stage };
}

function pair(value: unknown, label: string): readonly [unknown, unknown] {
  if (!Array.isArray(value) || value.length !== 2)
    throw new TypeError(`Invalid save ${label}`);
  return [value[0], value[1]];
}

function readMemory(input: unknown): MemorySnapshot {
  const memory = object(input, 'memory');
  const [first, second] = pair(memory.ranges, 'memory ranges');
  const ranges = [
    decodeBytes(first, SAVE_RANGES[0][1] - SAVE_RANGES[0][0]),
    decodeBytes(second, SAVE_RANGES[1][1] - SAVE_RANGES[1][0]),
  ] as const;
  const heap = decodeBytes(memory.heap, HEAP_SIZE);

  if (!Array.isArray(memory.pages) || !Array.isArray(memory.imageChanges))
    throw new TypeError('Invalid save memory entries');
  const pages = new Map<number, Uint8Array>();
  for (const entry of memory.pages) {
    const [index, bytes] = pair(entry, 'sparse page');
    if (typeof index !== 'number' || !isSparsePage(index) || pages.has(index))
      throw new RangeError('Invalid save sparse page index');
    pages.set(index, decodeBytes(bytes, PAGE_SIZE));
  }

  const imageChanges: Array<readonly [number, Uint8Array]> = [];
  let previousEnd = IMAGE_BASE;
  for (const entry of memory.imageChanges) {
    if (!Array.isArray(entry) || entry.length !== 3)
      throw new TypeError('Invalid save image change');
    const [start, length, bytes]: unknown[] = entry;
    if (
      typeof start !== 'number' ||
      typeof length !== 'number' ||
      start < previousEnd ||
      !isImageChangeRange(start, length)
    )
      throw new RangeError('Invalid save image change range');
    imageChanges.push([start, decodeBytes(bytes, length)]);
    previousEnd = start + length;
  }
  return { ranges, heap, pages, imageChanges };
}

function readMemoryWord(
  memory: MemorySnapshot,
  address: number,
  width: 2 | 4,
): number {
  const first = memory.ranges[0];
  const view = new DataView(first.buffer, first.byteOffset, first.length);
  const offset = address - SAVE_RANGES[0][0];
  return width === 2
    ? view.getUint16(offset, true)
    : view.getUint32(offset, true);
}

function readParty(value: unknown): number[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > PERSON_COUNT)
    throw new TypeError('Invalid save party');
  const ids = value.map((id: unknown) =>
    integer(id, 0, PERSON_COUNT - 1, 'party person'),
  );
  if (new Set(ids).size !== ids.length)
    throw new TypeError('Duplicate save party person');
  return ids;
}

export function encodeCampaignSave<P extends EexProtocol, Stage>(
  campaign: CampaignState,
  capture: CampaignSaveCapture<P, Stage>,
): EncodedCampaignSave {
  const summary = readSummary({
    version: CAMPAIGN_SAVE_VERSION,
    savedAt: capture.savedAt,
    chapterTitle: capture.chapterTitle,
    scenario: campaign.scenario,
  });
  // Membership, inventory, EV, PT and flags already live in campaign memory.
  // Godot resets the executable image before restoring its two saved ranges.
  // Mid-stage checkpoints additionally preserve transient interpreter state.
  const checkpoint = readCheckpoint(capture.checkpoint);
  const memory = campaign.memory.snapshot(!isStageEntry(checkpoint.stage));
  const payload = JSON.stringify({
    summary,
    playTime: readPlayTime(capture.playTime),
    party: campaign.party,
    random: campaign.random.snapshot(),
    checkpoint,
    memory: {
      ranges: memory.ranges.map(encodeBytes),
      heap: encodeBytes(memory.heap),
      pages: Array.from(memory.pages)
        .sort(([first], [second]) => first - second)
        .map(([index, bytes]) => [index, encodeBytes(bytes)]),
      imageChanges: (memory.imageChanges ?? []).map(([start, bytes]) => [
        start,
        bytes.length,
        encodeBytes(bytes),
      ]),
    },
  });
  const body = JSON.stringify({
    format: FORMAT,
    version: CAMPAIGN_SAVE_VERSION,
    checksum: checksum(payload),
    payload,
  });
  if (body.length > MAX_BODY_LENGTH)
    throw new RangeError('Campaign save exceeds size limit');
  return { body, summary: JSON.stringify(summary) };
}

export class CampaignSave {
  readonly #checkpoint: SavedCheckpoint;
  readonly #memory: MemorySnapshot;
  readonly #random: RandomSnapshot;
  readonly #party: readonly number[] | undefined;

  private constructor(
    readonly summary: CampaignSaveSummary,
    readonly playTime: number,
    checkpoint: SavedCheckpoint,
    memory: MemorySnapshot,
    random: RandomSnapshot,
    party: readonly number[] | undefined,
  ) {
    this.summary = Object.freeze(summary);
    this.#checkpoint = checkpoint;
    this.#memory = memory;
    this.#random = random;
    this.#party = party;
  }

  static decode(body: string): CampaignSave {
    const envelope = object(parse(body, MAX_BODY_LENGTH), 'body');
    if (envelope.format !== FORMAT) throw new TypeError('Invalid save format');
    version(envelope.version);
    const payload = text(envelope.payload, MAX_BODY_LENGTH, 'payload');
    if (checksum(payload) !== envelope.checksum)
      throw new TypeError('Campaign save checksum mismatch');

    const saved = object(parse(payload, MAX_BODY_LENGTH), 'payload');
    const summary = readSummary(saved.summary);
    const playTime = readPlayTime(saved.playTime);
    const checkpoint = readCheckpoint(saved.checkpoint);
    const memory = readMemory(saved.memory);
    const party = readParty(saved.party);
    const randomFields = object(saved.random, 'random state');
    const random = {
      seed: integer(randomFields.seed, 0, 0xffffffff, 'random seed'),
      ordinal: integer(
        randomFields.ordinal,
        0,
        Number.MAX_SAFE_INTEGER,
        'random ordinal',
      ),
    };
    if (readMemoryWord(memory, GS + 6, 2) !== summary.scenario)
      throw new TypeError('Save scenario does not match memory');
    if (readMemoryWord(memory, RNG_SEED, 4) !== random.seed)
      throw new TypeError('Save random seed does not match memory');
    return new CampaignSave(
      summary,
      playTime,
      checkpoint,
      memory,
      random,
      party,
    );
  }

  /** Synchronously validate against the stage and EEX document. Throw to reject the checkpoint. */
  restore<T>(
    campaign: CampaignState,
    validateCheckpoint: (
      checkpoint: SavedCheckpoint,
      summary: CampaignSaveSummary,
    ) => T extends PromiseLike<unknown> ? never : T,
  ): T {
    const checkpoint = validateCheckpoint(readCheckpoint(this.#checkpoint), {
      ...this.summary,
    });
    // Older v1 entry saves also included the previous battle's AI pass,
    // actor and deployment page. Discard those transient bytes on Continue.
    campaign.memory.restore(
      isStageEntry(this.#checkpoint.stage)
        ? { ...this.#memory, imageChanges: [] }
        : this.#memory,
    );
    campaign.restoreParty(this.#party);
    campaign.random.restore(this.#random);
    return checkpoint;
  }
}
