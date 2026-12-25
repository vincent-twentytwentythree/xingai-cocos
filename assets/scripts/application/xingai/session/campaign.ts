import {
  battleReplayPrompt,
  battleReplayTransition,
  createBattleHost,
} from '../../../core/xingai/battle/host';
import { PhysicalBattleAi } from '../../../core/xingai/battle/ai/physical';
import type { BattleSkillTable } from '../../../core/xingai/battle/rules/skills';
import type { StrategyRecord } from '../../../core/xingai/battle/rules/strategies';
import type {
  BattleFamily,
  DeploymentRules,
} from '../../../core/xingai/battle/map/deployment';
import { BATTLE_MAP_INDEX } from '../../../core/xingai/battle/map/map';
import { BattleEventCheckpoint } from '../../../core/xingai/battle/turns/player';
import {
  BattleTurnPhases,
  type BattleAiDecisionPort,
} from '../../../core/xingai/battle/turns/phases';
import { decodeEex } from '../../../core/xingai/eex/decode/decode';
import { readEexHistory } from '../../../core/xingai/eex/handlers/text';
import { createCommonEexHost } from '../../../core/xingai/eex/handlers/common';
import type {
  EexClass,
  EexItem,
} from '../../../core/xingai/eex/handlers/party';
import type { CommonEexProtocol } from '../../../core/xingai/eex/handlers/protocol';
import type { EexHost } from '../../../core/xingai/eex/machine/host';
import { EexMachine } from '../../../core/xingai/eex/machine/machine';
import {
  CampaignState,
  type CampaignData,
} from '../../../core/xingai/state/records/campaign';
import { ContentError, type ContentSource } from '../content';
import {
  XingaiSession,
  type SessionUpdate,
  type SortieOptions,
} from './session';

import { createStoryHost } from '../../../core/xingai/story/host';
import { CampaignParty, SortieOrder } from '../../../core/xingai/story/party';
import { StoryStage } from '../../../core/xingai/story/stage';
import {
  CampaignTrade,
  type TradeMode,
} from '../../../core/xingai/story/trade';
import {
  levelUpPerson,
  recomputePersonAbilities,
  type ClassGrowth,
} from '../../../core/xingai/state/records/growth';
import { PERSON_COUNT } from '../../../core/xingai/state/memory/layout';
import {
  GS,
  NO_ITEM,
  NO_PERSON,
  SORTIE_LIST,
  SORTIE_PENDING,
} from '../../../core/xingai/state/records/layout';
import { storyPictures, type StoryPictures } from './story-grid';

const paths = {
  image: 'data/exe_image.bin',
  gbk: 'data/gbk.bin',
  people: 'data/persons.json',
  shops: 'data/shops.json',
  items: 'data/items.json',
  classes: 'data/classes.json',
  families: 'data/class_families.json',
  skills: 'data/skills.json',
  strategies: 'data/strategies.json',
} as const;

async function readJson(content: ContentSource, key: string): Promise<unknown> {
  const bytes = await content.read(key);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new ContentError(
      'corrupt-shard',
      key,
      undefined,
      'invalid UTF-8 JSON payload',
      cause,
    );
  }
}

async function readRows<T>(content: ContentSource, key: string): Promise<T[]> {
  const rows = await readJson(content, key);
  if (!Array.isArray(rows)) {
    throw new ContentError(
      'corrupt-shard',
      key,
      undefined,
      'expected a table array',
    );
  }
  return rows;
}

function scenarioId(index: number): string {
  return `${index % 2 === 0 ? 'R' : 'S'}_${String(Math.floor(index / 2)).padStart(3, '0')}`;
}

