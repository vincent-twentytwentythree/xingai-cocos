import type { CampaignState } from '../state/records/campaign';
import type { UnitPosition } from '../state/records/unit';
import { maximumResource, type DeploymentRules } from './map/deployment';

interface ResultValues {
  readonly hp: number;
  readonly mp: number;
  readonly exp: number;
  readonly sp: number;
  readonly weaponExp: number;
  readonly armourExp: number;
}

interface ResultChange {
  readonly kind: 'result-panel';
  readonly slot: number;
  readonly effectKind: number;
  readonly hpLoss: number;
  readonly mpLoss: number;
  readonly expGain: number;
  readonly weaponExp: number;
  readonly armourExp: number;
  readonly longWait: boolean;
}

export interface BattleResultPanel extends ResultChange {
  readonly cell: UnitPosition;
  readonly name: string;
  readonly level: number;
  readonly className: string;
  readonly displayMode: 'exp' | 'sp';
  readonly focus: boolean;
  readonly maxHp: number;
  readonly maxMp: number;
  readonly weaponLevel: number | undefined;
  readonly armourLevel: number | undefined;
  readonly before: ResultValues;
  readonly after: ResultValues;
}

/** A presentation result requested during battle, in resolution order. */
export type BattleResultEvent =
  | (ResultChange & { readonly panel?: BattleResultPanel })
  | {
      readonly kind: 'remove-unit';
      readonly slot: number;
      readonly silent: boolean;
    };

export type ObserveBattleResult = (event: BattleResultEvent) => void;

export function snapshotBattleResultPanel(
  game: CampaignState,
  rules: DeploymentRules,
  change: ResultChange,
  focus: boolean,
): BattleResultPanel | undefined {
  const { slot, hpLoss, mpLoss, expGain, weaponExp, armourExp } = change;
  const unit = game.unit(slot);
  if (unit.personId < 0 || (game.variables.ev(4087) & 0xff) !== 0) return;
  const kind = change.effectKind;
  if (
    !(kind !== 0 && kind !== 0x100) &&
    !hpLoss &&
    !mpLoss &&
    !expGain &&
    !weaponExp &&
    !armourExp
  )
    return;
  const displayMode =
    kind === 0x100 || (game.variables.ev(4059) & 0xff) === 1 ? 'exp' : 'sp';
  const person = game.person(unit.personId);
  const weapon = person.equipment(0);
  const armour = person.equipment(1);
  const before = Object.freeze({
    hp: unit.hp,
    mp: unit.mp & 0xffff,
    exp: person.exp,
    sp: person.sp - (displayMode === 'exp' ? 0 : kind),
    weaponExp: weapon?.exp ?? 0,
    armourExp: armour?.exp ?? 0,
  });
  return Object.freeze({
    ...change,
    displayMode,
    focus,
    cell: Object.freeze(unit.position),
    name: person.displayName,
    level: person.level,
    className: rules.classes.get(person.classId)?.name ?? '',
    maxHp: maximumResource(game, person, rules, 5),
    maxMp: maximumResource(game, person, rules, 6),
    weaponLevel: weapon?.level,
    armourLevel: armour?.level,
    before,
    after: Object.freeze({
      hp: Math.max(0, before.hp - hpLoss),
      mp: Math.max(0, before.mp - mpLoss),
      exp: before.exp === 0xff ? 0xff : Math.min(100, before.exp + expGain),
      sp: person.sp,
      weaponExp: (before.weaponExp + weaponExp) & 0xff,
      armourExp: (before.armourExp + armourExp) & 0xff,
    }),
  });
}
