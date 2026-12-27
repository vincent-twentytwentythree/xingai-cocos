import type { StoryEffect } from '../../story/stage';
import type { UnitPosition } from '../../state/records/unit';
import type { BattleMoveStep } from '../../battle/map/movement';
import type { BattleLevelUp, BattleMotion } from '../../battle/turns/motion';
import type { ScriptedWalkState } from '../../battle/turns/movement';
import type { ScriptedDuelEffect } from '../../duel/scripted';
import type {
  TrainingCommand,
  TrainingEffect,
  TrainingSnapshot,
} from '../../duel/training';
import type { EexHandlerResult } from '../machine/host';

export type CommonEffect =
  | StoryEffect
  | ScriptedDuelEffect
  | TrainingEffect
  | { readonly kind: 'actors-clear' }
  | { readonly kind: 'dialogue-speaker'; readonly speaker: number | null }
  | {
      readonly kind: 'menu';
      readonly visible: boolean;
      readonly buttons: boolean;
    }
  | {
      readonly kind: 'background';
      readonly mode: number;
      readonly index: number;
      readonly entry?: number;
      readonly resource?: string;
      readonly gridResource?: string;
    }
  | { readonly kind: 'fade'; readonly toBlack: boolean }
  | { readonly kind: 'delay'; readonly milliseconds: number }
  | { readonly kind: 'frame' }
  | {
      readonly kind: 'audio';
      readonly channel: 'bgm' | 'se';
      readonly id: number;
      readonly mode?: number;
    }
  | { readonly kind: 'movie'; readonly id: number }
  | { readonly kind: 'ending-credits'; readonly ending: number }
  | {
      readonly kind: 'caption';
      readonly text: string;
      readonly x: number;
      readonly y: number;
      readonly style: number;
    }
  | {
      readonly kind: 'label';
      readonly label: 'title' | 'place' | 'chapter';
      readonly text: string;
      readonly number?: number;
    }
  | { readonly kind: 'loyalty'; readonly from: number; readonly to: number }
  | { readonly kind: 'history-changed' }
  | { readonly kind: 'battle-refresh' }
  | {
      readonly kind: 'battle-motion';
      readonly motions: readonly BattleMotion[];
      readonly authoredCamera?: true;
    }
  | { readonly kind: 'battle-pictures' }
  | {
      readonly kind: 'battle-camera';
      readonly cell: UnitPosition;
      readonly dialogueFocus?: true;
    }
  | { readonly kind: 'battle-turn-wait'; readonly focus?: UnitPosition }
  | {
      readonly kind: 'battle-item-lift';
      readonly slot: number;
      readonly facing: number;
      readonly cell: UnitPosition;
      readonly focus?: UnitPosition;
      readonly icon: number;
    }
  | { readonly kind: 'battle-item-lift-end' }
  | {
      readonly kind: 'battle-reward';
      readonly gold: number;
      readonly mode: number;
      readonly items: readonly BattleRewardItem[];
    }
  | {
      readonly kind: 'battle-unit-pose';
      readonly slot: number;
      readonly facing: number;
      readonly action: number;
      readonly focus?: UnitPosition;
      readonly preTicks: number;
      readonly postTicks: number;
    }
  | { readonly kind: 'battle-start' }
  | {
      readonly kind: 'battle-goal-area';
      readonly from: UnitPosition;
      readonly to: UnitPosition;
      readonly focus?: UnitPosition;
    }
  | {
      readonly kind: 'battle-unit-appear';
      readonly slot: number;
      readonly cell: UnitPosition;
    }
  | { readonly kind: 'battle-unit-blink'; readonly slot: number }
  | {
      readonly kind: 'battle-cell-effect';
      readonly cell: UnitPosition;
      readonly animation: 'meff' | 'mcall';
      readonly id: number;
      readonly authoredCamera?: true;
    }
  | {
      readonly kind: 'battle-group-effect';
      readonly cells: readonly UnitPosition[];
      readonly id: number;
      readonly impacts?: readonly {
        readonly slot: number;
        readonly recovery: boolean;
        readonly cell: UnitPosition;
        readonly change: number;
      }[];
    }
  | {
      readonly kind: 'battle-walk';
      readonly slot: number;
      readonly path: readonly BattleMoveStep[];
    }
  | {
      readonly kind: 'battle-map-mark';
      readonly cell: UnitPosition;
      readonly marker: number | null;
      readonly patch?: number;
      readonly removedPatch?: number;
    }
  | {
      readonly kind: 'battle-tint';
      readonly color: number;
      readonly level: number;
      readonly mode: number;
    };

