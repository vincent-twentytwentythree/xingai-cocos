import type { StoryEffect } from '../../story/stage';
import type { UnitPosition } from '../../state/records/unit';
import type { BattleMoveStep } from '../../battle/map/movement';
import type { ScriptedWalkState } from '../../battle/turns/movement';
import type { EexHandlerResult } from '../machine/host';

export type CommonEffect =
  | StoryEffect
  | { readonly kind: 'actors-clear' }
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
  | { readonly kind: 'battle-pictures' }
  | { readonly kind: 'battle-camera'; readonly cell: UnitPosition }
  | { readonly kind: 'battle-unit-blink'; readonly slot: number }
  | {
      readonly kind: 'battle-cell-effect';
      readonly cell: UnitPosition;
      readonly animation: 'meff' | 'mcall';
      readonly id: number;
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

export type CommonInput =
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
    };

export type CommonInputReply =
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
    }
  | {
      readonly kind: 'dialogue';
      readonly pages: readonly Extract<CommonInput, { kind: 'dialogue' }>[];
      readonly index: number;
    }
  | { readonly kind: 'loyalty'; readonly value: number }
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
  readonly transition: { readonly kind: 'title' | 'exit' };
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
): CommonResult => ({
  kind: 'wait',
  request: { kind: 'input', payload },
  continuation,
  effects: immediate,
});
