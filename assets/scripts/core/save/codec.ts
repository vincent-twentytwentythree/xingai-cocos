import { statsFor } from '../battle/rules';
import type { Reward } from '../inventory/progression';
import type { Catalog, GameState } from '../model/types';
import {
  byId,
  choice,
  DataError,
  integer,
  object,
  parseJson,
} from '../model/validation';
import { validateCheckpoint } from '../narrative/runner';
import type { Checkpoint } from '../narrative/runner';
import type { Script } from '../narrative/script';
import { validateGameState } from '../state/game';

const modes = ['story', 'battle', 'result', 'complete'] as const;
export type SavedMode = (typeof modes)[number];

export interface SaveSnapshot {
  readonly mode: SavedMode;
  readonly state: GameState;
  readonly checkpoint: Checkpoint;
}

export interface SaveContent {
  readonly catalog: Catalog;
  readonly script: Script;
  readonly rewards: readonly Reward[];
}

export function encodeSave(
  snapshot: SaveSnapshot,
  content: SaveContent,
): string {
  return JSON.stringify({
    version: 2,
    content: {
      id: content.catalog.id,
      version: content.catalog.version,
      script: content.script.id,
    },
    ...snapshot,
  });
}

export function decodeSave(raw: string, content: SaveContent): SaveSnapshot {
  const data = object(parseJson(raw), 'save');
  const version = integer(data.version, 'save.version', 1, 2);
  const source =
    version === 1
      ? {
          id: data.contentId,
          version: data.contentVersion,
          script: data.scriptId,
        }
      : object(data.content, 'save.content');
  if (
    source.id !== content.catalog.id ||
    source.version !== content.catalog.version ||
    source.script !== content.script.id
  ) {
    throw new DataError('save.content', 'incompatible campaign or script');
  }
  const mode = choice(data.mode, 'save.mode', modes);
  const state = validateGameState(data.state, content.catalog);
  for (const reward of state.scenario.rewards) {
    byId(content.rewards, reward, 'save.scenario.rewards');
  }
  const checkpoint = validateCheckpoint(data.checkpoint, content.script);
  const step = byId(content.script.steps, checkpoint.step, 'save.step');
  if (mode === 'complete') {
    if (checkpoint.status !== 'done' || state.battle)
      throw new DataError('save', 'invalid completed session');
  } else if (checkpoint.status !== 'waiting') {
    throw new DataError('save.checkpoint', 'expected a suspended script');
  }
  if (mode === 'battle' || mode === 'result') {
    const battle = state.battle;
    if (
      !battle ||
      step.op !== 'battle' ||
      step.map !== battle.mapId ||
      (mode === 'result') !== !!battle.outcome
    ) {
      throw new DataError(
        'save.battle',
        'battle does not match the campaign checkpoint',
      );
    }
    const validPlayer = battle.units.some(
      (unit) => unit.faction === 'player' && unit.hp > 0,
    );
    const validEnemy = battle.units.some(
      (unit) => unit.faction === 'enemy' && unit.hp > 0,
    );
    const map = byId(content.catalog.maps, battle.mapId, 'save.battle.mapId');
    if (
      (battle.outcome === 'victory' && (!validPlayer || validEnemy)) ||
      (battle.outcome === 'defeat' &&
        validPlayer &&
        (!validEnemy || battle.round !== map.roundLimit)) ||
      (battle.outcome === null && (!validPlayer || !validEnemy))
    ) {
      throw new DataError(
        'save.battle.outcome',
        'battle result disagrees with the units and round limit',
      );
    }
    for (const unit of battle.units) {
      if (
        unit.faction === 'player' &&
        !state.party.members.some(
          (member) => member.characterId === unit.characterId,
        )
      ) {
        throw new DataError(
          'save.battle.' + unit.id,
          'player unit is not a party member',
        );
      }
      const max = statsFor(content.catalog, state, unit);
      if (unit.hp > max.hp || unit.energy > max.energy)
        throw new DataError(
          'save.battle.' + unit.id,
          'unit exceeds its stat bounds',
        );
    }
  } else if (state.battle || step.op === 'battle')
    throw new DataError('save.battle', 'unexpected battle state');
  return { mode, state, checkpoint };
}
