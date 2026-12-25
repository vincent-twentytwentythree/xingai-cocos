import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { storyPictures } from '../../../assets/scripts/application/xingai/session/story-grid';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import { GBK_TABLE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/gbk';
import { IMAGE_SIZE } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import { GS } from '../../../assets/scripts/core/xingai/state/records/layout';
import { storyRoute } from '../../../assets/scripts/core/xingai/story/geometry';
import { createStoryHost } from '../../../assets/scripts/core/xingai/story/host';
import {
  StoryStage,
  storyWalkPose,
  storyActorFrame,
  type StoryActor,
} from '../../../assets/scripts/core/xingai/story/stage';
import type { EexInvocation } from '../../../assets/scripts/core/xingai/eex/machine/host';

const source = process.env.XINGAI_GODOT_PROJECT;
const background = 'gfx/backgrounds/index.json';
function capture(project: string): unknown {
  const root = mkdtempSync(join(tmpdir(), 'xingai-story-'));
  const write = (file: string, text: string) =>
    writeFileSync(join(root, file), text);
  try {
    copyFileSync(
      join(project, 'src/story/rpg_actor.gd'),
      join(root, 'rpg_actor.gd'),
    );
    copyFileSync(
      join(project, 'assets/gfx/backgrounds/buha/000.png'),
      join(root, 'mask.png'),
    );
    const stage = readFileSync(
      join(project, 'src/story/story_stage.gd'),
      'utf8',
    );
    const methods = ['actor_at', 'click', 'op_test_clicked'].map((name) => {
      const method = stage.match(
        new RegExp(`^func ${name}\\([^\\n]*\\n(?:[ \\t][^\\n]*\\n|\\n)*`, 'm'),
      );
      if (!method) throw new Error(`Godot story method missing: ${name}`);
      return method[0];
    });
    const fixture = readFileSync(
      resolve('tests/fixtures/xingai-story.gd'),
      'utf8',
    );
    write('compare.gd', [fixture, 'const VIEW_Y := 40', ...methods].join('\n'));
    write(
      'assets.gd',
      'extends Node\nfunc tex(_key: String) -> Texture2D:\n\treturn null\n',
    );
    write(
      'mem.gd',
      'extends Node\nconst GS := 0x4b0770\nvar g := 0\nfunc r8(_address: int) -> int:\n\treturn g\nfunc w8(_address: int, value: int) -> void:\n\tg = value\n',
    );
    write(
      'project.godot',
      'config_version=5\n[application]\nrun/main_scene="res://compare.tscn"\n[autoload]\nAssets="*res://assets.gd"\nMem="*res://mem.gd"\n',
    );
    write(
      'compare.tscn',
      '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://compare.gd" id="1"]\n[node name="Compare" type="Node"]\nscript = ExtResource("1")\n',
    );
    const output = execFileSync(
      process.env.XINGAI_GODOT_BIN ?? 'godot',
      ['--headless', '--path', root],
      {
        encoding: 'utf8',
        timeout: 15_000,
      },
    );
    const prefix = 'STORY_COMPARISON ';
    const row = output.split('\n').find((line) => line.startsWith(prefix));
    if (!row) throw new Error(`Godot story evidence missing: ${output}`);
    return JSON.parse(row.slice(prefix.length));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const row = (a: StoryActor) => [
  a.x,
  a.y,
  a.foot.x,
  a.foot.y,
  a.direction,
  a.action,
  a.frame,
];

it.skipIf(!source)(
  'matches Godot isometric pixels, masked routing, facing and actor click polling',
  async () => {
    const expected = capture(source!);
    const index = JSON.parse(
      readFileSync(join(source!, 'assets', background), 'utf8'),
    );
    const pictures = storyPictures(
      {
        async read(key) {
          return readFileSync(join(source!, 'assets', key));
        },
      },
      index,
    );
    const picture = pictures.resolve(2, 0, 0);
    expect(picture).toEqual({
      entry: 40,
      resource: `gfx/backgrounds/${index.images[40].file}`,
      gridResource: 'gfx/backgrounds/buha/000.png',
    });
    const supplied = await pictures.grid(picture!.gridResource!);
    const maskHash = createHash('sha256').update(supplied.bytes).digest('hex');
    const story = new StoryStage();
    const grid = { width: 30, height: 30, bytes: new Uint8Array(1800) };
    grid.bytes[(30 * 18 + 12) * 2 + 1] = 0xf0;
    story.setGrid(grid);
    const actor = story.appear(32, 7, 10, 20, 1, 2)!;
    const hiddenActor = story.appear(33, 7, 9, 21, 2, 18)!;
    const route = storyRoute(actor, { x: 16, y: 20 }, grid);
    const missing = storyRoute(actor, { x: 30, y: 20 }, grid) ?? null;
    story.plan(32, 16, 20, 0xffff);
    const pending = story.movement()!;
    const pose = storyWalkPose(pending.walks[0], 27.5);
    expect(pose.foot).toEqual({
      x: (actor.foot.x + pending.walks[0].steps[0].foot.x) / 2,
      y: (actor.foot.y + pending.walks[0].steps[0].foot.y) / 2,
    });
    expect(storyActorFrame(pose)).toMatchObject({
      resource: 'gfx/rpg_sprites/007.png',
      source: { width: 48, height: 64 },
      drawOrder: actor.foot.y,
    });
    expect(story.actors()[0]).toEqual(actor);
    const [final] = story.finishMovement();
    const hit = story.actorAt(final.foot.x + 10, final.foot.y - 10) ?? -1;
    const hidden =
      story.actorAt(hiddenActor.foot.x + 10, hiddenActor.foot.y - 10) ?? -1;
    const margin = story.actorAt(400, 39) ?? -1;
    const game = new CampaignState({
      image: new Uint8Array(IMAGE_SIZE),
      gbk: new Uint8Array(GBK_TABLE_SIZE),
      people: [],
      shops: [],
    });
    const host = createStoryHost(
      createCommonEexHost({ items: [] }),
      story,
      () => undefined,
    );
    function qualifies(person: number): boolean | undefined {
      const instruction = {
        op: 0x2d,
        name: 'test_clicked',
        args: [person],
        off: 22,
      };
      const site: EexInvocation['site'] = {
        file: 'R_001.eex',
        scenarioIndex: 2,
        scenarioKind: 'story',
        activeScene: 0,
        scene: 0,
        section: 0,
        pc: 0,
        depth: 0,
        offset: 22,
        block: 'section-condition',
        operation: instruction.name,
        opcode: instruction.op,
      };
      const result = host
        .handler(instruction)!
        .execute(game, { instruction, site });
      return result.kind === 'complete' ? result.test : undefined;
    }
    game.memory.w8(GS, 0x13);
    const before = qualifies(32);
    game.memory.w8(GS, 0x33);
    story.clickedPerson = hit;
    const clicked = qualifies(32) && !qualifies(33);
    game.memory.w8(GS, 0x13);
    expect({
      initial: row(actor),
      final: row(final),
      route,
      missing,
      hit,
      hidden,
      margin,
      maskHash,
      before,
      clicked,
      restored: game.memory.r8(GS),
    }).toEqual(expected);
  },
  25_000,
);
