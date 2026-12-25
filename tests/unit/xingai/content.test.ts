import { describe, expect, it, vi } from 'vitest';
import {
  PackageContent,
  type PackageAssets,
} from '../../../assets/scripts/adapters/xingai/content/package-content';
import type { ShardAsset } from '../../../assets/scripts/adapters/xingai/content/shard-pool';

const generation = 'a'.repeat(64);
const inventoryDigest = 'b'.repeat(64);
const sha256 = 'c'.repeat(64);
const header = {
  version: 1,
  generation,
  inventoryDigest,
  sourceRevision: null,
};
const title = 'gfx/title.jpg';
const alias = 'gfx/title.png';
const logo = 'video/logo.ogv';
const script = (index: number) => `scripts/R_00${index}.json`;
const info = { bytes: 2, sha256 };
const catalogPath = `xingai/packages/${generation}/index/scripts`;
const shardPath = (key: string) => `xingai/packages/${generation}/data/${key}`;

function fixture() {
  const boot = {
    ...header,
    files: {
      [title]: { ...info, shard: 'title', offset: 0 },
      [logo]: { ...info, shard: 'title', offset: 2 },
    },
    shards: { title: { bytes: 4, sha256 } },
    aliases: { [alias]: title },
    catalogs: { scripts: 'index/scripts' },
  };
  const catalog = {
    ...header,
    files: Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [
        script(index),
        { ...info, offset: 0, shard: `script/${index}` },
      ]),
    ),
    shards: Object.fromEntries(
      Array.from({ length: 6 }, (_, index) => [`script/${index}`, info]),
    ),
    aliases: {},
  };
  const release = vi.fn();
  const loadJson = vi.fn(async (path: string) =>
    path === 'xingai/boot' ? boot : catalog,
  );
  const loadBuffer = vi.fn(async (path: string): Promise<ShardAsset> => ({
    bytes:
      path === shardPath('title')
        ? Uint8Array.of(1, 2, 3, 4)
        : Uint8Array.of(5, 6),
    release,
  }));
  const assets = { loadJson, loadBuffer } satisfies PackageAssets;
  return { assets, boot, catalog, release };
}

