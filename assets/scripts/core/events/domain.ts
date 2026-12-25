import type {
  BattleStatus,
  Cell,
  Faction,
  StatusKind,
  StoryValue,
} from '../model/types';

export type DomainEvent =
  | {
      readonly type: 'game-started';
      readonly scene: string;
      readonly characterIds: readonly string[];
    }
  | {
      readonly type: 'story-variable';
      readonly variable: string;
      readonly value: StoryValue;
    }
  | { readonly type: 'actor-moved'; readonly actor: string; readonly to: Cell }
  | { readonly type: 'scene-changed'; readonly scene: string }
  | { readonly type: 'battle-started'; readonly mapId: string }
  | {
      readonly type: 'turn-started';
      readonly faction: Faction;
      readonly round: number;
    }
  | {
      readonly type: 'unit-moved';
      readonly unit: string;
      readonly path: readonly Cell[];
      readonly cost: number;
    }
  | {
      readonly type: 'attack-resolved';
      readonly unit: string;
      readonly target: string;
      readonly skill: string | null;
    }
  | {
      readonly type: 'hp-changed';
      readonly unit: string;
      readonly before: number;
      readonly after: number;
    }
  | {
      readonly type: 'status-applied';
      readonly unit: string;
      readonly status: BattleStatus;
    }
  | {
      readonly type: 'status-expired';
      readonly unit: string;
      readonly status: StatusKind;
    }
  | { readonly type: 'battle-ended'; readonly outcome: 'victory' | 'defeat' }
  | {
      readonly type: 'equipment-changed';
      readonly characterId: string;
      readonly equipmentId: string;
    }
  | {
      readonly type: 'reward-granted';
      readonly reward: string;
      readonly xp: number;
    };
