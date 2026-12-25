import { STORY_VIEW } from '../../../core/xingai/story/geometry';
import type { Bounds } from '../title/input';

export function storyNodePosition({ x, y, width, height }: Bounds) {
  return {
    x: x + width / 2 - STORY_VIEW.width / 2,
    y: STORY_VIEW.y + STORY_VIEW.height / 2 - y - height / 2,
  };
}

export function sortStoryDepth<T extends { depth: number; sequence: number }>(
  actors: Iterable<T>,
): T[] {
  return Array.from(actors).sort(
    (a, b) => a.depth - b.depth || a.sequence - b.sequence,
  );
}
