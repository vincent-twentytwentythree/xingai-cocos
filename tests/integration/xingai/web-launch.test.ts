import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('rejects an empty Creator main bundle even with valid launch and resource settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'xingai-empty-bundle-'));
  try {
    for (const directory of ['src', 'assets/main', 'assets/resources']) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    writeFileSync(join(root, 'index.html'), '');
    writeFileSync(
      join(root, 'src/settings.json'),
      JSON.stringify({
        launch: { launchScene: 'db://assets/scenes/Xingai.scene' },
      }),
    );
    writeFileSync(
      join(root, 'assets/main/config.json'),
      JSON.stringify({ scenes: {}, uuids: [] }),
    );
    writeFileSync(
      join(root, 'assets/resources/config.json'),
      JSON.stringify({
        paths: [
          ['xingai/boot'],
          ['xingai/webvideo/index'],
          ['xingai/webvideo/logo'],
        ],
      }),
    );
    const result = spawnSync(
      process.execPath,
      ['tools/xingai/launch/cli.mjs', 'play', '--build', root],
      { encoding: 'utf8', timeout: 3000 },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Missing db://assets/scenes/Xingai.scene in the main bundle',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
