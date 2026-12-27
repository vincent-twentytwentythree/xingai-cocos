import {
  equipCode,
  maximumResource,
  type DeploymentRules,
} from '../battle/map/deployment';
import { BattleMovement } from '../battle/map/movement';
import { battleFamily } from '../battle/map/terrain';
import { BattleActions } from '../battle/rules/actions';
import { CombatRolls } from '../battle/rules/combat-rolls';
import { ATTACK_MODE } from '../battle/rules/skills';
import { BattleStats } from '../battle/rules/stats';
import { MAP_BUFFER } from '../state/memory/layout';
import type { CampaignState } from '../state/records/campaign';
import { levelUpPerson } from '../state/records/growth';
import {
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  S_SPRITES,
  UNIT_SIZE,
} from '../state/records/layout';
import type { UnitView } from '../state/records/unit';

const OPPONENT = 1022;
const DUEL_RECORD = 1023;
export const DUEL_INITIALIZED = 0x510cf8;
export const SCREEN_MODE = 0x4ac63c;
const VIEW_ORIGIN = 0x4b4254;
const VIEW_TARGET = 0x4b4258;
const MAP_FOCUS_UNIT = 0x4b4290;
const MAP_SELECTION = 0x4b42a4;
const DOUBLE_EXP = 0x501b00;
const BOSS = 0x496c96;
const SLOTS = [0, 60] as const;

type TrainingSlot = (typeof SLOTS)[number];
type DuelCommand = 'attack' | 'charge' | 'defend' | 'evade';
export type TrainingCommand = DuelCommand | 'start' | 'flee';
export type TrainingResult = 0 | 1 | 2;

export type TrainingOptions = Readonly<{
  player: number;
  landscape: number;
}> &
  (
    | {
        readonly entry: 'script';
        readonly mode: number;
        readonly opponent: number;
      }
    | {
        readonly entry: 'menu';
        readonly mode: 1 | 2;
        readonly opponentLevel: number;
      }
  );

export interface TrainingFighter {
  readonly slot: TrainingSlot;
  readonly person: number;
  readonly name: string;
  readonly face: number;
  readonly classId: number;
  readonly colour: number;
  readonly variant: number;
  readonly archer: boolean;
  readonly x: number;
  readonly facing: number;
  readonly hp: number;
  readonly resource: number;
  readonly maxHp: number;
  readonly maxResource: number;
  readonly level: number;
  readonly experience: number;
  readonly stats: readonly number[];
}

export interface TrainingSnapshot {
  readonly entry: TrainingOptions['entry'];
  readonly mode: TrainingOptions['mode'];
  readonly landscape: number;
  readonly round: number;
  readonly fighters: readonly [TrainingFighter, TrainingFighter];
}

type TrainingCue =
  | { readonly cue: 'open' | 'walk' | 'round' | 'closed' }
  | {
      readonly cue: 'duel-command';
      readonly player: DuelCommand;
      readonly opponent: DuelCommand;
    }
  | {
      readonly cue: 'hit';
      readonly attacker: TrainingSlot;
      readonly damage: number;
      readonly critical: boolean;
      readonly block: boolean;
    }
  | { readonly cue: 'clash'; readonly damage: number }
  | {
      readonly cue: 'speech';
      readonly slot: TrainingSlot;
      readonly text: string;
    }
  | {
      readonly cue: 'experience';
      readonly amount: number;
      readonly previousLevel: number;
    }
  | { readonly cue: 'duel-level'; readonly level: number }
  | {
      readonly cue: 'result';
      readonly result: TrainingResult;
      readonly fled: boolean;
    };

export type TrainingEffect = Readonly<{
  kind: 'training';
  state: TrainingSnapshot;
}> &
  TrainingCue;

export interface TrainingStep {
  readonly revision: number;
  readonly state: TrainingSnapshot;
  readonly effects: readonly TrainingEffect[];
  readonly commands: readonly TrainingCommand[];
  readonly closed: boolean;
  /** EV 4084: 0 loss or flight, 1 win, 2 draw. Null on external cancellation. */
  readonly result: TrainingResult | null;
}

const DUEL_COMMANDS = ['attack', 'charge', 'defend', 'evade'] as const;
const other = (slot: TrainingSlot): TrainingSlot => (slot === 0 ? 60 : 0);

/** One opponent in the small training window. Dispatch one offered command per
 * revision and play its effects in order before asking for the next command.
 * Menu selection, payment and rematches belong to the caller.
 * Normal mode follows Godot's fallback AI and its unwired strategy/item hooks.
 * Its exchange excludes on-hit statuses, reflect/drain, and equipment EXP.
 */
