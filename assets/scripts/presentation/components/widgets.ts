import {
  Button,
  Color,
  Graphics,
  instantiate,
  Label,
  Layers,
  Node,
  Prefab,
  UITransform,
} from 'cc';

export const colors = {
  ocean: '#102732',
  deep: '#0a1d27',
  surface: '#17343e',
  stroke: '#31535a',
  text: '#f2e9d0',
  muted: '#a4beb9',
  aqua: '#76d1c1',
  brass: '#f0bd78',
  red: '#ef8981',
};

export interface Frame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function color(hex: string): Color {
  return new Color().fromHEX(hex);
}

export function place(node: Node, frame: Frame): UITransform {
  node.setPosition(frame.x, frame.y, 0);
  const transform =
    node.getComponent(UITransform) ?? node.addComponent(UITransform);
  transform.setContentSize(frame.width, frame.height);
  return transform;
}

export function nodeAt(parent: Node, name: string, frame: Frame): Node {
  const node = new Node(name);
  node.layer = Layers.Enum.UI_2D;
  parent.addChild(node);
  place(node, frame);
  return node;
}

export function plate(
  parent: Node,
  name: string,
  frame: Frame,
  fill = colors.surface,
  border?: string,
): Node {
  const node = nodeAt(parent, name, frame);
  const graphics = node.addComponent(Graphics);
  graphics.fillColor = color(fill);
  graphics.roundRect(
    -frame.width / 2,
    -frame.height / 2,
    frame.width,
    frame.height,
    10,
  );
  graphics.fill();
  if (border) {
    graphics.strokeColor = color(border);
    graphics.lineWidth = 1.5;
    graphics.roundRect(
      -frame.width / 2,
      -frame.height / 2,
      frame.width,
      frame.height,
      10,
    );
    graphics.stroke();
  }
  return node;
}

export function label(
  parent: Node,
  name: string,
  value: string,
  frame: Frame,
  size = 18,
  tint = colors.text,
  center = false,
  wrap = false,
): Label {
  const node = nodeAt(parent, name, frame);
  const caption = node.addComponent(Label);
  caption.fontFamily = size >= 40 ? 'Georgia' : 'Arial';
  caption.fontSize = size;
  caption.lineHeight = size * 1.28;
  caption.color = color(tint);
  caption.horizontalAlign = center
    ? Label.HorizontalAlign.CENTER
    : Label.HorizontalAlign.LEFT;
  caption.verticalAlign = Label.VerticalAlign.CENTER;
  caption.overflow = wrap ? Label.Overflow.CLAMP : Label.Overflow.SHRINK;
  caption.enableWrapText = wrap;
  caption.string = value;
  return caption;
}

export function button(
  prefab: Prefab,
  parent: Node,
  name: string,
  value: string,
  frame: Frame,
  activate: () => void,
  style: 'primary' | 'quiet' | 'active' = 'quiet',
  disabled = false,
): Node {
  const node = instantiate(prefab);
  node.name = name;
  node.layer = Layers.Enum.UI_2D;
  parent.addChild(node);
  place(node, frame);
  const fill =
    style === 'primary'
      ? colors.aqua
      : style === 'active'
        ? '#2b575c'
        : colors.surface;
  plate(
    node,
    'Button surface',
    { x: 0, y: 0, width: frame.width, height: frame.height },
    disabled ? colors.deep : fill,
    colors.stroke,
  );
  label(
    node,
    'Button label',
    value,
    { x: 0, y: 0, width: frame.width - 12, height: frame.height },
    16,
    disabled ? colors.muted : style === 'primary' ? colors.deep : colors.text,
    true,
  );
  const control = node.getComponent(Button) ?? node.addComponent(Button);
  control.interactable = !disabled;
  control.transition = Button.Transition.SCALE;
  control.zoomScale = 0.97;
  node.on(Button.EventType.CLICK, activate);
  return node;
}

export function empty(node: Node): void {
  for (const child of [...node.children]) {
    child.removeFromParent();
    child.destroy();
  }
}
