import { Asset, BufferAsset, JsonAsset, resources } from 'cc';
import { PackageContent, type PackageAssets } from './package-content';
import type { PackageIdentity } from './index-format';

function retain<T extends Asset>(path: string, type: new () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    resources.load(path, type, (error, asset) => {
      if (error || !asset)
        reject(error ?? new Error(`No Creator asset at ${path}`));
      else {
        asset.addRef();
        resolve(asset);
      }
    });
  });
}

export const creatorPackageAssets: PackageAssets = {
  async loadJson(path) {
    const asset = await retain(path, JsonAsset);
    try {
      return asset.json;
    } finally {
      asset.decRef();
    }
  },
  async loadBuffer(path) {
    const asset = await retain(path, BufferAsset);
    try {
      return {
        bytes: new Uint8Array(asset.buffer()),
        release: () => {
          asset.decRef();
        },
      };
    } catch (error) {
      asset.decRef();
      throw error;
    }
  },
};

export function openCreatorContent(
  expected?: Partial<PackageIdentity>,
): Promise<PackageContent> {
  return PackageContent.open(creatorPackageAssets, expected);
}
