import { expect, it } from 'vitest';
import {
  PLAYER_RECORD_KEY,
  WebPlayerRecord,
} from '../../../assets/scripts/adapters/xingai/storage/player-record';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import type { EexInvocation } from '../../../assets/scripts/core/xingai/eex/machine/host';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { defaultSettings } from '../../../assets/scripts/core/xingai/state/records/settings';
import {
  resetBattleOverview,
  type BattleOverviewState,
} from '../../../assets/scripts/presentation/xingai/battle/layout';

function storage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  let writable = true;
  return {
    values,
    failWrites: () => {
      writable = false;
    },
    allowWrites: () => {
      writable = true;
    },
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (!writable) throw new Error('quota');
      values.set(key, value);
    },
  };
}

function campaign(player: WebPlayerRecord) {
  return new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
    permanent: player.record,
  });
}

it.each([
  [0x1f, true],
  [0x17, false],
])(
  'initializes the battle overview from restored settings %#',
  (bits, open) => {
    const source = campaign(new WebPlayerRecord(() => storage()));
    source.settings.apply({ ...defaultSettings(), bits });
    const restored = campaign(new WebPlayerRecord(() => storage()));
    restored.memory.restore(source.memory.snapshot());
    const map = { id: 112, width: 24, height: 20, imageKey: 'fixture' };
    const overview: BattleOverviewState = {
      map,
      open: !open,
      position: { x: 12, y: 40 },
    };
    resetBattleOverview(overview, map, restored.settings.read().bits);
    expect(overview).toEqual({ map, open, position: undefined });
  },
);

it('migrates emblem bits once and gives the versioned record precedence', () => {
  const web = storage({
    'xingai.ending-emblems': '5',
    'xingai.save.1': 'untouched',
  });
  const player = new WebPlayerRecord(() => web);
  expect(player.record.endings).toBe(5);
  expect(player.record.readSettings()).toEqual(defaultSettings());
  expect(JSON.parse(web.getItem(PLAYER_RECORD_KEY)!)).toMatchObject({
    version: 1,
  });
  web.values.set('xingai.ending-emblems', '7');
  expect(new WebPlayerRecord(() => web).record.endings).toBe(5);
  expect(web.getItem('xingai.save.1')).toBe('untouched');
});

it('keeps legacy data and live progress through quota failures, then persists the complete snapshot', () => {
  const web = storage({ 'xingai.ending-emblems': '1' });
  web.failWrites();
  const player = new WebPlayerRecord(() => web);
  const state = campaign(player);
  expect(player.status).toBe('write-failed');
  expect(player.record.endings).toBe(1);
  expect(web.getItem(PLAYER_RECORD_KEY)).toBeNull();
  state.gold = 456;
  state.settings.apply({ ...state.settings.read(), volume: 36 });
  expect(state.settings.read().volume).toBe(36);
  expect(state.gold).toBe(456);
  expect(web.getItem('xingai.ending-emblems')).toBe('1');
  web.allowWrites();
  player.record.write(1, 1);
  const reopened = new WebPlayerRecord(() => web);
  expect(player.status).toBe('ready');
  expect(reopened.record.endings).toBe(3);
  expect(reopened.record.readSettings().volume).toBe(36);

  const saved = web.getItem(PLAYER_RECORD_KEY);
  web.failWrites();
  player.record.write(2, 1);
  expect(player.record.endings).toBe(7);
  expect(web.getItem(PLAYER_RECORD_KEY)).toBe(saved);
});

it.each(['{', '{"version":2}', '{"version":1,"bytes":[1]}'])(
  'keeps malformed or unsupported storage intact (%s)',
  (current) => {
    const web = storage({
      [PLAYER_RECORD_KEY]: current,
      'xingai.ending-emblems': '7',
    });
    const player = new WebPlayerRecord(() => web);
    expect(player.status).toBe('read-failed');
    expect(player.record.endings).toBe(0);
    player.record.write(2, 1);
    expect(player.record.endings).toBe(4);
    expect(web.getItem(PLAYER_RECORD_KEY)).toBe(current);
  },
);