function sortieOptions(state: CampaignState): SortieOptions {
  const excluded = new Set<number>();
  const forced = new Set<number>();
  for (let slot = 0; slot < 20; ++slot) {
    excluded.add(state.sortiePerson('excluded', slot));
    const person = state.sortiePerson('forced', slot);
    if (person !== 0 && state.isMember(person)) forced.add(person);
  }
  const locked = excluded.has(0)
    ? Array.from(forced)
    : [0].concat(Array.from(forced));
  const candidates = locked.slice();
  const limit = Math.max(state.sortieMax, locked.length);
  if (limit === locked.length)
    return {
      candidates,
      locked,
      minimum: locked.length,
      maximum: locked.length,
    };
  for (
    let person = 0;
    person < PERSON_COUNT && candidates.length < 30;
    ++person
  ) {
    if (
      !excluded.has(person) &&
      !candidates.includes(person) &&
      state.person(person).army !== NO_ITEM
    )
      candidates.push(person);
  }
  const maximum = Math.max(
    locked.length,
    Math.min(limit || 20, 20, candidates.length),
  );
  const minimum = Math.max(1, locked.length, Math.floor((maximum * 2) / 3));
  return { candidates, locked, minimum, maximum };
}

/** Assemble the common EEX host and campaign lifetime from the imported package. */
export interface CampaignWindowData {
  portrait(id: number): {
    name: string;
    resource?: string;
    largeResource?: string;
  };
  sortiePerson(id: number): {
    name: string;
    level: number;
    className: string;
    sprite: string;
  };
  tradeEnabled(mode: TradeMode): boolean;
  equipmentEnabled(): boolean;
  itemName(id: number): string;
  history(): readonly string[];
  labels(): { title: string; place: string };
  color(index: number): string;
  textSpeed(): number;
  setTextSpeed(speed: number): void;
  clickMode(): boolean;
  setClickMode(click: boolean): void;
}

