import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { DeploymentRules } from '../../../assets/scripts/core/xingai/battle/map/deployment';
import {
  TrainingFight,
  type TrainingStep,
} from '../../../assets/scripts/core/xingai/duel/training';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';

const project = process.env.XINGAI_GODOT_PROJECT;

it.skipIf(!project)(
  'matches isolated Godot training for the R_028 participants and a command duel',
  () => {
    const source = resolve(project!);
    const root = mkdtempSync(join(tmpdir(), 'xingai-training-'));
    try {
      for (const dir of ['src', 'assets']) {
        symlinkSync(join(source, dir), join(root, dir), 'dir');
      }
      mkdirSync(join(root, '.godot'));
      const classes = readdirSync(join(source, 'src'), {
        encoding: 'utf8',
        recursive: true,
      })
        .filter((file) => file.endsWith('.gd'))
        .flatMap((file) => {
          const script = readFileSync(join(source, 'src', file), 'utf8');
          const name = script.match(/^class_name (\w+)/m)?.[1];
          const base = script.match(/^extends (\w+)/m)?.[1];
          return name && base
            ? [
                `{"base": &"${base}", "class": &"${name}", "icon": "", "is_abstract": false, "is_tool": false, "language": &"GDScript", "path": "res://src/${file}"}`,
              ]
            : [];
        });
      writeFileSync(
        join(root, '.godot/global_script_class_cache.cfg'),
        `list=[${classes.join(', ')}]\n`,
      );
      writeFileSync(
        join(root, 'project.godot'),
        `config_version=5
[application]
run/main_scene="res://probe.tscn"
[autoload]
Assets="*res://src/core/assets.gd"
Audio="*res://src/core/audio.gd"
Mem="*res://src/core/mem.gd"
Game="*res://src/core/game.gd"
`,
      );
      writeFileSync(
        join(root, 'probe.tscn'),
        `[gd_scene load_steps=2 format=3]
[ext_resource type="Script" path="res://probe.gd" id="1"]
[node name="Probe" type="Node"]
script = ExtResource("1")
`,
      );
      writeFileSync(
        join(root, 'probe.gd'),
        readFileSync('tests/fixtures/xingai-training.gd'),
      );
      const output = execFileSync(
        process.env.XINGAI_GODOT_BIN ?? 'godot',
        ['--headless', '--path', root],
        { encoding: 'utf8', timeout: 10_000 },
      );
      const line = output
        .split('\n')
        .find((row) => row.startsWith('TRAINING '));
      if (!line) throw new Error(output);
      const reference: unknown = JSON.parse(line.slice('TRAINING '.length));
      const data = join(source, 'assets/data');
      const json = <T>(name: string) =>
        JSON.parse(readFileSync(join(data, `${name}.json`), 'utf8')) as T;
      const table = <T extends { readonly id: number }>(name: string) =>
        new Map(json<readonly T[]>(name).map((row) => [row.id, row]));
      const rules: DeploymentRules = {
        classes: table('classes'),
        families: table('class_families'),
        items: table('items'),
      };
      const snapshot = (step: TrainingStep) => {
        const [p, e] = step.state.fighters;
        return [
          step.state.round,
          p.hp,
          p.resource,
          p.x,
          e.hp,
          e.resource,
          e.x,
          p.level,
          p.experience,
          step.closed,
        ];
      };
      const actual = ([1, 2] as const).map((mode) => {
        const game = new CampaignState({
          image: readFileSync(join(data, 'exe_image.bin')),
          gbk: readFileSync(join(data, 'gbk.bin')),
          people: json('persons'),
          shops: [],
        });
        game.random.seed = 123456;
        game.variables.setEv(4086, 0x0a141e28);
        game.variables.setEv(4085, 5);
        game.person(33).exp = 96;
        const fight = new TrainingFight(game, rules, {
          mode,
          entry: 'script',
          player: 33,
          opponent: 3,
          landscape: 1,
        });
        const commands =
          mode === 1
            ? (['start', ...Array<'attack'>(10).fill('attack')] as const)
            : ([
                'start',
                'defend',
                'evade',
                'charge',
                'defend',
                'charge',
                'attack',
                'evade',
                'charge',
                'attack',
                'defend',
              ] as const);
        const steps = [snapshot(fight.step)];
        for (const requested of commands) {
          const current = fight.step;
          if (current.closed) break;
          const command = current.commands.includes(requested)
            ? requested
            : 'attack';
          steps.push(snapshot(fight.advance(current.revision, command)!));
        }
        return {
          steps,
          final: [4084, 4085, 4086, 4087]
            .map((id) => game.variables.ev(id))
            .concat(game.random.seed),
        };
      });
      expect(actual).toEqual(reference);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  15_000,
);
