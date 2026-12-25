import {
  EventMouse,
  EventTouch,
  Graphics,
  Mask,
  Node,
  Sprite,
  SpriteFrame,
  Tween,
  tween,
  UITransform,
  Vec3,
} from 'cc';
import { GridPointer } from '../../adapters/input/grid-pointer';
import type { GridViewport } from '../../adapters/input/grid-pointer';
import type { DomainEvent } from '../../core/events/domain';
import type {
  BattleMap,
  BattleState,
  Catalog,
  Cell,
  Faction,
} from '../../core/model/types';
import { byId } from '../../core/model/validation';
import { color, colors, empty, label, nodeAt, place } from './widgets';
import type { Frame } from './widgets';

export class BattleBoard {
  readonly surface: Node;
  private readonly transform: UITransform;
  private readonly field: Node;
  private readonly tiles: Graphics;
  private readonly unitLayer: Node;
  private readonly pointer = new GridPointer();
  private readonly models = new Map<string, Node>();
  private viewport: GridViewport = {
    columns: 0,
    rows: 0,
    cellSize: 0,
    center: { x: 0, y: 0 },
    zoom: 1,
  };
  private currentMap: BattleMap | null = null;

  constructor(
    parent: Node,
    private readonly catalog: Catalog,
    private readonly sprites: Readonly<Record<Faction, SpriteFrame>>,
    private readonly pick: (cell: Cell) => void,
  ) {
    const origin = { x: 0, y: 0, width: 1, height: 1 };
    this.surface = nodeAt(parent, 'Board viewport', origin);
    this.transform =
      this.surface.getComponent(UITransform) ??
      this.surface.addComponent(UITransform);
    this.surface.addComponent(Mask);
    this.field = nodeAt(this.surface, 'Board field', origin);
    this.tiles = this.field.addComponent(Graphics);
    this.unitLayer = nodeAt(this.field, 'Units', origin);
    const type = Node.EventType;
    this.surface.on(type.TOUCH_START, this.begin, this);
    this.surface.on(type.TOUCH_MOVE, this.drag, this);
    this.surface.on(type.TOUCH_END, this.end, this);
    this.surface.on(type.TOUCH_CANCEL, this.cancel, this);
    this.surface.on(type.MOUSE_WHEEL, this.wheel, this);
  }

  render(
    frame: Frame,
    battle: BattleState | null,
    highlights: readonly Cell[],
    selected: Cell | undefined,
  ): void {
    const map = battle
      ? byId(this.catalog.maps, battle.mapId, 'view.map')
      : null;
    this.surface.active = !!map;
    if (map !== this.currentMap) {
      this.viewport = { ...this.viewport, center: { x: 0, y: 0 }, zoom: 1 };
      this.currentMap = map;
    }
    if (!map || !battle) {
      if (this.models.size) this.clearUnits();
      this.cancel();
      return;
    }
    place(this.surface, frame);
    const columns = map.tiles[0].length;
    const rows = map.tiles.length;
    const size = Math.min(
      105,
      Math.max(
        16,
        Math.min((frame.width - 12) / columns, (frame.height - 12) / rows),
      ),
    );
    this.viewport = { ...this.viewport, columns, rows, cellSize: size };
    this.updateField();
    this.tiles.clear();
    this.tiles.lineWidth = 2;
    for (const [y, row] of map.tiles.entries()) {
      for (const [x, id] of row.entries()) {
        const pos = this.position({ x, y });
        const terrain = byId(this.catalog.terrains, id, 'view.terrain');
        this.tiles.fillColor = color(terrain.color);
        this.tiles.roundRect(
          pos.x - size / 2 + 2,
          pos.y - size / 2 + 2,
          size - 4,
          size - 4,
          5,
        );
        this.tiles.fill();
        if (terrain.cost === null) {
          this.tiles.strokeColor = color('#658a93');
          for (const offset of [-0.14, 0.1]) {
            this.tiles.moveTo(pos.x - size * 0.25, pos.y + size * offset);
            this.tiles.lineTo(pos.x + size * 0.25, pos.y + size * offset);
          }
          this.tiles.stroke();
        }
      }
    }
    for (const cell of highlights) this.mark(cell, '#d3fbe6', 2);
    if (selected) this.mark(selected, '#ffd18d', 4);

    this.clearUnits();
    for (const unit of battle.units) {
      if (unit.hp <= 0) continue;
      const pos = this.position(unit.cell);
      const node = nodeAt(this.unitLayer, 'Unit ' + unit.id, {
        x: pos.x,
        y: pos.y,
        width: size * 0.79,
        height: size * 0.79,
      });
      const sprite = node.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = this.sprites[unit.faction];
      label(
        node,
        'HP ' + unit.id,
        String(unit.hp),
        {
          x: 0,
          y: -size * 0.35,
          width: size * 0.6,
          height: size * 0.3,
        },
        Math.min(18, size * 0.22),
        colors.text,
        true,
      );
      this.models.set(unit.id, node);
    }
  }

