import {
  battleReplayPrompt,
  battleReplayTransition,
  createBattleHost,
} from '../../../core/xingai/battle/host';
import { PhysicalBattleAi } from '../../../core/xingai/battle/ai/physical';
import { BattlePictures } from '../../../core/xingai/battle/map/pictures';
import type { ObserveBattleResult } from '../../../core/xingai/battle/results';
import type { BattleSkillTable } from '../../../core/xingai/battle/rules/skills';
import type { StrategyRecord } from '../../../core/xingai/battle/rules/strategies';
import type {
  BattleFamily,
  DeploymentRules,
} from '../../../core/xingai/battle/map/deployment';
import { BATTLE_MAP_INDEX } from '../../../core/xingai/battle/map/map';
import { battleBoardSnapshot, battleUnitSheet } from './battle-board';
import { BattleEventCheckpoint } from '../../../core/xingai/battle/turns/player';
import {
  BattleTurnPhases,
  type BattleAiDecisionPort,
} from '../../../core/xingai/battle/turns/phases';
import { decodeEex } from '../../../core/xingai/eex/decode/decode';
import { TrainingMenu } from '../../../core/xingai/duel/training-menu';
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
import {
  PermanentRecord,
  type Settings,
} from '../../../core/xingai/state/records/settings';
import { ContentError, type ContentSource } from '../content';
import {
  XingaiSession,
  type ScenarioStage,
  type SessionUpdate,
  type SortieOptions,
} from './session';

import { createStoryHost } from '../../../core/xingai/story/host';
import {
  CampaignParty,
  SortieOrder,
  type EquipmentDetail,
} from '../../../core/xingai/story/party';
import { StoryStage } from '../../../core/xingai/story/stage';
import {
  CampaignSave,
  encodeCampaignSave,
} from '../../../core/xingai/save/campaign-slot';
import {
  CampaignTrade,
  type TradeMode,
} from '../../../core/xingai/story/trade';
import {
  levelUpPerson,
  personGrowthSum,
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
import { StoryCheckpoint } from './story-checkpoint';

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
  texts: 'data/texts.json',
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
  openBattlePictures(): BattlePictures;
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
  sortieDetail(id: number): {
    abilities: readonly number[];
    stats: readonly number[];
    exp: number;
  };
  equipmentDetail(id: number, warehouseSlot?: number): EquipmentDetail;
  tradeEnabled(mode: TradeMode): boolean;
  equipmentEnabled(): boolean;
  manualSaveEnabled(): boolean;
  itemName(id: number): string;
  history(): readonly string[];
  labels(): { title: string; place: string };
  color(index: number): string;
  textSpeed(): number;
  setTextSpeed(speed: number): void;
  settings(): Settings;
  applySettings(settings: Settings): void;
  moveSpeed(): number;
  setMoveSpeed(speed: number): void;
  clickMode(): boolean;
}

