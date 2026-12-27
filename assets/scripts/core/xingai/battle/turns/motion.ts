import type { UnitPosition } from '../../state/records/unit';
import type { BattleMoveStep } from '../map/movement';
import type { BattleResultPanel } from '../results';

interface MotionUnit {
  readonly slot: number;
  readonly cell: UnitPosition;
  readonly facing: number;
}

export type BattleMotion =
  | BattleResultPanel
  | BattleSpokenLine
  | BattleLevelUp
  | BattleEquipmentLevelUp
  | BattleStrategyIntro
  | BattleStrategyPopup
  | {
      readonly kind: 'skill-message';
      readonly slot: number;
      readonly message: BattleMessage;
    }
  | {
      readonly kind: 'camera';
      readonly cell: UnitPosition;
      readonly mode: 'ensure-visible' | 'ai-preview' | 'attribute' | 'center';
      readonly preview?: boolean;
    }
  | {
      readonly kind: 'walk';
      readonly slot: number;
      readonly from: UnitPosition;
      readonly path: readonly BattleMoveStep[];
    }
  | {
      readonly kind: 'strike';
      readonly attacker: MotionUnit;
      readonly target: MotionUnit;
      readonly primary: boolean;
      readonly damage: number;
      readonly mpDamage: number;
      readonly critical: boolean;
      readonly defeated: boolean;
      readonly soundKind: number;
      readonly bow: boolean;
    }
  | {
      readonly kind: 'strategy';
      readonly caster: MotionUnit;
      readonly cell: UnitPosition;
      readonly meff: number;
      readonly followupMeff?: number;
      readonly mcall: number;
      readonly targets: readonly {
        readonly slot: number;
        readonly cell: UnitPosition;
        readonly value: number;
        readonly code: number;
        readonly mp: boolean;
      }[];
    }
  | {
      readonly kind: 'retreat';
      readonly unit: MotionUnit;
      readonly silent: boolean;
      readonly focus?: true;
    };

export interface BattleSpokenLine {
  readonly kind: 'critical-dialogue' | 'retreat-dialogue';
  readonly slot: number;
  readonly speaker: number;
  readonly cell: UnitPosition;
  readonly text: string;
  readonly focus: boolean;
}

export interface BattleMessage {
  readonly text: string;
  readonly style: 0 | 2;
}

export interface BattleLevelUp {
  readonly kind: 'level-up';
  readonly slot: number;
  readonly facing: number;
  readonly animate: boolean;
  readonly messages: readonly BattleMessage[];
}

export interface BattleEquipmentLevelUp {
  readonly kind: 'equipment-level-up';
  readonly slot: number;
  readonly facing: number;
  readonly animate: boolean;
  readonly equipment: 'weapon' | 'armour';
  readonly message: BattleMessage;
}

interface StrategyIntroPose {
  readonly focus?: UnitPosition;
  readonly critical: boolean;
}

export interface BattleStrategyIntro extends StrategyIntroPose {
  readonly kind: 'strategy-intro';
  readonly caster: MotionUnit;
}

export interface BattleStrategyPopup {
  readonly kind: 'strategy-popup';
  readonly caster: MotionUnit;
  readonly text: string;
  readonly intro?: StrategyIntroPose;
  readonly family?: true;
}

export type ObserveBattleMotion = (motion: BattleMotion) => void;

export class BattleMotionLog {
  private entries: BattleMotion[] = [];

  readonly record: ObserveBattleMotion = (motion) => {
    const last = this.entries.at(-1);
    if (
      motion.kind === 'walk' &&
      last?.kind === 'walk' &&
      last.slot === motion.slot
    ) {
      this.entries[this.entries.length - 1] = {
        ...last,
        path: [...last.path, ...motion.path],
      };
      return;
    }
    this.entries.push(motion);
  };

  take(): readonly BattleMotion[] {
    const entries = this.entries;
    this.entries = [];
    return entries;
  }
}
