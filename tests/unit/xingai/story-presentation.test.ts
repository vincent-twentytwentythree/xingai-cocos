import { expect, it } from 'vitest';
import {
  storyWalkPose,
  type StoryWalk,
  type StoryActor,
} from '../../../assets/scripts/core/xingai/story/stage';
import {
  sortStoryDepth,
  storyNodePosition,
} from '../../../assets/scripts/presentation/xingai/story/layout';
import { runStoryTimeline } from '../../../assets/scripts/presentation/xingai/story/timeline';

const actor = (person: number, x: number): StoryActor => ({
  person,
  sprite: 0,
  x: 0,
  y: 0,
  elevation: 0,
  direction: 0,
  action: 0,
  frame: 0,
  foot: { x, y: 100 },
});
const walk = (person: number, x: number, end: number): StoryWalk => ({
  person,
  from: actor(person, x),
  durationMs: 55,
  steps: [{ x: 1, y: 0, direction: 1, foot: { x: end, y: 100 } }],
  to: actor(person, end),
});

function testClock() {
  let serial = 0;
  const waiting = new Map<number, (time: number) => void>();
  return {
    now: () => 100,
    request(fn: (time: number) => void) {
      waiting.set(++serial, fn);
      return serial;
    },
    cancel(id: number) {
      waiting.delete(id);
    },
    tick(time: number) {
      for (const [id, draw] of Array.from(waiting)) {
        waiting.delete(id);
        draw(time);
      }
    },
    waiting,
  };
}

it('maps story rectangles to the centered clipped viewport and keeps tied actor depth stable', () => {
  expect(storyNodePosition({ x: 0, y: 40, width: 640, height: 400 })).toEqual({
    x: 0,
    y: 0,
  });
  expect(storyNodePosition({ x: 100, y: 36, width: 48, height: 64 })).toEqual({
    x: -196,
    y: 172,
  });
  const actors = [
    { depth: 80, sequence: 5 },
    { depth: 50, sequence: 2 },
    { depth: 50, sequence: 1 },
  ];
  expect(sortStoryDepth(actors).map((a) => a.sequence)).toEqual([1, 2, 5]);
  expect(actors[0].sequence).toBe(5);
});

it('draws both walks at the same elapsed times and acknowledges only after the last frame', async () => {
  const clock = testClock();
  const poses: number[][] = [];
  const walks = [walk(0, 0, 8), walk(1, 40, 32)];
  let completed = false;
  const finished = runStoryTimeline(
    clock,
    55,
    new AbortController().signal,
    (elapsed) => {
      poses.push(walks.map((w) => storyWalkPose(w, elapsed).foot.x));
    },
  ).then(() => {
    completed = true;
  });
  clock.tick(127.5);
  expect(completed).toBe(false);
  clock.tick(180);
  await finished;
  expect(poses).toEqual([
    [0, 40],
    [4, 36],
    [8, 32],
  ]);
  expect(clock.waiting.size).toBe(0);
});

it('cancels the next frame when the stage is released', async () => {
  const clock = testClock();
  const lifetime = new AbortController();
  const frames: number[] = [];
  const finished = runStoryTimeline(clock, 55, lifetime.signal, (elapsed) => {
    frames.push(elapsed);
  });
  lifetime.abort();
  await finished;
  clock.tick(155);
  expect(frames).toEqual([0]);
  expect(clock.waiting.size).toBe(0);
});
