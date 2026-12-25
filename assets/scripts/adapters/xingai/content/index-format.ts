import { ContentError } from '../../../application/xingai/content';

export interface PackageIdentity {
  readonly generation: string;
  readonly inventoryDigest: string;
  readonly sourceRevision: string | null;
}

export interface ShardEntry {
  readonly bytes: number;
  readonly sha256: string;
}

export interface FileEntry extends ShardEntry {
  readonly offset: number;
  readonly shard: string;
}

export interface Catalog extends PackageIdentity {
  readonly files: ReadonlyMap<string, FileEntry>;
  readonly aliases: ReadonlyMap<string, string>;
  readonly shards: ReadonlyMap<string, ShardEntry>;
}

const hash = /^[a-f0-9]{64}$/;
const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function matches(pattern: RegExp, candidate: unknown): candidate is string {
  return (
    typeof candidate === 'string' && candidate.match(pattern)?.[0] === candidate
  );
}

function pathPart(part: string): boolean {
  return (
    part !== '' &&
    part !== '.' &&
    part !== '..' &&
    !/[^a-zA-Z0-9_@.-]/.test(part)
  );
}

export function isResourceKey(key: string): boolean {
  const parts = key.split('/');
  return parts.length > 1 && parts.every(pathPart) && /\.[a-z0-9]+$/.test(key);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function shardRecord(
  value: unknown,
): value is Record<string, unknown> & ShardEntry {
  return record(value) && byteCount(value.bytes) && matches(hash, value.sha256);
}

function document(
  value: unknown,
  path: string,
): Record<string, unknown> & PackageIdentity {
  if (
    !record(value) ||
    value.version !== 1 ||
    !matches(hash, value.generation) ||
    !matches(hash, value.inventoryDigest) ||
    (value.sourceRevision !== null && !matches(revision, value.sourceRevision))
  ) {
    throw new ContentError(
      'invalid-index',
      path,
      undefined,
      'invalid package header',
    );
  }
  return {
    ...value,
    generation: value.generation,
    inventoryDigest: value.inventoryDigest,
    sourceRevision: value.sourceRevision,
  };
}

function catalog(
  value: Record<string, unknown> & PackageIdentity,
  path: string,
): Catalog {
  const { generation, inventoryDigest, sourceRevision } = value;
  const invalid = (key: string, message: string) =>
    new ContentError('invalid-index', key, generation, message);
  if (!record(value.files) || !record(value.aliases) || !record(value.shards)) {
    throw invalid(path, 'missing file, alias or shard index');
  }
  const shards = new Map<string, ShardEntry>();
  const files = new Map<string, FileEntry>();
  const aliases = new Map<string, string>();
  for (const [id, entry] of Object.entries(value.shards)) {
    if (!id.split('/').every(pathPart) || !shardRecord(entry)) {
      throw invalid(id, `invalid shard in ${path}`);
    }
    shards.set(id, { bytes: entry.bytes, sha256: entry.sha256 });
  }
  for (const [key, entry] of Object.entries(value.files)) {
    if (
      !isResourceKey(key) ||
      !shardRecord(entry) ||
      !byteCount(entry.offset) ||
      typeof entry.shard !== 'string'
    ) {
      throw invalid(key, `invalid file range in ${path}`);
    }
    const shard = shards.get(entry.shard);
    if (
      !shard ||
      entry.offset > shard.bytes ||
      entry.bytes > shard.bytes - entry.offset
    ) {
      throw invalid(key, `range outside shard ${entry.shard} in ${path}`);
    }
    files.set(key, {
      bytes: entry.bytes,
      sha256: entry.sha256,
      offset: entry.offset,
      shard: entry.shard,
    });
  }
  for (const [key, target] of Object.entries(value.aliases)) {
    if (
      !isResourceKey(key) ||
      files.has(key) ||
      typeof target !== 'string' ||
      !files.has(target)
    ) {
      throw invalid(key, `invalid alias in ${path}`);
    }
    aliases.set(key, target);
  }
  return {
    generation,
    inventoryDigest,
    sourceRevision,
    files,
    aliases,
    shards,
  };
}

export function readBoot(value: unknown, path: string) {
  const header = document(value, path);
  const index = catalog(header, path);
  if (!record(header.catalogs)) {
    throw new ContentError(
      'invalid-index',
      path,
      index.generation,
      'missing catalog index',
    );
  }
  const catalogs = new Map<string, string>();
  for (const [namespace, asset] of Object.entries(header.catalogs)) {
    if (!pathPart(namespace) || asset !== `index/${namespace}`) {
      throw new ContentError(
        'invalid-index',
        path,
        index.generation,
        `invalid catalog ${namespace}`,
      );
    }
    catalogs.set(namespace, asset);
  }
  return { index, catalogs };
}

export function readCatalog(
  value: unknown,
  path: string,
  expected: PackageIdentity,
): Catalog {
  const header = document(value, path);
  if (
    header.generation !== expected.generation ||
    header.inventoryDigest !== expected.inventoryDigest ||
    header.sourceRevision !== expected.sourceRevision
  ) {
    throw new ContentError(
      'stale-generation',
      path,
      expected.generation,
      `catalog is from ${header.generation}`,
    );
  }
  return catalog(header, path);
}
