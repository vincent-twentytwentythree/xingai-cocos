import { describe, expect, it, vi } from 'vitest';
import {
  endingVisibility,
  logicalPoint,
  TitleInput,
  type TitleHitArea,
} from '../../../assets/scripts/presentation/xingai/title/input';

const buttons: readonly TitleHitArea[] = [
  { command: 'new-game', bounds: { x: 20, y: 10, width: 50, height: 20 } },
  { command: 'load', bounds: { x: 20, y: 40, width: 50, height: 20 } },
  { command: 'settings', bounds: { x: 20, y: 70, width: 50, height: 20 } },
  { command: 'exit', bounds: { x: 20, y: 100, width: 50, height: 20 } },
];

function controls() {
  const sound = vi.fn();
  const command = vi.fn();
  const input = new TitleInput(buttons, sound, command);
  return { input, sound, command };
}

describe('title viewport', () => {
  it.each([
    { x: 16, y: 32, width: 320, height: 240, expected: { x: 176, y: 152 } },
    { x: 0, y: 0, width: 1440, height: 720, expected: { x: 720, y: 360 } },
    { x: 0, y: 0, width: 375, height: 812, expected: { x: 187.5, y: 406 } },
  ])('maps a centered logical surface inside $width×$height', (canvas) => {
    expect(
      logicalPoint(canvas.expected, canvas, { width: 640, height: 480 }),
    ).toEqual({ x: 320, y: 240 });
  });

  it('rejects the outer letterbox and the right/bottom edge', () => {
    const surface = { x: 0, y: 0, width: 1000, height: 600 };
    const logical = { width: 640, height: 480 };
    expect(logicalPoint({ x: 99, y: 0 }, surface, logical)).toBeUndefined();
    expect(logicalPoint({ x: 100, y: 0 }, surface, logical)).toEqual({
      x: 0,
      y: 0,
    });
    expect(logicalPoint({ x: 900, y: 599 }, surface, logical)).toBeUndefined();
    expect(logicalPoint({ x: 899, y: 600 }, surface, logical)).toBeUndefined();
  });

  it('maps every legal combination of ending emblems', () => {
    expect(
      Array.from({ length: 8 }, (_, mask) => endingVisibility(mask)),
    ).toEqual([
      [false, false, false],
      [true, false, false],
      [false, true, false],
      [true, true, false],
      [false, false, true],
      [true, false, true],
      [false, true, true],
      [true, true, true],
    ]);
    expect(() => endingVisibility(8)).toThrow(RangeError);
  });
});

describe('title input', () => {
  it('highlights on entry and respects the configured hit rectangles', () => {
    const { input, sound } = controls();
    input.move({ x: 20, y: 10 }, false);
    input.move({ x: 69.999, y: 29.999 }, false);
    input.move({ x: 70, y: 10 }, false);
    input.move({ x: 69, y: 40 }, false);
    expect(sound.mock.calls).toEqual([[0], [-1], [1]]);
  });

  it('dispatches all four commands on release with a matching press', () => {
    const { input, command } = controls();
    for (const touch of [false, true]) {
      for (const { bounds } of buttons) {
        expect(input.press(4, bounds)).toBe(true);
        expect(input.release(4, bounds, touch)).toBe(true);
      }
    }
    const ordered = ['new-game', 'load', 'settings', 'exit'];
    expect(command.mock.calls.flat()).toEqual([...ordered, ...ordered]);
  });

  it('ignores release-only intro input and a stale or cancelled touch', () => {
    const { input, command } = controls();
    const point = buttons[0].bounds;
    expect(input.release(1, point, true)).toBe(false);
    input.keyUp('Enter');
    expect(input.press(1, point)).toBe(true);
    expect(input.press(2, point)).toBe(false);
    expect(input.release(2, point, true)).toBe(false);
    input.cancelPointer(1);
    expect(input.release(1, point, true)).toBe(false);
    input.press(1, point);
    input.release(1, buttons[1].bounds, true);
    expect(command).not.toHaveBeenCalled();
  });

  it('wraps keyboard navigation, matches the confirming key and ignores repeat', () => {
    const { input, sound, command } = controls();
    input.keyDown('ArrowUp', false);
    input.keyDown('ArrowDown', false);
    input.keyDown('Enter', true);
    input.keyUp('Enter');
    input.keyDown('Enter', false);
    input.keyUp(' ');
    expect(command).not.toHaveBeenCalled();
    input.keyUp('Enter');
    input.keyUp('Enter');
    expect(sound.mock.calls).toEqual([[3], [0]]);
    expect(command.mock.calls).toEqual([['new-game']]);
  });

  it('cancels pending activation on blur and close', () => {
    const { input, command } = controls();
    input.keyDown('ArrowDown', false);
    input.keyDown('Enter', false);
    input.blur();
    input.keyUp('Enter');
    input.press(1, buttons[0].bounds);
    input.close();
    input.release(1, buttons[0].bounds, false);
    input.keyDown('ArrowDown', false);
    expect(command).not.toHaveBeenCalled();
  });
});
