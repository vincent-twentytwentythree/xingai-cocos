import { expect, it, vi } from 'vitest';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import {
  TrainingFight,
  type TrainingCommand,
} from '../../../assets/scripts/core/xingai/duel/training';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import {
  IMAGE_SIZE,
  MAP_BUFFER,
} from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  UNIT_SIZE,
} from '../../../assets/scripts/core/xingai/state/records/layout';

const rules: DeploymentRules = {
  classes: new Map(),
  items: new Map(),
  families: new Map(),
};
const script = {
  entry: 'script',
  mode: 2,
  landscape: 0x102,
  player: 33,
  opponent: 3,
} as const;

function fixture() {
  const game = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const { memory, variables } = game;
  memory.w16(MAP_DIMENSIONS, 0x0820);
  memory.w32(MAP_BUFFER + MAP_OCCUPANCY_OFFSET, 0x20100807);
  memory.w16(MAP_BUFFER + 0x642, 0x6102);
  memory.w8(0x4ac63c, 2);
  memory.w8(0x500e9a, 3);
  game.unit(0).personId = 4;
  game.unit(60).personId = 10;
  game.unit(0).hp = 250;
  game.unit(60).hp = 300;
  variables.setEv(4085, 5);
  variables.setEv(4086, 0x0a141e28);
  return game;
}

function advance(fight: TrainingFight, command: TrainingCommand) {
  const result = fight.advance(fight.step.revision, command);
  if (!result) throw new Error(`Training command ${command} was rejected`);
  return result;
}

function field(game: CampaignState) {
  return [
    game.memory.slice(game.unit(0).address, UNIT_SIZE),
    game.memory.slice(game.unit(60).address, UNIT_SIZE),
    game.memory.r16(MAP_DIMENSIONS),
    game.memory.r32(MAP_BUFFER + MAP_OCCUPANCY_OFFSET),
    game.memory.r16(MAP_BUFFER + 0x642),
    game.memory.r8(0x4ac63c),
    game.memory.r8(0x500e9a),
  ];
}

it('suspends between revisions with frozen effects and leaves the campaign field available', () => {
  const game = fixture();
  const before = field(game);
  const fight = new TrainingFight(game, rules, script);
  expect(fight.step.commands).toEqual(['start']);
  expect(fight.step.state.landscape).toBe(2);
  expect(
    fight.step.state.fighters.map(({ person, hp }) => [person, hp]),
  ).toEqual([
    [33, 5],
    [3, 5],
  ]);
  expect(field(game)).toEqual(before);
  const initial = fight.step;
  const walking = advance(fight, 'start');
  expect(walking.state.fighters.map(({ x }) => x)).toEqual([192, 48]);
  expect(fight.advance(initial.revision, 'start')).toBeNull();
  expect(fight.advance(walking.revision, 'charge')).toBeNull();
  expect(game.random.snapshot().ordinal).toBe(0);
  expect(initial.state.fighters[0].x).toBe(240);
  expect(Object.isFrozen(initial.effects)).toBe(true);
  expect(Object.isFrozen(initial.effects[0]?.state.fighters[0])).toBe(true);
  expect(field(game)).toEqual(before);
  game.variables.setEv(4084, 37);
  const closed = fight.cancel();
  expect(fight.cancel()).toBe(closed);
  expect(closed.effects.map(({ cue }) => cue)).toEqual(['closed']);
  expect(game.variables.ev(4084)).toBe(37);
  expect(game.variables.ev(4086)).toBe(0);
  expect(field(game)).toEqual(before);
});

it('caps passive AI picks and closes a scripted duel as a draw after round ten', () => {
  const game = fixture();
  let choices = 0;
  const draw = vi.spyOn(game.random, 'draw').mockImplementation((bound) => {
    if (bound === 100) return 99;
    return [2, 2, 2, 2, 0][choices++ % 5];
  });
  const fight = new TrainingFight(game, rules, script);
  advance(fight, 'start');
  for (let i = 1; i <= 10; ++i) advance(fight, 'defend');
  expect(fight.step.state.round).toBe(10);
  expect(fight.step.result).toBe(2);
  expect(
    fight.step.state.fighters.map(({ hp, resource }) => [hp, resource]),
  ).toEqual([
    [5, 5],
    [3, 5],
  ]);
  expect(fight.step.commands).toEqual([]);
  expect(draw.mock.calls.filter(([bound]) => bound === 4)).toHaveLength(12);
  expect([4084, 4085, 4086, 4087].map((id) => game.variables.ev(id))).toEqual([
    2, 5, 0, 0,
  ]);
  expect(game.memory.r8(game.person(1023).address + 0x18)).toBe(0);
});

