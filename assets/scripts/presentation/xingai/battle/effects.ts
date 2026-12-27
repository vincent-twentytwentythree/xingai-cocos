import type { BattleBoardTint } from '../../../application/xingai/session/battle-board';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { BATTLE_CELL, BATTLE_VIEW, type ScriptedBattleCamera } from './layout';

export const BATTLE_TICK_MILLISECONDS = 50;
export const BATTLE_START_TICKS = 20;

export type BattleReaction = 'hurt' | 'defend' | 'cheer';

// The strategy result bytes distinguish misses, losses and recovery, even
// when a buff changes no HP. Other status codes have no reaction sprite.
export function strategyReaction(
  code: number,
  value: number,
): BattleReaction | undefined {
  if (value > 0 || (code & 0x70) === 0x40) return 'hurt';
  if (value < 0 || (code & 0x70) === 0x50) return 'cheer';
  if (code === 0) return 'defend';
  return undefined;
}

export type ScriptedUnitPose =
  'stand' | 'walk' | 'still' | 'weak' | 'attack' | 'defend' | 'hurt' | 'cheer';

export interface ScriptedPoseStep {
  readonly pose: ScriptedUnitPose;
  readonly ticks?: number;
  readonly cue?: number;
  readonly facing?: number;
  readonly frame?: number;
  readonly dim?: boolean;
}

export function advanceScriptedPoseCamera(
  camera: ScriptedBattleCamera,
  preTicks: number,
  steps: readonly ScriptedPoseStep[],
  postTicks: number,
): void {
  camera.wait(preTicks * BATTLE_TICK_MILLISECONDS);
  for (const { ticks = 0 } of steps)
    camera.wait(ticks * BATTLE_TICK_MILLISECONDS);
  camera.wait(postTicks * BATTLE_TICK_MILLISECONDS);
}

export function advanceScriptedEffectCamera(
  camera: ScriptedBattleCamera,
  frameMilliseconds: number,
  frames: number,
): void {
  // Each animation frame has its own native timer. The final timer resumes
  // the script before the camera tween consumes that scene step.
  for (let frame = 0; frame < frames; frame++) camera.wait(frameMilliseconds);
}

export function scriptedPoseSteps(action: number): readonly ScriptedPoseStep[] {
  const stand = { pose: 'stand' } as const;
  const attack = (ticks: number, cue: number) =>
    Array.from({ length: 4 }, (_, frame): ScriptedPoseStep => ({
      pose: 'attack',
      ticks,
      frame,
      cue: frame === 0 ? cue : undefined,
    }));
  switch (action) {
    case 0:
      return [stand];
    case 1:
      return [{ pose: 'cheer', cue: 8 }];
    case 2:
      return [{ pose: 'defend', cue: 8 }];
    case 3:
      return [{ pose: 'hurt', cue: 8 }];
    case 4:
      return [{ pose: 'weak', cue: 8 }];
    case 5:
      return [{ pose: 'attack', cue: 8 }];
    case 6:
      return [...attack(1, 7), stand];
    case 7:
      return [...attack(2, 7), ...attack(2, 7), stand];
    case 8:
      return [
        { pose: 'walk', facing: 1, ticks: 8, cue: 6 },
        { pose: 'walk', facing: 3, ticks: 8 },
        { pose: 'walk', facing: 0, ticks: 8, cue: 6 },
        { pose: 'walk', facing: 2, ticks: 8 },
        stand,
      ];
    case 9:
      return [{ pose: 'weak', ticks: 48, cue: 8 }];
    case 10:
      return [
        { pose: 'hurt', ticks: 2, dim: true, cue: 8 },
        { pose: 'hurt', ticks: 3 },
        stand,
      ];
    case 11:
    case 12:
      return [
        ...Array.from({ length: 9 }, (_, index): ScriptedPoseStep => ({
          pose: 'still',
          facing: [2, 3, 0, 1][index & 3],
          ticks: action === 11 ? 2 : 3,
        })),
        action === 11 ? { pose: 'cheer' } : stand,
      ];
    default:
      return [];
  }
}

export function scriptedPoseFrame(
  step: ScriptedPoseStep,
  facing: number,
  cycle: number,
) {
  const direction = step.facing ?? facing;
  const row = direction === 0 ? 1 : direction === 1 || direction === 3 ? 2 : 0;
  const mirror = direction === 1;
  switch (step.pose) {
    case 'stand':
    case 'walk':
      return { sheet: 'mov', index: row * 2 + cycle, mirror } as const;
    case 'still':
      return { sheet: 'mov', index: 6 + row, mirror } as const;
    case 'weak':
      return { sheet: 'mov', index: 9 + cycle, mirror: false } as const;
    case 'attack':
      return {
        sheet: 'atk',
        index: row * 4 + (step.frame ?? 0),
        mirror,
      } as const;
    case 'defend':
      return { sheet: 'spc', index: row, mirror } as const;
    case 'hurt':
      return { sheet: 'spc', index: 3, mirror: false } as const;
    case 'cheer':
      return { sheet: 'spc', index: 4, mirror: false } as const;
  }
}

export interface CellAnimation {
  readonly size: readonly [number, number];
  readonly delay_ms: number;
  readonly id: number;
  readonly sound?: number;
  readonly images: number;
  readonly records: readonly {
    readonly image: number;
    readonly dx: number;
    readonly dy: number;
    readonly opacity: number;
    readonly cue: number;
  }[];
}

export type CellAnimationIndex = Readonly<
  Record<
    'xben' | 'mcall' | 'dt',
    { readonly anims: Readonly<Record<string, CellAnimation>> }
  >
>;

export function battleCellOnScreen(
  cell: UnitPosition,
  camera: UnitPosition,
): boolean {
  const x = (cell.x + 0.5) * BATTLE_CELL - camera.x;
  const y = (cell.y + 0.5) * BATTLE_CELL - camera.y;
  return x >= 0 && x < BATTLE_VIEW.width && y >= 0 && y < BATTLE_VIEW.height;
}

export function battleMarkArtwork(
  kind: number,
  tick: number,
  hideCellFrames: boolean,
) {
  switch (kind) {
    case 0:
    case 1:
    case 2:
      return {
        key: 'gfx/ui/u_select/19.png',
        frame: kind ? kind * 2 + 2 + (tick & 1) : tick & 3,
        alpha: kind ? 255 : 179,
      };
    case 3:
      if (!hideCellFrames)
        return { key: 'gfx/ui/mark/07.png', frame: 3, alpha: 255 };
      return;
    default:
      if (kind < 0xcc)
        return { key: 'gfx/ui/u_select/16.png', frame: 1, alpha: 255 };
  }
}

export function battleTintAlpha(
  { level, mode }: BattleBoardTint,
  visibility = 0,
): number {
  if (!mode || !level) return 0;
  const percent = mode >= 2 && (visibility & 0xd) !== 0 ? mode : level;
  return Math.floor((Math.min(percent, 100) * 255) / 100);
}
