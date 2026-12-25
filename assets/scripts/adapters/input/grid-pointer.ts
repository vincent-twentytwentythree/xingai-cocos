import type { Cell } from '../../core/model/types';

export interface GridViewport {
  readonly columns: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly center: Cell;
  readonly zoom: number;
}

export function hitCell(point: Cell, viewport: GridViewport): Cell | null {
  const size = viewport.cellSize * viewport.zoom;
  if (size <= 0) return null;
  const x = Math.floor(
    (point.x - viewport.center.x) / size + viewport.columns / 2,
  );
  const y = Math.floor(
    (viewport.center.y - point.y) / size + viewport.rows / 2,
  );
  return x >= 0 && x < viewport.columns && y >= 0 && y < viewport.rows
    ? { x, y }
    : null;
}

export class GridPointer {
  private start: Cell | null = null;
  private last: Cell | null = null;
  private dragged = false;

  begin(point: Cell): void {
    this.start = point;
    this.last = point;
    this.dragged = false;
  }

  move(point: Cell): Cell | null {
    if (!this.start || !this.last) return null;
    if (
      !this.dragged &&
      Math.hypot(point.x - this.start.x, point.y - this.start.y) < 8
    )
      return null;
    this.dragged = true;
    const delta = { x: point.x - this.last.x, y: point.y - this.last.y };
    this.last = point;
    return delta;
  }

  end(point: Cell, viewport: GridViewport): Cell | null {
    this.move(point);
    const selected =
      this.start && !this.dragged ? hitCell(point, viewport) : null;
    this.cancel();
    return selected;
  }

  cancel(): void {
    this.start = null;
    this.last = null;
    this.dragged = false;
  }
}
