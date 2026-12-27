import type { BattleResultPanel } from '../../../core/xingai/battle/results';
import type { UnitPosition } from '../../../core/xingai/state/records/unit';
import { BATTLE_CELL, BATTLE_VIEW } from './layout';

export const RESULT_PANEL_SIZE = { width: 192, height: 144 };
const TICK = 50;

export function resultPanelPosition(cell: UnitPosition, camera: UnitPosition) {
  const column = cell.x - Math.floor(camera.x / BATTLE_CELL);
  const row = cell.y - Math.floor(camera.y / BATTLE_CELL);
  const x =
    (cell.x +
      (column < Math.floor(BATTLE_VIEW.width / BATTLE_CELL / 2) ? 1 : -4)) *
      BATTLE_CELL -
    camera.x;
  const y =
    (cell.y -
      (row < Math.floor(BATTLE_VIEW.height / BATTLE_CELL / 2) ? 0 : 2)) *
      BATTLE_CELL -
    camera.y;
  if (
    x + RESULT_PANEL_SIZE.width <= 0 ||
    x >= BATTLE_VIEW.width ||
    y + RESULT_PANEL_SIZE.height <= 0 ||
    y >= BATTLE_VIEW.height
  )
    return;
  return { x, y };
}

export function resultPanelTiming(panel: BattleResultPanel) {
  const { before, after, displayMode, effectKind } = panel;
  const main =
    before.hp !== after.hp ||
    before.mp !== after.mp ||
    (displayMode === 'exp' ? before.exp !== after.exp : effectKind !== 0);
  const equipment = panel.weaponExp !== 0 || panel.armourExp !== 0;
  const itemStart = main ? 9 : 0;
  return {
    main,
    equipment,
    itemStart,
    duration:
      (itemStart + (equipment ? 4 : 0) + (panel.longWait ? 8 : 4)) * TICK,
  };
}

export function resultPanelFrame(
  panel: BattleResultPanel,
  elapsed: number,
  timing = resultPanelTiming(panel),
) {
  const { before, after, effectKind, hpLoss, mpLoss } = panel;
  const tick = Math.floor(elapsed / TICK);
  const exp = panel.displayMode === 'exp';
  const mainStep = Math.max(0, 5 - tick);
  const itemStep = Math.max(0, 4 - (tick - timing.itemStart));
  const animate = (
    start: number,
    end: number,
    amount: number,
    step: number,
    divisor: number,
  ) =>
    tick && timing.main
      ? Math.max(0, end + Math.trunc(amount / divisor) * step)
      : start;
  const equipment = (start: number, gain: number) =>
    tick > timing.itemStart
      ? (start + gain - Math.trunc(gain / 3) * itemStep) & 0xff
      : start;
  return {
    hp: animate(before.hp, after.hp, hpLoss, mainStep, 4),
    mp: animate(before.mp, after.mp, mpLoss, mainStep, 4),
    third: exp
      ? animate(before.exp, after.exp, -(after.exp - before.exp), mainStep, 4)
      : animate(before.sp, after.sp, -effectKind, mainStep, 4),
    weaponExp: equipment(before.weaponExp, panel.weaponExp),
    armourExp: equipment(before.armourExp, panel.armourExp),
  };
}
