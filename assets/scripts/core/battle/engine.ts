import type { DomainEvent } from '../events/domain';
import type {
  BattleState,
  BattleUnit,
  Catalog,
  Cell,
  Faction,
  GameState,
  Skill,
} from '../model/types';
import { factions } from '../model/types';
import { byId, DataError } from '../model/validation';
import { drawRandom } from '../state/random';
import {
  allowedTarget,
  attackPower,
  replaceStatus,
  sameCell,
  skillFor,
  skillTargetsAllies,
  statsFor,
  walkOptions,
} from './rules';

export type BattleCommand =
  | { readonly type: 'move'; readonly unit: string; readonly to: Cell }
  | { readonly type: 'attack'; readonly unit: string; readonly target: string }
  | {
      readonly type: 'skill';
      readonly unit: string;
      readonly skill: string;
      readonly target: string;
    }
  | { readonly type: 'guard'; readonly unit: string }
  | { readonly type: 'end-turn' };

export interface BattleCommit {
  readonly ok: true;
  readonly state: GameState;
  readonly events: readonly DomainEvent[];
}

export interface BattleRejection {
  readonly ok: false;
  readonly state: GameState;
  readonly events: readonly [];
  readonly reason: string;
}

type BattleResult = BattleCommit | BattleRejection;

export function startBattle(
  catalog: Catalog,
  game: GameState,
  mapId: string,
): BattleCommit {
  if (game.battle && !game.battle.outcome)
    throw new DataError('battle', 'an encounter is already active');
  const map = byId(catalog.maps, mapId, 'battle.map');
  const units = map.spawns.map((spawn) => {
    if (
      spawn.faction === 'player' &&
      !game.party.members.some(
        (member) => member.characterId === spawn.characterId,
      )
    ) {
      throw new DataError(
        'battle.spawns.' + spawn.id,
        'player spawn must belong to the party',
      );
    }
    const stats = statsFor(catalog, game, spawn);
    return {
      ...spawn,
      hp: stats.hp,
      energy: stats.energy,
      moved: false,
      acted: false,
      statuses: [],
    };
  });
  return {
    ok: true,
    state: {
      ...game,
      battle: { mapId, units, round: 1, faction: 'player', outcome: null },
    },
    events: [
      { type: 'battle-started', mapId },
      { type: 'turn-started', faction: 'player', round: 1 },
    ],
  };
}

export function legalActions(
  catalog: Catalog,
  game: GameState,
  unitId?: string,
): readonly BattleCommand[] {
  const battle = game.battle;
  if (!battle || battle.outcome) return [];
  const map = byId(catalog.maps, battle.mapId, 'battle.map');
  const choices: BattleCommand[] = [];
  for (const actor of battle.units) {
    if (
      actor.hp <= 0 ||
      actor.faction !== battle.faction ||
      actor.acted ||
      (unitId && unitId !== actor.id)
    )
      continue;
    choices.push(
      ...walkOptions(catalog, game, map, actor).map((route): BattleCommand => ({
        type: 'move',
        unit: actor.id,
        to: route.to,
      })),
    );
    const range = statsFor(catalog, game, actor).range;
    for (const target of battle.units) {
      if (allowedTarget(actor, target, range, false)) {
        choices.push({ type: 'attack', unit: actor.id, target: target.id });
      }
    }
    const character = byId(
      catalog.characters,
      actor.characterId,
      'unit.character',
    );
    for (const key of character.skillIds) {
      const skill = byId(catalog.skills, key, 'unit.skill');
      if (actor.energy < skill.cost) continue;
      for (const target of battle.units) {
        if (
          allowedTarget(actor, target, skill.range, skillTargetsAllies(skill))
        ) {
          choices.push({
            type: 'skill',
            unit: actor.id,
            skill: skill.id,
            target: target.id,
          });
        }
      }
    }
    choices.push({ type: 'guard', unit: actor.id });
  }
  choices.push({ type: 'end-turn' });
  return choices;
}

function outcomeFor(units: readonly BattleUnit[]): BattleState['outcome'] {
  if (!units.some((unit) => unit.faction === 'player' && unit.hp > 0))
    return 'defeat';
  if (!units.some((unit) => unit.faction === 'enemy' && unit.hp > 0))
    return 'victory';
  return null;
}

function finish(
  game: GameState,
  battle: BattleState,
  events: DomainEvent[],
  rng = game.rng,
): BattleCommit {
  const outcome = battle.outcome ?? outcomeFor(battle.units);
  if (outcome) events.push({ type: 'battle-ended', outcome });
  return {
    ok: true,
    events,
    state: { ...game, rng, battle: { ...battle, outcome } },
  };
}

