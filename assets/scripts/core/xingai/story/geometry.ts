export interface StoryPoint {
  readonly x: number;
  readonly y: number;
}
export type StoryDirection = 0 | 1 | 2 | 3;
export interface StoryGrid {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

export const STORY_VIEW = { x: 0, y: 40, width: 640, height: 400 } as const;
export const STORY_FRAME = { width: 48, height: 64 } as const;
export const STORY_STEP_MS = 55;
const FOOTPRINT = 3;
const UNVISITED = 0xfefe;
const BLOCKED = 0xfeff;
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];

export function storyFoot(x: number, y: number, elevation = 0): StoryPoint {
  // Reference camera X=60, Y=25, W=200. The projection includes the viewport Y offset.
  return { x: 8 * (x - y) + 312, y: 4 * (x + y) - 8 * elevation - 152 };
}

export function storyStep(
  point: StoryPoint,
  direction: StoryDirection,
): StoryPoint {
  return { x: point.x + DX[direction], y: point.y + DY[direction] };
}

function heading(from: StoryPoint, to: StoryPoint): StoryDirection {
  const x = to.x - from.x;
  const y = to.y - from.y;
  return Math.abs(y) > Math.abs(x) ? (y > 0 ? 2 : 0) : x > 0 ? 1 : 3;
}

function inBounds(point: StoryPoint, width: number, height: number): boolean {
  const { x, y } = point;
  // The source checks y minus one and two copies of (footprint - 1).
  return (
    x >= 0 &&
    x + FOOTPRINT - 1 < width &&
    y - 2 * (FOOTPRINT - 1) >= 0 &&
    y - (FOOTPRINT - 1) < height
  );
}

function blocked(point: StoryPoint, grid?: StoryGrid): boolean {
  if (!grid) return false;
  for (let y = point.y - FOOTPRINT + 1; y <= point.y; y++) {
    for (let x = point.x; x < point.x + FOOTPRINT; x++) {
      if (grid.bytes[2 * (grid.width * y + x) + 1] === 0xf0) return true;
    }
  }
  return false;
}

export function storyRoute(
  from: StoryPoint,
  to: StoryPoint,
  grid?: StoryGrid,
): StoryDirection[] | undefined {
  if (from.x === to.x && from.y === to.y) return [];
  const width = grid?.width ?? 100;
  const height = grid?.height ?? 100;
  const distance = new Int32Array(width * 200).fill(UNVISITED);
  const target = to.y * width + to.x;
  if (target < 0 || target >= distance.length) return undefined;
  distance[target] = 0;
  const queue = [target];
  let found = false;
  for (let head = 0; head < queue.length && !found; head++) {
    const cell = queue[head];
    const point = { x: cell % width, y: Math.floor(cell / width) };
    for (let dir = 0; dir < 4; dir++) {
      const next = storyStep(point, dir as StoryDirection);
      if (!inBounds(next, width, height)) continue;
      if (next.x === from.x && next.y === from.y) {
        found = true;
        break;
      }
      const index = next.y * width + next.x;
      if (distance[index] !== UNVISITED) continue;
      if (blocked(next, grid)) distance[index] = BLOCKED;
      else {
        distance[index] = distance[cell] + 1;
        queue.push(index);
      }
    }
  }
  if (!found) return undefined;
  let point = from;
  let direction = heading(from, to);
  const route: StoryDirection[] = [];
  for (let guard = 0; guard < 1000; guard++) {
    let best = distance[point.y * width + point.x] ?? UNVISITED;
    if (best === 0) break;
    let pick: StoryDirection | undefined;
    for (let offset = 0; offset < 4; offset++) {
      const dir = ((direction + offset) & 3) as StoryDirection;
      const next = storyStep(point, dir);
      if (!inBounds(next, width, height) || blocked(next, grid)) continue;
      const value = distance[next.y * width + next.x];
      if (value < best) {
        pick = dir;
        best = value;
      }
    }
    if (pick === undefined) break;
    direction = pick;
    route.push(pick);
    point = storyStep(point, pick);
  }
  return route;
}
