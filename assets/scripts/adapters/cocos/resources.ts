import { AudioClip, JsonAsset, Prefab, resources, SpriteFrame } from 'cc';

export function loadJson(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    resources.load(key, JsonAsset, (error, asset) => {
      if (error) reject(error);
      else resolve(asset.json);
    });
  });
}

export function loadSprite(key: string): Promise<SpriteFrame> {
  return new Promise((resolve, reject) => {
    resources.load(key + '/spriteFrame', SpriteFrame, (error, asset) => {
      if (error) reject(error);
      else resolve(asset);
    });
  });
}

export function loadAudio(key: string): Promise<AudioClip> {
  return new Promise((resolve, reject) => {
    resources.load(key, AudioClip, (error, asset) => {
      if (error) reject(error);
      else resolve(asset);
    });
  });
}

export function loadPrefab(key: string): Promise<Prefab> {
  return new Promise((resolve, reject) => {
    resources.load(key, Prefab, (error, asset) => {
      if (error) reject(error);
      else resolve(asset);
    });
  });
}
