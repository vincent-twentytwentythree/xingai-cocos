import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { URL } from 'node:url';

export const hashServedFile = (bytes) =>
  createHash('sha256').update(bytes).digest('hex');

// Long battles may exhaust Chrome's finite resource timing buffer before
// the next story shard loads. Keep unique observed URLs, including pending
// observer records at the instant the evidence is written.
export const watchResources = `(() => {
  const urls = new Set();
  const add = entries => {
    for (const { name } of entries) urls.add(name);
  };
  const observer = new PerformanceObserver(list => add(list.getEntries()));
  observer.observe({ type: 'resource', buffered: true });
  globalThis.xingaiLoadedResources = () => {
    add(observer.takeRecords());
    add(performance.getEntriesByType('resource'));
    return [...urls];
  };
})()`;

export const loadedResources = `globalThis.xingaiLoadedResources?.() ??
  performance.getEntriesByType('resource').map(({ name }) => name)`;

export async function verifyServedExport(resources, build, baseUrl) {
  const url = new URL(baseUrl);
  const files = new Map([['index.html', url.href]]);
  for (const resource of resources) {
    const asset = new URL(resource);
    if (asset.origin !== url.origin || !/\.(js|json|bin)$/.test(asset.pathname))
      continue;
    const file = decodeURIComponent(asset.pathname.slice(url.pathname.length));
    assert(asset.pathname.startsWith(url.pathname));
    assert(!relative(build, resolve(build, file)).startsWith('..'));
    files.set(file, resource);
  }
  assert(
    files.has('assets/main/index.js'),
    'Chrome did not load the campaign bundle',
  );
  const digests = {};
  for (const [file, resource] of files) {
    const [disk, response] = await Promise.all([
      readFile(join(build, file)),
      globalThis.fetch(resource),
    ]);
    assert(response.ok, `Candidate server did not serve ${file}`);
    const digest = hashServedFile(disk);
    assert.equal(
      hashServedFile(Buffer.from(await response.arrayBuffer())),
      digest,
      `Candidate server differs from the selected build at ${file}`,
    );
    digests[file] = digest;
  }
  return digests;
}
