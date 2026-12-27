import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

function readProjectJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

it('pins the Cocos project to Creator 3.8 and preserves the starter scene identity', () => {
  const manifest = readProjectJson('../../package.json');
  const scenePath = '../../assets/scenes/Starter.scene';
  const meta = readProjectJson(scenePath + '.meta');
  const scene = readProjectJson(scenePath);

  expect(manifest).toMatchObject({ creator: { version: /^3\.8\.\d+$/ } });
  if (typeof meta !== 'object' || meta === null || !('uuid' in meta)) {
    throw new Error('Starter scene metadata is missing its UUID');
  }
  expect(meta).toMatchObject({ importer: 'scene' });
  expect(meta.uuid).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
  expect(scene).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ __type__: 'cc.SceneAsset' }),
      expect.objectContaining({ __type__: 'cc.Scene', _id: meta.uuid }),
      expect.objectContaining({ __type__: 'cc.Canvas' }),
    ]),
  );
});

it('gives Xingai an independent Creator scene and boot component', () => {
  const starter = readProjectJson('../../assets/scenes/Starter.scene.meta');
  const xingai = readProjectJson('../../assets/scenes/Xingai.scene.meta');
  expect(starter).toHaveProperty('uuid');
  expect(xingai).toHaveProperty('uuid');
  const starterUuid = (starter as { uuid: string }).uuid;
  const xingaiUuid = (xingai as { uuid: string }).uuid;
  expect(xingaiUuid).not.toBe(starterUuid);
  expect(
    readProjectJson('../../profiles/v2/packages/preview.json'),
  ).toMatchObject({
    general: { start_scene: xingaiUuid },
  });
  expect(readProjectJson('../../assets/scenes/Xingai.scene')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        __type__: 'cc.Scene',
        _name: 'Xingai',
        _id: xingaiUuid,
      }),
      expect.objectContaining({ __type__: 'cc.Canvas' }),
      expect.objectContaining({
        _contentSize: { __type__: 'cc.Size', width: 640, height: 480 },
      }),
    ]),
  );
  const component = readProjectJson(
    '../../assets/scripts/presentation/xingai/boot/xingai-boot.ts.meta',
  );
  expect(component).toMatchObject({
    importer: 'typescript',
    uuid: expect.any(String),
  });
});
