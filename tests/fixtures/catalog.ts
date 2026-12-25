export function catalogData() {
  return {
    id: 'signal-bridge',
    version: 1,
    classes: [
      {
        id: 'keeper',
        name: 'Keeper',
        stats: { hp: 24, energy: 5, attack: 7, defense: 2, move: 4, range: 1 },
      },
      {
        id: 'drone',
        name: 'Drone',
        stats: { hp: 13, energy: 3, attack: 4, defense: 1, move: 3, range: 1 },
      },
    ],
    characters: [
      {
        id: 'mara',
        name: 'Mara',
        classId: 'keeper',
        skillIds: ['spark', 'brace', 'mend', 'rust'],
      },
      { id: 'rook', name: 'Rook', classId: 'keeper', skillIds: [] },
      {
        id: 'scout',
        name: 'Storm Scout',
        classId: 'drone',
        skillIds: ['spark'],
      },
    ],
    items: [{ id: 'relay', name: 'Relay Coil' }],
    equipment: [
      {
        id: 'pike',
        name: 'Copper Pike',
        slot: 'weapon',
        attack: 2,
        defense: 0,
      },
      {
        id: 'coat',
        name: 'Insulated Coat',
        slot: 'armor',
        attack: 0,
        defense: 2,
      },
    ],
    skills: [
      {
        id: 'spark',
        name: 'Spark',
        effect: 'damage',
        range: 3,
        cost: 2,
        power: 3,
        turns: 0,
      },
      {
        id: 'brace',
        name: 'Brace',
        effect: 'guard',
        range: 0,
        cost: 1,
        power: 4,
        turns: 1,
      },
      {
        id: 'mend',
        name: 'Mend',
        effect: 'heal',
        range: 2,
        cost: 2,
        power: 5,
        turns: 0,
      },
      {
        id: 'rust',
        name: 'Rust',
        effect: 'poison',
        range: 2,
        cost: 2,
        power: 3,
        turns: 2,
      },
    ],
    terrains: [
      { id: 'floor', name: 'Planks', cost: 1, defense: 0, color: '#58797b' },
      { id: 'gravel', name: 'Gravel', cost: 4, defense: 1, color: '#aa926f' },
      { id: 'water', name: 'Water', cost: null, defense: 0, color: '#2a5168' },
    ],
    maps: [
      {
        id: 'bridge',
        name: 'Signal Bridge',
        tiles: [
          ['floor', 'floor', 'floor', 'floor', 'floor'],
          ['floor', 'gravel', 'floor', 'floor', 'floor'],
          ['floor', 'water', 'floor', 'floor', 'floor'],
          ['floor', 'floor', 'floor', 'floor', 'floor'],
        ],
        spawns: [
          {
            id: 'mara',
            characterId: 'mara',
            faction: 'player',
            cell: { x: 0, y: 1 },
          },
          {
            id: 'rook',
            characterId: 'rook',
            faction: 'ally',
            cell: { x: 1, y: 0 },
          },
          {
            id: 'scout',
            characterId: 'scout',
            faction: 'enemy',
            cell: { x: 4, y: 1 },
          },
        ],
        roundLimit: 8,
      },
    ],
  };
}
