import { spawn } from 'node:child_process';
import console from 'node:console';
import { createReadStream } from 'node:fs';
import {
  access,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { parseArgs } from 'node:util';
import { installWebShell } from './web-shell.mjs';

const repository = resolve(import.meta.dirname, '../../..');
const scene = 'db://assets/scenes/Xingai.scene';
const engine =
  '/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/MacOS/CocosCreator';
const mime = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

const json = async (path) => JSON.parse(await readFile(path, 'utf8'));

async function sceneUuid(project) {
  const metadata = await json(join(project, 'assets/scenes/Xingai.scene.meta'));
  if (metadata.importer !== 'scene' || !/^[0-9a-f-]{36}$/.test(metadata.uuid)) {
    throw new Error('Xingai scene metadata has no valid Creator UUID');
  }
  return metadata.uuid;
}

function portNumber(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`Invalid port ${value}`);
  return port;
}

async function preview(project, port) {
  const uuid = await sceneUuid(project);
  const url = new URL(`http://127.0.0.1:${port}`);
  url.searchParams.set('scene', uuid);
  const settings = new URL('/settings.js', url);
  settings.search = url.search;
  let launch;
  let main;
  try {
    const signal = globalThis.AbortSignal.timeout(3000);
    [launch, main] = await Promise.all([
      globalThis.fetch(settings, { signal }),
      globalThis.fetch(new URL('/assets/main/config.json', url), { signal }),
    ]);
  } catch (cause) {
    throw new Error(
      `Creator preview server is unavailable on port ${port}. Open this project in Creator.`,
      { cause },
    );
  }
  const text = await launch.text();
  const data = /window\._CCSettings\s*=\s*(\{[\s\S]*\});?\s*$/.exec(text);
  if (
    !launch.ok ||
    !main.ok ||
    !data ||
    JSON.parse(data[1]).launch?.launchScene !== uuid ||
    (await main.json()).scenes?.[scene] !== uuid
  ) {
    throw new Error(
      `Creator has not imported ${scene} on port ${port}. Refresh the project assets and retry.`,
    );
  }
  console.log(url.href);
}

async function verifyBuild(dir) {
  await access(join(dir, 'index.html')).catch(() => {
    throw new Error(`Missing Web build at ${dir}. Run npm run xingai:build.`);
  });
  let settings;
  try {
    settings = await json(join(dir, 'src/settings.json'));
  } catch (cause) {
    throw new Error(
      `Missing or invalid Creator settings in ${dir}. Rebuild with npm run xingai:build.`,
      { cause },
    );
  }
  if (settings.launch?.launchScene !== scene) {
    throw new Error(
      `Web build at ${dir} launches ${settings.launch?.launchScene ?? 'an unspecified scene'}. Build Xingai.`,
    );
  }
  for (const bundle of ['main', 'resources']) {
    const path = join(dir, 'assets', bundle, 'config.json');
    await access(path).catch(() => {
      throw new Error(
        `Missing ${bundle} bundle at ${path}. Rebuild with npm run xingai:build.`,
      );
    });
  }
  // Creator may exit successfully with a launch setting but no imported scene.
  const main = await json(join(dir, 'assets/main/config.json'));
  const sceneIndex = main.scenes?.[scene];
  if (!Number.isInteger(sceneIndex) || !main.uuids?.[sceneIndex]) {
    throw new Error(
      `Missing ${scene} in the main bundle at ${dir}. Check the scene importer in Creator and rebuild from a fresh project cache.`,
    );
  }
  const resources = await json(join(dir, 'assets/resources/config.json'));
  const paths = Object.values(resources.paths ?? {}).map(([path]) => path);
  for (const path of [
    'xingai/boot',
    'xingai/webvideo/index',
    'xingai/webvideo/logo',
  ]) {
    if (!paths.includes(path))
      throw new Error(
        `Missing packaged asset ${path}. Run inventory, import and Web movie conversion before rebuilding.`,
      );
  }
}

async function build(project, executable) {
  const uuid = await sceneUuid(project);
  for (const input of [
    'assets/resources/xingai/boot.json',
    'assets/resources/xingai/webvideo/index.json',
  ]) {
    await access(join(project, input)).catch(() => {
      throw new Error(
        `Missing ${input}. Run npm run xingai:import and python3 -m tools.xingai.web_video.`,
      );
    });
  }
  const buildRoot = join(project, 'build/xingai-web');
  const scratch = await mkdtemp(join(tmpdir(), 'xingai-build-'));
  try {
    const config = join(scratch, 'build.json');
    await writeFile(
      config,
      JSON.stringify({
        platform: 'web-desktop',
        debug: false,
        outputName: 'xingai-web',
        startScene: uuid,
        scenes: [{ url: scene, uuid }],
        useSplashScreen: false,
      }),
    );
    const child = spawn(
      executable,
      ['--project', project, '--build', `configPath=${config}`],
      { stdio: 'inherit' },
    );
    const code = await new Promise((done, fail) => {
      child.once('error', fail);
      child.once('close', done);
    });
    if (code !== 36 && code !== 0)
      throw new Error(
        `Creator Web Desktop build failed with exit code ${code}`,
      );
    await verifyBuild(buildRoot);
    const index = join(buildRoot, 'index.html');
    await writeFile(index, installWebShell(await readFile(index, 'utf8')));
    console.log(`Built ${buildRoot}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function play(dir, port) {
  await verifyBuild(dir);
  const root = await realpath(dir);
  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    try {
      const pathname = decodeURIComponent(
        new URL(request.url, 'http://127.0.0.1').pathname,
      );
      const path = await realpath(
        resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname)),
      );
      if (!path.startsWith(root + sep))
        throw new Error('URL is outside the build');
      const info = await stat(path);
      if (!info.isFile()) throw new Error('Not a file');
      response.writeHead(200, {
        'Content-Type': mime[extname(path)] ?? 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': 'no-cache',
      });
      if (request.method === 'HEAD') response.end();
      else
        createReadStream(path)
          .on('error', () => response.destroy())
          .pipe(response);
    } catch {
      response.writeHead(404).end('File missing from the Xingai build');
    }
  });
  try {
    await new Promise((done, fail) =>
      server.once('error', fail).listen(port, '127.0.0.1', done),
    );
  } catch (cause) {
    if (cause.code === 'EADDRINUSE')
      throw new Error(
        `Port ${port} is busy. Choose another with npm run play -- --port ${port === 65535 ? 18765 : port + 1}.`,
        { cause },
      );
    throw cause;
  }
  console.log(`Xingai is available at http://127.0.0.1:${port}/`);
}

try {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({
    args,
    options: {
      project: { type: 'string' },
      creator: { type: 'string' },
      build: { type: 'string' },
      port: { type: 'string' },
    },
  });
  const project = resolve(values.project ?? repository);
  if (action === 'build')
    await build(project, values.creator ?? process.env.COCOS_CREATOR ?? engine);
  else if (action === 'preview')
    await preview(project, portNumber(values.port ?? 7456));
  else if (action === 'play')
    await play(
      resolve(values.build ?? join(project, 'build/xingai-web')),
      portNumber(values.port ?? 18765),
    );
  else throw new Error('Expected build, preview or play');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