describe('packaged content', () => {
  it('loads boot assets without catalogs and resolves the packaged JPG variant', async () => {
    const { assets, release } = fixture();
    const pkg = await PackageContent.open(assets);
    const stage = pkg.createStage();
    const [first, second] = await Promise.all([
      stage.acquire(alias),
      stage.acquire(logo),
    ]);
    expect(first.key).toBe(title);
    expect(Array.from(first.bytes)).toEqual([1, 2]);
    expect(Array.from(second.bytes)).toEqual([3, 4]);
    expect(assets.loadJson.mock.calls).toEqual([['xingai/boot']]);
    expect(assets.loadBuffer.mock.calls).toEqual([[shardPath('title')]]);
    expect(pkg.diagnostics().residentBytes).toBe(4);
    first.release();
    first.release();
    expect(release).not.toHaveBeenCalled();
    stage.close();
    expect(release).toHaveBeenCalledOnce();
    expect(pkg.diagnostics().residentBytes).toBe(0);
    expect(() => second.bytes).toThrow(/lease has been released/);
  });

  it('preserves owned bytes and shares a shard across concurrent stages', async () => {
    const { assets, release } = fixture();
    const pkg = await PackageContent.open(assets);
    const before = pkg.createStage();
    const after = pkg.createStage();
    const [old, current, owned] = await Promise.all([
      before.acquire(script(0)),
      after.acquire(script(0)),
      before.read(script(0)),
    ]);
    before.close();
    expect(() => old.bytes).toThrow();
    expect(current.bytes).toEqual(owned);
    expect(release).not.toHaveBeenCalled();
    expect(assets.loadJson.mock.calls).toEqual([
      ['xingai/boot'],
      [catalogPath],
    ]);
    expect(assets.loadBuffer).toHaveBeenCalledOnce();
    after.close();
    expect(release).toHaveBeenCalledOnce();
    expect(owned).toEqual(Uint8Array.of(5, 6));
  });

  it('bounds parallel shard loads and releases late resources after stage closure', async () => {
    const { assets, release } = fixture();
    const inFlight: ((asset: ShardAsset) => void)[] = [];
    assets.loadBuffer.mockImplementation(
      () => new Promise((resolve) => inFlight.push(resolve)),
    );
    const pkg = await PackageContent.open(assets);
    const stage = pkg.createStage();
    const pending = Promise.allSettled(
      Array.from({ length: 6 }, (_, index) => stage.acquire(script(index))),
    );
    await vi.waitFor(() => expect(inFlight).toHaveLength(4));
    expect(pkg.diagnostics()).toMatchObject({
      inFlightShards: 4,
      queuedShards: 2,
    });
    stage.close();
    for (const done of inFlight) done({ bytes: Uint8Array.of(5, 6), release });
    for (const result of await pending) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { code: 'stage-closed' },
      });
    }
    await expect(stage.read(title)).rejects.toMatchObject({
      code: 'stage-closed',
      key: title,
    });
    expect(assets.loadBuffer).toHaveBeenCalledTimes(4);
    expect(release).toHaveBeenCalledTimes(4);
    expect(pkg.diagnostics()).toMatchObject({
      inFlightShards: 0,
      queuedShards: 0,
      residentBytes: 0,
    });
  });

  it('identifies stale catalogs, invalid offsets, missing keys and missing boot data', async () => {
    const { assets, boot, catalog } = fixture();
    const pkg = await PackageContent.open(assets);
    await expect(pkg.read('gfx/Title.jpg')).rejects.toMatchObject({
      code: 'missing-key',
      key: 'gfx/Title.jpg',
      generation,
    });
    await expect(pkg.read('gfx/../title.jpg')).rejects.toMatchObject({
      code: 'invalid-key',
    });
    assets.loadJson.mockResolvedValueOnce({
      ...catalog,
      inventoryDigest: sha256,
    });
    await expect(pkg.read(script(0))).rejects.toMatchObject({
      code: 'stale-generation',
      key: script(0),
      generation,
    });
    assets.loadJson.mockResolvedValueOnce({
      ...catalog,
      files: { [script(0)]: { ...info, offset: 1, shard: 'script/0' } },
    });
    await expect(pkg.read(script(0))).rejects.toMatchObject({
      code: 'invalid-index',
      key: script(0),
      generation,
    });
    await expect(pkg.read(script(0))).resolves.toEqual(Uint8Array.of(5, 6));
    await expect(
      PackageContent.open(assets, { inventoryDigest: sha256 }),
    ).rejects.toMatchObject({ code: 'stale-generation' });
    assets.loadJson.mockResolvedValueOnce({
      ...boot,
      aliases: { [alias]: 'gfx/bogus.jpg' },
    });
    await expect(PackageContent.open(assets)).rejects.toMatchObject({
      code: 'invalid-index',
      key: alias,
    });
    assets.loadJson.mockRejectedValueOnce(new Error('missing'));
    await expect(PackageContent.open(assets)).rejects.toMatchObject({
      code: 'unavailable',
      key: 'xingai/boot',
    });
  });

  it('releases a malformed shard and retries after failed download', async () => {
    const { assets, release } = fixture();
    const pkg = await PackageContent.open(assets);
    assets.loadBuffer.mockResolvedValueOnce({
      bytes: Uint8Array.of(1),
      release,
    });
    await expect(pkg.read(title)).rejects.toMatchObject({
      code: 'corrupt-shard',
      key: title,
      generation,
    });
    assets.loadBuffer.mockRejectedValueOnce(new Error('offline'));
    await expect(pkg.read(title)).rejects.toMatchObject({
      code: 'unavailable',
      key: title,
      generation,
    });
    await expect(pkg.read(title)).resolves.toEqual(Uint8Array.of(1, 2));
    expect(release).toHaveBeenCalledTimes(2);
    expect(pkg.diagnostics().residentBytes).toBe(0);
  });
});