function phaseStart(
  unit: BattleUnit,
  faction: Faction,
  events: DomainEvent[],
): BattleUnit {
  if (unit.faction !== faction || unit.hp <= 0) return unit;
  const poison = unit.statuses.find((status) => status.kind === 'poison');
  const hp = Math.max(0, unit.hp - (poison?.power ?? 0));
  if (poison)
    events.push({
      type: 'hp-changed',
      unit: unit.id,
      before: unit.hp,
      after: hp,
    });
  const statuses = unit.statuses.flatMap((status) => {
    if (status.turns > 1) return [{ ...status, turns: status.turns - 1 }];
    events.push({ type: 'status-expired', unit: unit.id, status: status.kind });
    return [];
  });
  return { ...unit, hp, statuses, moved: false, acted: false };
}

function endTurn(
  game: GameState,
  battle: BattleState,
  limit: number,
): BattleCommit {
  const events: DomainEvent[] = [];
  for (let offset = 1; offset <= factions.length; offset++) {
    const index = factions.indexOf(battle.faction) + offset;
    const round = battle.round + Math.floor(index / factions.length);
    if (round > limit)
      return finish(game, { ...battle, outcome: 'defeat' }, events);
    const faction = factions[index % factions.length];
    if (!battle.units.some((unit) => unit.faction === faction && unit.hp > 0))
      continue;
    events.push({ type: 'turn-started', faction, round });
    const units = battle.units.map((unit) => phaseStart(unit, faction, events));
    return finish(game, { ...battle, faction, round, units }, events);
  }
  return finish(game, { ...battle, outcome: 'defeat' }, events);
}

export function applyBattleCommand(
  catalog: Catalog,
  game: GameState,
  command: BattleCommand,
): BattleResult {
  const reject = (reason: string): BattleRejection => ({
    ok: false,
    state: game,
    events: [],
    reason,
  });
  const battle = game.battle;
  if (!battle || battle.outcome) return reject('Battle is inactive.');
  const map = byId(catalog.maps, battle.mapId, 'battle.map');
  if (command.type === 'end-turn') return endTurn(game, battle, map.roundLimit);
  const actor = battle.units.find((unit) => unit.id === command.unit);
  if (
    !actor ||
    actor.hp <= 0 ||
    actor.faction !== battle.faction ||
    actor.acted
  )
    return reject('Unit cannot act in this phase.');

  if (command.type === 'move') {
    const route = walkOptions(catalog, game, map, actor).find((route) =>
      sameCell(route.to, command.to),
    );
    if (!route) return reject('Cell is unreachable.');
    const units = battle.units.map((unit) =>
      unit.id === actor.id ? { ...unit, cell: route.to, moved: true } : unit,
    );
    return finish(game, { ...battle, units }, [
      {
        type: 'unit-moved',
        unit: actor.id,
        path: route.path,
        cost: route.cost,
      },
    ]);
  }

  if (command.type === 'guard') {
    const guard = { kind: 'guard', turns: 1, power: 2 } as const;
    const units = battle.units.map((unit) =>
      unit.id === actor.id
        ? replaceStatus({ ...unit, acted: true }, guard)
        : unit,
    );
    return finish(game, { ...battle, units }, [
      { type: 'status-applied', unit: actor.id, status: guard },
    ]);
  }

  const stats = statsFor(catalog, game, actor);
  const target = battle.units.find((unit) => unit.id === command.target);
  let skill: Skill | undefined;
  if (command.type === 'skill') {
    skill = skillFor(catalog, actor, command.skill);
    if (!skill || actor.energy < skill.cost)
      return reject('Skill is unavailable.');
  }
  if (
    !target ||
    !allowedTarget(
      actor,
      target,
      skill?.range ?? stats.range,
      skill ? skillTargetsAllies(skill) : false,
    )
  ) {
    return reject('Target is outside the valid range or faction.');
  }

  const events: DomainEvent[] = [
    {
      type: 'attack-resolved',
      unit: actor.id,
      target: target.id,
      skill: skill?.id ?? null,
    },
  ];
  let updated = target;
  let seed = game.rng;
  if (!skill || skill.effect === 'damage') {
    const draw = drawRandom(seed);
    seed = draw.seed;
    const damage =
      attackPower(catalog, game, map, actor, target, skill?.power) +
      Math.floor(draw.value * 3);
    updated = { ...target, hp: Math.max(0, target.hp - damage) };
  } else if (skill.effect === 'heal') {
    updated = {
      ...target,
      hp: Math.min(statsFor(catalog, game, target).hp, target.hp + skill.power),
    };
  } else {
    const status = {
      kind: skill.effect,
      turns: skill.turns,
      power: skill.power,
    };
    updated = replaceStatus(target, status);
    events.push({ type: 'status-applied', unit: target.id, status });
  }
  if (target.hp !== updated.hp)
    events.push({
      type: 'hp-changed',
      unit: target.id,
      before: target.hp,
      after: updated.hp,
    });
  const units = battle.units.map((unit) => {
    const resolved = unit.id === updated.id ? updated : unit;
    return resolved.id === actor.id
      ? {
          ...resolved,
          acted: true,
          energy: resolved.energy - (skill?.cost ?? 0),
        }
      : resolved;
  });
  return finish(game, { ...battle, units }, events, seed);
}
