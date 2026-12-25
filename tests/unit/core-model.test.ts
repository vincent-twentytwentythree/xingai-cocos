import { describe, expect, it } from 'vitest';
import {
  loadCatalog,
  validateCatalog,
} from '../../assets/scripts/core/model/catalog';
import {
  createGameState,
  decodeGameState,
  encodeGameState,
} from '../../assets/scripts/core/state/game';
import { drawRandom } from '../../assets/scripts/core/state/random';
import { catalogData } from '../fixtures/catalog';

const start = {
  scene: 'dock',
  party: ['mara'],
  inventory: { stacks: [{ id: 'pike', quantity: 1 }] },
};

describe('CORE-01 catalog and state initialization', () => {
  it('initializes a typed party from injected JSON and owns its data', async () => {
    const source = catalogData();
    const catalog = await loadCatalog(
      { read: async () => JSON.stringify(source) },
      'campaign',
    );
    const direct = validateCatalog(source);
    const result = createGameState(catalog, start, 42);
    source.characters[0].skillIds.push('external');
    expect(direct.characters[0].skillIds).not.toContain('external');
    expect(result.state.party.members).toEqual([
      { characterId: 'mara', xp: 0, level: 1, equipment: {} },
    ]);
    expect(result.state.inventory.stacks).toEqual(start.inventory.stacks);
    expect(result.state.inventory.stacks).not.toBe(start.inventory.stacks);
    expect(result.events).toEqual([
      { type: 'game-started', scene: 'dock', characterIds: ['mara'] },
    ]);
  });

  it.each([
    [
      'duplicate ID',
      (data: ReturnType<typeof catalogData>) =>
        data.classes.push(data.classes[0]),
      /classes: duplicate keeper/,
    ],
    [
      'missing reference',
      (data: ReturnType<typeof catalogData>) => {
        data.characters[0].classId = 'missing';
      },
      /characters\[0\].classId: unknown ID missing/,
    ],
    [
      'invalid number',
      (data: ReturnType<typeof catalogData>) => {
        data.classes[0].stats.hp = Infinity;
      },
      /classes\[0\].stats.hp/,
    ],
    [
      'invalid coordinate',
      (data: ReturnType<typeof catalogData>) => {
        data.maps[0].spawns[0].cell.x = 12;
      },
      /maps\[0\].spawns.mara.cell/,
    ],
    [
      'occupied spawn',
      (data: ReturnType<typeof catalogData>) => {
        data.maps[0].spawns[0].cell = data.maps[0].spawns[1].cell;
      },
      /spawns.cell: duplicate/,
    ],
    [
      'impassable spawn',
      (data: ReturnType<typeof catalogData>) => {
        data.maps[0].spawns[0].cell = { x: 1, y: 2 };
      },
      /passable map tile/,
    ],
  ])('rejects %s', (_label, change, diagnostic) => {
    const data = catalogData();
    change(data);
    expect(() => validateCatalog(data)).toThrow(diagnostic);
  });

  it('rejects unreadable JSON and unresolved party IDs before returning a state', async () => {
    const catalog = validateCatalog(catalogData());
    await expect(
      loadCatalog({ read: async () => '{' }, 'campaign'),
    ).rejects.toThrow('malformed JSON');
    expect(() =>
      createGameState(catalog, { ...start, party: ['missing'] }, 7),
    ).toThrow('unknown ID missing');
  });
});

describe('CORE-02 snapshots and deterministic gameplay randomness', () => {
  it('round-trips a snapshot and continues the same draw sequence', () => {
    const catalog = validateCatalog(catalogData());
    const first = createGameState(catalog, start, 42);
    const second = createGameState(catalog, start, 42);
    expect(first).toEqual(second);
    const draw = drawRandom(first.state.rng);
    expect(draw.seed).toBe(1083814273);
    const state = {
      ...first.state,
      rng: draw.seed,
      scenario: { ...first.state.scenario, variables: { signal: true } },
    };
    const restored = decodeGameState(encodeGameState(state), catalog);
    expect(restored).toEqual(state);
    expect(drawRandom(restored.rng)).toEqual(
      drawRandom(drawRandom(second.state.rng).seed),
    );
  });

  it('rejects malformed snapshots and invalid RNG state', () => {
    const catalog = validateCatalog(catalogData());
    const { state } = createGameState(catalog, start, 42);
    expect(() => decodeGameState('null', catalog)).toThrow(
      'expected an object',
    );
    expect(() =>
      decodeGameState(JSON.stringify({ ...state, rng: -1 }), catalog),
    ).toThrow('rng');
    expect(() =>
      decodeGameState(
        JSON.stringify({
          ...state,
          inventory: { stacks: [{ id: 'missing', quantity: 1 }] },
        }),
        catalog,
      ),
    ).toThrow('unknown ID missing');
  });
});
