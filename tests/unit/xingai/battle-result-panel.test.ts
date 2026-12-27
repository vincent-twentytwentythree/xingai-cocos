import { expect, it } from 'vitest';
import type { BattleResultPanel } from '../../../assets/scripts/core/xingai/battle/results';
import {
  resultPanelFrame,
  resultPanelPosition,
  resultPanelTiming,
} from '../../../assets/scripts/presentation/xingai/battle/result-panel-frame';

const before = {
  hp: 50,
  mp: 20,
  exp: 98,
  sp: 16,
  weaponExp: 253,
  armourExp: 10,
};
const result: BattleResultPanel = {
  kind: 'result-panel',
  slot: 0,
  cell: { x: 12, y: 8 },
  name: 'Unit',
  level: 4,
  className: 'Class',
  effectKind: 0x100,
  displayMode: 'exp',
  hpLoss: 16,
  mpLoss: -4,
  expGain: 12,
  weaponExp: 6,
  armourExp: 0,
  longWait: true,
  focus: false,
  maxHp: 60,
  maxMp: 30,
  weaponLevel: 2,
  armourLevel: undefined,
  before,
  after: { ...before, hp: 34, mp: 24, exp: 100, weaponExp: 3 },
};

it('places the result window beside the unit relative to the live camera', () => {
  expect(resultPanelPosition({ x: 2, y: 3 }, { x: 1, y: 2 })).toEqual({
    x: 143,
    y: 142,
  });
  expect(resultPanelPosition(result.cell, { x: 50, y: 70 })).toEqual({
    x: 334,
    y: 218,
  });
  expect(resultPanelPosition({ x: 55, y: 55 }, { x: 0, y: 0 })).toBeUndefined();
});

it('plays five gauge steps before four equipment steps and the long hold', () => {
  expect(resultPanelTiming(result)).toEqual({
    main: true,
    equipment: true,
    itemStart: 9,
    duration: 1050,
  });
  expect(resultPanelFrame(result, 0)).toEqual({
    hp: 50,
    mp: 20,
    third: 98,
    weaponExp: 253,
    armourExp: 10,
  });
  expect(resultPanelFrame(result, 100)).toMatchObject({
    hp: 46,
    mp: 21,
    third: 100,
  });
  expect(resultPanelFrame(result, 450)).toMatchObject({
    hp: 34,
    mp: 24,
    weaponExp: 253,
  });
  expect(resultPanelFrame(result, 550).weaponExp).toBe(255);
  expect(resultPanelFrame(result, 650).weaponExp).toBe(3);
});

it('animates SP and keeps MAX EXP intact during a short equipment-only panel', () => {
  const sp = {
    ...result,
    displayMode: 'sp' as const,
    effectKind: 8,
    after: { ...result.after, sp: 24 },
  };
  expect(resultPanelFrame(sp, 100).third).toBe(18);
  expect(resultPanelFrame(sp, 250).third).toBe(24);

  const max = {
    ...result,
    effectKind: 0,
    before: { ...before, exp: 0xff },
    after: { ...before, exp: 0xff, weaponExp: 3 },
    hpLoss: 0,
    mpLoss: 0,
    longWait: false,
  };
  expect(resultPanelTiming(max)).toMatchObject({
    main: false,
    itemStart: 0,
    duration: 400,
  });
  expect(resultPanelFrame(max, 200)).toMatchObject({
    third: 0xff,
    weaponExp: 3,
  });
});
