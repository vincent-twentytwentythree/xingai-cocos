import type {
  BattleBoardMap,
  BattleBoardUnit,
} from '../../../application/xingai/session/battle-board';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { AUTO_BATTLE_OVERVIEW } from '../../../core/xingai/state/records/settings';

export const BATTLE_CELL = 48;
export const BATTLE_VIEW = { width: 640, height: 480 };
export const BATTLE_ABILITY_ROW_HEIGHT = 24;

export interface BattleOverviewState {
  map?: BattleBoardMap;
  open: boolean;
  position?: UnitPosition;
}

export function resetBattleOverview(
  state: BattleOverviewState,
  map: BattleBoardMap,
  settingsBits: number,
): void {
  state.map = map;
  state.open = (settingsBits & AUTO_BATTLE_OVERVIEW) !== 0;
  state.position = undefined;
}

export function battleAbilityMenuLayout(
  itemCount: number,
  textWidth: number,
  firstEnabledRow: number,
) {
  const header = BATTLE_ABILITY_ROW_HEIGHT;
  const padding = 10;
  const visibleRows = Math.max(
    1,
    Math.min(
      itemCount,
      Math.floor(
        (BATTLE_VIEW.height - 8 - 2 * padding - header) /
          BATTLE_ABILITY_ROW_HEIGHT,
      ),
    ),
  );
  const listHeight = visibleRows * BATTLE_ABILITY_ROW_HEIGHT;
  const width = Math.min(
    BATTLE_VIEW.width - 8,
    Math.max(160, textWidth) + 2 * padding + 16,
  );
  const height = listHeight + header + 2 * padding;
  return {
    width,
    height,
    listHeight,
    rowTop: padding + header,
    scrollTop:
      Math.max(0, firstEnabledRow - visibleRows + 1) *
      BATTLE_ABILITY_ROW_HEIGHT,
  };
}

export function battleActionMenuPosition(
  cellOrigin: UnitPosition,
  width: number,
  height: number,
): UnitPosition {
  const { x, y } = cellOrigin;
  const beside =
    x < BATTLE_VIEW.width / 2 ? x + 56 : x - Math.max(108, width + 8);
  // Leave room for the top tools and the bottom title / fast-forward controls.
  return {
    x: Math.max(6, Math.min(BATTLE_VIEW.width - width - 6, beside)),
    y: Math.max(30, Math.min(BATTLE_VIEW.height - height - 36, y - 60)),
  };
}

export function clampBattleCamera(
  map: BattleBoardMap,
  point: UnitPosition,
): UnitPosition {
  return {
    x: Math.min(
      Math.max(0, map.width * BATTLE_CELL - BATTLE_VIEW.width),
      Math.max(0, point.x),
    ),
    y: Math.min(
      Math.max(0, map.height * BATTLE_CELL - BATTLE_VIEW.height),
      Math.max(0, point.y),
    ),
  };
}

export function centerBattleCamera(
  map: BattleBoardMap,
  cell: UnitPosition,
): UnitPosition {
  return clampBattleCamera(map, {
    x: (cell.x + 0.5) * BATTLE_CELL - BATTLE_VIEW.width / 2,
    y: (cell.y + 0.5) * BATTLE_CELL - BATTLE_VIEW.height / 2,
  });
}

export function battleCameraNeedsFocus(
  camera: UnitPosition,
  cell: UnitPosition,
): boolean {
  const margin = BATTLE_CELL * 1.5;
  const x = cell.x * BATTLE_CELL - camera.x;
  const y = cell.y * BATTLE_CELL - camera.y;
  return (
    x < margin ||
    y < margin ||
    x + BATTLE_CELL > BATTLE_VIEW.width - margin ||
    y + BATTLE_CELL > BATTLE_VIEW.height - margin
  );
}

export function battleCameraDuration(
  start: UnitPosition,
  target: UnitPosition,
) {
  const distance = Math.hypot(target.x - start.x, target.y - start.y);
  return distance < 1 ? 0 : Math.min(450, Math.max(120, distance / 0.9));
}

const BATTLE_SCENE_STEP = 1 / 30;

/** The authored camera advances on scene steps. Browser asset loading and
 * render frames can take longer without changing the dialogue's opening dock.
 */
export class ScriptedBattleCamera {
  private pan?: {
    start: UnitPosition;
    target: UnitPosition;
    duration: number;
    frames: number;
  };
  private afterTimers = false;

  reset(): void {
    this.pan = undefined;
    this.afterTimers = false;
  }

  focus(visible: UnitPosition, target: UnitPosition): void {
    const start = this.position ?? visible;
    this.pan = {
      start,
      target,
      duration: battleCameraDuration(start, target),
      frames: 0,
    };
  }

  get position(): UnitPosition | undefined {
    if (!this.pan) return;
    const { start, target, duration, frames } = this.pan;
    const fraction =
      duration === 0
        ? 1
        : Math.min(1, (frames * BATTLE_SCENE_STEP * 1000) / duration);
    return {
      x: start.x + (target.x - start.x) * fraction,
      y: start.y + (target.y - start.y) * fraction,
    };
  }

  wait(milliseconds: number): void {
    if (milliseconds <= 0) return;
    let frames = 0;
    // Timers are processed before tweens and resume the script on the frame
    // that reaches zero. A timer created by another timer starts on the next
    // scene step, allowing the camera tween to advance first.
    for (
      let seconds = milliseconds / 1000;
      seconds > 0;
      seconds -= BATTLE_SCENE_STEP
    )
      frames++;
    if (this.pan) this.pan.frames += frames - Number(!this.afterTimers);
    this.resumeFromTimer();
  }

  resumeFromTimer(): void {
    this.afterTimers = true;
  }

  walk(stepMilliseconds: number, cells: number): void {
    if (stepMilliseconds <= 0 || cells === 0) return;
    if (this.pan) {
      // Each cell starts its own position tween. Accumulated scene steps
      // reach 100 ms in three frames and reach 200 ms in seven frames.
      const seconds = stepMilliseconds / 1000;
      let frames = 0;
      for (let elapsed = 0; elapsed < seconds; elapsed += BATTLE_SCENE_STEP)
        frames++;
      this.pan.frames += frames * cells;
    }
    // A new pan started by the finishing walk tween advances next frame.
    this.afterTimers = false;
  }
}

export function battleCellAt(
  map: BattleBoardMap,
  camera: UnitPosition,
  { x, y }: UnitPosition,
): UnitPosition | undefined {
  if (x < 0 || y < 0 || x >= BATTLE_VIEW.width || y >= BATTLE_VIEW.height)
    return;
  const cell = {
    x: Math.floor((x + camera.x) / BATTLE_CELL),
    y: Math.floor((y + camera.y) / BATTLE_CELL),
  };
  if (cell.x < map.width && cell.y < map.height) return cell;
}

export function battleUnitPose(
  unit: BattleBoardUnit,
  frame: number,
  walking = false,
) {
  if (!walking && (unit.hp === 0 || unit.hp * 5 < unit.maxHp * 2))
    return { index: 9 + frame, mirror: false };
  const direction = unit.facing === 0 ? 1 : unit.facing === 2 ? 0 : 2;
  return { index: direction * 2 + frame, mirror: unit.facing === 1 };
}
