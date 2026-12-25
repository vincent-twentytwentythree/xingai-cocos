import type { Catalog, GameState, Stack } from '../model/types';
import { byId, id, integer, list, object, unique } from '../model/validation';

export interface Reward {
  readonly id: string;
  readonly xp: number;
  readonly items: readonly Stack[];
}

export function validateRewards(
  value: unknown,
  catalog: Catalog,
): readonly Reward[] {
  const definitions = list(value, 'rewards', (entry, path) => {
    const row = object(entry, path);
    const items = list(row.items, path + '.items', (entry, at) => {
      const stack = object(entry, at);
      const name = id(stack.id, at + '.id');
      byId([...catalog.items, ...catalog.equipment], name, at + '.id');
      return {
        id: name,
        quantity: integer(stack.quantity, at + '.quantity', 1),
      };
    });
    unique(items, path + '.items', (stack) => stack.id);
    return {
      id: id(row.id, path + '.id'),
      xp: integer(row.xp, path + '.xp'),
      items,
    };
  });
  unique(definitions, 'rewards', (reward) => reward.id);
  return definitions;
}

export function grantReward(state: GameState, reward: Reward): GameState {
  if (state.scenario.rewards.includes(reward.id)) return state;
  const quantities = new Map(
    state.inventory.stacks.map((item) => [item.id, item.quantity]),
  );
  for (const item of reward.items) {
    quantities.set(
      item.id,
      integer(
        (quantities.get(item.id) ?? 0) + item.quantity,
        'inventory.' + item.id,
        1,
      ),
    );
  }
  return {
    ...state,
    inventory: {
      stacks: Array.from(quantities, ([id, quantity]) => ({ id, quantity })),
    },
    scenario: {
      ...state.scenario,
      rewards: [...state.scenario.rewards, reward.id],
    },
    party: {
      members: state.party.members.map((member) => {
        const xp = Math.min(1_000_000, member.xp + reward.xp);
        return {
          ...member,
          xp,
          level: Math.max(member.level, Math.min(99, 1 + Math.floor(xp / 50))),
        };
      }),
    },
  };
}
