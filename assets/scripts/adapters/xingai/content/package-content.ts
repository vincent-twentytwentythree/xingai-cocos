import {
  ContentError,
  type ContentLease,
  type ContentSource,
  type ContentStage,
} from '../../../application/xingai/content';
import {
  isResourceKey,
  readBoot,
  readCatalog,
  type Catalog,
  type PackageIdentity,
} from './index-format';
import { ShardPool, type ShardAsset } from './shard-pool';

export interface PackageAssets {
  loadJson(path: string): Promise<unknown>;
  loadBuffer(path: string): Promise<ShardAsset>;
}

const BOOT_PATH = 'xingai/boot';
type Boot = ReturnType<typeof readBoot>;

export class PackageContent implements ContentSource {
  public readonly identity: PackageIdentity;
  private readonly pool: ShardPool;
  private readonly catalogs = new Map<string, Promise<Catalog>>();
  private readonly root: string;

  private constructor(
    private readonly assets: PackageAssets,
    private readonly boot: Boot,
  ) {
    const { generation, inventoryDigest, sourceRevision } = boot.index;
    this.identity = Object.freeze({
      generation,
      inventoryDigest,
      sourceRevision,
    });
    this.root = `xingai/packages/${generation}`;
    this.pool = new ShardPool((path) => assets.loadBuffer(path), generation);
  }

  public static async open(
    assets: PackageAssets,
    expected?: Partial<PackageIdentity>,
  ): Promise<PackageContent> {
    let value: unknown;
    try {
      value = await assets.loadJson(BOOT_PATH);
    } catch (cause) {
      throw new ContentError(
        'unavailable',
        BOOT_PATH,
        expected?.generation,
        'unable to load boot index',
        cause,
      );
    }
    const boot = readBoot(value, BOOT_PATH);
    if (
      (expected?.generation !== undefined &&
        boot.index.generation !== expected.generation) ||
      (expected?.inventoryDigest !== undefined &&
        boot.index.inventoryDigest !== expected.inventoryDigest) ||
      (expected?.sourceRevision !== undefined &&
        boot.index.sourceRevision !== expected.sourceRevision)
    ) {
      throw new ContentError(
        'stale-generation',
        BOOT_PATH,
        boot.index.generation,
        'boot index does not match expected package',
      );
    }
    return new PackageContent(assets, boot);
  }

  public diagnostics() {
    return { ...this.pool.diagnostics(), catalogs: this.catalogs.size };
  }

  public async resolve(key: string) {
    if (!isResourceKey(key)) {
      throw new ContentError(
        'invalid-key',
        key,
        this.identity.generation,
        'expected a case-sensitive asset path with an extension',
      );
    }
    const boot = this.boot.index;
    const namespace = key.slice(0, key.indexOf('/'));
    const index =
      boot.files.has(key) || boot.aliases.has(key)
        ? boot
        : await this.catalog(namespace, key);
    const resolvedKey = index?.aliases.get(key) ?? key;
    const file = index?.files.get(resolvedKey);
    const shard = file && index?.shards.get(file.shard);
    if (!file || !shard) {
      throw new ContentError(
        'missing-key',
        key,
        this.identity.generation,
        'key is absent from the package',
      );
    }
    return { key: resolvedKey, file: { ...file }, shard: { ...shard } };
  }

  public createStage(): ContentStage {
    const leases = new Set<() => void>();
    let closed = false;
    const generation = this.identity.generation;
    const checkOpen = (key: string) => {
      if (closed)
        throw new ContentError(
          'stage-closed',
          key,
          generation,
          'content stage has closed',
        );
    };
    const acquire = async (key: string): Promise<ContentLease> => {
      checkOpen(key);
      const resolved = await this.resolve(key).catch((error: unknown) => {
        checkOpen(key);
        throw error;
      });
      checkOpen(key);
      const path = `${this.root}/data/${resolved.file.shard}`;
      const { bytes: pending, release: releaseReservation } = this.pool.reserve(
        path,
        resolved.shard,
      );
      let view: Uint8Array | undefined;
      const release = () => {
        view = undefined;
        leases.delete(release);
        releaseReservation();
      };
      leases.add(release);
      try {
        const bytes = await pending;
        checkOpen(key);
        if (!bytes)
          throw new ContentError(
            'unavailable',
            key,
            generation,
            `no bytes returned for ${path}`,
          );
        view = bytes.subarray(
          resolved.file.offset,
          resolved.file.offset + resolved.file.bytes,
        );
        return {
          key: resolved.key,
          get bytes() {
            if (!view)
              throw new ContentError(
                'lease-released',
                key,
                generation,
                'content lease has been released',
              );
            return view;
          },
          release,
        };
      } catch (cause) {
        release();
        checkOpen(key);
        const code = cause instanceof ContentError ? cause.code : 'unavailable';
        throw new ContentError(
          code,
          key,
          generation,
          `unable to load shard ${path}`,
          cause,
        );
      }
    };
    return {
      acquire,
      read: async (key) => {
        const lease = await acquire(key);
        try {
          checkOpen(key);
          return lease.bytes.slice();
        } finally {
          lease.release();
        }
      },
      close: () => {
        closed = true;
        for (const release of Array.from(leases)) release();
      },
    };
  }

  public async read(key: string): Promise<Uint8Array> {
    const stage = this.createStage();
    try {
      return await stage.read(key);
    } finally {
      stage.close();
    }
  }

  private async catalog(
    namespace: string,
    key: string,
  ): Promise<Catalog | undefined> {
    const relative = this.boot.catalogs.get(namespace);
    if (!relative) return undefined;
    const path = `${this.root}/${relative}`;
    const loading = this.catalogs.get(namespace) ?? this.loadCatalog(path);
    this.catalogs.set(namespace, loading);
    try {
      return await loading;
    } catch (cause) {
      if (this.catalogs.get(namespace) === loading)
        this.catalogs.delete(namespace);
      const code = cause instanceof ContentError ? cause.code : 'unavailable';
      throw new ContentError(
        code,
        key,
        this.identity.generation,
        `unable to load catalog ${path}`,
        cause,
      );
    }
  }

  private async loadCatalog(path: string): Promise<Catalog> {
    return readCatalog(await this.assets.loadJson(path), path, this.identity);
  }
}
