import { MAP_BUFFER, PAGE_SIZE, PERSON_COUNT } from '../../state/memory/layout';
import type { XingaiMemory } from '../../state/memory/memory';
import {
  MAP_DIMENSIONS,
  MAP_OCCUPANCY_OFFSET,
  UNIT_COUNT,
} from '../../state/records/layout';
import {
  UNIT_ON_MAP,
  UnitView,
  type UnitPosition,
} from '../../state/records/unit';

export const BATTLE_MAP_INDEX = 'gfx/maps/index.json';
export const EMPTY_MAP_CELL = 0xff;

const MAP_LAYER_SIZE = 0x640;
const TERRAIN_BASE = MAP_BUFFER + MAP_LAYER_SIZE;
const OCCUPANCY_BASE = MAP_BUFFER + MAP_OCCUPANCY_OFFSET;
const BATTLE_WEATHER_LEVEL = 0x4b3d0c;
const BATTLE_CLIMATE = 0x4b3d19;
const WEATHER_TABLE = 0x48e100;
const TERRAIN_RECORDS = 0x4b3d21;
const TERRAIN_RECORD_SIZE = 5;
// Godot saves an ordered terrain list alongside the original reusable slots.
// Keep its equivalent on a sparse page so memory snapshots and undo capture it.
const TERRAIN_ORDER = 0x03000000;
const TERRAIN_ORDER_SIZE = 10;
const TERRAIN_MARKS = TERRAIN_ORDER + 4;
const TERRAIN_ENTRIES = TERRAIN_MARKS + 2 * MAP_LAYER_SIZE;

export function obstaclePatch(type: number): number | undefined {
  return type >= 4 && type <= 200 ? 2 * type - 8 : undefined;
}

export interface BattleMapDefinition {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly imageKey: string;
  readonly terrain: Uint8Array;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function byte(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0xff
  );
}

export function battleMapId(base: number, event4051: number): number {
  return (base === 0xffff ? 99 : base) + 100 * (event4051 & 0xff);
}

export function decodeBattleMap(
  index: unknown,
  id: number,
): BattleMapDefinition {
  const maps = record(index)?.maps;
  if (!Array.isArray(maps)) throw new TypeError('Invalid battle map index');

  const map = maps.map(record).find((entry) => entry?.id === id);
  if (!map) throw new RangeError(`Battle map ${id} is missing`);

  const { width, height, image, terrain } = map;
  if (
    !byte(width) ||
    width === 0 ||
    !byte(height) ||
    height === 0 ||
    width * height > MAP_LAYER_SIZE ||
    typeof image !== 'string' ||
    !/^[\w.-]+\.(png|jpg|jpeg)$/i.test(image) ||
    !Array.isArray(terrain) ||
    terrain.length !== height
  ) {
    throw new TypeError(`Invalid battle map ${id} metadata`);
  }

  const tiles = new Uint8Array(width * height);
  for (let y = 0; y < height; ++y) {
    const row: unknown = terrain[y];
    if (!Array.isArray(row) || row.length !== width) {
      throw new TypeError(`Invalid battle map ${id} terrain row ${y}`);
    }
    for (let x = 0; x < width; ++x) {
      const tile: unknown = row[x];
      if (!byte(tile)) {
        throw new TypeError(`Invalid battle map ${id} terrain at ${x},${y}`);
      }
      tiles[y * width + x] = tile;
    }
  }

  return { id, width, height, imageKey: `gfx/maps/${image}`, terrain: tiles };
}

export class BattleMap {
  constructor(private readonly memory: XingaiMemory) {}

  get width(): number {
    return this.memory.r8(MAP_DIMENSIONS);
  }

  get height(): number {
    return this.memory.r8(MAP_DIMENSIONS + 1);
  }

  load(map: BattleMapDefinition, { restore = false } = {}): void {
    this.memory.w8(MAP_DIMENSIONS, map.width);
    this.memory.w8(MAP_DIMENSIONS + 1, map.height);
    if (restore) return;
    this.memory.write(TERRAIN_BASE, map.terrain);
    this.memory.fill(OCCUPANCY_BASE, MAP_LAYER_SIZE, EMPTY_MAP_CELL);
  }

  inBounds({ x, y }: UnitPosition): boolean {
    return (
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      y >= 0 &&
      x < this.width &&
      y < this.height
    );
  }

  mineAddress({ x, y }: UnitPosition): number {
    // The original mine layer uses a stride of width − 1.
    return 0x510000 + 2 * ((this.width - 1) * y + x);
  }