export class TrainingFight {
  readonly #actions: BattleActions;
  readonly #movement: BattleMovement;
  readonly #rolls: CombatRolls;
  readonly #stats: BattleStats;
  readonly #options: TrainingOptions;
  readonly #opponent: number;
  #records?: readonly Uint8Array[];
  #round = 1;
  #started = false;
  #closed = false;
  #result: TrainingResult | null = null;
  #effects: TrainingEffect[] = [];
  #step: TrainingStep;

  constructor(
    private readonly game: CampaignState,
    private readonly rules: DeploymentRules,
    options: TrainingOptions,
  ) {
    this.#options = { ...options, landscape: options.landscape & 0xff };
    this.#opponent = options.entry === 'script' ? options.opponent : OPPONENT;
    game.person(options.player);
    game.person(this.#opponent);
    this.#movement = new BattleMovement(game, rules);
    this.#actions = new BattleActions(game, rules, this.#movement);
    this.#rolls = new CombatRolls(game);
    this.#stats = new BattleStats(game, rules, this.#movement);
    const { memory } = game;
    memory.w32(this.#duelRecord + 0x1b, memory.r32(VIEW_ORIGIN));
    memory.w32(this.#duelRecord + 0x1f, memory.r32(VIEW_TARGET));
    memory.w8(MAP_FOCUS_UNIT, 0x38);
    memory.w32(MAP_SELECTION, 0xffff);
    this.#step = this.#withField(() => {
      if (options.entry === 'script')
        game.memory.w8(this.#duelRecord + 0x1a, game.memory.r8(SCREEN_MODE));
      if (options.entry === 'menu')
        this.#prepareOpponent(options.opponentLevel);
      if (this.#duelMode) this.#initializeDuel();
      for (const slot of SLOTS) this.#initializeFighter(slot);
      this.#emit({ cue: 'open' });
      return this.#publish(0);
    });
  }

  get step(): TrainingStep {
    return this.#step;
  }

  /** A stale revision or unavailable command is rejected without consuming RNG. */
  advance(revision: number, command: TrainingCommand): TrainingStep | null {
    if (
      revision !== this.#step.revision ||
      !this.#step.commands.includes(command)
    )
      return null;
    this.#step = this.#withField(() => {
      if (command === 'start') {
        this.#started = true;
        if (this.#duelMode) this.#walk(48, 192);
        else this.#walk(96, 144);
      } else if (command === 'flee') {
        this.#finish(0, true);
      } else {
        if (this.#duelMode) this.#duel(command);
        else this.#exchange(0);
        const opponent = this.game.unit(60);
        opponent.status = 0;
        if (!this.#duelMode && opponent.hp > 0) {
          const player = this.game.unit(0);
          player.flags = 0;
          if (
            player.hp > 0 &&
            this.#movement
              .attackRange(opponent)
              .some(
                ({ x, y }) =>
                  x === player.position.x && y === player.position.y,
              )
          )
            this.#exchange(60);
          opponent.flags = 0;
        }
        this.#endRound();
      }
      return this.#publish(revision + 1);
    });
    return this.#step;
  }

  cancel(): TrainingStep {
    if (!this.#closed)
      this.#step = this.#withField(() => {
        this.#close();
        return this.#publish(this.#step.revision + 1);
      });
    return this.#step;
  }

  get #duelMode(): boolean {
    return this.#options.mode === 2;
  }

  get #duelRecord(): number {
    return this.game.person(DUEL_RECORD).address;
  }

  #withField<T>(run: () => T): T {
    const { memory, variables } = this.game;
    const slots = SLOTS.map((slot) => this.game.unit(slot).address);
    const regions = [
      ...slots.map((address) => [address, UNIT_SIZE] as const),
      [MAP_DIMENSIONS, 2],
      [MAP_BUFFER + 0x642, 2],
      [MAP_BUFFER + MAP_OCCUPANCY_OFFSET, 4],
      [VIEW_ORIGIN, 4],
      [VIEW_TARGET, 4],
      [ATTACK_MODE, 1],
      [0x48e8c2, 2], // Candidate tile for AI calculations.
    ] as const;
    const saved = regions.map(([address, size]) => memory.slice(address, size));
    const prevMode = variables.ev(4087);
    try {
      slots.forEach((address, index) => {
        const record = this.#records?.[index];
        if (record) memory.write(address, record);
      });
      memory.w16(MAP_DIMENSIONS, 0x0104);
      memory.w16(MAP_BUFFER + 0x642, 0xffff);
      memory.w32(MAP_BUFFER + MAP_OCCUPANCY_OFFSET, 0x003cffff);
      memory.w32(VIEW_ORIGIN, 0);
      memory.w32(VIEW_TARGET, 0);
      memory.w8(ATTACK_MODE, 1);
      memory.w16(0x48e8c2, 0xffff);
      variables.setEv(4087, (prevMode & ~0xff) | this.#options.mode);
      const result = run();
      this.#records = this.#closed
        ? undefined
        : slots.map((address) => memory.slice(address, UNIT_SIZE));
      return result;
    } finally {
      regions.forEach(([address], index) =>
        memory.write(address, saved[index]),
      );
      variables.setEv(
        4087,
        this.#closed && this.#options.entry === 'script' ? 0 : prevMode,
      );
    }
  }

