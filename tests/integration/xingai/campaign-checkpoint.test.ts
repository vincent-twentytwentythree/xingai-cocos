import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { mainStoryReply } from '../../../assets/scripts/presentation/xingai/session/main-story';
import { PackageContent } from '../../../assets/scripts/adapters/xingai/content/package-content';
import type { ContentSource } from '../../../assets/scripts/application/xingai/content';
import {
  createCampaignSession,
  type CampaignWindowData,
} from '../../../assets/scripts/application/xingai/session/campaign';
import type { SessionUpdate } from '../../../assets/scripts/application/xingai/session/session';
import { CampaignSaveController } from '../../../assets/scripts/application/xingai/storage/campaign-save-controller';
import { AUTOSAVE_SLOT } from '../../../assets/scripts/application/xingai/storage/campaign-slots';
import type { CommonEexProtocol } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { checksum } from '../../../assets/scripts/core/xingai/save/bytes';
import {
  CampaignSave,
  decodeCampaignSaveSummary,
  type EncodedCampaignSave,
} from '../../../assets/scripts/core/xingai/save/campaign-slot';
import { IMAGE_BASE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { PermanentRecord } from '../../../assets/scripts/core/xingai/state/records/settings';

const resources = process.env.XINGAI_PACKAGE_RESOURCES ?? 'assets/resources';
const installed = existsSync(join(resources, 'xingai/boot.json'));
const metadata = {
  savedAt: '2026-12-25T00:00:00.000Z',
  chapterTitle: 'Story round trip',
  playTime: 73,
};

type Update = SessionUpdate<CommonEexProtocol>;
type Waiting = Extract<Update['phase'], { kind: 'waiting' }>;

function isChoice(phase: Update['phase']): phase is Waiting {
  return (
    phase.kind === 'waiting' &&
    phase.pending.request.kind === 'input' &&
    phase.pending.request.payload.kind === 'choice'
  );
}

function payload(body: string) {
  return JSON.parse(JSON.parse(body).payload);
}

function runtime(
  pack: ContentSource,
  permanent?: PermanentRecord,
  entryFiles: readonly string[] = [],
  observe?: (update: Update) => void,
) {
  let update: Update | undefined;
  let data: CampaignWindowData | undefined;
  const updates: Update[] = [];
  const entries = new Map<string, EncodedCampaignSave>();
  const session = createCampaignSession(
    pack,
    (current, windows) => {
      update = current;
      data = windows;
      updates.push(current);
      observe?.(current);
      if (current.phase.kind === 'running' && !current.entered)
        expect(session.captureCheckpoint(metadata)).toBeUndefined();
      if (
        current.phase.kind === 'running' &&
        current.entered &&
        entryFiles.includes(current.entered.file)
      ) {
        const entry = session.captureCheckpoint(
          current.restored
            ? { savedAt: metadata.savedAt, playTime: current.restored.playTime }
            : metadata,
        );
        expect(entry).toBeDefined();
        entries.set(current.entered.file, entry!);
      }
    },
    undefined,
    undefined,
    undefined,
    false,
    permanent,
  );
  return {
    session,
    updates,
    entries,
    latest: () => update,
    windows: () => data,
    async reach(
      stop: (phase: Update['phase']) => boolean,
      automatic?: typeof mainStoryReply,
    ) {
      let previous: Update | undefined;
      for (;;) {
        await vi.waitFor(
          () => {
            expect(update).toBeDefined();
            expect(update).not.toBe(previous);
          },
          { interval: 1 },
        );
        const current = update!;
        previous = current;
        const { phase } = current;
        const reply = automatic?.(phase);
        if (reply) {
          expect(session.reply(reply)).toBe(true);
          continue;
        }
        if (stop(phase)) return phase;
        if (phase.kind === 'running' || phase.kind === 'loading') continue;
        if (phase.kind !== 'waiting') throw new Error(JSON.stringify(phase));
        const { request, token } = phase.pending;
        expect(
          session.reply(
            request.kind === 'effect'
              ? { ...token, kind: 'effect', payload: { kind: 'done' } }
              : {
                  ...token,
                  kind: 'input',
                  payload:
                    request.payload.kind === 'choice'
                      ? { kind: 'choice', selected: [0] }
                      : request.payload.kind === 'yes-no'
                        ? { kind: 'yes-no', yes: true }
                        : { kind: 'ack' },
                },
          ),
        ).toBe(true);
      }
    },
  };
}

function openPackage() {
  return PackageContent.open({
    async loadJson(path) {
      return JSON.parse(
        await readFile(join(resources, `${path}.json`), 'utf8'),
      );
    },
    async loadBuffer(path) {
      return {
        bytes: Uint8Array.from(await readFile(join(resources, `${path}.bin`))),
        release() {},
      };
    },
  });
}

it.skipIf(!installed)(
  'starts at Yingchuan with the main-route supplies and leaves the first story choice playable',
  async () => {
    const game = runtime(await openPackage());
    const visibleInput = (phase: Update['phase']) =>
      phase.kind === 'waiting' && phase.pending.request.kind === 'input';
    try {
      await game.session.newGame();
      const place = await game.reach(visibleInput, mainStoryReply);
      expect(place).toMatchObject({
        location: { file: 'R_150.eex', scene: 3, instruction: 120 },
        pending: {
          request: { payload: { kind: 'message', text: '通往颖川之路' } },
        },
      });
      const replies = game.updates.flatMap(({ accepted }) => {
        const reply = accepted?.reply;
        return reply?.kind === 'input' && reply.payload.kind === 'choice'
          ? reply.payload.selected
          : [];
      });
      expect(replies).toEqual([1, 0, 1, 1, 1, 0, 0, 1]);
      expect(
        game.updates.filter(
          ({ phase }) =>
            phase.kind === 'waiting' &&
            phase.pending.request.payload.kind === 'grant',
        ),
      ).toHaveLength(4);
      expect(await game.reach(isChoice, mainStoryReply)).toMatchObject({
        location: { file: 'R_150.eex', scene: 3, instruction: 167 },
      });
    } finally {
      game.session.returnToTitle();
    }
  },
  20_000,
);

it.skipIf(!installed)(
  'cold-starts R_150 once from its entry and from the R_001 automatic transition',
  async () => {
    const pack = await openPackage();
    const original = runtime(pack, undefined, ['R_001.eex', 'R_150.eex']);
    const transition = runtime(pack);
    const restored = runtime(pack, undefined, ['R_150.eex']);
    try {
      await original.session.newGame();
      const choice = await original.reach(isChoice);
      if (!isChoice(choice)) throw new Error('Missing opening choice');
      expect(choice.location.file).toBe('R_150.eex');
      const r150 = original.entries.get('R_150.eex')!;
      expect(payload(r150.body).checkpoint).toMatchObject({
        kind: 'story',
        cursor: {
          scene: 0,
          lastIf: -1,
          nextWaitId: 1,
          phase: { kind: 'select', section: 0, pc: 0, selected: null },
        },
        stage: { kind: 'entry' },
      });

      const r001 = original.entries.get('R_001.eex')!;
      expect(await transition.session.restoreCheckpoint(r001.body)).toBe(
        metadata.playTime,
      );
      expect(await transition.reach(isChoice)).toMatchObject({
        pending: { request: choice.pending.request },
      });
      expect(
        transition.updates
          .filter(({ entered }) => entered)
          .map(({ entered }) => entered?.file),
      ).toEqual(['R_001.eex', 'R_150.eex']);

      expect(await restored.session.restoreCheckpoint(r150.body)).toBe(
        metadata.playTime,
      );
      expect(restored.updates[0]).toMatchObject({
        phase: { kind: 'running', location: { file: 'R_150.eex', scene: 0 } },
        entered: { file: 'R_150.eex', scene: 0 },
        restored: {
          chapterTitle: metadata.chapterTitle,
          playTime: metadata.playTime,
        },
      });
      expect(restored.updates.filter(({ entered }) => entered)).toHaveLength(1);
      const recaptured = payload(restored.entries.get('R_150.eex')!.body);
      expect(recaptured.summary).toEqual(payload(r150.body).summary);
      expect(recaptured.memory).toEqual(payload(r150.body).memory);
      expect(recaptured.random).toEqual(payload(r150.body).random);
      const resumed = await restored.reach(isChoice);
      expect(resumed).toMatchObject({
        pending: { request: choice.pending.request },
      });
      expect(
        restored.session.reply({
          ...choice.pending.token,
          kind: 'input',
          payload: { kind: 'choice', selected: [0] },
        }),
      ).toBe(false);
      const waiting = restored.latest();
      for (const corrupt of [
        (saved: ReturnType<typeof payload>) => {
          saved.checkpoint.cursor.nextWaitId = 2;
        },
        (saved: ReturnType<typeof payload>) => {
          saved.checkpoint.stage.extra = true;
        },
      ]) {
        const envelope = JSON.parse(r150.body);
        const saved = payload(r150.body);
        corrupt(saved);
        envelope.payload = JSON.stringify(saved);
        envelope.checksum = checksum(envelope.payload);
        await expect(
          restored.session.restoreCheckpoint(JSON.stringify(envelope)),
        ).rejects.toThrow('Invalid campaign entry checkpoint');
        expect(restored.latest()).toBe(waiting);
      }
    } finally {
      original.session.returnToTitle();
      transition.session.returnToTitle();
      restored.session.returnToTitle();
    }
  },
  20_000,
);

it.skipIf(!installed)(
  'cold-restores the opening choice and R_107 camp checkpoints',
  async () => {
    const pack = await openPackage();
    const original = runtime(pack);
    const dialogue = runtime(pack);
    const permanent = new PermanentRecord();
    const restored = runtime(pack, permanent);
    const camp = runtime(pack);
    try {
      await original.session.newGame();
      const page = await original.reach(
        (phase) =>
          phase.kind === 'waiting' &&
          phase.pending.continuation?.kind === 'dialogue',
      );
      if (page.kind !== 'waiting') throw new Error('Missing opening dialogue');
      const dialogueSave = original.session.captureCheckpoint(metadata)!;
      expect(await dialogue.session.restoreCheckpoint(dialogueSave.body)).toBe(
        metadata.playTime,
      );
      expect(dialogue.latest()?.phase).toMatchObject({
        kind: 'waiting',
        pending: {
          request: page.pending.request,
          continuation: page.pending.continuation,
        },
      });
      const choice = await dialogue.reach(isChoice);
      expect(isChoice(choice) && choice.location.file).toBe('R_150.eex');
      if (!isChoice(choice)) throw new Error('Missing opening choice');
      const save = dialogue.session.captureCheckpoint(metadata)!;
      expect(save).toBeDefined();
      permanent.write(0, 1);
      expect(await restored.session.restoreCheckpoint(save.body)).toBe(
        metadata.playTime,
      );
      expect(permanent.read(0)).toBe(1);
      expect(restored.updates).toHaveLength(1);
      const opening = restored.latest()!;
      const pending = opening.phase.kind === 'waiting' && opening.phase.pending;
      expect(pending).toMatchObject({ request: choice.pending.request });
      expect(opening.generation).toBeGreaterThan(
        choice.pending.token.generation,
      );
      expect(opening.effects.map(({ kind }) => kind)).not.toContain(
        'story-movement',
      );
      expect(
        restored.session.reply({
          ...choice.pending.token,
          kind: 'input',
          payload: { kind: 'choice', selected: [0] },
        }),
      ).toBe(false);
      expect(
        payload(restored.session.captureCheckpoint(metadata)!.body).memory,
      ).toEqual(payload(save.body).memory);

      const envelope = JSON.parse(save.body);
      const malformed = payload(save.body);
      malformed.checkpoint.cursor.pending.continuation = {
        kind: 'multi-choice',
      };
      envelope.payload = JSON.stringify(malformed);
      envelope.checksum = checksum(envelope.payload);
      const openingData = restored.windows();
      await expect(
        restored.session.restoreCheckpoint(JSON.stringify(envelope)),
      ).rejects.toThrow('invalid checkpoint continuation');
      expect(restored.latest()).toBe(opening);
      expect(restored.windows()).toBe(openingData);
      expect(restored.updates).toHaveLength(1);

      await restored.reach(
        (phase) => phase.kind === 'idle' && phase.location.file === 'R_107.eex',
      );
      expect(
        restored.updates.some(
          ({ accepted }) =>
            accepted?.request.kind === 'input' &&
            accepted.request.payload.kind === 'grant',
        ),
      ).toBe(false);
      const citySave = restored.session.captureCheckpoint(metadata)!;
      expect(await camp.session.restoreCheckpoint(citySave.body)).toBe(
        metadata.playTime,
      );
      const city = camp.latest()!;
      expect(city).toMatchObject({
        phase: { kind: 'idle', location: { file: 'R_107.eex', scene: 3 } },
        entered: { file: 'R_107.eex' },
      });
      expect(city.effects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'story-actor' }),
          expect.objectContaining({
            kind: 'background',
            resource: expect.any(String),
          }),
          { kind: 'menu', visible: true, buttons: true },
          expect.objectContaining({ kind: 'audio', channel: 'bgm' }),
        ]),
      );
      expect(camp.updates).toHaveLength(1);
      const savedCity = payload(citySave.body);
      const recapturedCity = payload(
        camp.session.captureCheckpoint(metadata)!.body,
      );
      expect(recapturedCity.memory).toEqual(savedCity.memory);
      expect(recapturedCity.random).toEqual(savedCity.random);
      expect(recapturedCity.checkpoint.stage).toEqual(
        savedCity.checkpoint.stage,
      );
      expect(camp.session.poll(restored.latest()!.generation)).toBe(false);
      expect(camp.session.poll(city.generation)).toBe(true);
      await camp.reach((phase) => phase.kind === 'idle');
      const party = camp.session.openParty(city.generation);
      expect(party?.consumables).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 171, count: 2 }),
        ]),
      );
    } finally {
      original.session.returnToTitle();
      dialogue.session.returnToTitle();
      restored.session.returnToTitle();
      camp.session.returnToTitle();
    }
  },
  20_000,
);

