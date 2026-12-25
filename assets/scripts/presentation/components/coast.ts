import { Graphics, Node } from 'cc';
import { color, colors, nodeAt } from './widgets';
import type { Frame } from './widgets';

export function coast(parent: Node, frame: Frame, tower: boolean): void {
  const node = nodeAt(parent, 'Coast illustration', frame);
  const g = node.addComponent(Graphics);
  const w = frame.width / 2;
  const h = frame.height / 2;
  g.fillColor = color('#142f39');
  g.roundRect(-w, -h, 2 * w, 2 * h, 10);
  g.fill();
  g.fillColor = color('#213f48');
  g.circle(w * 0.27, h * 0.26, Math.min(w, h) * 0.76);
  g.fill();
  g.fillColor = color('#826c55');
  g.moveTo(-w * 0.74, -h * 0.75);
  g.lineTo(-w * 0.42, -h * 0.35);
  g.lineTo(-w * 0.08, -h * 0.49);
  g.lineTo(w * 0.23, -h * 0.19);
  g.lineTo(w * 0.69, -h * 0.44);
  g.lineTo(w * 0.83, -h * 0.75);
  g.close();
  g.fill();
  g.fillColor = color('#d8bc8a');
  g.moveTo(w * 0.16, -h * 0.28);
  g.lineTo(w * 0.22, h * 0.47);
  g.lineTo(w * 0.38, h * 0.47);
  g.lineTo(w * 0.45, -h * 0.28);
  g.close();
  g.fill();
  g.fillColor = color(colors.brass);
  g.rect(w * 0.22, h * 0.47, w * 0.16, h * 0.13);
  g.fill();
  g.strokeColor = color(tower ? '#f4d29b' : '#678f8f');
  g.lineWidth = tower ? 2.8 : 1.5;
  for (const offset of [0, 0.11, -0.11]) {
    g.moveTo(w * 0.37, h * 0.54);
    g.lineTo(w * 0.82, h * (0.54 + offset));
  }
  g.stroke();
  g.strokeColor = color('#4d737a');
  g.lineWidth = 1.5;
  for (let band = 0; band < 4; band++) {
    const y = -h * (0.42 + band * 0.13);
    const x = -w * (0.83 - band * 0.13);
    g.moveTo(x, y);
    g.bezierCurveTo(
      x + w * 0.16,
      y + h * 0.08,
      x + w * 0.28,
      y - h * 0.08,
      x + w * 0.48,
      y,
    );
  }
  g.stroke();
}