export function createCampaignSession(
  content: ContentSource,
  publish: (
    update: SessionUpdate<CommonEexProtocol>,
    data?: CampaignWindowData,
  ) => void,
  ai: BattleAiDecisionPort = new PhysicalBattleAi(),
  waitForBattleView?: () => Promise<void>,
  observeBattleResult?: ObserveBattleResult,
  presentBattleResults = false,
  permanent?: PermanentRecord,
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
  const playerRecord = permanent ?? new PermanentRecord();
  const windowDataByState = new WeakMap<CampaignState, CampaignWindowData>();
  let windowData: CampaignWindowData | undefined;
  let activeState: CampaignState | undefined;
  let chapterTitle = '';
  let toolbarVisible = false;
  const tradeEnabled = (state: CampaignState, mode: TradeMode) =>
    toolbarVisible &&
    (state.variables.ev(4032) & (mode === 'sell' ? 1 : 2)) === 0;
  const equipmentEnabled = (state: CampaignState) =>
    toolbarVisible && (state.variables.ev(4032) & 4) === 0;
  const manualSaveEnabled = (state: CampaignState) =>
    state.memory.r8(0x500fff) !== 0;
  let pictures: Promise<StoryPictures> | undefined;
  let battleTables:
    Promise<Pick<DeploymentRules, 'families' | 'skills' | 'texts'>> | undefined;
  const backgroundIndex = 'gfx/backgrounds/index.json';
  function loadPictures() {
    return (pictures ??= readJson(content, backgroundIndex)
      .then((json) => storyPictures(content, json))
      .catch((cause: unknown) => {
        pictures = undefined;
        throw cause;
      }));
  }
  function loadBattleTables() {
    return (battleTables ??= Promise.all([
      readRows<BattleFamily>(content, paths.families),
      readJson(content, paths.skills) as Promise<BattleSkillTable>,
      readJson(content, paths.texts) as Promise<{
        texts: readonly (string | null)[];
      }>,
    ])
      .then(([families, skills, { texts }]) => ({
        families: new Map(families.map((family) => [family.id, family])),
        skills: skills.bisha.skills,
        texts,
      }))
      .catch((cause: unknown) => {
        battleTables = undefined;
        throw cause;
      }));
  }
  async function createState() {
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
    const state = new CampaignState({
      image,
      gbk,
      people,
      shops,
      permanent: playerRecord,
    });
    const classesById = new Map(classes.map((entry) => [entry.id, entry]));
    const itemsById = new Map(items.map((item) => [item.id, item]));
    battleRecords.set(state, { classes: classesById, items: itemsById });
    trades.set(state, new CampaignTrade(state, itemsById, classesById));
    const createParty = (enabled: boolean) =>
      new CampaignParty(state, itemsById, classesById, enabled);
    parties.set(state, createParty);
    const sortieParty = createParty(false);
    windowDataByState.set(state, {
      openBattlePictures: () => new BattlePictures(state.memory),
      tradeEnabled: (mode) => tradeEnabled(state, mode),
      equipmentEnabled: () => equipmentEnabled(state),
      manualSaveEnabled: () => manualSaveEnabled(state),
      itemName: (id) => itemsById.get(id)?.name.trim() || String(id),
      portrait(id) {
        if (!Number.isInteger(id) || id < 0 || id >= 1024) return { name: '' };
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
        return {
          name: person.displayName,
          level: person.level,
          className: classesById.get(person.classId)?.name ?? '',
          sprite: battleUnitSheet(person.classId, person.battleSprite, 0),
        };
      },
      sortieDetail(id) {
        const person = state.person(id);
        return {
          abilities: Array.from({ length: 5 }, (_, stat) =>
            person.ability(stat),
          ),
          stats: sortieParty.sortieStats(id),
          exp: person.exp,
        };
      },
      equipmentDetail: (id, warehouseSlot) =>
        sortieParty.equipmentDetail(id, warehouseSlot),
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
      moveSpeed: () => state.settings.read().moveSpeed,
      setTextSpeed: (textSpeed) =>
        state.settings.apply({ ...state.settings.read(), textSpeed }),
      setMoveSpeed: (moveSpeed) =>
        state.settings.apply({ ...state.settings.read(), moveSpeed }),
      settings: () => state.settings.read(),
      applySettings: (settings) => state.settings.apply(settings),
    });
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
        growthSum: (game, person, stat) =>
          personGrowthSum(
            game,
            game.person(person),
            stat,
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
    return state;
  }
  return new XingaiSession<CampaignState, CommonEexProtocol>({
    async newCampaign() {
      const state = await createState();
      return { state, firstScenario: state.scenario };
    },
    activate(state, restored) {
      if (state !== activeState || restored)
        chapterTitle = restored?.chapterTitle ?? '';
      if (restored) toolbarVisible = false;
      activeState = state;
      windowData = windowDataByState.get(state);
    },
    checkpoints: {
      encode: encodeCampaignSave,
      chapterTitle: () => chapterTitle,
      manualSaveEnabled,
      async decode(body) {
        const saved = CampaignSave.decode(body);
        const state = await createState();
        const checkpoint = saved.restore(state, (checkpoint) => checkpoint);
        return {
          state,
          index: saved.summary.scenario,
          metadata: {
            playTime: saved.playTime,
            chapterTitle: saved.summary.chapterTitle,
          },
          checkpoint,
        };
      },
    },
    async openScenario(index, state) {
      const host = hosts.get(state);
      const createParty = parties.get(state);
      const records = battleRecords.get(state);
      if (!host || !createParty || !records)
        throw new Error('Missing campaign EEX host or records');
      const id = scenarioId(index);
      const document = decodeEex(
        id,
        await readJson(content, `scripts/${id}.json`),
        state.codec,
      );
      // ContentSource.read owns its bytes and closes package leases before decoding.
      if (document.kind === 'battle') {
        const [mapIndex, tables, strategies] = await Promise.all([
          readJson(content, BATTLE_MAP_INDEX),
          loadBattleTables(),
          readRows<StrategyRecord>(content, paths.strategies),
        ]);
        const rules: DeploymentRules = { ...records, ...tables };
        const hostForBattle = createBattleHost(
          host,
          mapIndex,
          rules,
          strategies,
          observeBattleResult,
          presentBattleResults,
        );
        const machine = new EexMachine(document, hostForBattle);
        const verifyWait = () => false;
        const openBattle = (
          scene: number,
          completedAction?: boolean,
        ): ReturnType<
          NonNullable<
            ScenarioStage<CampaignState, CommonEexProtocol>['openBattle']
          >
        > => {
          if (scene !== 1 || !hostForBattle.isFieldReady(state)) return;
          const controller = new BattleTurnPhases(
            state,
            rules,
            ai,
            strategies,
            (observeMotion, observeResult) =>
              hostForBattle.strategyRules(
                state,
                undefined,
                observeMotion,
                observeResult,
              ),
            observeBattleResult,
            presentBattleResults,
            completedAction === undefined ? undefined : { completedAction },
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
            takeMotion() {
              const motions = controller.takeMotions();
              return motions.length
                ? { kind: 'battle-motion', motions }
                : undefined;
            },
            checkpoint: () =>
              new BattleEventCheckpoint(
                state.memory,
                document.scenes[scene].sections.length,
              ),
          };
        };
        const stage: ScenarioStage<CampaignState, CommonEexProtocol> = {
          machine,
          finishOnIdle: true,
          openParty: () => createParty(false),
          board(interactive) {
            const field = hostForBattle.field(state);
            return (
              field &&
              battleBoardSnapshot(
                state,
                field,
                rules,
                interactive ? hostForBattle.objectiveText(state) : undefined,
              )
            );
          },
          openBattle,
          checkpoint: {
            verifyWait,
            capture(cursor, battle) {
              const completedAction = battle?.checkpointAction();
              if (
                completedAction === undefined ||
                cursor.scene !== 1 ||
                cursor.pending ||
                state.scenario !== document.scenario_index
              )
                return undefined;
              try {
                machine.checkpointCursor(cursor, verifyWait);
              } catch {
                return undefined;
              }
              const field = hostForBattle.captureField(state);
              if (!field) return undefined;
              // The campaign save already carries units, terrain, occupancy, BGM, and RNG.
              return {
                scene: cursor.scene,
                phase: 'player',
                field,
                completedAction,
              };
            },
            async restore(value, cursor) {
              const saved = value as {
                scene?: unknown;
                phase?: unknown;
                field?: unknown;
                completedAction?: unknown;
              } | null;
              if (
                !saved ||
                saved.scene !== 1 ||
                cursor.scene !== saved.scene ||
                cursor.pending ||
                saved.phase !== 'player' ||
                typeof saved.completedAction !== 'boolean'
              )
                throw new TypeError('Invalid battle stage checkpoint');
              hostForBattle.restoreField(state, saved.field);
              const battle = openBattle(cursor.scene, saved.completedAction);
              if (
                !battle?.controller.hasPlayerInput ||
                battle.controller.next() !== 'player'
              )
                throw new TypeError('Invalid battle player phase');
              return {
                battle,
                effects: [
                  { kind: 'battle-refresh' },
                  {
                    kind: 'audio',
                    channel: 'bgm',
                    id: state.memory.r8(GS + 4),
                  },
                ],
              };
            },
          },
          release() {
            hostForBattle.cancelDuel(state);
          },
        };
        return stage;
      }
      const [archive, tables] = await Promise.all([
        loadPictures(),
        loadBattleTables(),
      ]);
      const rules: DeploymentRules = { ...records, ...tables };
      const story = new StoryStage();
      let released = false;
      const storyHost = createStoryHost(
        host,
        story,
        (mode, image, bank) => archive.resolve(mode, image, bank),
        rules,
      );
      const machine = new EexMachine(document, storyHost);
      const checkpoint = new StoryCheckpoint(state, story, archive, machine);
      return {
        machine,
        checkpoint,
        release() {
          released = true;
          storyHost.cancelDuel(state);
        },
        openTraining() {
          return new TrainingMenu(state, rules);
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
          return checkpoint.beginClick(person);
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
          const confirm = (people: readonly number[]) => {
            if (state.sortieMax < options.locked.length)
              state.sortieMax = options.locked.length;
            people.forEach((person, index) =>
              state.memory.w16(SORTIE_LIST + 2 * index, person),
            );
            state.memory.w16(SORTIE_LIST + 2 * people.length, NO_PERSON);
            state.memory.w8(GS + 0x10, 0);
            state.memory.w32(SORTIE_PENDING, 1);
            return { kind: 'menu', visible: false, buttons: false } as const;
          };
          if (state.sortieMax <= options.locked.length)
            return { options, automatic: true, confirm };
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
            confirm,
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
    waitForBattleView,
    publish(update) {
      if (update.phase.kind === 'loading') toolbarVisible = false;
      const rememberTitle = (effect: CommonEexProtocol['effect']) => {
        if (effect.kind === 'label' && effect.label !== 'place')
          chapterTitle = effect.text;
      };
      for (const effect of update.effects) {
        if (effect.kind === 'menu')
          toolbarVisible = effect.visible && effect.buttons;
        rememberTitle(effect);
      }
      const request =
        update.phase.kind === 'waiting' && update.phase.pending.request;
      if (request && request.kind === 'effect') rememberTitle(request.payload);
      publish(update, windowData);
    },
  });
}
