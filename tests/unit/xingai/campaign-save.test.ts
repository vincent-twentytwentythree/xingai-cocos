import { describe, expect, it } from 'vitest';
import type { EexDocument } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import {
  EexMachine,
  type EexCursor,
} from '../../../assets/scripts/core/xingai/eex/machine/machine';
import { checksum } from '../../../assets/scripts/core/xingai/save/bytes';
import {
  CampaignSave,
  decodeCampaignSaveSummary,
  encodeCampaignSave,
} from '../../../assets/scripts/core/xingai/save/campaign-slot';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  HEAP_BASE,
  IMAGE_BASE,
  IMAGE_END,
  IMAGE_SIZE,
  MAP_BUFFER,
  PAGE_SIZE,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { PermanentRecord } from '../../../assets/scripts/core/xingai/state/records/settings';

interface Protocol {
  effect: never;
  effectReply: never;
  input: { kind: 'choice' };
  inputReply: number;
  continuation: { bonus: number };
  transition: never;
}

const savedAt = '2026-12-25T12:34:56.000Z';
const chapterTitle = '序章';
const playTime = 23.5;
const generation = 7;
const memoryChange = 0x500c41;

function campaign(permanent?: PermanentRecord, personIds: number[] = []) {
  return new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: personIds.map((id) => ({
      id,
      name: 'Hero',
      face: 2,
      army: 0xff,
      hp: 20,
      mp: 2,
      level: 1,
      exp: 0,
      class: 0,
      attack: 5,
      defense: 6,
      spirit: 7,
      agility: 8,
      morale: 9,
      weapon: null,
      armor: null,
      accessory: null,
    })),
    shops: [],
    permanent,
  });
}

function machine(kind: 'story' | 'battle', scenario: number) {
  const id = kind === 'story' ? 'R_001' : 'S_001';
  const end = { op: 0, name: 'end', off: 120, args: [] };
  const document: EexDocument = {
    id,
    file: `${id}.eex`,
    kind,
    scenario_index: scenario,
    version: [1, 2],
    tlv: [],
    scenes: [
      {
        index: 0,
        offset: 0,
        sections: [
          {
            index: 0,
            offset: 0,
            title: null,
            body_off: 100,
            body_end: 122,
            conditions: [{ ...end, off: 90 }],
            body: [{ op: 0x16, name: 'message', args: [], off: 100 }, end],
          },
        ],
      },
    ],
  };
  return new EexMachine<CampaignState, Protocol>(document, {
    handler: () => ({
      execute: () => ({
        kind: 'wait',
        request: { kind: 'input', payload: { kind: 'choice' } },
        continuation: { bonus: 9 },
      }),
      resume(state, _invocation, pending, reply) {
        if (reply.kind === 'input')
          state.gold += (pending.continuation?.bonus ?? 0) + reply.payload;
        return { kind: 'complete' };
      },
    }),
  });
}

function openingSave(state = campaign()) {
  return encodeCampaignSave(state, {
    savedAt,
    chapterTitle,
    playTime,
    checkpoint: {
      kind: 'story',
      cursor: machine('story', 0).start(generation),
      stage: {},
    },
  });
}

interface FixturePayload {
  summary: { scenario: number };
  random: { seed: number; ordinal: number };
  party?: unknown;
  memory: {
    ranges: string[];
    heap: string;
    pages: [number, string][];
    imageChanges: [number, number, string][];
  };
}

function rewrite(body: string, change: (payload: FixturePayload) => void) {
  const envelope = JSON.parse(body) as { payload: string; checksum: string };
  const payload = JSON.parse(envelope.payload) as FixturePayload;
  change(payload);
  envelope.payload = JSON.stringify(payload);
  envelope.checksum = checksum(envelope.payload);
  return JSON.stringify(envelope);
}