it('starts in memory when browser storage access throws', () => {
  const player = new WebPlayerRecord(() => {
    throw new Error('blocked');
  });
  const state = campaign(player);
  state.settings.apply({ ...state.settings.read(), textSpeed: 2 });
  expect(state.settings.read().textSpeed).toBe(2);
  expect(player.status).toBe('read-failed');
});

it('shares all settings, clears only campaign data on New Game, and resets settings separately', () => {
  const web = storage();
  const player = new WebPlayerRecord(() => web);
  const initial = defaultSettings();
  const settings = {
    ...initial,
    bits: 3,
    textSpeed: 2,
    moveSpeed: 0,
    volume: 65,
    pattern: 4,
    acceleration: 2,
    displayOptions: initial.displayOptions.map((_, index) => index % 2),
  };
  player.record.applySettings(settings);
  const state = campaign(player);
  expect(state.settings.read()).toEqual(settings);
  state.gold = 777;
  state.variables.setFlag(645, true);
  player.record.write(2, 1);
  player.record.write(0x1c, 1);
  state.newGame();
  expect(state.gold).toBe(0);
  expect(state.variables.flag(645)).toBe(false);
  expect(state.settings.read()).toEqual(settings);
  expect(player.record.endings).toBe(4);
  expect(player.record.read(0x1c)).toBe(1);
  const reopened = new WebPlayerRecord(() => web);
  expect(campaign(reopened).settings.read()).toEqual(settings);
  expect(() => state.settings.apply({ ...settings, volume: 101 })).toThrow();
  expect(state.settings.read()).toEqual(settings);
  expect(player.record.readSettings()).toEqual(settings);
  state.settings.apply(defaultSettings());
  const reset = new WebPlayerRecord(() => web);
  expect(reset.record.readSettings()).toEqual(defaultSettings());
  expect(reset.record.endings).toBe(4);
  expect(reset.record.read(0x1c)).toBe(1);
});

it('records acknowledged collectible grants and excludes cancelled and ordinary grants', () => {
  const web = storage();
  const player = new WebPlayerRecord(() => web);
  const state = campaign(player);
  const items = [
    {
      id: 12,
      name: 'Collectible',
      category_code: 0,
      treasure: true,
      unk_18: 1,
    },
    { id: 13, name: 'Ordinary', category_code: 0, treasure: false, unk_18: 0 },
  ];
  const host = createCommonEexHost({ items });
  const grant = (id: number) => {
    const instruction = {
      op: 0x3d,
      name: 'get_item',
      args: [id, 1, 0xffff],
      off: 22,
    };
    const invocation: EexInvocation = {
      instruction,
      site: {
        file: 'R_001.eex',
        scenarioIndex: 2,
        scenarioKind: 'story',
        activeScene: 0,
        scene: 0,
        section: 0,
        pc: 0,
        block: 'body',
        depth: 0,
        offset: 22,
        opcode: 0x3d,
        operation: 'get_item',
      },
    };
    const handler = host.handler(instruction)!;
    const result = handler.execute(state, invocation);
    if (result.kind !== 'wait')
      throw new Error('Expected item acknowledgement');
    const token = { generation: 1, waitId: 1 };
    return () =>
      handler.resume?.(
        state,
        invocation,
        { ...result, token },
        { ...token, kind: 'input', payload: { kind: 'ack' } },
      );
  };
  const accept = grant(12);
  expect(web.getItem(PLAYER_RECORD_KEY)).toBeNull();
  expect(player.record.read(0x1c)).toBe(0);
  grant(13)();
  expect(player.record.read(0x1d)).toBe(0);
  expect(accept()?.kind).toBe('complete');
  const reopened = new WebPlayerRecord(() => web);
  expect(reopened.record.read(0x1c)).toBe(1);
  expect(campaign(reopened).inventory.entries()).toEqual([]);
});