it.skipIf(!installed)(
  'autosaves and restores a real campaign input boundary with its saved play time',
  async () => {
    const pack = await openPackage();
    const slots = new Map<number, EncodedCampaignSave>();
    const startupTime = Date.parse(metadata.savedAt);
    let now = startupTime;
    const storage = {
      async read(slot: number) {
        return slots.get(slot);
      },
      async replace(slot: number, save: EncodedCampaignSave) {
        slots.set(slot, save);
      },
      async list() {
        return Array.from(slots, ([slot, save]) => ({
          slot,
          ...decodeCampaignSaveSummary(save.summary),
        })).sort((first, second) => first.slot - second.slot);
      },
      async clearAutosave() {
        slots.delete(AUTOSAVE_SLOT);
      },
    };
    const options = { clock: { now: () => now, every: () => () => {} } };
    function setup(saveEnabled: boolean) {
      const content = {
        async read(key: string) {
          const bytes = await pack.read(key);
          if (key === 'data/exe_image.bin')
            bytes[0x500fff - IMAGE_BASE] = Number(saveEnabled);
          return bytes;
        },
      };
      const mounted = runtime(content, undefined, [], (update) =>
        controller.observe(update),
      );
      const controller = new CampaignSaveController(
        mounted.session,
        storage,
        options,
      );
      return { ...mounted, controller };
    }

    const original = setup(false);
    const cold = setup(true);
    try {
      await original.session.newGame();
      const entry = slots.get(AUTOSAVE_SLOT)!;
      expect(payload(entry.body).checkpoint.stage).toEqual({ kind: 'entry' });
      now += 9000;
      const choice = await original.reach(isChoice);
      if (!isChoice(choice)) throw new Error('Missing opening choice');
      expect(choice).toMatchObject({ location: { file: 'R_150.eex' } });
      expect(await original.controller.saveManual(0)).toEqual({
        kind: 'unavailable',
      });
      expect(await original.controller.flush()).toEqual({ kind: 'saved' });
      const choiceSave = slots.get(AUTOSAVE_SLOT)!;
      const { body } = choiceSave;
      const saved = CampaignSave.decode(body);
      expect(saved.playTime).toBe(9);
      expect(payload(body).checkpoint).toMatchObject({
        cursor: {
          pending: { request: { kind: 'input', payload: { kind: 'choice' } } },
        },
      });
      const isCamp = (phase: Update['phase']) =>
        phase.kind === 'idle' && phase.location.file === 'R_107.eex';
      await original.reach(isCamp);
      expect(await original.controller.saveManual(0)).toEqual({
        kind: 'disabled',
      });
      original.session.returnToTitle();
      await original.controller.dispose();
      slots.set(AUTOSAVE_SLOT, choiceSave);

      now += 100_000;
      expect(await cold.controller.load(AUTOSAVE_SLOT)).toEqual({
        kind: 'loaded',
        playTime: 9,
      });
      expect(cold.latest()).toMatchObject({
        entered: { file: 'R_150.eex' },
        phase: {
          kind: 'waiting',
          pending: { request: choice.pending.request },
        },
        restored: { playTime: 9 },
      });
      await cold.controller.flush();
      const resumed = CampaignSave.decode(slots.get(AUTOSAVE_SLOT)!.body);
      expect(resumed.playTime).toBe(9);
      expect(resumed.summary.savedAt).toBe(new Date(now).toISOString());

      now += 6000;
      await cold.reach(isCamp);
      expect(await cold.controller.saveManual(0)).toEqual({ kind: 'saved' });
      expect(CampaignSave.decode(slots.get(0)!.body).playTime).toBe(15);
      expect(await cold.controller.list()).toMatchObject({
        kind: 'listed',
        slots: [
          { slot: AUTOSAVE_SLOT, scenario: 214 },
          { slot: 0, scenario: 214 },
        ],
      });
    } finally {
      original.session.returnToTitle();
      cold.session.returnToTitle();
      await Promise.all([
        original.controller.dispose(),
        cold.controller.dispose(),
      ]);
    }
  },
  20_000,
);