  rawTerrainAt(cell: UnitPosition): number {
    return this.inBounds(cell)
      ? this.memory.r8(TERRAIN_BASE + this.#index(cell))
      : EMPTY_MAP_CELL;
  }

  setTerrain(cell: UnitPosition, terrain: number): void {
    if (this.inBounds(cell))
      this.memory.w8(TERRAIN_BASE + this.#index(cell), terrain);
  }

  resetObstacles(): void {
    const count = Math.max(0, this.memory.r32(TERRAIN_ORDER) - 1);
    if (count) this.memory.fill(TERRAIN_ENTRIES, count * TERRAIN_ORDER_SIZE, 0);
    this.memory.fill(TERRAIN_MARKS, 2 * MAP_LAYER_SIZE, 0);
    this.memory.fill(TERRAIN_RECORDS, UNIT_COUNT * TERRAIN_RECORD_SIZE, 0xff);
    this.memory.w32(TERRAIN_ORDER, 1);
  }

  clearObstacleOrder(): void {
    // Undo can shrink the list without freeing its earlier pages.
    let address = TERRAIN_ORDER;
    while (this.memory.clearSparsePage(address)) address += PAGE_SIZE;
  }

  placeObstacle(cell: UnitPosition, terrain: number, type: number): void {
    const count = this.#obstacleCount();
    const old = this.rawTerrainAt(cell);
    this.setTerrain(cell, terrain);
    this.#appendObstacle(count, cell, old, type);
    if (obstaclePatch(type) === undefined) this.#setMarker(cell, type);
    const free = this.#terrainRecord();
    if (free !== undefined)
      this.memory.write(
        free,
        Uint8Array.of(cell.x, cell.y, terrain, old, type),
      );
  }

  revertObstacle(cell: UnitPosition, type?: number): number | undefined {
    const count = this.#obstacleCount();
    for (let index = 0; index < count; ++index) {
      const address = this.#obstacleAddress(index);
      if (!this.#obstacleAt(address, cell)) continue;
      const obstacleType = this.memory.r8(address + 9);
      if (type !== undefined && obstacleType !== type) continue;
      this.setTerrain(cell, this.memory.r8(address + 8));
      this.#setMarker(cell);
      const next = address + TERRAIN_ORDER_SIZE;
      const end = this.#obstacleAddress(count);
      this.memory.write(address, this.memory.slice(next, end - next));
      this.memory.fill(end - TERRAIN_ORDER_SIZE, TERRAIN_ORDER_SIZE, 0);
      this.memory.w32(TERRAIN_ORDER, count);
      // The raw slot removal matches only the coordinate, even for a typed undo.
      const record = this.#terrainRecord(cell);
      if (record !== undefined)
        this.memory.fill(record, TERRAIN_RECORD_SIZE, 0xff);
      return obstacleType;
    }
  }

  retypeObstacle(cell: UnitPosition, from: number, to: number): void {
    const count = this.#obstacleCount();
    this.#setMarker(cell, to);
    for (let index = 0; index < count; ++index) {
      const address = this.#obstacleAddress(index);
      if (
        this.#obstacleAt(address, cell) &&
        this.memory.r8(address + 9) === from
      )
        this.memory.w8(address + 9, to);
    }
    const record = this.#terrainRecord(cell);
    if (record !== undefined) this.memory.w8(record + 4, to);
  }

  markerAt(cell: UnitPosition): number | undefined {
    this.#obstacleCount();
    if (!this.inBounds(cell)) return;
    const marker = this.memory.r16(TERRAIN_MARKS + 2 * this.#index(cell));
    if (marker) return marker - 1;
  }

  obstacleArtwork() {
    const patches: { cell: UnitPosition; patch: number }[] = [];
    const markers = new Map<number, { cell: UnitPosition; marker: number }>();
    const order = this.memory.r32(TERRAIN_ORDER);
    for (let i = 0; i < (order ? order - 1 : UNIT_COUNT); ++i) {
      const address = order
        ? this.#obstacleAddress(i)
        : TERRAIN_RECORDS + i * TERRAIN_RECORD_SIZE;
      const cell = order
        ? { x: this.memory.r32(address), y: this.memory.r32(address + 4) }
        : { x: this.memory.r8(address), y: this.memory.r8(address + 1) };
      if (!this.inBounds(cell)) continue;
      const type = this.memory.r8(address + (order ? 9 : 4));
      const patch = obstaclePatch(type);
      if (patch !== undefined) patches.push({ cell, patch });
      else if (!order) markers.set(this.#index(cell), { cell, marker: type });
    }
    if (order) {
      const width = this.width;
      const count = width * this.height;
      const bytes = this.memory.slice(TERRAIN_MARKS, count * 2);
      const active = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      );
      for (let index = 0; index < count; ++index) {
        const stored = active.getUint16(index * 2, true);
        if (stored)
          markers.set(index, {
            cell: { x: index % width, y: Math.floor(index / width) },
            marker: stored - 1,
          });
      }
    }
    return { patches, markers: Array.from(markers.values()) };
  }

  #setMarker(cell: UnitPosition, type = -1): void {
    if (this.inBounds(cell))
      this.memory.w16(TERRAIN_MARKS + 2 * this.#index(cell), type + 1);
  }

  #obstacleCount(): number {
    const stored = this.memory.r32(TERRAIN_ORDER);
    if (stored) return stored - 1;
    // Older snapshots only have raw slots, so their known order is slot order.
    let count = 0;
    this.memory.w32(TERRAIN_ORDER, 1);
    for (let index = 0; index < UNIT_COUNT; ++index) {
      const address = TERRAIN_RECORDS + index * TERRAIN_RECORD_SIZE;
      const x = this.memory.r8(address);
      if (x === 0xff) continue;
      const cell = { x, y: this.memory.r8(address + 1) };
      const type = this.memory.r8(address + 4);
      this.#appendObstacle(count++, cell, this.memory.r8(address + 3), type);
      if (obstaclePatch(type) === undefined) this.#setMarker(cell, type);
    }
    return count;
  }

  #appendObstacle(
    index: number,
    cell: UnitPosition,
    old: number,
    type: number,
  ): void {
    const address = this.#obstacleAddress(index);
    this.memory.w32(address, cell.x);
    this.memory.w32(address + 4, cell.y);
    this.memory.w8(address + 8, old);
    this.memory.w8(address + 9, type);
    this.memory.w32(TERRAIN_ORDER, index + 2);
  }

  #obstacleAddress(index: number): number {
    return TERRAIN_ENTRIES + index * TERRAIN_ORDER_SIZE;
  }

  #obstacleAt(address: number, cell: UnitPosition): boolean {
    return (
      this.memory.r32(address) === cell.x >>> 0 &&
      this.memory.r32(address + 4) === cell.y >>> 0
    );
  }

