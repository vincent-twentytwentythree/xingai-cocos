export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

export interface Bounds extends Point, ViewSize {}

export function contains(rect: Bounds, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  );
}

export function logicalPoint(
  point: Point,
  canvas: Bounds,
  size: ViewSize,
): Point | undefined {
  const scale = Math.min(
    canvas.width / size.width,
    canvas.height / size.height,
  );
  if (!Number.isFinite(scale) || scale <= 0) return;
  const width = size.width * scale;
  const height = size.height * scale;
  const x = canvas.x + (canvas.width - width) / 2;
  const y = canvas.y + (canvas.height - height) / 2;
  if (contains({ x, y, width, height }, point))
    return { x: (point.x - x) / scale, y: (point.y - y) / scale };
}

export function endingVisibility(
  mask: number,
): Readonly<[boolean, boolean, boolean]> {
  if (!Number.isInteger(mask) || mask < 0 || mask > 7)
    throw new RangeError('ending mask must be an integer from 0 through 7');
  return [(mask & 1) !== 0, (mask & 2) !== 0, (mask & 4) !== 0];
}

export type TitleCommand = 'new-game' | 'load' | 'settings' | 'exit';

export interface TitleHitArea {
  readonly command: TitleCommand;
  readonly bounds: Bounds;
}

export class TitleInput {
  private highlighted = -1;
  private pendingKey?: { key: string; index: number };
  private pendingPointer?: { id: number; index: number };
  private closed = false;

  public constructor(
    private readonly buttons: readonly TitleHitArea[],
    private readonly highlight: (index: number) => void,
    private readonly activate: (command: TitleCommand) => void,
  ) {}

  public move(point: Point | undefined, touch: boolean): void {
    if (!touch) this.setHighlight(this.at(point));
  }

  public press(id: number, point: Point | undefined): boolean {
    if (this.pendingPointer || this.closed) return false;
    const index = this.at(point);
    this.setHighlight(index);
    if (index < 0) return false;
    this.pendingPointer = { id, index };
    return true;
  }

  public release(
    id: number,
    point: Point | undefined,
    touch: boolean,
  ): boolean {
    if (this.pendingPointer?.id !== id || this.closed) return false;
    const { index } = this.pendingPointer;
    this.pendingPointer = undefined;
    const target = this.at(point);
    this.setHighlight(touch ? -1 : target);
    if (target === index) this.activate(this.buttons[index].command);
    return true;
  }

  public cancelPointer(id: number): void {
    if (this.pendingPointer?.id !== id) return;
    this.pendingPointer = undefined;
    this.setHighlight(-1);
  }

  public keyDown(key: string, repeat: boolean): boolean {
    if (this.closed || this.buttons.length === 0) return false;
    const count = this.buttons.length;
    switch (key) {
      case 'ArrowDown':
        this.setHighlight((this.highlighted + 1) % count);
        return true;
      case 'ArrowUp':
        this.setHighlight(
          this.highlighted < 0
            ? count - 1
            : (this.highlighted + count - 1) % count,
        );
        return true;
      case 'Enter':
      case ' ':
        if (!repeat && this.pendingKey === undefined && this.highlighted >= 0)
          this.pendingKey = { key, index: this.highlighted };
        return true;
      default:
        return false;
    }
  }

  public keyUp(key: string): boolean {
    if (this.closed || (key !== 'Enter' && key !== ' ')) return false;
    if (this.pendingKey?.key !== key) return true;
    const { index } = this.pendingKey;
    this.pendingKey = undefined;
    if (index === this.highlighted) this.activate(this.buttons[index].command);
    return true;
  }

  public blur(): void {
    this.pendingPointer = undefined;
    this.pendingKey = undefined;
    this.setHighlight(-1);
  }

  public close(): void {
    this.blur();
    this.closed = true;
  }

  private at(point: Point | undefined): number {
    return point
      ? this.buttons.findIndex(({ bounds }) => contains(bounds, point))
      : -1;
  }

  private setHighlight(index: number): void {
    if (this.closed || this.highlighted === index) return;
    this.highlighted = index;
    this.highlight(index);
  }
}