  animate(events: readonly DomainEvent[]): number {
    for (const event of events) {
      if (event.type === 'unit-moved') {
        const node = this.models.get(event.unit);
        if (!node) continue;
        const route = tween(node);
        for (const cell of event.path.slice(1))
          route.to(0.085, { position: this.position(cell) });
        route.start();
        return 0.085 * (event.path.length - 1);
      }
      if (event.type === 'attack-resolved') {
        const node = this.models.get(event.unit);
        const target = this.models.get(event.target);
        if (!node || !target) continue;
        const from = node.position.clone();
        const toward = Vec3.lerp(new Vec3(), from, target.position, 0.34);
        tween(node)
          .to(0.11, { position: toward })
          .to(0.13, { position: from })
          .start();
        tween(target)
          .to(0.08, { scale: new Vec3(1.1, 1.1, 1) })
          .to(0.14, { scale: Vec3.ONE })
          .start();
        return 0.24;
      }
    }
    return 0;
  }

  get zoom(): number {
    return this.viewport.zoom;
  }

  setZoom(zoom: number): void {
    this.viewport = {
      ...this.viewport,
      zoom: Math.max(0.72, Math.min(1.55, zoom)),
    };
    this.updateField();
  }

  dispose(): void {
    this.surface.targetOff(this);
    this.cancel();
    this.clearUnits();
    this.surface.destroy();
  }

  private clearUnits(): void {
    for (const node of this.models.values()) Tween.stopAllByTarget(node);
    this.models.clear();
    empty(this.unitLayer);
  }

  private mark(cell: Cell, ink: string, line: number): void {
    const pos = this.position(cell);
    const size = this.viewport.cellSize;
    this.tiles.strokeColor = color(ink);
    this.tiles.lineWidth = line;
    this.tiles.roundRect(
      pos.x - size / 2 + 5,
      pos.y - size / 2 + 5,
      size - 10,
      size - 10,
      5,
    );
    this.tiles.stroke();
  }

  private position(cell: Cell): Vec3 {
    const { cellSize: size, columns, rows } = this.viewport;
    return new Vec3(
      (cell.x + 0.5 - columns / 2) * size,
      (rows / 2 - cell.y - 0.5) * size,
      0,
    );
  }

  private local(event: EventTouch): Vec3 {
    const point = event.getUILocation();
    return this.transform.convertToNodeSpaceAR(new Vec3(point.x, point.y));
  }

  private touchId: number | null = null;

  private begin(event: EventTouch): void {
    if (this.touchId !== null) return;
    this.touchId = event.getID();
    this.pointer.begin(this.local(event));
  }

  private drag(event: EventTouch): void {
    if (event.getID() !== this.touchId) return;
    const delta = this.pointer.move(this.local(event));
    if (!delta) return;
    const center = this.viewport.center;
    this.viewport = {
      ...this.viewport,
      center: {
        x: Math.max(
          -this.transform.width * 0.38,
          Math.min(this.transform.width * 0.38, center.x + delta.x),
        ),
        y: Math.max(
          -this.transform.height * 0.38,
          Math.min(this.transform.height * 0.38, center.y + delta.y),
        ),
      },
    };
    this.updateField();
  }

  private end(event: EventTouch): void {
    if (event.getID() !== this.touchId) return;
    const cell = this.pointer.end(this.local(event), this.viewport);
    this.touchId = null;
    if (cell) this.pick(cell);
  }

  private cancel(): void {
    this.pointer.cancel();
    this.touchId = null;
  }

  private wheel(event: EventMouse): void {
    this.setZoom(this.viewport.zoom + Math.sign(event.getScrollY()) * 0.08);
  }

  private updateField(): void {
    this.field.setPosition(this.viewport.center.x, this.viewport.center.y, 0);
    this.field.setScale(this.viewport.zoom, this.viewport.zoom, 1);
  }
}
