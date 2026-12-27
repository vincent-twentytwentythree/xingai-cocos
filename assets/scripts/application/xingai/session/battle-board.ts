import {
  BATTLE_STATE,
  maximumResource,
  type DeploymentRules,
} from '../../../core/xingai/battle/map/deployment';
import {
  BattleMap,
  type BattleMapDefinition,
} from '../../../core/xingai/battle/map/map';
import { BattleMovement } from '../../../core/xingai/battle/map/movement';
import { battleFamily } from '../../../core/xingai/battle/map/terrain';
import { BATTLE_PHASE } from '../../../core/xingai/battle/turns/phases';
import { battleVisibility } from '../../../core/xingai/battle/turns/upkeep';
import type { CampaignState } from '../../../core/xingai/state/records/campaign';
import { GS, UNIT_COUNT } from '../../../core/xingai/state/records/layout';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';

export type BattleBoardMap = Pick<
  BattleMapDefinition,
  'id' | 'imageKey' | 'width' | 'height'
>;

export interface BattleBoardUnit {
  readonly slot: number;
  readonly occupiesCell: boolean;
  readonly person: number;
  readonly kind: number;
  readonly cell: UnitPosition;
  readonly facing: number;
  readonly resource: string;
  readonly stepMilliseconds: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly mp: number;
  readonly maxMp: number;
  readonly morale?: number;
  readonly status: readonly number[];
  readonly buffs: readonly number[];
  readonly terrainEffect?: number;
  readonly friendly: boolean;
  readonly overviewSide: number;
  readonly overviewVisible: boolean;
  readonly overviewSpent: boolean;
  readonly moved: boolean;
  readonly spent: boolean;
}

export interface BattleBoardSnapshot {
  /** Reference identity changes every time the host creates a battlefield. */
  readonly map: BattleBoardMap;
  readonly round: number;
  readonly roundLimit: number;
  readonly phase: 'player' | 'ally' | 'enemy';
  readonly weather: number;
  readonly objective: string;
  readonly terrain: readonly number[];
  readonly terrainNames: readonly string[];
  readonly artwork: BattleBoardArtwork;
  readonly units: readonly BattleBoardUnit[];
}

export interface BattleBoardTint {
  readonly color: number;
  readonly level: number;
  readonly mode: number;
}

export interface BattleBoardArtwork {
  readonly patches: readonly {
    readonly cell: UnitPosition;
    readonly patch: number;
  }[];
  readonly markers: readonly {
    readonly cell: UnitPosition;
    readonly marker: number;
  }[];
  readonly hideCellFrames: boolean;
  readonly tint: BattleBoardTint;
  readonly visibility: readonly number[];
}

const TERRAIN_NAMES = [
  '平原',
  '草原',
  '树林',
  '荒地',
  '山地',
  '岩山',
  '山崖',
  '雪原',
  '桥梁',
  '浅滩',
  '沼泽',
  '池塘',
  '小河',
  '大河',
  '栅栏',
  '城墙',
  '城内',
  '城门',
  '城池',
  '关隘',
  '鹿砦',
  '村庄',
  '兵营',
  '民居',
  '宝物库',
  '水池',
  '火',
  '船',
  '祭坛',
  '地下',
  '地雷',
  '战壕',
  '掩体',
  '工事',
];
const EMPTY_NUMBERS: readonly number[] = Object.freeze([]);
const EMPTY_NAMES: readonly string[] = Object.freeze([]);

export function battleUnitSheet(
  classId: number,
  variant: number,
  kind: number,
): string {
  let graphic = classId;
  if (variant > 32) graphic = variant + 0x8f;
  else if (variant > 0) graphic = 0x50 + 3 * (variant - 1) + (classId % 3);
  const entry =
    graphic < 0x50 ? graphic * 3 + Math.min(kind, 2) : graphic + 0xa0;
  return `gfx/units/mov/${String(entry).padStart(3, '0')}.png`;
}

