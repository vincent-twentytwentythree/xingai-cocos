import { expect, it } from 'vitest';
import {
  GridPointer,
  hitCell,
} from '../../assets/scripts/adapters/input/grid-pointer';

const viewport = {
  columns: 5,
  rows: 4,
  cellSize: 40,
  center: { x: 10, y: -6 },
  zoom: 1.25,
};
it('maps a zoomed viewport center and board edges to the correct cells', () => {
  expect(hitCell({ x: 10, y: -6 }, viewport)).toEqual({ x: 2, y: 2 });
  expect(hitCell({ x: -115, y: 94 }, viewport)).toEqual({ x: 0, y: 0 });
  expect(hitCell({ x: 134, y: -105 }, viewport)).toEqual({ x: 4, y: 3 });
  expect(hitCell({ x: 135, y: -106 }, viewport)).toBeNull();
});

it('delivers one selection per tap, cancels cleanly and pans without selecting', () => {
  const pointer = new GridPointer();
  const start = { x: 10, y: -6 };
  pointer.begin(start);
  expect(pointer.end(start, viewport)).toEqual({ x: 2, y: 2 });
  expect(pointer.end(start, viewport)).toBeNull();
  pointer.begin(start);
  expect(pointer.move({ x: 15, y: -6 })).toBeNull();
  expect(pointer.move({ x: 22, y: -6 })).toEqual({ x: 12, y: 0 });
  expect(pointer.end({ x: 22, y: -6 }, viewport)).toBeNull();
  pointer.begin(start);
  pointer.cancel();
  expect(pointer.end(start, viewport)).toBeNull();
});