export function createCampaignSession(
  content: ContentSource,
  publish: (
    update: SessionUpdate<CommonEexProtocol>,
    data?: CampaignWindowData,
  ) => void,
  ai: BattleAiDecisionPort = new PhysicalBattleAi(),
): XingaiSession<CampaignState, CommonEexProtocol> {
  const hosts = new WeakMap<
    CampaignState,
    EexHost<CampaignState, CommonEexProtocol>
  >();
  const trades = new WeakMap<CampaignState, CampaignTrade>();
  const battleRecords = new WeakMap<
    CampaignState,
    Omit<DeploymentRules, 'families'>
  >();
  const parties = new WeakMap<
    CampaignState,
    (enabled: boolean) => CampaignParty
  >();
  const sortieOrder = new SortieOrder();
  let windowData: CampaignWindowData | undefined;
  let toolbarVisible = false;
  const tradeEnabled = (state: CampaignState, mode: TradeMode) =>
    toolbarVisible &&
    (state.variables.ev(4032) & (mode === 'sell' ? 1 : 2)) === 0;
  const equipmentEnabled = (state: CampaignState) =>
    toolbarVisible && (state.variables.ev(4032) & 4) === 0;
  let pictures: Promise<StoryPictures> | undefined;
  const backgroundIndex = 'gfx/backgrounds/index.json';
  function loadPictures() {
    return (pictures ??= readJson(content, backgroundIndex)
      .then((json) => storyPictures(content, json))
      .catch((cause: unknown) => {
        pictures = undefined;
        throw cause;
      }));
  }
  return new XingaiSession<CampaignState, CommonEexProtocol>({
    async newCampaign() {
      const [image, gbk, people, shops, items, classes] = await Promise.all([
        content.read(paths.image),
        content.read(paths.gbk),
        readRows<CampaignData['people'][number]>(content, paths.people),
        readRows<CampaignData['shops'][number]>(content, paths.shops),
        readRows<EexItem>(content, paths.items),
        readRows<EexClass & { growth?: ClassGrowth; name: string }>(
          content,
          paths.classes,
        ),
      ]);
      const state = new CampaignState({ image, gbk, people, shops });
      const classesById = new Map(classes.map((entry) => [entry.id, entry]));
      const itemsById = new Map(items.map((item) => [item.id, item]));
      battleRecords.set(state, { classes: classesById, items: itemsById });
      trades.set(state, new CampaignTrade(state, itemsById, classesById));
      parties.set(
        state,
        (enabled) => new CampaignParty(state, itemsById, classesById, enabled),
      );
      windowData = {
        tradeEnabled: (mode) => tradeEnabled(state, mode),
        equipmentEnabled: () => equipmentEnabled(state),
        itemName: (id) => itemsById.get(id)?.name.trim() || String(id),
        portrait(id) {
          if (!Number.isInteger(id) || id < 0 || id >= 1024)
            return { name: '' };
          const person = state.person(id);
          const filename = `${String(person.resolvedFace).padStart(3, '0')}.png`;
          return {
            name: person.displayName,
            resource: `gfx/portraits/large/${filename}`,
            largeResource: `gfx/portraits/fb/${filename}`,
          };
        },
        sortiePerson(id) {
          const person = state.person(id);
          const variant = person.battleSprite;
          let graphic = person.classId;
          if (variant > 32) graphic = variant + 0x8f;
          else if (variant > 0)
            graphic = 0x50 + 3 * (variant - 1) + (person.classId % 3);
          const entry = graphic < 0x50 ? graphic * 3 : graphic + 0xa0;
          return {
            name: person.displayName,
            level: person.level,
            className: classesById.get(person.classId)?.name ?? '',
            sprite: `gfx/units/mov/${String(entry).padStart(3, '0')}.png`,
          };
        },
        history: () => readEexHistory(state),
        labels: () => ({
          title: state.codec.decode(state.memory.slice(0x49f1cc, 22)),
          place: state.codec.decode(state.memory.slice(0x4b0758, 23)),
        }),
        color(index) {
          const rgb = state.memory.r32(0x4cb1c0 + index * 4) & 0xffffff;
          return '#' + rgb.toString(16).padStart(6, '0');
        },
        textSpeed: () => state.settings.read().textSpeed,
        clickMode: () => (state.settings.read().bits & 0x10) !== 0,
        setClickMode(click) {
          const settings = state.settings.read();
          state.settings.apply({
            ...settings,
            bits: click ? settings.bits | 0x10 : settings.bits & ~0x10,
          });
        },
        setTextSpeed(textSpeed) {
          state.settings.apply({ ...state.settings.read(), textSpeed });
        },
      };
      const baseById = new Map(people.map((person) => [person.id, person]));
      hosts.set(
        state,
        createCommonEexHost({
          items,
          classes,
          levelUp: (game, person, levels) =>
            levelUpPerson(
              game,
              person,
              levels,
              (id) => classesById.get(id)?.growth,
            ),
          recomputeAbilities: (game, person) =>
            recomputePersonAbilities(
              game,
              person,
              (id) => classesById.get(id)?.growth,
              baseById.get(person),
            ),
        }),
      );
      return { state, firstScenario: state.scenario };
    },
    async openScenario(index, state) {
      const host = hosts.get(state);
      const createParty = parties.get(state);
      if (!host || !createParty)
        throw new Error('Missing common EEX host for this campaign');
      const id = scenarioId(index);
      const document = decodeEex(
        id,
        await readJson(content, `scripts/${id}.json`),
        state.codec,
      );
      // ContentSource.read owns its bytes and closes package leases before decoding.
      if (document.kind === 'battle') {
        const records = battleRecords.get(state);
        if (!records)
          throw new Error('Missing battle records for this campaign');
        const [mapIndex, families, skills, strategies] = await Promise.all([
          readJson(content, BATTLE_MAP_INDEX),
          readRows<BattleFamily>(content, paths.families),
          readJson(content, paths.skills) as Promise<BattleSkillTable>,
          readRows<StrategyRecord>(content, paths.strategies),
        ]);
        const rules: DeploymentRules = {
          ...records,
          families: new Map(families.map((family) => [family.id, family])),
          skills: skills.bisha.skills,
        };
        const hostForBattle = createBattleHost(
          host,
          mapIndex,
          rules,
          strategies,
        );
        return {
          machine: new EexMachine(document, hostForBattle),
          finishOnIdle: true,
          openBattle(scene) {
            if (scene !== 1 || !hostForBattle.isFieldReady(state)) return;
            const controller = new BattleTurnPhases(
              state,
              rules,
              ai,
              strategies,
              () => hostForBattle.strategyRules(state),
            );
            return {
              controller,
              defeat: [
                {
                  request: {
                    kind: 'input',
                    payload: {
                      kind: 'message',
                      text: '因为战斗时间过长，撤退。',
                      style: 2,
                    },
                  },
                  reply(reply) {
                    if (reply.kind !== 'input' || reply.payload.kind !== 'ack')
                      return false;
                    controller.retreatOnTimeout();
                    return true;
                  },
                },
                {
                  request: { kind: 'input', payload: battleReplayPrompt },
                  reply: (reply) =>
                    reply.kind === 'input' && reply.payload.kind === 'yes-no',
                  transition: (reply) =>
                    reply.kind === 'input'
                      ? battleReplayTransition(reply.payload)
                      : undefined,
                },
              ],
              refresh: { kind: 'battle-refresh' },
              checkpoint: () =>
                new BattleEventCheckpoint(
                  state.memory,
                  document.scenes[scene].sections.length,
                ),
            };
          },
          release() {},
        };
      }
      const archive = await loadPictures();
      const story = new StoryStage();
      let released = false;
      const storyHost = createStoryHost(host, story, (mode, image, bank) =>
        archive.resolve(mode, image, bank),
      );
      return {
        machine: new EexMachine(document, storyHost),
        release() {
          released = true;
        },
        prepare(pending) {
          if (
            pending.request.kind !== 'effect' ||
            pending.request.payload.kind !== 'background'
          )
            return;
          const key = pending.request.payload.gridResource;
          if (!key) return;
          return archive.grid(key).then((grid) => {
            if (!released) story.setGrid(grid);
          });
        },
        click(x, y) {
          const person = story.actorAt(x, y);
          if (person === undefined) return undefined;
          const original = state.memory.r8(GS);
          state.memory.w8(GS, original | 0x20);
          story.clickedPerson = person;
          return () => {
            state.memory.w8(GS, original);
            story.clickedPerson = undefined;
          };
        },
        openTrade(mode) {
          if (!tradeEnabled(state, mode)) return undefined;
          const trade = trades.get(state);
          if (!trade) return undefined;
          return {
            options: () => trade.options(mode),
            execute: (command) => trade.execute(mode, command),
          };
        },
        openParty() {
          return createParty(equipmentEnabled(state));
        },
        openSortie() {
          if (!toolbarVisible || state.memory.r8(GS + 0x10) === 0)
            return undefined;
          const options = sortieOptions(state);
          if (options.maximum === 0) return undefined;
          const party = createParty(true);
          const readKey = (id: number, key: number) =>
            party.sortieValue(id, key);
          const candidates = sortieOrder.open(options.candidates, readKey);
          return {
            options: { ...options, candidates, sort: sortieOrder.sort },
            sort(people, button) {
              const candidates = sortieOrder.click(people, button, readKey);
              return { ...options, candidates, sort: sortieOrder.sort };
            },
            confirm(people) {
              if (state.sortieMax < options.locked.length)
                state.sortieMax = options.locked.length;
              people.forEach((person, index) =>
                state.memory.w16(SORTIE_LIST + 2 * index, person),
              );
              state.memory.w16(SORTIE_LIST + 2 * people.length, NO_PERSON);
              state.memory.w8(GS + 0x10, 0);
              state.memory.w32(SORTIE_PENDING, 1);
              return { kind: 'menu', visible: false, buttons: false };
            },
          };
        },
      };
    },
    nextScenario(state) {
      state.scenario = (state.scenario + 1) & 0xffff;
      return state.scenario;
    },
    yieldControl() {
      return new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    publish(update) {
      if (update.phase.kind === 'loading') toolbarVisible = false;
      for (const effect of update.effects) {
        if (effect.kind === 'menu')
          toolbarVisible = effect.visible && effect.buttons;
      }
      publish(update, windowData);
    },
  });
}