it('trains a persistent duel ability on the fifth win, then applies simultaneous defeat priority', () => {
  const game = fixture();
  game.variables.setEv(4085, 1);
  vi.spyOn(game.random, 'draw').mockImplementation((bound) =>
    bound === 5 ? 4 : 0,
  );
  const fight = new TrainingFight(game, rules, script);
  const record = game.person(1023).address;
  game.memory.w8(record + 0x18, 4);
  advance(fight, 'start');
  const won = advance(fight, 'attack');
  expect(won.result).toBe(1);
  expect(won.effects.map(({ cue }) => cue)).toEqual([
    'duel-command',
    'walk',
    'clash',
    'result',
    'duel-level',
    'closed',
  ]);
  expect(game.memory.r8(record + 0x15)).toBe(6);
  expect(game.memory.r8(record + 0x17)).toBe(2);
  expect(game.memory.r8(record + 0x18)).toBe(0);
  expect(game.memory.r8(record + 0x19)).toBe(0);

  game.memory.w8(record + 0x15, 1);
  game.variables.setEv(4085, 1);
  const rematch = new TrainingFight(game, rules, script);
  advance(rematch, 'start');
  const lost = advance(rematch, 'attack');
  expect(lost.state.fighters.map(({ hp }) => hp)).toEqual([0, 0]);
  expect(lost.result).toBe(0);
  expect(game.variables.ev(4084)).toBe(0);
});

it('spends charge SP and handles evade retaliation', () => {
  const game = fixture();
  const draws = [2, 2, 3, 99];
  vi.spyOn(game.random, 'draw').mockImplementation(() => draws.shift()!);
  const fight = new TrainingFight(game, rules, script);
  advance(fight, 'start');
  advance(fight, 'defend');
  const ready = advance(fight, 'defend');
  expect(ready.commands).toContain('charge');
  const step = advance(fight, 'charge');
  expect(
    step.effects
      .filter((event) => event.cue === 'hit')
      .map(({ attacker, damage }) => [attacker, damage]),
  ).toEqual([
    [0, 0],
    [60, 2],
  ]);
  expect(step.state.fighters.map(({ hp, resource }) => [hp, resource])).toEqual(
    [
      [3, 3],
      [5, 4],
    ],
  );
  expect(draws).toEqual([]);
});

it('generates the menu opponent at the requested tier and only offers flight after starting', () => {
  const game = fixture();
  game.person(33).hpBase = 40;
  game.person(1022).hpBase = 40;
  const draw = vi.spyOn(game.random, 'draw').mockReturnValue(3);
  const fight = new TrainingFight(game, rules, {
    entry: 'menu',
    mode: 1,
    landscape: 1,
    player: 33,
    opponentLevel: 40,
  });
  expect(fight.step.state.fighters[1]).toMatchObject({
    person: 1022,
    classId: 11,
    level: 40,
  });
  expect(draw).toHaveBeenCalledExactlyOnceWith(26, 'training-opponent-class');
  expect(fight.advance(0, 'flee')).toBeNull();
  expect(advance(fight, 'start').commands).toEqual(['attack', 'flee']);
  const closed = advance(fight, 'flee');
  expect(closed.result).toBe(0);
  expect(closed.effects[0]).toMatchObject({ cue: 'result', fled: true });
  expect(game.variables.ev(4086)).toBe(0x0a141e28);
});

it('preserves the native arena view backup and last physical exchange in saved memory', () => {
  const game = fixture();
  const { memory } = game;
  game.person(33).hpBase = 50;
  game.person(3).hpBase = 50;
  memory.w32(0x4b4254, 0x11223344);
  memory.w32(0x4b4258, 0x55667788);
  memory.w16(0x4927f0, 0x1648);
  memory.w8(0x43bd48, 1);
  memory.w8(0x43bd5c, 1);
  vi.spyOn(game.random, 'draw').mockImplementation((bound) => bound - 1);
  const fight = new TrainingFight(game, rules, { ...script, mode: 1 });
  advance(fight, 'start');
  const exchange = advance(fight, 'attack');
  expect(exchange.effects.some(({ cue }) => cue === 'hit')).toBe(true);
  expect(memory.r16(0x4927f0)).toBe(0x3c00);
  expect(memory.r8(0x4b4290)).toBe(0x38);
  expect(memory.r32(0x4b42a4)).toBe(0xffff);
  const record = game.person(1023).address;
  expect(memory.r32(record + 0x1b)).toBe(memory.r32(0x4b4254));
  expect(memory.r32(record + 0x1f)).toBe(memory.r32(0x4b4258));
  expect(memory.r32(0x4b4254)).toBe(0x11223344);
  expect(memory.r32(0x4b4258)).toBe(0x55667788);
});