  #prepareOpponent(level: number): void {
    const { game } = this;
    const opponent = game.person(this.#opponent);
    if (!this.#duelMode) game.resetPerson(this.#opponent);
    const draw = game.random.draw(26, 'training-opponent-class');
    const base = draw < 13 ? draw * 3 : draw + 26;
    opponent.classId =
      this.#duelMode || base >= 38
        ? base
        : base + (level >= 40 ? 2 : Number(level >= 20));
    if (this.#duelMode) return;
    opponent.level = 0;
    levelUpPerson(
      game,
      opponent.id,
      level,
      (id) => this.rules.classes.get(id)?.growth,
    );
    equipCode(game, opponent, 0, 0, 0, this.rules);
    equipCode(game, opponent, 1, 0, 0, this.rules);
  }

  #initializeDuel(): void {
    const { memory, variables } = this.game;
    const record = this.#duelRecord;
    if (!memory.r8(DUEL_INITIALIZED)) {
      memory.w8(DUEL_INITIALIZED, 1);
      memory.w8(record + 0x19, 0);
      memory.w32(record + 0x15, 0x00010505);
      memory.w32(record + 0x11, 0x0f553232);
    }
    memory.w32(record + 0x38, variables.ev(4086));
    memory.w16(record + 0x3c, 0x500 | (variables.ev(4085) & 0xff));
  }

  #initializeFighter(slot: TrainingSlot): void {
    const { game } = this;
    const unit = game.unit(slot);
    const player = slot === 0;
    const person = game.person(player ? this.#options.player : this.#opponent);
    unit.personId = person.id;
    game.memory.w32(
      unit.address + 4,
      player
        ? this.#duelMode
          ? 0x40000
          : 0x30000
        : this.#duelMode
          ? 0x1023c
          : 0x2023c,
    );
    if (!player) game.memory.w32(unit.address + 8, 0xff);
    game.memory.w32(unit.address + 0xc, player ? 0x03070002 : 0x01020002);
    unit.setByte(0x21, player ? 240 : 0);
    unit.setByte(0x22, 56);
    if (this.#duelMode) {
      unit.hp = game.memory.r8(this.#duelRecord + (player ? 0x15 : 0x3c));
      unit.mp = 1;
    } else {
      unit.hp = maximumResource(game, person, this.rules, 5);
      unit.mp = maximumResource(game, person, this.rules, 6);
      for (let stat = 0; stat < 6; ++stat) unit.setBuff(stat, 3);
    }
  }

  #walk(enemyX: number, playerX: number): void {
    this.game.unit(0).setByte(0x21, playerX);
    this.game.unit(60).setByte(0x21, enemyX);
    this.#emit({ cue: 'walk' });
  }

  #exchange(slot: TrainingSlot): void {
    const { game } = this;
    const a = game.unit(slot);
    const d = game.unit(other(slot));
    const person = game.person(a.personId);
    const previousLevel = person.level;
    let exp = 0;
    this.#actions.trainingExchange(a, d, (strike) => {
      this.#emit({
        cue: 'hit',
        attacker: slot,
        damage: strike.damage,
        critical: strike.critical,
        block: false,
      });
      if (slot !== 0) return;
      const diff = game.person(d.personId).level - person.level;
      const kill =
        d.hp > 0
          ? 0
          : d.personId === game.memory.r16(BOSS)
            ? 48
            : Math.trunc(64 / (Math.max(-diff, 0) + 2));
      exp = Math.max(exp, kill + 2 * Math.min(Math.max(diff, -1), 47) + 6);
    });
    if (!exp) return;
    const progression = this.#actions.progression;
    exp = Math.trunc(
      (exp * (100 + progression.equipmentExpBonus(person))) / 100,
    );
    if (game.variables.ev(4079) !== 0)
      exp *= game.memory.r8(DOUBLE_EXP + slot) ? 4 : 2;
    progression.gainExp(a, exp);
    this.#emit({ cue: 'experience', amount: exp, previousLevel });
  }

  #duel(playerCommand: DuelCommand): void {
    const player = this.game.unit(0);
    const enemy = this.game.unit(60);
    let opponent: DuelCommand;
    while (true) {
      opponent =
        DUEL_COMMANDS[this.game.random.draw(4, 'training-duel-opponent')];
      if (opponent === 'charge' && enemy.mp < 3) continue;
      if (opponent === 'evade' && player.mp < 3) continue;
      const passive = opponent === 'defend' || opponent === 'evade';
      if (passive && player.byte(0x20) >= 3) continue;
      player.setByte(0x20, passive ? player.byte(0x20) + 1 : 0);
      break;
    }
    const playerActive =
      playerCommand === 'attack' || playerCommand === 'charge';
    const enemyActive = opponent === 'attack' || opponent === 'charge';
    this.#emit({ cue: 'duel-command', player: playerCommand, opponent });
    this.#walk(
      enemyActive ? (playerActive ? 96 : 144) : 48,
      playerActive ? (enemyActive ? 144 : 96) : 192,
    );
    if (playerCommand === 'charge') player.mp -= 3;
    if (opponent === 'charge') enemy.mp -= 3;
    if (playerActive && enemyActive) {
      if (playerCommand === 'attack' && opponent === 'attack') this.#clash(1);
      else if (playerCommand === 'attack') this.#hit(60, 2);
      else if (opponent === 'attack') this.#hit(0, 2);
      else this.#chargeClash();
    } else if (playerActive) this.#duelAttack(0, playerCommand, opponent);
    else if (enemyActive) this.#duelAttack(60, opponent, playerCommand);
  }

  #chargeClash(): void {
    const draw = this.game.random.draw(4, 'training-duel-charge');
    if (draw === 1 || draw === 2) {
      const slot = draw === 1 ? 0 : 60;
      this.#speak(slot, '疾如流星，势如闪电！');
      this.#hit(slot, 2);
    } else {
      this.#clash(draw === 0 ? 0 : 2);
      if (this.game.unit(0).hp && this.game.unit(60).hp)
        this.#speak(0, '哼！再来！');
    }
  }

  #duelAttack(
    slot: TrainingSlot,
    command: DuelCommand,
    targetCommand: DuelCommand,
  ): void {
    const block = targetCommand === 'defend';
    if ((block && command === 'charge') || (!block && command === 'attack')) {
      this.#hit(slot, 1, block);
    } else if (this.#duelChance(slot, block)) {
      this.#speak(slot, block ? '哼！防的住吗？' : '早就知道你要躲。');
      this.#hit(slot, 1, block);
    } else {
      if (!block) this.game.unit(slot).setByte(0x21, slot === 0 ? 208 : 32);
      this.#hit(slot, 0, block);
      this.#speak(slot, '失手了！');
      const target = other(slot);
      if (!block) this.game.unit(target).setByte(0x21, target === 0 ? 192 : 48);
      this.#hit(target, block ? 1 : 2);
    }
  }

  #duelChance(slot: TrainingSlot, block: boolean): boolean {
    const record = this.#duelRecord;
    const { memory } = this.game;
    const index = block ? (slot === 0 ? 0 : 1) : slot === 0 ? 3 : 2;
    const player = memory.r8(record + 0x11 + index);
    const enemy = memory.r8(record + 0x38 + index);
    const rate =
      slot === 0 ? Math.max(player - enemy, 0) : (100 + enemy - player) & 0xff;
    return this.#rolls.chance(rate, 'training-duel-chance');
  }

  #hit(attacker: TrainingSlot, damage: number, block = false): void {
    this.#damage(this.game.unit(other(attacker)), damage);
    this.#emit({ cue: 'hit', attacker, damage, critical: false, block });
  }

  #clash(damage: number): void {
    this.#damage(this.game.unit(60), damage);
    this.#damage(this.game.unit(0), damage);
    this.#emit({ cue: 'clash', damage });
  }

  #speak(slot: TrainingSlot, text: string): void {
    this.#emit({ cue: 'speech', slot, text });
  }

  #damage(unit: UnitView, damage: number): void {
    unit.hp -= damage;
    unit.mp = Math.min(unit.mp + damage, 5);
  }

  #endRound(): void {
    const player = this.game.unit(0);
    const enemy = this.game.unit(60);
    if (!player.hp) this.#finish(0);
    else if (!enemy.hp) this.#finish(1);
    else if (this.#round === 10) this.#finish(2);
    else {
      ++this.#round;
      if (this.#duelMode) {
        player.mp = Math.min(player.mp + 1, 5);
        enemy.mp = Math.min(enemy.mp + 1, 5);
      }
      this.#emit({ cue: 'round' });
      if (this.#duelMode) this.#walk(48, 192);
    }
  }

  #finish(result: TrainingResult, fled = false): void {
    this.#result = result;
    this.game.variables.setEv(4084, result);
    this.#emit({ cue: 'result', result, fled });
    if (
      this.#duelMode &&
      (result === 1 || (result === 2 && this.#options.entry === 'menu'))
    )
      this.#duelLevelUp();
    this.#close();
  }

  #duelLevelUp(): void {
    const { memory, random } = this.game;
    const record = this.#duelRecord;
    if (this.#options.entry === 'menu')
      memory.w8(record + 0x19, (memory.r8(record + 0x19) + 1) & 0xff);
    const level = memory.r8(record + 0x17);
    if (level >= 43) return;
    const wins = memory.r8(record + 0x18);
    memory.w8(record + 0x18, wins < 4 ? wins + 1 : 0);
    if (wins < 4) return;
    memory.w8(record + 0x17, level + 1);
    const canRaise = [60, 60, 95, 25, 7].map((cap, index) => {
      const value = memory.r8(record + 0x11 + index);
      return index === 2 || index === 3 ? value !== cap : value < cap;
    });
    if (canRaise.some(Boolean)) {
      let index: number;
      do {
        index = random.draw(5, 'training-duel-growth');
      } while (!canRaise[index]);
      const address = record + 0x11 + index;
      memory.w8(address, (memory.r8(address) + 1) & 0xff);
    }
    this.#emit({ cue: 'duel-level', level: level + 1 });
  }

  #close(): void {
    const { memory, variables } = this.game;
    this.#closed = true;
    if (this.#options.entry === 'script') {
      variables.setEv(4086, 0);
      variables.setEv(4085, 5);
      memory.w32(0x49476c, 0xffffffff);
      memory.w8(0x494728, 1);
    }
    this.#emit({ cue: 'closed' });
  }

  #fighter(slot: TrainingSlot): TrainingFighter {
    const { game } = this;
    const unit = game.unit(slot);
    const person = game.person(unit.personId);
    const family = battleFamily(person.classId);
    return Object.freeze({
      slot,
      person: person.id,
      name: person.name.replace(/[0-9]/g, ''),
      face: person.resolvedFace,
      classId: person.classId,
      colour: unit.kind,
      variant: game.memory.r16(S_SPRITES + 2 * person.id),
      archer: family < 40 && game.memory.r8(0x4d2160 + family) !== 0,
      x: unit.byte(0x21),
      facing: unit.facing,
      hp: unit.hp,
      resource: unit.mp,
      maxHp: this.#duelMode ? 7 : maximumResource(game, person, this.rules, 5),
      maxResource: this.#duelMode
        ? 5
        : maximumResource(game, person, this.rules, 6),
      level: person.level,
      experience: person.exp,
      stats: Object.freeze(
        this.#duelMode
          ? []
          : [0, 1, 2, 3, 4].map((stat) => this.#stats.unitStat(unit, stat)),
      ),
    });
  }

  #snapshot(): TrainingSnapshot {
    return Object.freeze({
      entry: this.#options.entry,
      mode: this.#options.mode,
      landscape: this.#options.landscape,
      round: this.#round,
      fighters: Object.freeze([this.#fighter(0), this.#fighter(60)] as const),
    });
  }

  #emit(cue: TrainingCue): void {
    this.#effects.push(
      Object.freeze({ kind: 'training', state: this.#snapshot(), ...cue }),
    );
  }

  #publish(revision: number): TrainingStep {
    const commands: TrainingCommand[] = [];
    if (!this.#closed) {
      if (!this.#started) commands.push('start');
      else {
        commands.push('attack');
        if (this.#duelMode) {
          commands.push('defend', 'evade');
          if (this.game.unit(0).mp >= 3) commands.push('charge');
        }
        if (this.#options.entry === 'menu') commands.push('flee');
      }
    }
    const step = Object.freeze({
      revision,
      state: this.#snapshot(),
      effects: Object.freeze(this.#effects),
      commands: Object.freeze(commands),
      closed: this.#closed,
      result: this.#result,
    });
    this.#effects = [];
    return step;
  }
}