export interface BattleRewardItem {
  readonly id: number;
  readonly level: number;
  readonly name: string;
  readonly icon?: number;
  readonly consumable: boolean;
}

export type CommonInput =
  | {
      readonly kind: 'training-command';
      readonly state: TrainingSnapshot;
      readonly commands: readonly TrainingCommand[];
    }
  | {
      readonly kind: 'dialogue-three';
      readonly persons: readonly [number, number, number];
      readonly mask: number;
      readonly text: string;
    }
  | {
      readonly kind: 'dialogue';
      readonly text: string;
      readonly speaker: number | null;
      readonly style: number;
      readonly layout?: 'battle-goal' | 'scripted-duel';
      readonly battleAnchor?: {
        readonly person: number;
        readonly cell?: UnitPosition;
      };
    }
  | { readonly kind: 'message'; readonly text: string; readonly style: number }
  | {
      readonly kind: 'grant';
      readonly item: number;
      readonly level: number;
      readonly count: number;
      readonly text: string;
    }
  | { readonly kind: 'yes-no'; readonly text: string }
  | {
      readonly kind: 'choice';
      readonly options: readonly string[];
      readonly portrait: number | null;
      readonly modal: boolean;
      readonly maximum: number;
      readonly layout?: 'training-mode' | 'training-person';
    };

export type CommonInputReply =
  | { readonly kind: 'training-command'; readonly command: TrainingCommand }
  | { readonly kind: 'ack' }
  | { readonly kind: 'yes-no'; readonly yes: boolean }
  | { readonly kind: 'choice'; readonly selected: readonly number[] };

export type CommonContinuation =
  | {
      readonly kind: 'dialogue-three';
      readonly segments: readonly string[];
      readonly index: number;
      readonly savedUnitMode: number;
    }
  | { readonly kind: 'multi-choice' }
  | {
      readonly kind: 'grant';
      readonly rawId: number;
      readonly item: number;
      readonly level: number;
      readonly lifted?: boolean;
    }
  | {
      readonly kind: 'battle-turn';
      readonly slot: number;
      readonly facing: number;
      readonly sound: boolean;
      readonly wait: boolean;
    }
  | {
      readonly kind: 'battle-reward';
      readonly gold: number;
      readonly average: number;
      readonly items: readonly BattleRewardItem[];
    }
  | {
      readonly kind: 'dialogue';
      readonly pages: readonly Extract<CommonInput, { kind: 'dialogue' }>[];
      readonly index: number;
    }
  | { readonly kind: 'loyalty'; readonly value: number }
  | {
      readonly kind: 'scripted-duel-speech';
      readonly side: 0 | 1;
      readonly pages: readonly (readonly string[])[];
      readonly page: number;
      readonly mode: number;
    }
  | {
      readonly kind: 'scripted-duel-level-up';
      readonly levels: readonly BattleLevelUp[];
      readonly message: number;
    }
  | {
      readonly kind: 'battle-scripted-walk';
      readonly slot: number;
      readonly facing: number;
      readonly path: readonly BattleMoveStep[];
      readonly saved: ScriptedWalkState;
      readonly mine?: {
        readonly cell: UnitPosition;
        readonly queued: readonly UnitPosition[];
        readonly itemId?: number;
      };
    };

export interface CommonEexProtocol {
  readonly effect: CommonEffect;
  readonly effectReply: { readonly kind: 'done' };
  readonly input: CommonInput;
  readonly inputReply: CommonInputReply;
  readonly continuation: CommonContinuation;
  readonly transition: {
    readonly kind: 'title' | 'exit';
    readonly endingEmblem?: number;
  };
}

export type CommonResult = EexHandlerResult<CommonEexProtocol>;

export const complete = { kind: 'complete' } as const;
export const effects = (...items: CommonEffect[]): CommonResult => ({
  kind: 'complete',
  effects: items,
});
export const effectWait = (
  payload: CommonEffect,
  continuation?: CommonContinuation,
): Extract<CommonResult, { kind: 'wait' }> => ({
  kind: 'wait',
  request: { kind: 'effect', payload },
  continuation,
});
export const inputWait = (
  payload: CommonInput,
  continuation?: CommonContinuation,
  immediate?: readonly CommonEffect[],
): Extract<CommonResult, { kind: 'wait' }> => ({
  kind: 'wait',
  request: { kind: 'input', payload },
  continuation,
  effects: immediate,
});