describe('campaign slot format', () => {
  it.each([
    {
      kind: 'story',
      scenario: 2,
      stage: { actors: [[1, 8, 2, 3, 0, 0]], bgm: 1, toolbar: true },
    },
    {
      kind: 'battle',
      scenario: 3,
      stage: {
        map: 4,
        eventSlots: { 6: 10 },
        terrainChanges: [[2, 3, 1]],
        phase: 'player',
      },
    },
  ] as const)(
    'cold-restores $kind memory, pending input and RNG progress',
    ({ kind, scenario, stage }) => {
      const live = campaign();
      live.permanent.write(0, 1);
      live.scenario = scenario;
      live.gold = 1234;
      live.setMembership(12, 0);
      expect(live.inventory.put(17, 2, 4)).toBe(true);
      live.variables.setEv(22, -7);
      live.variables.setPt(9, MAP_BUFFER);
      live.variables.setFlag(208, true);
      live.unit(0).hp = 41;
      live.memory.w32(MAP_BUFFER + PAGE_SIZE - 1, 0x11223344);
      live.memory.w16(IMAGE_END - 1, 0x6655);
      live.memory.w8(memoryChange, 0xab);
      live.random.seed = 97;
      live.random.draw(100, 'before checkpoint');

      const originalMachine = machine(kind, scenario);
      const wait = originalMachine.advance(
        live,
        originalMachine.start(generation),
        { generation },
      );
      expect(wait.kind).toBe('wait');
      if (wait.kind !== 'wait') throw new Error('Expected a pending choice');
      const encoded = encodeCampaignSave(live, {
        savedAt,
        chapterTitle,
        playTime,
        checkpoint: { kind, cursor: wait.cursor, stage },
      });
      const summary = decodeCampaignSaveSummary(encoded.summary);
      expect(summary).toEqual({ version: 1, savedAt, chapterTitle, scenario });
      const reply = {
        ...wait.pending.token,
        kind: 'input',
        payload: 6,
      } as const;
      const expected = originalMachine.advance(live, wait.cursor, {
        generation,
        reply,
      });
      const nextRandom = live.random.draw(100, 'after checkpoint');

      const permanent = new PermanentRecord();
      permanent.write(2, 1);
      const permanentBefore = permanent.playerSnapshot();
      const restored = campaign(permanent);
      const other = campaign(permanent);
      other.gold = 55;
      const decoded = CampaignSave.decode(encoded.body);
      expect(decoded.summary).toEqual(summary);
      expect(decoded.playTime).toBe(playTime);
      const coldMachine = machine(kind, scenario);
      const cursor = decoded.restore(restored, (checkpoint, info) => {
        expect(info).toEqual(summary);
        expect(checkpoint.kind).toBe(kind);
        expect(checkpoint.stage).toEqual(stage);
        const candidate = checkpoint.cursor as EexCursor<Protocol>;
        expect(candidate.id).toBe(coldMachine.document.id);
        expect(candidate).toEqual(wait.cursor);
        return candidate;
      });

      expect(restored.scenario).toBe(scenario);
      expect(restored.variables.evSigned(22)).toBe(-7);
      expect(restored.variables.pt(9)).toBe(MAP_BUFFER);
      expect(restored.variables.flag(208)).toBe(true);
      expect(restored.person(12).army).toBe(0);
      expect(restored.unit(0).hp).toBe(41);
      expect(restored.inventory.at(0)).toEqual({
        slot: 0,
        id: 17,
        level: 2,
        exp: 4,
      });
      expect(restored.memory.r32(MAP_BUFFER + PAGE_SIZE - 1)).toBe(0x11223344);
      expect(restored.memory.r16(IMAGE_END - 1)).toBe(0x6655);
      expect(restored.memory.r8(memoryChange)).toBe(0xab);
      expect(
        coldMachine.advance(restored, cursor, { generation, reply }),
      ).toEqual(expected);
      expect(restored.gold).toBe(live.gold);
      expect(restored.random.draw(100, 'after checkpoint')).toBe(nextRandom);
      expect(restored.random.snapshot()).toEqual(live.random.snapshot());
      expect(other.gold).toBe(55);
      expect(other.memory.r8(memoryChange)).toBe(0);
      expect(permanent.playerSnapshot()).toEqual(permanentBefore);
    },
  );

  it('resets transient battle bytes on entry, including older v1 autosaves', () => {
    const live = campaign();
    const aiPass = 0x500c47;
    live.memory.w8(aiPass, 2);
    live.gold = 47000;
    const save = encodeCampaignSave(live, {
      savedAt,
      chapterTitle,
      playTime,
      checkpoint: {
        kind: 'story',
        cursor: machine('story', 0).start(generation),
        stage: { kind: 'entry' },
      },
    });
    const legacy = rewrite(save.body, (payload) => {
      expect(payload.memory.imageChanges).toEqual([]);
      payload.memory.imageChanges = [[aiPass, 1, 'Ag==']];
    });
    for (const body of [save.body, legacy]) {
      const restored = campaign();
      restored.memory.w8(aiPass, 1);
      CampaignSave.decode(body).restore(restored, () => undefined);
      expect(restored.memory.r8(aiPass)).toBe(0);
      expect(restored.gold).toBe(47000);
    }
    expect(live.memory.r8(aiPass)).toBe(2);
  });

  it('round-trips the chronological party independently of membership bytes', () => {
    const personIds = [2, 7, 9, 12];
    const live = campaign(undefined, personIds);
    live.joinParty(9);
    live.joinParty(2);
    live.joinParty(7);
    live.setMembership(2, 0xff);
    live.setMembership(12, 0);
    const save = openingSave(live);
    const restored = campaign(undefined, personIds);
    restored.joinParty(12);
    CampaignSave.decode(save.body).restore(restored, () => undefined);
    expect(restored.party).toEqual([9, 2, 7]);
    expect(restored.partyIds()).toEqual([7, 9, 12]);
    expect(openingSave(restored)).toEqual(save);

    const legacy = rewrite(save.body, (payload) => delete payload.party);
    CampaignSave.decode(legacy).restore(restored, () => undefined);
    expect(restored.party).toEqual([7, 9, 12]);
    expect(restored.partyIds()).toEqual([7, 9, 12]);
    expect(restored.memory.snapshot(true)).toEqual(live.memory.snapshot(true));

    const empty = rewrite(save.body, (payload) => (payload.party = []));
    CampaignSave.decode(empty).restore(restored, () => undefined);
    expect(restored.party).toEqual([]);
    expect(restored.partyIds()).toEqual([7, 9, 12]);
  });

  it.each(
    [null, {}, [2, 2], [-1], [1024], [2.5], ['2']].map((party) => [party]),
  )('rejects invalid party data %j', (party) => {
    const { body } = openingSave();
    const invalid = rewrite(body, (payload) => (payload.party = party));
    expect(() => CampaignSave.decode(invalid)).toThrow(/party/);
  });

  it('rejects malformed, corrupted and unsupported slots', () => {
    const { body, summary } = openingSave();
    expect(() => CampaignSave.decode(body.slice(0, -1))).toThrow();
    expect(() => CampaignSave.decode(body.replace('序章', '改章'))).toThrow(
      /checksum/,
    );
    for (const version of [-1, 0, 2]) {
      expect(() =>
        CampaignSave.decode(
          body.replace('"version":1', `"version":${version}`),
        ),
      ).toThrow(/version/);
      expect(() =>
        decodeCampaignSaveSummary(
          summary.replace('"version":1', `"version":${version}`),
        ),
      ).toThrow(/version/);
    }
    for (const [edit, error] of [
      [
        (payload) => {
          payload.memory.ranges.pop();
        },
        /ranges/,
      ],
      [
        (payload) => {
          payload.memory.heap = 'AAAA';
        },
        /length/,
      ],
      [
        (payload) => {
          payload.memory.heap = '$' + payload.memory.heap.slice(1);
        },
        /base64/,
      ],
      [
        (payload) => {
          payload.memory.heap = payload.memory.heap.replace(/A=$/, 'B=');
        },
        /padding/,
      ],
      [
        (payload) => {
          payload.memory.pages = [[MAP_BUFFER / PAGE_SIZE, 'AAAA']];
        },
        /length/,
      ],
      [
        (payload) => {
          payload.memory.pages = [[IMAGE_BASE / PAGE_SIZE, '']];
        },
        /page index/,
      ],
      [
        (payload) => {
          payload.memory.pages = [[-1, '']];
        },
        /page index/,
      ],
      [
        (payload) => {
          payload.memory.pages = [[HEAP_BASE / PAGE_SIZE, '']];
        },
        /page index/,
      ],
      [
        (payload) => {
          payload.memory.pages = [[0x100000, '']];
        },
        /page index/,
      ],
      [
        (payload) => {
          payload.memory.pages = [
            [0, 'A'.repeat(5462) + '=='],
            [0, ''],
          ];
        },
        /page index/,
      ],
      [
        (payload) => {
          payload.memory.imageChanges = [[IMAGE_END, 1, 'AA==']];
        },
        /change range/,
      ],
      [
        (payload) => {
          payload.memory.imageChanges = [
            [IMAGE_BASE, 1, 'AA=='],
            [IMAGE_BASE, 1, 'AA=='],
          ];
        },
        /change range/,
      ],
      [
        (payload) => {
          payload.random.ordinal = -1;
        },
        /ordinal/,
      ],
      [
        (payload) => {
          payload.random.seed = 1;
        },
        /seed does not match/,
      ],
      [
        (payload) => {
          payload.summary.scenario = 300;
        },
        /scenario does not match/,
      ],
    ] satisfies [(payload: FixturePayload) => void, RegExp][]) {
      expect(() => CampaignSave.decode(rewrite(body, edit))).toThrow(error);
    }
  });

  it('checks continuation before touching the target campaign', () => {
    const decoded = CampaignSave.decode(openingSave().body);
    const target = campaign();
    target.gold = 123;
    target.random.seed = 3;
    target.random.draw(100, 'target');
    const random = target.random.snapshot();
    expect(() =>
      decoded.restore(target, () => {
        throw new Error('Invalid stage cursor');
      }),
    ).toThrow('Invalid stage cursor');
    expect(target.gold).toBe(123);
    expect(target.random.snapshot()).toEqual(random);
  });

  it('rejects executable stage fields without invoking them', () => {
    const stage = {
      get actor() {
        throw new Error('Getter was invoked');
      },
    };
    expect(() =>
      encodeCampaignSave(campaign(), {
        savedAt,
        chapterTitle,
        playTime,
        checkpoint: {
          kind: 'story',
          cursor: machine('story', 0).start(generation),
          stage,
        },
      }),
    ).toThrow('Invalid save checkpoint field');
  });
});
