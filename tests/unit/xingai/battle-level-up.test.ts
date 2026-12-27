import { expect, it } from 'vitest';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import { BattleMovement } from '../../../assets/scripts/core/xingai/battle/map/movement';
import { BattleActions } from '../../../assets/scripts/core/xingai/battle/rules/actions';
import { BattleProgression } from '../../../assets/scripts/core/xingai/battle/rules/progression';
import { BattleMotionLog } from '../../../assets/scripts/core/xingai/battle/turns/motion';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';

function fixture() {
  const game = new CampaignState({
    image: new Uint8Array(IMAGE_SIZE),
    gbk: new Uint8Array(GBK_TABLE_SIZE),
    people: [],
    shops: [],
  });
  const unit = game.unit(4);
  unit.personId = 4;
  unit.state = 2;
  unit.facing = 3;
  const person = game.person(4);
  person.level = 3;
  person.exp = 90;
  game.memory.write(person.address + 8, new TextEncoder().encode('Yue'));
  const rules: DeploymentRules = {
    classes: new Map([
      [
        0,
        {
          id: 0,
          family: 0,
          move: 4,
          attack_range: 0,
          equip_raw: [],
          growth: { attack: 4 },
        },
      ],
    ]),
    items: new Map(),
    families: new Map(),
    skills: [
      { name: '連擊', range_code: 0, sp_cost: 0, pierce_shape: 0, value: 0 },
    ],
  };
  return { game, unit, person, rules };
}

it('queues one level-up motion per earned level and leaves subthreshold experience quiet', () => {
  const { game, unit, person, rules } = fixture();
  const motions = new BattleMotionLog();
  const actions = new BattleActions(
    game,
    rules,
    undefined,
    {},
    undefined,
    motions.record,
  );
  actions.progression.gainExp(unit, 5);
  expect(motions.take()).toEqual([]);
  actions.progression.gainExp(unit, 105);
  expect(motions.take()).toEqual(
    [4, 5].map((level) => ({
      kind: 'level-up',
      slot: 4,
      facing: 3,
      animate: true,
      messages: [{ style: 2, text: `Yue升为${level}级` }],
    })),
  );
  expect([person.level, person.exp]).toEqual([5, 0]);
});

it('puts growth details before strategy and skill notices for the same level', () => {
  const { game, unit, rules } = fixture();
  game.memory.w8(0x501a71, 1);
  game.memory.w32(0x500c37, 0x4d9000);
  game.memory.w16(0x4d9000, 4);
  game.memory.w8(0x4d9002, 4);
  const motions = new BattleMotionLog();
  const movement = new BattleMovement(game, rules);
  const progression = new BattleProgression(
    game,
    rules,
    movement.effects,
    motions.record,
    [{ id: 0, name: '火陣', learn_level_by_class: { 0: 4 } }],
  );
  progression.gainExp(unit, 10);
  expect(motions.take()).toEqual([
    expect.objectContaining({
      messages: [
        {
          style: 0,
          text: expect.stringMatching(/^Yue升为4级\n\n攻击增加了 3\n/),
        },
        { style: 2, text: '学会了策略「火陣」！' },
        { style: 2, text: '领悟必杀技「連擊」！' },
      ],
    }),
  ]);
});

it('reports each weapon and armour advancement in battle and stops at the cap', () => {
  const { game, unit, person, rules } = fixture();
  const motions = new BattleMotionLog();
  const movement = new BattleMovement(game, rules);
  const progression = new BattleProgression(
    game,
    rules,
    movement.effects,
    motions.record,
  );
  person.setEquipment(0, { id: 1, level: 3, exp: 90 });
  person.setEquipment(1, { id: 2, level: 1, exp: 95 });
  progression.gainEquipmentExp(unit, 0, 5);
  expect(motions.take()).toEqual([]);

  progression.gainEquipmentExp(unit, 1, 10);
  progression.gainEquipmentExp(unit, 0, 300);
  progression.gainEquipmentExp(unit, 0, 300);

  const motion = {
    kind: 'equipment-level-up',
    slot: unit.slot,
    facing: 3,
    animate: true,
  };
  const weapon = {
    ...motion,
    equipment: 'weapon',
    message: { style: 2, text: '武器等级上升！' },
  };
  expect(motions.take()).toEqual([
    {
      ...motion,
      equipment: 'armour',
      message: { style: 2, text: '护具等级上升！' },
    },
    weapon,
    weapon,
  ]);
  expect(person.rawEquipment(0)).toEqual({ id: 1, level: 5, exp: 0xff });
  expect(person.rawEquipment(1)).toEqual({ id: 2, level: 2, exp: 5 });
});
