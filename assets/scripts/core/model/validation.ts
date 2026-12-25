export class DataError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(path + ': ' + message);
    this.name = 'DataError';
  }
}

export function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DataError(path, 'expected an object');
  }
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new DataError(path, 'expected nonempty text');
  return value;
}

export function id(value: unknown, path: string): string {
  const token = text(value, path);
  if (!/^[a-z][a-z0-9-]*$/.test(token))
    throw new DataError(path, 'expected a lowercase ID');
  return token;
}

export function integer(
  value: unknown,
  path: string,
  min = 0,
  max = 1_000_000,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new DataError(path, 'expected an integer from ' + min + ' to ' + max);
  }
  return value;
}

export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean')
    throw new DataError(path, 'expected a boolean');
  return value;
}

export function choice<const T extends string>(
  value: unknown,
  path: string,
  allowed: readonly T[],
): T {
  const match = allowed.find((entry) => entry === value);
  if (match === undefined)
    throw new DataError(path, 'expected one of ' + allowed.join(', '));
  return match;
}

export function list<T>(
  value: unknown,
  path: string,
  parse: (entry: unknown, path: string) => T,
  min = 0,
  max = 4096,
): T[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new DataError(
      path,
      'expected an array of length ' + min + ' to ' + max,
    );
  }
  return Array.from(value, (entry: unknown, index) =>
    parse(entry, path + '[' + index + ']'),
  );
}

export function unique<T>(
  entries: readonly T[],
  path: string,
  key: (entry: T) => string,
): void {
  const keys = new Set<string>();
  for (const entry of entries) {
    const name = key(entry);
    if (keys.has(name)) throw new DataError(path, 'duplicate ' + name);
    keys.add(name);
  }
}

export function byId<T extends { id: string }>(
  entries: readonly T[],
  key: string,
  path: string,
): T {
  const item = entries.find((entry) => entry.id === key);
  if (!item) throw new DataError(path, 'unknown ID ' + key);
  return item;
}

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new DataError('$', 'malformed JSON');
  }
}
