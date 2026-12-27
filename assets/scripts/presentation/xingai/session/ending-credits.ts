import type { ContentSource } from '../../../application/xingai/content';
import type { WebMediaAssets } from '../../../adapters/xingai/media/assets';

function waitForPage(
  surface: HTMLElement,
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      surface.removeEventListener('pointerup', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = window.setTimeout(finish, milliseconds);
    surface.addEventListener('pointerup', finish, { once: true });
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function showEndingCredits(
  surface: HTMLElement,
  content: ContentSource,
  media: WebMediaAssets,
  ending: number,
  signal: AbortSignal,
): Promise<void> {
  const { texts } = JSON.parse(
    new TextDecoder().decode(await content.read('data/texts.json')),
  ) as { texts: (string | null)[] };
  if (signal.aborted) return;

  const layer = document.createElement('div');
  layer.dataset.xingaiEnding = '';
  layer.style.cssText =
    'position:absolute;inset:0;z-index:100;background:#000;color:#fff;white-space:pre;pointer-events:auto;';
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to draw Xingai ending credits');
  const backstage = context;
  const page = document.createElement('div');
  layer.append(canvas, page);
  surface.append(layer);
  const pause = (milliseconds: number) =>
    waitForPage(layer, milliseconds, signal);
  async function art(key: string, x: number, y: number): Promise<void> {
    const texture = await media.texture(key);
    try {
      if (!signal.aborted) backstage.drawImage(texture.value, x, y);
    } finally {
      texture.release();
    }
  }
  function text(line: string, x: number, y: number, fontSize: number): void {
    const label = document.createElement('div');
    label.textContent = line;
    label.style.cssText = `position:absolute;left:${x}px;top:${y}px;font-size:${fontSize}px;line-height:normal;`;
    page.append(label);
  }

  try {
    await art('gfx/screens/04.jpg', 0, 40);
    let index = 800;
    for (let count = 0; count < 24 && !signal.aborted; count++) {
      await pause(500);
      const lines: string[] = [];
      while (index < texts.length) {
        const line = texts[index++] ?? '';
        if (line.startsWith(';')) break;
        if (!line.startsWith('//')) lines.push(line);
      }
      if (!lines.length || signal.aborted) break;

      let height = 0;
      let headings = 0;
      const entries = lines.map((line, row) => {
        const heading = line.startsWith('%');
        if (heading ? headings > 0 && line[1] !== ' ' : row > 0)
          height += heading ? 32 : 16;
        if (heading) headings++;
        const top = height;
        height += heading ? 32 : 64;
        return { heading, line, top };
      });
      for (const { heading, line, top } of entries) {
        text(
          heading ? line.replace(/^%+/, '') : line,
          heading ? 208 : 240,
          240 - Math.floor(height / 2) + top,
          heading ? 26 : 52,
        );
      }
      await pause(4000);
      page.replaceChildren();
      if (count === 22 && !signal.aborted) {
        await pause(500);
        text('中文简体版', 208, 160, 26);
        await pause(1000);
        text('      天津光荣', 208, 200, 52);
        text('    软件有限公司', 208, 264, 52);
        await pause(4000);
        page.replaceChildren();
      }
    }
    if (signal.aborted) return;
    text('总制作', 64, 160, 26);
    text('EIJI FUKUZAWA', 128, 208, 52);
    if (ending < 2) await art(`gfx/screens/0${ending + 1}.png`, 288, 340);
    await pause(6350);
    if (signal.aborted) return;
    page.replaceChildren();
    backstage.clearRect(0, 0, canvas.width, canvas.height);
    await art('gfx/screens/06.jpg', 0, 40);
    await pause(2500);
  } finally {
    layer.remove();
  }
}