  #terrainRecord(cell?: UnitPosition): number | undefined {
    for (let index = 0; index < UNIT_COUNT; ++index) {
      const address = TERRAIN_RECORDS + index * TERRAIN_RECORD_SIZE;
      const x = this.memory.r8(address);
      if (
        cell
          ? x === cell.x && this.memory.r8(address + 1) === cell.y
          : x === 0xff
      )
        return address;
    }
  }

  slotAt(cell: UnitPosition): number {
    return this.inBounds(cell)
      ? this.memory.r8(OCCUPANCY_BASE + this.#index(cell))
      : EMPTY_MAP_CELL;
  }

  matchesCheckpoint(
    map: Pick<BattleMapDefinition, 'width' | 'height'>,
  ): boolean {
    const order = this.memory.r32(TERRAIN_ORDER);
    const size = map.width * map.height;
    if (
      this.width !== map.width ||
      this.height !== map.height ||
      order === 0 ||
      !this.memory.hasSparsePages(TERRAIN_BASE, size) ||
      !this.memory.hasSparsePages(OCCUPANCY_BASE, size) ||
      !this.memory.hasSparsePages(
        TERRAIN_ORDER,
        TERRAIN_ENTRIES - TERRAIN_ORDER + (order - 1) * TERRAIN_ORDER_SIZE,
      )
    )
      return false;

    const units = Array.from(
      { length: UNIT_COUNT },
      (_, slot) => new UnitView(this.memory, slot),
    );
    for (let index = 0; index < size; ++index) {
      const slot = this.memory.r8(OCCUPANCY_BASE + index);
      if (slot === EMPTY_MAP_CELL) continue;
      const unit = units[slot];
      if (
        !unit?.onMap ||
        !this.inBounds(unit.position) ||
        this.#index(unit.position) !== index
      )
        return false;
    }
    // Traversal can leave an on-map unit's cell empty in the saved grid.
    for (const unit of units) {
      if (unit.state !== UNIT_ON_MAP) continue;
      if (
        unit.personId < 0 ||
        unit.personId >= PERSON_COUNT ||
        !this.inBounds(unit.position)
      )
        return false;
    }
    return true;
  }

  rebuildOccupancy(): void {
    this.memory.fill(OCCUPANCY_BASE, MAP_LAYER_SIZE, EMPTY_MAP_CELL);
    for (let slot = 0; slot < UNIT_COUNT; ++slot) {
      const unit = new UnitView(this.memory, slot);
      if (unit.state !== UNIT_ON_MAP) continue;
      const cell = unit.position;
      if (this.inBounds(cell))
        this.memory.w8(OCCUPANCY_BASE + this.#index(cell), slot);
    }
  }

  initializeWeather(climate: number, level: number): void {
    this.memory.w8(BATTLE_CLIMATE, climate === 0xffff ? 0 : climate);
    this.memory.w8(BATTLE_WEATHER_LEVEL, level === 0xffff ? 0 : level);
  }

  get weatherLevel(): number {
    return this.memory.r8(BATTLE_WEATHER_LEVEL);
  }

  set weatherLevel(level: number) {
    this.memory.w8(BATTLE_WEATHER_LEVEL, level);
  }

  weatherAtLevel(level: number): number {
    return this.memory.r8(
      WEATHER_TABLE + this.memory.r8(BATTLE_CLIMATE) * 6 + level,
    );
  }

  get weather(): number {
    return this.weatherAtLevel(this.weatherLevel);
  }

  #index({ x, y }: UnitPosition): number {
    return y * this.width + x;
  }
}