export function battleBoardSnapshot(
  state: CampaignState,
  map: BattleBoardMap,
  rules: DeploymentRules,
  objective?: string,
): BattleBoardSnapshot {
  const { memory, variables } = state;
  const movement =
    objective !== undefined ? new BattleMovement(state, rules) : undefined;
  const field = movement?.map ?? new BattleMap(memory);
  const tint = Object.freeze({
    color: memory.r32(0x501bd4),
    level: memory.r8(0x501bd3),
    mode: memory.r8(0x501bd2),
  });
  const visibility =
    tint.mode >= 2
      ? Object.freeze(
          Array.from(
            battleVisibility(
              state,
              movement ?? new BattleMovement(state, rules),
            ),
          ),
        )
      : EMPTY_NUMBERS;
  const fog = tint.mode >= 2 && (variables.ev(4087) & 0xff) === 0;
  const terrain =
    movement &&
    Array.from({ length: map.width * map.height }, (_, i) =>
      field.rawTerrainAt({
        x: i % map.width,
        y: Math.floor(i / map.width),
      }),
    );
  const terrainNames =
    movement &&
    TERRAIN_NAMES.map((fallback, id) => {
      const address = memory.r32(0x48bdb0 + 4 * id);
      return (
        (address && state.codec.decode(memory.slice(address, 16))) || fallback
      );
    });
  const units: BattleBoardUnit[] = [];
  const instantMovement = memory.r8(0x501a79) !== 0;
  const movementSpeed = Math.min(memory.r8(GS + 2), 2);
  for (let slot = 0; slot < UNIT_COUNT; ++slot) {
    const unit = state.unit(slot);
    if (!unit.onMap) continue;
    const person = state.person(unit.personId);
    const family = battleFamily(person.classId);
    const slowWalk = family >= 0x28 || memory.r8(0x4d20e8 + family) !== 0;
    const hp = unit.hp;
    const cell = unit.position;
    const index = cell.y * map.width + cell.x;
    const tile = movement?.terrainAt(cell);
    if (terrain && tile !== undefined && field.inBounds(cell))
      terrain[index] = tile;
    units.push(
      Object.freeze({
        slot,
        occupiesCell: field.slotAt(cell) === slot,
        person: unit.personId,
        kind: unit.kind,
        cell: Object.freeze(cell),
        facing: unit.facing,
        resource: battleUnitSheet(
          person.classId,
          person.battleSprite,
          unit.kind,
        ),
        stepMilliseconds: instantMovement
          ? 0
          : (slowWalk ? [50, 200, 400] : [50, 100, 200])[movementSpeed],
        hp,
        maxHp: maximumResource(state, person, rules, 5),
        mp: unit.mp,
        maxMp: maximumResource(state, person, rules, 6),
        morale: movement && variables.ev(4059) === 0 ? person.sp : undefined,
        status: movement
          ? Object.freeze(
              Array.from({ length: 4 }, (_, i) => unit.statusTurns(i)),
            )
          : EMPTY_NUMBERS,
        buffs: movement
          ? Object.freeze(Array.from({ length: 6 }, (_, i) => unit.buff(i)))
          : EMPTY_NUMBERS,
        terrainEffect:
          movement && tile !== undefined
            ? movement.terrainProfile(unit, tile).effect
            : undefined,
        friendly: unit.side === 1,
        overviewSide:
          unit.kind > 6
            ? 0
            : unit.kind === 3 && (variables.ev(4053) & 0xff) !== 0
              ? 7
              : unit.kind,
        overviewVisible: !fog || (visibility[index] & 0xd) !== 0,
        overviewSpent: unit.ai === 7 && (unit.flags & 6) === 6,
        moved: unit.moved,
        spent: hp > 0 && (unit.flags & 6) === 6,
      }),
    );
  }
  const { patches, markers } = field.obstacleArtwork();
  for (const entry of [...patches, ...markers]) {
    Object.freeze(entry.cell);
    Object.freeze(entry);
  }
  return Object.freeze({
    map,
    round: memory.r8(BATTLE_STATE + 2) + 1,
    roundLimit: memory.r8(BATTLE_STATE + 3),
    phase:
      (['player', 'ally', 'enemy'] as const)[memory.r8(BATTLE_PHASE)] ??
      'player',
    weather: field.weather,
    objective: objective ?? '',
    terrain: terrain ? Object.freeze(terrain) : EMPTY_NUMBERS,
    terrainNames: terrainNames ? Object.freeze(terrainNames) : EMPTY_NAMES,
    artwork: Object.freeze({
      patches: Object.freeze(patches),
      markers: Object.freeze(markers),
      hideCellFrames: (variables.ev(4049) & 0xff) === 1,
      tint,
      visibility,
    }),
    units: Object.freeze(units),
  });
}
