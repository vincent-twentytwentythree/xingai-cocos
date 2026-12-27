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
import { expect, it, vi } from 'vitest';
import {
  BATTLE_STATE,
  deploymentEntry,
  maximumResource,
  type BattleFamily,
} from '../../../assets/scripts/core/xingai/battle/map/deployment';
import type {
  EexClass,
  EexItem,
} from '../../../assets/scripts/core/xingai/eex/handlers/party';
import { learnStrategy } from '../../../assets/scripts/core/xingai/eex/handlers/extensions';
import { createCommonEexHost } from '../../../assets/scripts/core/xingai/eex/handlers/common';
import {
  recomputePersonAbilities,
  type ClassGrowth,
} from '../../../assets/scripts/core/xingai/state/records/growth';
import { createBattleHost } from '../../../assets/scripts/core/xingai/battle/host';
import {
  BattleActions,
  type PhysicalStrikeMode,
} from '../../../assets/scripts/core/xingai/battle/rules/actions';
import { BattleMovement } from '../../../assets/scripts/core/xingai/battle/map/movement';
import { PhysicalBattleAi } from '../../../assets/scripts/core/xingai/battle/ai/physical';
import { BattleTurnPhases } from '../../../assets/scripts/core/xingai/battle/turns/phases';
import { battleFamily } from '../../../assets/scripts/core/xingai/battle/map/terrain';
import { BattlePlayerTurn } from '../../../assets/scripts/core/xingai/battle/turns/player';
import { specialValue } from '../../../assets/scripts/core/xingai/battle/rules/equipment';
import {
  knowsBattleSkill,
  type BattleSkillTable,
} from '../../../assets/scripts/core/xingai/battle/rules/skills';
import {
  STRATEGY_COUNT,
  type StrategyRecord,
} from '../../../assets/scripts/core/xingai/battle/rules/strategies';
import { rangeCells } from '../../../assets/scripts/core/xingai/battle/map/range';
import {
  BattleMap,
  decodeBattleMap,
  EMPTY_MAP_CELL,
} from '../../../assets/scripts/core/xingai/battle/map/map';
import { decodeEex } from '../../../assets/scripts/core/xingai/eex/decode/decode';
import type {
  EexInvocation,
  EexSite,
} from '../../../assets/scripts/core/xingai/eex/machine/host';
import type { CommonEffect } from '../../../assets/scripts/core/xingai/eex/handlers/protocol';
import { MAP_BUFFER } from '../../../assets/scripts/core/xingai/state/memory/layout';
import { CampaignState } from '../../../assets/scripts/core/xingai/state/records/campaign';
import {
  CURRENT_PERSON,
  MAP_DIMENSIONS,
  SORTIE_RING,
  SP,
  UNITS,
  UNIT_COUNT,
  UNIT_SIZE,
  SORTIE_LIST,
} from '../../../assets/scripts/core/xingai/state/records/layout';
import type { PersonData } from '../../../assets/scripts/core/xingai/state/records/person';
import { UnitView } from '../../../assets/scripts/core/xingai/state/records/unit';

const project = process.env.XINGAI_GODOT_PROJECT;

it.skipIf(!project)(
  'matches S_107 battle state and representative battle dispatch in isolated Godot',
  () => {
    const source = resolve(project!);
    const root = mkdtempSync(join(tmpdir(), 'xingai-battle-map-'));
    const write = (file: string, body: string) =>
      writeFileSync(join(root, file), body);
    try {
      for (const directory of ['src', 'src/core']) {
        mkdirSync(join(root, directory));
        for (const entry of readdirSync(join(source, directory), {
          withFileTypes: true,
        })) {
          const path = join(directory, entry.name);
          if (path === 'src/core' || path === 'src/core/rules.gd') continue;
          symlinkSync(
            join(source, path),
            join(root, path),
            entry.isDirectory() ? 'dir' : 'file',
          );
        }
      }
      const godotRules = readFileSync(
        join(source, 'src/core/rules.gd'),
        'utf8',
      );
      const randomMethod = 'static func rand(n: int) -> int:';
      expect(godotRules).toContain(randomMethod);
      write(
        'src/core/rules.gd',
        godotRules.replace(
          randomMethod,
          `static var probe_random := false
static var probe_draws := []

static func rand(n: int) -> int:
	var value := _probe_original_rand(n)
	if probe_random:
		probe_draws.append([n, value])
	return value

static func _probe_original_rand(n: int) -> int:`,
        ),
      );
      symlinkSync(join(source, 'assets'), join(root, 'assets'), 'dir');
      mkdirSync(join(root, '.godot'));
      const scriptClasses = readdirSync(join(source, 'src'), {
        encoding: 'utf8',
        recursive: true,
      })
        .filter((file) => file.endsWith('.gd'))
        .flatMap((file) => {
          const script = readFileSync(join(source, 'src', file), 'utf8');
          const name = script.match(/^class_name (\w+)/m)?.[1];
          const base = script.match(/^extends (\w+)/m)?.[1];
          if (!name || !base) return [];
          return [
            `{
"base": &"${base}",
"class": &"${name}",
"icon": "",
"is_abstract": false,
"is_tool": false,
"language": &"GDScript",
"path": "res://src/${file}"
}`,
          ];
        });
      write(
        '.godot/global_script_class_cache.cfg',
        `list=[${scriptClasses.join(', ')}]\n`,
      );
      write(
        'project.godot',
        `config_version=5
[application]
run/main_scene="res://probe.tscn"
[autoload]
Assets="*res://assets.gd"
Audio="*res://src/core/audio.gd"
Mem="*res://src/core/mem.gd"
Game="*res://src/core/game.gd"
`,
      );
      write(
        'probe.tscn',
        `[gd_scene load_steps=2 format=3]
[ext_resource type="Script" path="res://probe.gd" id="1"]
[node name="Probe" type="Node"]
script = ExtResource("1")
`,
      );
      write(
        'probe.gd',
        readFileSync('tests/fixtures/xingai-battle-map.gd', 'utf8'),
      );
      write(
        'assets.gd',
        `extends "res://src/core/assets.gd"
var image_key := ""
func tex(key: String) -> Texture2D:
	image_key = key
	return null
`,
      );
      const output = execFileSync(
        process.env.XINGAI_GODOT_BIN ?? 'godot',
        ['--headless', '--path', root],
        {
          encoding: 'utf8',
          timeout: 8_000,
        },
      );
      const line = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_MAP '));
      if (!line) throw new Error(output);
      const reference = JSON.parse(line.slice('BATTLE_MAP '.length));
      const dispatchLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_DISPATCH '));
      if (!dispatchLine) throw new Error(output.slice(-2000));
      const dispatchReference = JSON.parse(
        dispatchLine.slice('BATTLE_DISPATCH '.length),
      );
      const movementLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_MOVEMENT '));
      if (!movementLine) throw new Error(output);
      const movementReference = JSON.parse(
        movementLine.slice('BATTLE_MOVEMENT '.length),
      );
      const effectsLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_EFFECTS '));
      if (!effectsLine) throw new Error(output);
      const effectsReference = JSON.parse(
        effectsLine.slice('BATTLE_EFFECTS '.length),
      );
      const physicalLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_PHYSICAL '));
      if (!physicalLine) throw new Error(output);
      const exchangeLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_EXCHANGE '));
      if (!exchangeLine) throw new Error(output.slice(-4000));
      const exchangeReference = JSON.parse(
        exchangeLine.slice('BATTLE_EXCHANGE '.length),
      ) as {
        case: {
          name: string;
          x?: number;
          hp?: number;
          status?: number;
          area?: number;
          effects?: [number, number, number][];
          charge?: boolean;
          sealed?: boolean;
          attackerHp?: number;
          fixed?: number;
          deck?: boolean;
          rewardTest?: boolean;
        };
        rewards: number[][];
        bag: number;
        strikes: number[][];
        units: number[][];
        random: number;
        counter: number;
        depth: number;
        strikeCount: number;
        deck: number;
        gold: number;
      }[];
      const itemLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_ITEMS '));
      if (!itemLine) throw new Error(output.slice(-4000));
      const itemReference = JSON.parse(
        itemLine.slice('BATTLE_ITEMS '.length),
      ) as {
        case: [number, number];
        used: boolean;
        usable: boolean;
        bag: number;
        context: number[];
        units: number[][];
        rewards: number[][];
        seed: number;
        mine: number[];
        learn: number[];
      }[];
      const strategyLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_STRATEGIES '));
      if (!strategyLine) throw new Error(output.slice(-4000));
      const strategyReference = JSON.parse(
        strategyLine.slice('BATTLE_STRATEGIES '.length),
      );
      const castLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_STRATEGY_CASTS '));
      if (!castLine) throw new Error(output.slice(-4000));
      const castReference = JSON.parse(
        castLine.slice('BATTLE_STRATEGY_CASTS '.length),
      ) as {
        case: [number, number, number?];
        performed: boolean;
        rewards: number[][];
        states: number[][];
        targets: number[][];
        weather: [number, number];
        random: number;
        accumulators: number[][];
        lastAction: number;
        gold: number;
        calls: unknown[][];
        forced: number;
        summons: unknown[][];
        terrain: [number, number, number[], number[]];
      }[];
      const physicalReference = JSON.parse(
        physicalLine.slice('BATTLE_PHYSICAL '.length),
      ) as {
        case: [
          number,
          number,
          number,
          number,
          number,
          PhysicalStrikeMode,
          number,
          number?,
        ];
      }[];
      const asset = (name: string) =>
        readFileSync(join(source, 'assets', name));
      const people = JSON.parse(
        asset('data/persons.json').toString(),
      ) as PersonData[];
      const game = new CampaignState({
        image: asset('data/exe_image.bin'),
        gbk: asset('data/gbk.bin'),
        people,
        shops: [],
      });
      const { memory, variables } = game;
      const rewardState = (unit: UnitView) => {
        const person = game.person(unit.personId);
        return [
          person.level,
          person.exp,
          person.kills,
          [...memory.slice(person.address + 0x2e, 6)],
          person.id < 0x66 && person.army !== 0xff
            ? [...memory.slice(0x508000 + 10 * person.id, 10)]
            : [],
          [...memory.slice(person.address + 0x11, 21)],
          unit.byte(0x24),
        ];
      };
      const map = new BattleMap(memory);
      function records<T extends { id: number }>(file: string) {
        const rows = JSON.parse(asset(`data/${file}.json`).toString()) as T[];
        return new Map(rows.map((row) => [row.id, row]));
      }
      const index = JSON.parse(asset('gfx/maps/index.json').toString());
      const document = decodeEex(
        'S_107',
        JSON.parse(asset('scripts/S_107.json').toString()),
        game.codec,
      );
      const body = document.scenes[0].sections[0].body;
      const classes = records<EexClass & { growth?: ClassGrowth }>('classes');
      const items = records<EexItem>('items');
      const common = createCommonEexHost({
        classes: [...classes.values()],
        items: [...items.values()],
        recomputeAbilities: (state, person) =>
          recomputePersonAbilities(
            state,
            person,
            (id) => classes.get(id)?.growth,
            people.find(({ id }) => id === person),
          ),
      });
      const rules = {
        classes,
        items,
        families: records<BattleFamily>('class_families'),
        skills: (
          JSON.parse(asset('data/skills.json').toString()) as BattleSkillTable
        ).bisha.skills,
      };
      const strategyRecords = [
        ...records<StrategyRecord>('strategies').values(),
      ];
      const host = createBattleHost(common, index, rules, strategyRecords);
      const movement = new BattleMovement(game, rules);
      const lead = game.unit(0);
      function movementSnapshot(
        points: number,
        zones: 0 | 1 | 2 | 3 = 1,
        restrictActivityArea = false,
      ) {
        const range = movement.moveRange(lead, {
          points,
          zones,
          restrictActivityArea,
        });
        return {
          points: movement.movePoints(lead),
          cells: range.cells.map(({ cell, cost, legal }) => [
            cell.x,
            cell.y,
            cost,
            legal,
            range
              .pathTo(cell)
              .map(({ cell, facing }) => [cell.x, cell.y, facing]),
          ]),
          attack: movement.attackRange(lead).map(({ x, y }) => [x, y]),
          weather: map.weather,
        };
      }
      function run(pc: number, instruction = body[pc]) {
        const site: EexSite = {
          file: document.file,
          scenarioIndex: document.scenario_index,
          scenarioKind: document.kind,
          activeScene: 0,
          scene: 0,
          section: 0,
          pc,
          block: 'body',
          depth: 0,
          offset: instruction.off,
          opcode: instruction.op,
          operation: instruction.name,
        };
        const handler = host.handler(instruction)!;
        const result = handler.execute(game, { site, instruction });
        if (instruction.op === 0x4c && result.kind === 'wait') {
          expect(result.request).toMatchObject({
            kind: 'effect',
            payload: { kind: 'battle-unit-appear' },
          });
          const token = { generation: 1, waitId: pc + 1 };
          const complete = handler.resume!(
            game,
            { site, instruction },
            { ...result, token },
            { ...token, kind: 'effect', payload: { kind: 'done' } },
          );
          expect(complete).toMatchObject({ kind: 'complete' });
          return complete;
        }
        expect(result).toMatchObject({ kind: 'complete' });
        return result;
      }
      game.scenario = 215;
      game.person(157).level = 110;
      game.setMembership(157, 0);
      memory.w16(SORTIE_LIST, 157);
      memory.w16(SORTIE_LIST + 2, 0xffff);
      memory.fill(0x494fd4, 250 * 16, 0xaa);
      run(2);
      run(7);
      expect([
        variables.ev(4057),
        memory.r8(0x501bf4),
        memory.r16(0x494fd0),
        ...memory.slice(0x496c94, 12),
        ...memory.slice(0x496e21, 2),
      ]).toEqual(reference.settings);
      for (const instruction of body.slice(106, 112))
        variables.setEv(
          Number(instruction.args[1]),
          Number(instruction.args[4]),
        );
      for (const pc of [131, 132, 134, 137, 138]) run(pc);
      expect([...memory.slice(0x494fd4, 250 * 16)]).toEqual(
        reference.deployment,
      );
      variables.setEv(4051, Number(body[141].args[4]));
      const clock = vi.spyOn(performance, 'now').mockReturnValue(123456.75);
      game.random.startReplay([]);
      try {
        run(148);
        game.random.finishReplay();
      } finally {
        clock.mockRestore();
      }
      const id = memory.r16(0x510cfe);
      const definition = decodeBattleMap(index, id);
      expect([variables.ev(4051), id, memory.r8(0x4b3d0b)]).toEqual(
        reference.mapState,
      );
      expect(reference.map).toEqual([108, 22, 22, 'gfx/maps/m108.jpg']);
      expect([
        definition.id,
        map.width,
        map.height,
        definition.imageKey,
      ]).toEqual(reference.map);
      expect([memory.r8(0x4b3d19), memory.r8(0x4b3d0c), map.weather]).toEqual(
        reference.weather,
      );
      expect([
        ...memory.slice(MAP_BUFFER + 0x640, map.width * map.height),
      ]).toEqual(reference.terrain);
      expect([...memory.slice(MAP_BUFFER + 0xc80, 0x640)]).toEqual(
        reference.occupancy,
      );
      expect([...memory.slice(0x4a7b20, 250 * 0x30)]).toEqual(reference.units);
      for (const [person, record] of reference.people) {
        const address = game.person(person).address;
        expect(
          [...memory.slice(address + 0x11, 0x24)],
          `Person ${person}`,
        ).toEqual(record);
      }
      expect(game.random.seed).toBe(reference.seed);
      const classPerson = game.person(119);
      memory.fill(MAP_BUFFER + 0xc80, 0x640, EMPTY_MAP_CELL);
      expect(run(151)).toMatchObject({ effects: [{ kind: 'battle-refresh' }] });
      expect(classPerson.classId).toBe(41);
      expect([...memory.slice(classPerson.address + 0x11, 0x26)]).toEqual(
        reference.classChange.person,
      );
      expect([...memory.slice(MAP_BUFFER + 0xc80, 0x640)]).toEqual(
        reference.classChange.occupancy,
      );
      expect([...memory.slice(0x4a7b20, 250 * 0x30)]).toEqual(
        reference.classChange.units,
      );
      expect(reference.classChange.refreshes).toBe(1);
      for (const pc of reference.setup.steps as number[]) run(pc);
      for (const [person, record] of reference.setup.people) {
        expect(
          [...memory.slice(game.person(person).address + 0x11, 0x26)],
          `Opening record for person ${person}`,
        ).toEqual(record);
      }
      expect([...memory.slice(0x4a7b20, 250 * 0x30)]).toEqual(
        reference.setup.units,
      );
      expect([...memory.slice(MAP_BUFFER + 0xc80, 0x640)]).toEqual(
        reference.setup.occupancy,
      );
      expect([1900, 1901, 507].map((flag) => variables.flag(flag))).toEqual(
        reference.setup.flags,
      );
      expect([4053, 4081, 202].map((event) => variables.ev(event))).toEqual(
        reference.setup.events,
      );
      run(288);
      expect([...memory.slice(0x4a7b20, 250 * 0x30)]).toEqual(
        reference.setup.areaUnits,
      );
      expect(movementSnapshot(movement.movePoints(lead))).toEqual(
        movementReference.deployed,
      );
      const combatBaseline = memory.snapshot();
      const rngBaseline = game.random.snapshot();
      const aiLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_AI '));
      if (!aiLine) throw new Error(output.slice(-4000));
      const aiExamples = JSON.parse(aiLine.slice('BATTLE_AI '.length)) as {
        case: {
          name: string;
          actor: number;
          code: number;
          pass: 0 | 1;
          units: [number, number, number][];
          target?: number;
          point?: [number, number];
          spell?: number;
          wounded?: number;
          poisoned?: number;
          sealed?: true;
          family?: number;
          forbid?: true;
          training?: true;
          siege?: true;
          preempt?: number;
          hp?: number;
        };
        destination: [number, number];
        target: number;
        spell: number[];
        strikes: number[][];
        states: number[][];
        seed: number;
        draws: number[][];
        special?: [number, number, number, number[]];
        retry?: unknown[];
        training?: number[];
        siege?: number[];
      }[];
      expect(aiExamples.slice(0, 10).map(({ target }) => target)).toEqual([
        60, 0, 60, -1, 0, -1, -1, -1, -1, -1,
      ]);
      expect(aiExamples.slice(5, 10).map(({ spell }) => spell)).toEqual([
        [55, 0],
        [12, 20],
        [],
        [55, 0],
        [63, 61],
      ]);
      expect(aiExamples[8].destination).not.toEqual([3, 3]);
      expect(aiExamples[2].destination).not.toEqual([3, 3]);
      expect(aiExamples[3].destination).not.toEqual([2, 3]);
      expect(aiExamples[4].destination).toEqual([4, 3]);
      expect(
        aiExamples.find(({ case: example }) => example.preempt !== undefined)
          ?.states[1][3],
      ).toBeLessThan(120);
      expect(
        aiExamples.find(({ case: example }) => example.hp === 1)?.states[0][2],
      ).toBe(0);
      expect(
        aiExamples.slice(0, 10).filter(({ draws }) => draws.length > 0),
      ).toHaveLength(7);
      expect(
        aiExamples.slice(10, 25).map(({ special }) => special?.[0]),
      ).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 0xff, 5, 1]);
      for (const {
        case: example,
        retry: expectedRetry,
        ...expected
      } of aiExamples) {
        memory.restore(combatBaseline);
        game.random.restore(rngBaseline);
        for (let slot = 0; slot < UNIT_COUNT; ++slot) {
          const unit = game.unit(slot);
          if (unit.state === 2) unit.state = 1;
        }
        const selected = example.units.map(([slot, x, y]) => {
          const unit = game.unit(slot);
          unit.position = { x, y };
          unit.state = 2;
          unit.hp = 250;
          unit.mp = 0;
          unit.status = 0;
          unit.flags = 0;
          unit.target = 0xff;
          unit.ai = 7;
          unit.facing = 2;
          const person = game.person(unit.personId);
          person.sp = 0;
          person.setEquipment(0, null);
          memory.w8(0x508a00 + unit.slot, 0);
          memory.fill(0x4930c8 + 4 * unit.slot, 4, 0);
          memory.w8(0x407881 + person.classId, 0);
          return unit;
        });
        const actor = selected[0];
        expect(actor.slot).toBe(example.actor);
        actor.ai = example.code;
        actor.hp = example.hp ?? actor.hp;
        actor.target = example.target ?? 0xff;
        if (example.point)
          actor.point = { x: example.point[0], y: example.point[1] };
        if (example.name === 'ally-equal-targets') {
          selected[2].personId = selected[1].personId;
          memory.w16(0x492f90 + 0x3d06, selected[1].personId);
        }
        if (example.spell !== undefined) {
          const id = example.spell;
          actor.mp = 120;
          const aiCategories = 0x4d14e0 + 144 * 2;
          const category = memory.r8(aiCategories + id);
          memory.fill(aiCategories, 144, 0xff);
          memory.w8(aiCategories + id, category);
          memory.w8(0x507800, 0xff);
          memory.w8(0x507801, id);
          memory.w8(0x507802, 0);
          memory.w16(0x507803, actor.personId);
          memory.w16(0x507805, 0xffff);
          memory.w8(0x420acc, 15);
          memory.w8(BATTLE_STATE + 0x11, 0);
          memory.w8(BATTLE_STATE + 4, 0);
          memory.w8(0x48e100, 0);
          memory.fill(0x497af8, 0x10, 0xff);
          if (example.wounded !== undefined) game.unit(example.wounded).hp = 10;
          if (example.poisoned !== undefined)
            game.unit(example.poisoned).setStatusTurns(3, 3);
          if (example.sealed) actor.status = 4;
        }
        for (let y = 0; y < movement.map.height; ++y)
          for (let x = 0; x < movement.map.width; ++x)
            movement.map.setTerrain({ x, y }, 0);
        movement.map.rebuildOccupancy();
        variables.setEv(4061, 255);
        variables.setEv(4077, 2);
        variables.setEv(4087, Number(example.training ?? false));
        if (example.siege)
          for (const unit of selected)
            memory.w8(
              0x4d20c0 +
                40 * 7 +
                battleFamily(game.person(unit.personId).classId),
              0,
            );
        if (example.preempt !== undefined) {
          const defender = game.unit(0);
          defender.mp = 120;
          personalSkill(0x5e, defender.personId, example.preempt + 1);
          if (example.hp !== undefined) {
            personalSkill(0x1c, defender.personId, 100);
            memory.w8(0x4d14e0 + 144 * 6 + example.preempt, 255);
          }
          memory.w8(0x420acc, 15);
          memory.w8(BATTLE_STATE + 0x11, 0);
          memory.w8(BATTLE_STATE + 4, 0);
          memory.w8(0x48e100, 0);
          memory.fill(0x497af8, 0x10, 0xff);
        }
        const ally = actor.slot < 60;
        memory.w8(BATTLE_STATE + 0x10, ally ? 1 : 2);
        memory.w8(0x500c47, example.pass);
        game.random.seed = 123456;
        memory.w16(0x48e8c2, 0xffff);
        memory.w16(0x500e9a, 0);
        memory.w16(CURRENT_PERSON, actor.personId);
        memory.w8(0x500ac0, actor.slot);
        const ai = new PhysicalBattleAi();
        const phases = new BattleTurnPhases(game, rules, ai, strategyRecords);
        let order: number[] = [];
        if (example.family !== undefined) {
          const person = game.person(actor.personId);
          const family = battleFamily(person.classId);
          memory.w8(0x4d20c0 + 40 * 8 + family, example.family);
          variables.setEv(4059, Number(example.forbid ?? false));
          variables.setEv(4061, 30);
          person.sp = 255;
          for (const target of selected) {
            if (target !== actor) {
              target.hp = 75;
              target.setStatusTurns(3, 3);
              target.flags = 6;
            }
            for (let stat = 0; stat < 6; ++stat) target.setBuff(stat, 3);
          }
          if (example.sealed) actor.status = 4;
          if (example.family === 0)
            memory.w8(memory.r32(0x500c37) + 16 + 15, family);
          if (example.family === 9) {
            selected[1].personId = selected[3].personId;
            selected[1].ai = 2;
            game.person(selected[1].personId).sp = 0;
          }
          phases['computeOrder'](ally ? 0 : 60, ally ? 59 : UNIT_COUNT);
          order = selected.map(({ order }) => order);
        }
        const attack = vi.spyOn(phases['actions'], 'attack');
        const specialAttack = vi.spyOn(phases['actions'], 'aiSpecialAttack');
        const siege = vi.spyOn(phases['actions'], 'aiSiege');
        const cast = vi.spyOn(phases['strategies'], 'cast');
        const decide = vi.spyOn(ai, 'decide');
        if (example.family !== undefined) phases['prepareActor'](actor);
        game.random.startRecording();
        phases['decide'](actor, ally ? 'ally' : 'enemy', example.pass, ai);
        const target = example.training
          ? -1
          : ((specialAttack.mock.calls[0] ??
              siege.mock.calls[0] ??
              attack.mock.calls[0])?.[1].slot ?? -1);
        const spell =
          cast.mock.calls.map(([, id, cell]) => [
            id,
            cell ? movement.map.slotAt(cell) : 0xff,
          ])[0] ?? [];
        const strikes =
          specialAttack.mock.results[0]?.value ??
          siege.mock.results[0]?.value ??
          attack.mock.results[0]?.value ??
          [];
        expect(decide).toHaveBeenCalledOnce();
        expect(
          {
            destination: [actor.position.x, actor.position.y],
            target,
            spell,
            strikes: strikes.map(
              ({
                attacker,
                target,
                mode,
                damage,
                rawDamage,
                mpDamage,
              }: ReturnType<BattleActions['attack']>[number]) => [
                attacker,
                target,
                mode,
                damage,
                rawDamage,
                mpDamage,
              ],
            ),
            states: selected.map((unit) => [
              unit.position.x,
              unit.position.y,
              unit.hp,
              unit.mp,
              unit.facing,
              unit.flags,
              unit.ai,
              unit.status,
            ]),
            ...(example.training
              ? {
                  training: [
                    attack.mock.calls[0]?.[1].slot,
                    memory.r8(0x501bf9),
                  ],
                }
              : {}),
            ...(example.siege
              ? {
                  siege: [
                    memory.r8(0x500e9c),
                    memory.r8(0x500e9d),
                    memory.r8(0x501bf9),
                    memory.r8(0x500e99),
                  ],
                }
              : {}),
            ...(example.family === undefined
              ? {}
              : {
                  special: [
                    memory.r8(0x501bf9),
                    memory.r8(0x500c41),
                    game.person(actor.personId).sp,
                    order,
                  ],
                  buffs: selected.map((unit) =>
                    Array.from({ length: 6 }, (_, stat) => unit.buff(stat)),
                  ),
                }),
            seed: game.random.seed,
            draws: game.random
              .stopRecording()
              .map(({ bound, value }) => [bound, value]),
          },
          example.name,
        ).toEqual(expected);
        if (example.family === 9) {
          const retry = phases['orderedActor'](
            60,
            UNIT_COUNT,
            selected[1].order,
          );
          expect(retry?.slot).toBe(selected[1].slot);
          expect(retry!.order).toBeLessThan(actor.order);
          memory.w16(0x500e9a, 0);
          memory.w8(0x500c48, 0);
          memory.w8(0x500c47, 1);
          phases['prepareActor'](retry!);
          game.random.startRecording();
          phases['decide'](retry!, 'enemy', 1, ai);
          expect(attack).toHaveBeenCalledOnce();
          expect([
            retry!.flags,
            attack.mock.calls.map(([, defender]) => defender.slot),
            selected[2].hp,
            game.random.seed,
            game.random
              .stopRecording()
              .map(({ bound, value }) => [bound, value]),
          ]).toEqual(expectedRetry);
        }
      }
      expect(aiExamples).toHaveLength(29);
      memory.restore(combatBaseline);
      game.random.restore(rngBaseline);
      const rollbackLine = output
        .split('\n')
        .find((row) => row.startsWith('BATTLE_ROLLBACK '));
      if (!rollbackLine) throw new Error(output.slice(-4000));
      const rollback = JSON.parse(
        rollbackLine.slice('BATTLE_ROLLBACK '.length),
      );
      for (let slot = 1; slot < 250; ++slot) game.unit(slot).state = 0;
      const origin = { x: 3, y: 3 };
      const destination = { x: 4, y: 3 };
      lead.position = origin;
      lead.facing = 0;
      lead.flags = 0;
      memory.w32(0x501bf0, 0);
      movement.map.setTerrain(origin, 0);
      movement.map.setTerrain(destination, 0);
      const controller = new BattlePlayerTurn(game, rules);
      const turnState = () => [
        lead.position.x,
        lead.position.y,
        lead.facing,
        lead.flags,
        memory.r8(0x500c48),
        memory.r8(0x501bf9),
        movement.map.slotAt(origin),
        movement.map.slotAt(destination),
      ];
      expect(controller.execute({ kind: 'select', slot: lead.slot })).toBe(
        true,
      );
      expect(controller.execute({ kind: 'move', cell: destination })).toBe(
        true,
      );
      expect(turnState()).toEqual(rollback.moved);
      expect(controller.execute({ kind: 'undo' })).toBe(true);
      expect(turnState()).toEqual(rollback.restored);
      expect(lead.acted).toBe(rollback.acted);
      memory.restore(combatBaseline);
      const strategies = host.strategyRules(game);
      const strategyEnemy = game.unit(60);
      const extensionFields = [
        'mimic_pierce',
        'effect_index',
        'ai_use_battle',
        'ai_use_training',
        'hit_cap',
        'learn_group',
        'damage_coef',
        'damage_kind',
        'meff',
        'mcall',
      ] as const;
      expect(strategies.records.map(({ id }) => id)).toEqual(
        Array.from({ length: STRATEGY_COUNT }, (_, id) => id),
      );
      expect(strategyReference.rows).toHaveLength(STRATEGY_COUNT);
      for (let id = 0; id < STRATEGY_COUNT; ++id) {
        const record = strategies.record(id);
        const preview = strategies.preview(lead, id);
        expect(
          {
            record,
            extension: extensionFields.map((field) =>
              strategies.extension(id, field),
            ),
            pick: { none: 0, enemy: 2, ally: 3, cell: 4 }[
              strategies.pickMode(id)
            ],
            picker: !preview?.pickerBlock,
            range: preview?.range,
            area: preview?.area,
            mp: preview?.mpCost,
            menu: strategies.canCast(lead, id),
            situation: !preview?.situationBlock,
            targets: [lead.position, strategyEnemy.position].map((cell) =>
              strategies.targetsFor(lead, id, cell).map(({ slot }) => slot),
            ),
            rates: [
              strategies.hitRate(lead, strategyEnemy, id),
              strategies.hitRate(lead, lead, id),
              strategies.hitRate(strategyEnemy, lead, id),
            ],
          },
          `Strategy ${id}`,
        ).toEqual(strategyReference.rows[id]);
        expect(
          extensionFields.map((field) => strategies.extension(id, field)),
        ).toEqual(extensionFields.map((field) => record?.[field]));
      }
      expect(
        strategies.selection(lead).map(({ strategy }) => strategy.id),
      ).toEqual(strategyReference.known);
      expect(
        strategies
          .selection(strategyEnemy, 'ai')
          .map(({ strategy }) => strategy.id),
      ).toEqual(strategyReference.ai);
      expect(memory.snapshot()).toEqual(combatBaseline);
      expect(game.random.snapshot()).toEqual(rngBaseline);
      for (const [index, [id, deck, option]] of [
        [12, 2, 0],
        [31, 0, 0],
        [53, 2, 1],
        [0, 2, 1],
      ].entries()) {
        variables.setEv(4018, option);
        variables.setEv(4077, deck);
        variables.setEv(4087, 0);
        game.random.seed = 123456;
        const accumulator = 0x4930c8 + strategyEnemy.slot * 4 + 3;
        memory.w8(accumulator, 80);
        memory.w8(0x501bf6, 51);
        memory.w8(0x508998 + 51, 100);
        expect(
          [
            strategies.rollHit(lead, strategyEnemy, id),
            game.random.seed,
            memory.r8(0x501bf6),
            memory.r8(accumulator),
          ],
          `Strategy roll ${id}`,
        ).toEqual(strategyReference.rolls[index]);
      }
      memory.restore(combatBaseline);
      game.random.restore(rngBaseline);
      function personalSkill(skill: number, pid: number, value: number) {
        const row = memory.r32(0x500c3b) + 16 * skill;
        memory.fill(row, 16, 0xff);
        memory.w16(row, pid);
        memory.w8(row + 2, value);
        return row;
      }
      variables.setEv(4087, 0);
      map.initializeWeather(0, 2);
      memory.w8(0x48e102, 2);
      memory.w8(0x501ae1, 9);
      game.gold = 999;
      lead.hp = 2;
      lead.mp = 3;
      const context: (boolean | number)[] = [
        !strategies.situation(lead, 0),
        !strategies.situation(lead, 86),
        !strategies.situation(lead, 94),
        !strategies.situation(lead, 95),
        strategies.canCast(lead, 0),
      ];
      for (const [effect, value] of [
        [0x2e, 50],
        [0x5c, 2],
        [0xa8, 2],
        [0x2a, 1],
      ])
        personalSkill(effect, lead.personId, value);
      game.gold = 1000;
      context.push(
        !strategies.situation(lead, 0),
        !strategies.situation(lead, 94),
        !strategies.situation(lead, 95),
        strategies.mpCost(lead, 0),
        strategies.canCast(lead, 0),
        strategies.rangeCode(lead, 2),
        strategies.areaCode(lead, 2),
      );
      lead.status = 4;
      memory.w8(0x501ae1, 10);
      context.push(
        strategies.canCast(lead, 0),
        !strategies.situation(lead, 95),
      );
      expect(context).toEqual(strategyReference.context);
      expect(strategies.preview(lead, 2, { x: -1, y: 0 })?.targetBlock).toBe(
        'out-of-range',
      );
      expect(strategies.preview(lead, 94, lead.position)?.targetBlock).toBe(
        'occupied',
      );
      memory.restore(combatBaseline);
      expect(strategies.unsupportedIds()).toEqual([]);
      expect(castReference).toHaveLength(50);
      for (const fixture of castReference) {
        memory.restore(combatBaseline);
        game.random.restore(rngBaseline);
        const [id, selected, mode = 0] = fixture.case;
        const watched = [0, 20, 60, 61, 62];
        const positions = [
          [3, 3],
          [3, 2],
          [4, 3],
          [4, 4],
          [4, 2],
        ];
        for (let slot = 0; slot < 250; ++slot) game.unit(slot).state = 0;
        memory.w16(MAP_DIMENSIONS, 8 | (8 << 8));
        memory.fill(MAP_BUFFER + 0x640, 64, 0);
        memory.fill(MAP_BUFFER + 0xc80, 0x640, 0xff);
        memory.w8(0x420acc, 15);
        for (const [index, slot] of watched.entries()) {
          const unit = game.unit(slot);
          const [x, y] = positions[index];
          unit.position = { x, y };
          unit.state = 2;
          unit.flags = index === 1 ? 6 : 0;
          unit.hp = Math.min(
            maximumResource(game, game.person(unit.personId), rules, 5),
            140,
          );
          unit.mp = 30;
          unit.status = 0;
        }
        lead.ai = 7;
        lead.mp = id === 16 ? 110 : id >= 94 ? 50 : 35;
        if (id === 77) {
          game.unit(20).ai = 7;
          game.unit(62).position = { x: 5, y: 2 };
          game.unit(60).position = { x: 4, y: 2 };
          if (mode !== 7) game.unit(20).flags = 4;
        }
        if (id === 33 && mode === 6) {
          lead.ai = 1;
          game.unit(60).hp = 1;
        }
        if (mode === 8) lead.kind = 2;
        if (mode === 9 || mode === 10) {
          const pid = 0x300 | strategies.extension(id, 'damage_coef');
          memory.w16(deploymentEntry(21), pid);
          game.unit(21).personId = pid;
          game.unit(21).state = 3;
          variables.setEv(4080, Number(mode === 10));
        }
        if (id >= 142) personalSkill(0x50, lead.personId, 0x80);
        if (mode === 11) {
          personalSkill(0x6c, game.unit(60).personId, 190);
          memory.w8(0x493a50 + 190, 2);
          game.person(lead.personId).exp = 98;
        }
        if (mode === 1) personalSkill(0x3a, lead.personId, 1);
        if (mode === 3) personalSkill(0x5e, game.unit(selected).personId, 13);
        memory.w8(0x500fcc, Number(mode === 2));
        game.gold = 1200;
        game.unit(20).hp = 30;
        game.unit(20).mp = 1;
        game.unit(20).setStatusTurns(3, 3);
        game.variables.setEv(4087, 0);
        game.variables.setEv(4077, 2);
        game.variables.setEv(4018, 0);
        memory.w8(0x501a75, 1);
        map.initializeWeather(0, 0);
        for (let level = 0; level < 6; ++level)
          memory.w8(0x48e100 + level, level % 3);
        memory.w16(0x48e8c2, 0xffff);
        game.random.seed = id === 52 ? 2 : 123456;
        memory.fill(0x4930c8, 1000, 50);
        if (id === 52)
          game.unit(60).position = rangeCells(
            memory,
            map,
            [strategies.rangeCode(lead, id)],
            lead.position,
          )[0];
        const center =
          selected === -1 ? { x: 2, y: 3 } : game.unit(selected).position;
        const replayPlayer =
          [74, 75, 77].includes(id) || (id === 33 && [4, 5].includes(mode));
        const initialCast = replayPlayer ? memory.snapshot() : undefined;
        const initialRandom = replayPlayer ? game.random.snapshot() : undefined;
        const calls: unknown[][] = [];
        const hasController = [4, 5, 7].includes(mode);
        const accepted = mode !== 5;
        const castRules = host.strategyRules(game, {
          pickAttack: hasController
            ? (unit, codes) => {
                calls.push(['attack', unit.slot, codes, 1, game.random.seed]);
                return accepted && game.unit(60).hp > 0
                  ? game.unit(60).position
                  : undefined;
              }
            : undefined,
          moveSelect: hasController
            ? (unit, codes, points) => {
                calls.push([
                  'move',
                  unit.slot,
                  codes,
                  points,
                  1,
                  memory.r8(0x500ad3),
                ]);
                if (points === 0xff && accepted) {
                  unit.position = { x: 2, y: 3 };
                  unit.flags |= 4;
                }
                return accepted;
              }
            : undefined,
          ...(mode !== 12 && {
            scriptedMove(
              unit: UnitView,
              goal: { x: number; y: number },
              facing: number,
            ) {
              calls.push(['scripted', unit.slot, goal.x, goal.y, facing]);
            },
          }),
        });
        const result =
          mode === 2
            ? castRules.castAt(lead, game.unit(selected), id)
            : castRules.cast(lead, id, center);
        if (id === 52 && mode !== 12)
          expect(calls).toEqual([['scripted', 60, 3, 3, 4]]);
        if (mode === 9) expect(game.unit(21).onMap).toBe(true);
        if (mode === 10) expect(result.performed).toBe(false);
        const states = watched.map((slot) => {
          const unit = game.unit(slot);
          return [
            unit.hp,
            unit.mp,
            unit.flags,
            unit.status,
            unit.position.x,
            unit.position.y,
            [...memory.slice(unit.address + 0x18, 6)],
            game.person(unit.personId).sp,
            unit.state,
          ];
        });
        const targets = [];
        const summons = [];
        if (id === 96 || id === 97) {
          const personId = 0x300 | castRules.extension(id, 'damage_coef');
          for (let slot = 0; slot < 250; ++slot) {
            const u = game.unit(slot);
            if (!u.onMap || u.personId !== personId) continue;
            const person = game.person(personId);
            summons.push([
              slot,
              personId,
              u.kind,
              u.facing,
              u.ai,
              u.hp,
              u.mp,
              u.position.x,
              u.position.y,
              person.level,
              person.classId,
              [...memory.slice(deploymentEntry(slot), 16)],
            ]);
          }
        }
        for (let i = 0; i < 0xfb; ++i) {
          const slot = memory.r8(0x497af8 + 0xd + i);
          if (slot === 0xff) break;
          targets.push([
            slot,
            memory.r8(0x497af8 + 0x401 + i),
            memory.r32(0x497af8 + 0x108 + 4 * i) | 0,
          ]);
        }
        expect(
          {
            performed: result.performed,
            rewards: watched.map((slot) => rewardState(game.unit(slot))),
            states,
            targets,
            summons,
            weather: [map.weatherLevel, map.weather],
            random: game.random.seed,
            accumulators: watched.map((slot) => [
              ...memory.slice(0x4930c8 + 4 * slot, 4),
            ]),
            lastAction: memory.r8(0x501bf9),
            gold: game.gold,
            calls,
            forced: memory.r8(0x500ad3),
            terrain: [
              map.rawTerrainAt({ x: 2, y: 3 }),
              memory.r8(0x501ae1),
              [...memory.slice(0x501ae2, 3)],
              [...memory.slice(0x4b3d21, 5)],
            ],
          },
          `strategy ${id}, fixture mode ${mode} (${result.block ?? 'resolved'})`,
        ).toEqual({
          performed: fixture.performed,
          rewards: fixture.rewards,
          states: fixture.states,
          targets: fixture.targets,
          summons: fixture.summons,
          weather: fixture.weather,
          random: fixture.random,
          accumulators: fixture.accumulators,
          lastAction: fixture.lastAction,
          gold: fixture.gold,
          calls: fixture.calls,
          forced: fixture.forced,
          terrain: fixture.terrain,
        });
        if (initialCast && initialRandom) {
          memory.restore(initialCast);
          game.random.restore(initialRandom);
          learnStrategy(memory, id, lead.personId, 1);
          const turn = new BattlePlayerTurn(
            game,
            rules,
            movement,
            undefined,
            strategies,
          );
          expect(turn.execute({ kind: 'select', slot: lead.slot })).toBe(true);
          const invalid = memory.snapshot();
          expect(turn.execute({ kind: 'strategy', id: 999 })).toBe(false);
          if (id === 77) {
            expect(
              turn.execute({
                kind: 'strategy',
                id,
                cell: game.unit(60).position,
              }),
            ).toBe(false);
          }
          expect(memory.snapshot()).toEqual(invalid);
          const started = turn.execute({ kind: 'strategy', id, cell: center });
          if (mode === 7) {
            expect(started).toBe(false);
            continue;
          }
          expect(started, `player strategy ${id} mode ${mode}`).toBe(true);
          if (id !== 33) {
            expect(turn.options().selection?.mode).toBe('strategy-move');
            const pending = memory.snapshot();
            expect(turn.execute({ kind: 'move', cell: { x: -1, y: 3 } })).toBe(
              false,
            );
            expect(memory.snapshot()).toEqual(pending);
            expect(
              turn.execute(
                mode === 5
                  ? { kind: 'cancel' }
                  : id === 75
                    ? { kind: 'move', cell: { x: 2, y: 3 } }
                    : { kind: 'wait' },
              ),
            ).toBe(true);
          }
          let attackChoices = 0;
          for (
            ;
            attackChoices < 4 &&
            turn.options().selection?.mode === 'strategy-attack';
            ++attackChoices
          ) {
            const pending = memory.snapshot();
            expect(turn.execute({ kind: 'wait' })).toBe(false);
            expect(memory.snapshot()).toEqual(pending);
            expect(
              turn.execute(
                mode === 5 || !game.unit(60).active
                  ? { kind: 'cancel' }
                  : { kind: 'attack', cell: game.unit(60).position },
              ),
            ).toBe(true);
          }
          expect(turn.options().selection?.mode).not.toBe('strategy-attack');
          expect(turn.needsCheckpoint).toBe(fixture.performed);
          expect(
            watched.map((slot) => {
              const unit = game.unit(slot);
              return [
                unit.hp,
                unit.mp,
                unit.flags,
                unit.status,
                unit.position.x,
                unit.position.y,
              ];
            }),
            `player strategy ${id} mode ${mode}`,
          ).toEqual(fixture.states.map((state: number[]) => state.slice(0, 6)));
          expect(game.random.seed).toBe(fixture.random);
          expect(memory.r8(0x500ad3)).toBe(0);
        }
      }
      memory.restore(combatBaseline);
      game.random.restore(rngBaseline);
      const actions = new BattleActions(game, rules, movement);
      for (const fixture of itemReference) {
        memory.restore(combatBaseline);
        const [id, mode] = fixture.case;
        const a = game.unit(0);
        const d = game.unit(60);
        const target = [1, 5].includes(mode) ? d : a;
        if (mode !== 7) {
          a.personId = 0;
          game.person(a.personId).army = 0;
          game.person(a.personId).classId = 0;
        }
        const person = game.person(a.personId);
        person.level = 15;
        person.exp = 92;
        a.hp = mode !== 6 ? 1 : maximumResource(game, person, rules, 5);
        a.mp = 1;
        person.sp = 200;
        a.status = 0;
        const actions = new BattleActions(game, rules);
        actions.inflict(a, 0x10);
        d.hp = 80;
        memory.w8(0x493a50 + id, [3, 4, 5].includes(mode) ? 0 : 2);
        variables.setEv(4035, mode === 4 ? 1 : 0);
        variables.setEv(4074, 0);
        variables.setEv(4093, 1);
        variables.setEv(4094, 0);
        game.random.seed = 123456;
        const cell =
          id === 208
            ? { x: 2, y: 3 }
            : id === 205
              ? { x: a.position.x + 1, y: a.position.y }
              : d.position;
        if (id === 208) map.setTerrain(cell, 0);
        if ([205, 206, 207].includes(id)) {
          const owner = id === 205 ? 2 : 0;
          const mine = id === 207 ? 220 : 208;
          const kind =
            owner === 2 ? 0xcd : ((items.get(mine)?.unk_13 ?? 0) - 0x37) & 0xff;
          const terrain = map.rawTerrainAt(cell);
          map.placeObstacle(cell, terrain, kind);
          memory.w16(map.mineAddress(cell), mine | (owner << 8));
        }
        const replayItem = [190, 195].includes(id) && mode === 0;
        const initialItem = replayItem ? memory.snapshot() : undefined;
        const usable = actions.items.usable(id, target);
        let used = false;
        if (mode === 0 || mode === 7) used = actions.items.use(a, id, target);
        else if (mode === 1) used = actions.items.useAt(a, id, cell);
        else {
          const row = memory.r32(0x500c3b) + 16 * 0x6c;
          memory.fill(row, 16, 0xff);
          memory.w16(row, target.personId);
          memory.w8(row + 2, id);
          actions.items.react(target);
        }
        expect(
          {
            case: fixture.case,
            used,
            usable,
            bag: actions.items.count(id),
            context: [...memory.slice(0x497750, 4)],
            units: [a, d].map((unit) => [
              unit.hp,
              unit.mp,
              unit.status,
              game.person(unit.personId).sp,
              unit.buff(0),
              unit.facing,
              game.person(unit.personId).classId,
            ]),
            rewards: [a, d].map(rewardState),
            seed: game.random.seed,
            mine: [memory.r16(map.mineAddress(cell)), actions.items.count(208)],
            learn: [...memory.slice(0x507800, 4)],
          },
          `item ${id}, fixture mode ${mode}`,
        ).toEqual(fixture);
        if (initialItem) {
          memory.restore(initialItem);
          a.ai = 7;
          a.flags &= ~6;
          const turn = new BattlePlayerTurn(
            game,
            rules,
            movement,
            undefined,
            strategies,
          );
          expect(turn.execute({ kind: 'select', slot: a.slot })).toBe(true);
          expect(
            turn.options().selection?.items?.find((item) => item.id === id),
          ).toMatchObject({
            count: 2,
            cells: expect.arrayContaining([a.position]),
          });
          const selected = memory.snapshot();
          expect(turn.execute({ kind: 'item', id, cell: d.position })).toBe(
            false,
          );
          expect(memory.snapshot()).toEqual(selected);
          expect(turn.execute({ kind: 'item', id, cell: a.position })).toBe(
            true,
          );
          expect(turn.needsCheckpoint).toBe(true);
          expect(memory.r8(0x501bf9)).toBe(3);
          expect(strategies.items.count(id)).toBe(fixture.bag);
          expect([a.hp, a.mp, a.status]).toEqual(fixture.units[0].slice(0, 3));
        }
      }
      expect(itemReference).toHaveLength(25);
      memory.restore(combatBaseline);
      for (const fixture of physicalReference) {
        memory.restore(combatBaseline);
        game.random.restore(rngBaseline);
        const [
          attacker,
          defender,
          seed,
          attackMode,
          skill,
          mode,
          deck,
          agilityBuff,
        ] = fixture.case;
        const a = game.unit(attacker);
        const d = game.unit(defender);
        d.mp = Math.max(0, (d.mp & 0xffff) - 2);
        if (agilityBuff !== undefined) d.setBuff(3, agilityBuff);
        game.random.seed = seed;
        memory.w16(0x500e9a, attackMode | (skill << 8));
        memory.w16(0x48e8c2, 0xffff);
        variables.setEv(4077, deck);
        variables.setEv(4018, deck === 1 ? 1 : 0);
        variables.setEv(4087, 0);
        const targetAccumulator = 0x4930c8 + d.slot * 4 + 1;
        const criticalAccumulator = 0x4930c8 + a.slot * 4 + 2;
        memory.w8(targetAccumulator, 0);
        memory.w8(criticalAccumulator, 99);
        memory.w8(0x501bf6, 51);
        memory.w8(0x508998 + 51, 100);
        memory.w8(0x508998, 100);
        memory.w8(0x508999, 1);
        memory.w32(0x48e8bd, 0);
        const target = game.person(d.personId);
        const before = target.sp;
        const rates = [
          actions.physicalHitRate(a, d),
          actions.physicalCriticalRate(a, d),
        ];
        const preview = actions.previewPhysical(a, d, mode);
        expect(game.random.seed).toBe(seed);
        game.random.startRecording();
        const strike = actions.strike(a, d, mode);
        const draws = game.random.stopRecording();
        if (agilityBuff !== undefined) {
          expect(
            draws.map(({ bound, purpose, value }) => [bound, purpose, value]),
          ).toEqual([
            [100, 'physical-hit', 98],
            [100, 'physical-hit-retry', 3],
            [7, 'physical-spread', 2],
            [100, 'physical-critical', 30],
            [100, 'physical-status', 81],
          ]);
        }
        const state = [
          d.hp,
          d.mp,
          d.status,
          a.status,
          target.sp - before,
          memory.r8(0x508a00 + d.slot),
          memory.r32(0x48e8bd),
        ];
        const random = [
          game.random.seed,
          memory.r8(0x501bf6),
          memory.r8(targetAccumulator),
          memory.r8(criticalAccumulator),
        ];
        const hp = actions.heal(d, 'hp', 0xff);
        const mp = actions.heal(d, 'mp', 3);
        actions.inflict(d, 0x10 | 8);
        actions.cure(d, 8);
        expect(
          {
            case: fixture.case,
            rates,
            preview: [preview.damage, preview.rawDamage],
            strike: [
              strike.damage,
              strike.rawDamage,
              strike.mpDamage,
              strike.critical,
            ],
            state,
            random,
            recovery: [hp, mp, d.status],
          },
          JSON.stringify(fixture.case),
        ).toEqual(fixture);
      }
      expect(physicalReference).toHaveLength(8);
      for (const { case: example, ...expected } of exchangeReference) {
        memory.restore(combatBaseline);
        game.random.restore(rngBaseline);
        const selected = [0, 60, 61, 20].map((slot) => game.unit(slot));
        const [a, d, e, b] = selected;
        if (example.rewardTest) {
          a.personId = 0;
          const person = game.person(a.personId);
          person.army = 0;
          person.exp = 98;
          memory.w8(person.address + 2, 0x1f);
          memory.w8(person.address + 0x30, 98);
          memory.w8(person.address + 0x33, 96);
          memory.w16(0x508000, 500);
        }
        memory.w8(0x493a50 + 190, 2);
        variables.setEv(4035, 0);
        for (let slot = 0; slot < 250; ++slot) {
          const unit = game.unit(slot);
          if (
            !selected.some((other) => other.slot === slot) &&
            unit.state === 2
          )
            unit.state = 1;
        }
        a.position = { x: 3, y: 3 };
        d.position = { x: example.x ?? 4, y: 3 };
        e.position = example.area ? { x: 5, y: 3 } : { x: 3, y: 4 };
        b.position = { x: 4, y: 2 };
        for (const unit of selected) {
          unit.state = 2;
          unit.hp = 200;
          unit.status = 0;
          unit.ai = 7;
          unit.facing = 2;
          memory.w8(0x508a00 + unit.slot, 0);
          memory.fill(0x4930c8 + 4 * unit.slot, 4, 0);
          memory.w8(0x407881 + game.person(unit.personId).classId, 0);
        }
        for (let y = 2; y < 5; ++y)
          for (let x = 2; x < 6; ++x) movement.map.setTerrain({ x, y }, 0);
        movement.map.rebuildOccupancy();
        a.hp = example.attackerHp ?? 250;
        if (example.sealed) a.status = 0xc;
        d.hp = example.hp ?? 200;
        d.status = example.status ?? 0;
        if (example.area)
          memory.w8(0x407881 + game.person(a.personId).classId, example.area);
        const effects = [...(example.effects ?? [])];
        if (example.fixed) {
          effects.push([0x16, a.slot, example.fixed]);
          memory.w8(0x4cb6bf, 1);
        }
        for (const [skill, slot, value] of effects) {
          const row = memory.r32(0x500c3b) + 16 * skill;
          memory.fill(row, 16, 0xff);
          memory.w16(row, game.unit(slot).personId);
          memory.w8(row + 2, value);
        }
        game.random.seed = 123456;
        memory.w32(0x492e04, 0);
        memory.w32(0x48e8bd, 0);
        memory.w8(0x501bfa, 0);
        memory.w8(0x500c44, 0);
        memory.w8(0x500c48, 0);
        memory.w16(0x48e8c2, 0xffff);
        memory.w16(0x500e9a, 0);
        variables.setEv(4077, 2);
        variables.setEv(4074, example.rewardTest ? 1 : 0);
        variables.setEv(4087, 0);
        variables.setEv(4018, example.charge ? 1 : 2);
        if (example.charge) memory.w8(0x4930c8 + a.slot * 4, 99);
        if (example.deck) {
          variables.setEv(4077, 0);
          memory.w8(0x501bf6, 51);
          memory.w8(0x508998 + 51, 100);
          memory.w8(0x508998, 1);
          memory.w8(0x508998 + 1, 100);
          memory.w8(0x508998 + 2, 1);
        }
        memory.w8(0x501a76, 0);
        game.random.startRecording();
        const result = actions.attack(a, d);
        const draws = game.random.stopRecording();
        if (example.name === 'new-confusion')
          expect(draws.map(({ purpose }) => purpose)).toEqual([
            'physical-spread',
            'physical-critical',
            'physical-status',
            'physical-double',
          ]);
        if (example.name === 'lead-kill')
          expect(draws.map(({ purpose }) => purpose)).toEqual([
            'physical-spread',
            'physical-critical',
            'physical-double',
            'physical-spread',
            'physical-critical',
            'physical-double',
            'physical-spread',
            'physical-critical',
            'physical-critical-line',
            'physical-critical-line-variant',
          ]);
        expect(
          {
            strikes: result.map(
              ({ attacker, target, mode, damage, rawDamage, mpDamage }) => [
                attacker,
                target,
                mode,
                damage,
                rawDamage,
                mpDamage,
              ],
            ),
            units: selected.map((unit) => [
              unit.hp,
              unit.mp,
              unit.status,
              unit.facing,
              unit.position.x,
              unit.position.y,
              unit.state,
              memory.r8(0x508a00 + unit.slot),
              memory.r8(0x4930c8 + unit.slot * 4),
            ]),
            rewards: selected.map(rewardState),
            bag: actions.items.count(190),
            random: game.random.seed,
            counter: memory.r8(0x501bfa),
            depth: memory.r32(0x492e04),
            strikeCount: memory.r8(0x492df8),
            deck: memory.r8(0x501bf6),
            gold: game.gold,
          },
          example.name,
        ).toEqual(expected);
      }
      expect(exchangeReference).toHaveLength(19);
      memory.restore(combatBaseline);
      game.random.restore(rngBaseline);
      memory.w16(CURRENT_PERSON, 119);
      variables.setEv(4081, 1);
      run(151, { ...body[151], args: [0x402, 42] });
      expect([...memory.slice(classPerson.address + 0x11, 0x26)]).toEqual(
        reference.classChange.recomputed,
      );
      expect([...memory.slice(0x4a7b20, 250 * 0x30)]).toEqual(
        reference.classChange.recomputedUnits,
      );
      const cell = { x: 2, y: 3 };
      map.setTerrain(cell, 0x1e);
      const unit = new UnitView(memory, 60);
      unit.position = cell;
      unit.state = 2;
      expect(map.slotAt(cell)).toBe(60);
      memory.w8(MAP_BUFFER + 0xc80 + 3 * map.width + 2, EMPTY_MAP_CELL);
      map.rebuildOccupancy();
      map.load(definition, { restore: true });
      expect([
        map.rawTerrainAt(cell),
        map.slotAt(cell),
        map.rawTerrainAt({ x: -1, y: 0 }),
        map.slotAt({ x: -1, y: 0 }),
      ]).toEqual(reference.restored);
      expect(reference.reset).toEqual({
        flags: [false, false, true, true],
        pages: 0,
        scratchPerson: 0,
        counters: 0x200,
        visibility: 0x640,
        accumulators: 1000,
        sortieParams: [0x50, 0, 0],
        deployment: [157, 0xffff, 0xffff],
        deploymentFields: [0xaaaaaaaa, 0, 0xaaaaaaaa],
        mapBytes: 0xc80,
      });

      for (let slot = 0; slot < 250; ++slot) game.unit(slot).state = 0;
      map.load({
        id: 0,
        width: 7,
        height: 6,
        imageKey: '',
        terrain: new Uint8Array(42),
      });
      const person = game.person(lead.personId);
      person.classId = 0;
      for (let slot = 0; slot < 3; ++slot) person.clearEquipment(slot);
      lead.position = { x: 3, y: 3 };
      lead.flags = 0;
      lead.status = 0;
      lead.ai = 7;
      lead.setBuff(5, 3);
      lead.state = 2;
      const ally = game.unit(20);
      ally.position = { x: 2, y: 3 };
      ally.state = 2;
      unit.position = { x: 5, y: 3 };
      unit.state = 2;
      map.setTerrain({ x: 3, y: 2 }, 4);
      map.setTerrain({ x: 4, y: 3 }, 5);
      map.setTerrain({ x: 1, y: 3 }, 30);
      variables.setEv(4019, 0);
      variables.setEv(4087, 0);
      memory.w32(0x501bf0, 0);
      memory.w8(0x500ad3, 0);
      memory.w16(0x48e8c2, 0xffff);
      const { grid } = movementReference;
      const climates = Array.from({ length: 6 }, (_, level) => {
        map.initializeWeather(0, level);
        return movementSnapshot(6);
      });
      expect(climates).toEqual(grid.climates);
      expect(
        new Set(climates.map(({ weather }) => weather)).size,
      ).toBeGreaterThan(1);
      expect(climates[0].cells).toEqual(climates[5].cells);
      expect(climates[0].attack).toEqual(climates[5].attack);
      expect(
        Array.from({ length: 0x26 }, (_, code) =>
          rangeCells(memory, map, [code, 0, 1, 0xff], { x: 0, y: 1 }, true).map(
            ({ x, y }) => [x, y],
          ),
        ),
      ).toEqual(grid.ranges);
      expect(
        Array.from({ length: 34 }, (_, terrain) => {
          const { cost, effect } = movement.terrainProfile(lead, terrain);
          return [cost, effect];
        }),
      ).toEqual(grid.profiles);
      memory.w8(0x500ad3, 1);
      expect(movementSnapshot(6)).toEqual(grid.forced);
      memory.w8(0x500ad3, 0);
      memory.w32(0x501bf0, 2 | (1 << 8) | (3 << 16) | (4 << 24));
      expect(movementSnapshot(6)).toEqual(grid.rectangle);
      memory.w32(0x501bf0, 0);
      const mineRecord = 0x510000 + 2 * (6 + 3);
      memory.w16(mineRecord, 208 | (1 << 8));
      expect(movementSnapshot(6)).toEqual(grid.knownMine);
      memory.w16(mineRecord, 208 | (2 << 8));
      expect(movementSnapshot(6)).toEqual(grid.hiddenMine);
      memory.w16(mineRecord, 0);
      unit.kind = 5;
      variables.setEv(4019, 1);
      memory.w8(0x501ad8 + unit.slot, 0);
      expect(movementSnapshot(6)).toEqual(grid.homeSide);
      variables.setEv(4019, 0);
      unit.kind = 2;
      lead.facing = 3;
      expect(
        [
          lead.position,
          { x: 3, y: 1 },
          { x: 5, y: 5 },
          { x: 3, y: 5 },
          { x: 1, y: 1 },
        ].map((target) => {
          movement.face(lead, target);
          return lead.facing;
        }),
      ).toEqual(grid.facing);
      lead.ai = 1;
      lead.point = { x: 2, y: 2 };
      lead.point2 = { x: 4, y: 4 };
      expect(
        ([0, 1, 2, 3] as const).map((zones) =>
          movementSnapshot(6, zones, true),
        ),
      ).toEqual(grid.activity);
      lead.status = 5;
      expect(movementSnapshot(movement.movePoints(lead))).toEqual(grid.sealed);

      lead.status = 0;
      lead.ai = 7;
      person.classId = 2;
      [35 | (7 << 8), 40 | (6 << 8), 109].forEach((item, slot) =>
        memory.w16(person.address + 0x2e + 3 * slot, item),
      );
      variables.setEv(4062, 0);
      variables.setEv(4058, 0);
      const skill = 190;
      const row = personalSkill(skill, lead.personId, 2);
      memory.w16(row + 12, 4 << 8);
      memory.fill(0x512dc0, 0x800, 0xff);
      memory.write(
        0x512dc0,
        Uint8Array.of(
          0xff,
          skill,
          3,
          2,
          lead.personId & 0xff,
          lead.personId >>> 8,
        ),
      );
      const exclusive = 0x50e000 + 16 * skill;
      memory.fill(exclusive, 16, 0xff);
      memory.w32(exclusive, lead.personId | (35 << 16) | (8 << 24));
      memory.w32(exclusive + 8, 35 | (40 << 8) | (0xff << 16) | (16 << 24));
      const { effects } = movement;
      const modes = Array.from({ length: 8 }, (_, mode) => [
        effects.queryUnit(lead, skill, 0x33, mode, 0),
        effects.itemValue(person, 0x33, mode),
      ]);
      const presence = effects.queryUnit(lead, skill, 0x33, 1, 1);
      variables.setEv(4058, 1);
      const exact = effects.queryUnit(lead, skill, 0x33, 0, 0);
      memory.w8(0x512dc0 + 3, 0);
      const expired = effects.queryUnit(lead, skill, 0x33, 0, 0);
      const learner = memory.r32(0x500c37) + 79 * 16;
      memory.fill(learner, 16, 0xff);
      memory.w16(learner, lead.personId);
      memory.w8(learner + 2, person.level + 1);
      const learns = [knowsBattleSkill(game, lead.personId, 79)];
      memory.w8(learner + 2, person.level);
      learns.push(knowsBattleSkill(game, lead.personId, 79));
      memory.w8(learner + 15, 0);
      memory.w16(learner, 0xffff);
      learns.push(knowsBattleSkill(game, lead.personId, 79));
      memory.w8(0x500ac0, lead.slot);
      memory.w16(0x500e9a, (21 << 8) | 2);
      const special = movement.attackCodes(lead);
      personalSkill(0x5b, lead.personId, 1);
      personalSkill(0xab, lead.personId, 4);
      personalSkill(0x3e, lead.personId, 1);
      personalSkill(0x3f, lead.personId, 1);
      function profile() {
        const { cost, effect } = movement.terrainProfile(lead, 4);
        return [cost, effect];
      }
      const modified = [
        movement.attackCodes(lead),
        movement.terrainAt(lead.position),
        profile(),
      ];
      unit.position = { x: lead.position.x + 1, y: lead.position.y };
      personalSkill(0x60, unit.personId, 1);
      const pinned = [movement.attackCodes(lead), profile()];
      personalSkill(0x36, lead.personId, 1);
      const passing = movementSnapshot(6);
      personalSkill(88, lead.personId, 1);
      const suppress = personalSkill(89, unit.personId, 1);
      variables.setEv(4062, 1024);
      const suppressed = [
        effects.queryUnit(lead, skill, 0x33, 0, 0),
        movement.terrainAt(lead.position),
        movement.attackCodes(lead),
      ];
      memory.fill(suppress, 16, 0xff);
      memory.w16(row + 3, ally.personId);
      memory.w8(row + 5, 64);
      memory.w16(row + 6, unit.personId);
      memory.w8(row + 8, 32);
      const imitated = effects.queryUnit(lead, skill, 0x33, 0, 0);
      const levels = [33, 35, 36, 81, 93].map((id) =>
        [1, 6, 7, 9, 10].map((level) =>
          specialValue(memory, items.get(id)!, level),
        ),
      );
      expect(learns).toEqual([false, true, true]);
      expect(suppressed.slice(0, 2)).toEqual([[0, 0], 0]);
      expect(imitated[0] - expired[0]).toBe(96);
      expect({
        modes,
        presence,
        exact,
        expired,
        learns,
        special,
        modified,
        pinned,
        passing,
        suppressed,
        imitated,
        levels,
      }).toEqual(effectsReference);
      memory.restore(combatBaseline);
      const readBattle = (name: string) =>
        decodeEex(
          name,
          JSON.parse(asset(`scripts/${name}.json`).toString()),
          game.codec,
        );
      const s106 = readBattle('S_106');
      const starting = s106.scenes[0].sections[0].body;
      const sections = s106.scenes[1].sections;
      const ack = {
        generation: 1,
        waitId: 1,
        kind: 'effect',
        payload: { kind: 'done' },
      } as const;
      function dispatch(
        instruction: EexInvocation['instruction'],
        scenario = 'S_106',
        block: EexSite['block'] = 'body',
        beforeEffect?: (effect: CommonEffect) => void,
      ) {
        const invocation: EexInvocation = {
          instruction,
          site: {
            file: `${scenario}.eex`,
            scenarioIndex: Number(scenario.slice(2)) * 2 + 1,
            scenarioKind: 'battle',
            activeScene: 1,
            scene: 1,
            section: 0,
            pc: 0,
            block,
            depth: 0,
            offset: instruction.off,
            opcode: instruction.op,
            operation: instruction.name,
          },
        };
        const handler = host.handler(instruction)!;
        let result = handler.execute(game, invocation);
        const waits = [];
        const ordered = [];
        while (result.kind === 'wait') {
          if (result.request.kind === 'effect')
            beforeEffect?.(result.request.payload);
          waits.push(result.request.payload);
          ordered.push(...(result.effects ?? []), result.request.payload);
          const next = handler.resume!(
            game,
            invocation,
            { ...result, token: ack },
            ack,
          );
          if (next.kind === 'reject') throw new Error(next.reason);
          result = next;
        }
        if (result.kind !== 'complete') throw new Error(instruction.name);
        return {
          ...result,
          waits,
          ordered: [...ordered, ...(result.effects ?? [])],
        };
      }
      memory.w16(MAP_DIMENSIONS, 26 | (26 << 8));
      memory.fill(MAP_BUFFER + 0x640, 26 * 26, 0);
      map.resetObstacles();
      memory.fill(UNITS, UNIT_COUNT * UNIT_SIZE, 0);
      for (let i = 0; i < UNIT_COUNT; ++i) game.unit(i).personId = -1;
      for (const [slot, person, x, y] of [
        [0, 0, 1, 1],
        [1, 18, 3, 3],
        [60, 829, 8, 8],
        [61, 200, 9, 9],
        [62, 797, 17, 20],
        [63, 782, 6, 6],
        [64, 800, 5, 6],
        [65, 119, 2, 1],
      ]) {
        const unit = game.unit(slot);
        unit.personId = person;
        unit.kind = slot < 20 ? 0 : 2;
        unit.position = { x, y };
        unit.state = 2;
        unit.hp = 100;
      }
      map.rebuildOccupancy();
      for (const id of [782, 800, 797]) game.setMembership(id, 1);
      for (const id of [1, 19]) game.setMembership(id, 0);
      for (const ev of [4087, 4031, 4094]) variables.setEv(ev, 0);
      memory.w32(0x501bf0, 0);
      game.unit(1).setByte(0x1f, 1);
      dispatch(sections[134].body[1]);
      expect(game.unit(1).byte(0x1f)).toEqual(dispatchReference.display);
      const cameraWaits = dispatch(starting[529]).waits;
      variables.setEv(4087, 1);
      expect(dispatch(starting[529]).waits).toEqual([]);
      variables.setEv(4087, 0);

      const marker = { x: 24, y: 19 };
      expect(dispatch(starting[609]).effects).toEqual([
        { kind: 'battle-map-mark', cell: marker, marker: 0 },
        { kind: 'battle-refresh' },
      ]);
      expect([
        map.rawTerrainAt(marker),
        0,
        [...memory.slice(0x4b3d21, 5)],
      ]).toEqual(dispatchReference.mark);
      expect(dispatch(sections[101].body[251]).effects).toEqual([
        { kind: 'battle-map-mark', cell: marker, marker: null },
        { kind: 'audio', channel: 'se', id: 0x12 },
        { kind: 'battle-refresh' },
      ]);
      expect([
        map.rawTerrainAt(marker),
        false,
        [...memory.slice(0x4b3d21, 5)],
      ]).toEqual(dispatchReference.revert);

      for (const id of [0, 119]) {
        const person = game.person(id);
        person.classId = 0;
        memory.fill(person.address + 0x2e, 9, 0xff);
      }
      const loose = sections[0].body[1577].cond!;
      const strict = readBattle('S_014').scenes[1].sections[14].conditions[1];
      const adjacent = [
        dispatch(loose, 'S_106', 'if-condition').test,
        dispatch(strict, 'S_014', 'section-condition').test,
      ];
      game.unit(65).position = { x: 2, y: 2 };
      adjacent.push(dispatch(strict, 'S_014', 'section-condition').test);
      expect(adjacent).toEqual(dispatchReference.adjacent);

      const mover = game.unit(62);
      mover.ai = 5;
      mover.flags = 0x2b;
      mover.point = { x: 3, y: 4 };
      mover.target = 61;
      const walk = dispatch(starting[418]);
      expect(walk.waits).toEqual([
        { kind: 'battle-camera', cell: { x: 17, y: 20 } },
        {
          kind: 'battle-walk',
          slot: 62,
          path: [
            { cell: { x: 18, y: 20 }, facing: 1 },
            { cell: { x: 19, y: 20 }, facing: 1 },
          ],
        },
      ]);
      expect(walk.effects).toEqual([{ kind: 'battle-refresh' }]);
      expect([...cameraWaits, walk.waits[0]]).toEqual(
        dispatchReference.camera.map(([x, y]: [number, number]) => ({
          kind: 'battle-camera',
          cell: { x, y },
        })),
      );
      expect([
        mover.position.x,
        mover.position.y,
        mover.facing,
        mover.ai,
        mover.flags,
        mover.point.x,
        mover.point.y,
        mover.target,
        memory.r16(CURRENT_PERSON),
        memory.r8(0x500ac0),
        memory.r8(0x501bf9),
        memory.r8(0x500c48),
      ]).toEqual(dispatchReference.move);

      const leveledPerson = game.person(835);
      leveledPerson.level = 96;
      leveledPerson.exp = 8;
      dispatch(sections[76].body[11]);
      expect([...memory.slice(leveledPerson.address + 0x11, 0x10)]).toEqual(
        dispatchReference.level,
      );
      game.resetSortie();
      memory.w32(SORTIE_RING, 15);
      memory.w32(SORTIE_RING + 4, 15);
      const prepare = readBattle('S_090').scenes[0].sections[0].body[1];
      expect(dispatch(prepare, 'S_090').waits).toEqual([]);
      expect([
        game.sortieMax,
        memory.r16(SORTIE_LIST),
        memory.r16(SORTIE_LIST + 2),
        memory.r16(SORTIE_LIST + 4),
        memory.r32(SORTIE_RING),
        memory.r32(SORTIE_RING + 4),
      ]).toEqual(dispatchReference.sortie);
      const enemy = game.unit(63);
      enemy.flags = 0x80;
      dispatch(sections[0].body[1596]);
      expect([enemy.ai, enemy.target, enemy.flags]).toEqual(
        dispatchReference.ai,
      );
      dispatch(sections[101].body[363]);
      expect([enemy.ai, enemy.target, enemy.flags, game.unit(64).ai]).toEqual(
        dispatchReference.ai_area,
      );

      function sample(
        scenario: string,
        scene: number,
        section: number,
        index: number,
        block: 'body' | 'conditions' = 'body',
      ) {
        return dispatch(
          readBattle(scenario).scenes[scene].sections[section][block][index],
          scenario,
          block === 'body' ? 'body' : 'section-condition',
        );
      }
      const lateReference = dispatchReference.late;
      const bytes = (address: number, size: number) =>
        Array.from(memory.slice(address, size));
      const authoredPose = readBattle('S_000').scenes[0].sections[0].body[109];
      expect(authoredPose.args).toEqual([474, 6, 0, 1]);
      const poseUnit = game.unit(66);
      const savedPoseUnit = memory.slice(poseUnit.address, UNIT_SIZE);
      poseUnit.personId = 474;
      poseUnit.state = 2;
      poseUnit.position = { x: 4, y: 7 };
      poseUnit.facing = 3;
      const pose = {
        kind: 'battle-unit-pose',
        slot: 66,
        facing: 3,
        action: 6,
        focus: { x: 4, y: 7 },
        preTicks: 0,
        postTicks: 8,
      };
      expect(dispatch(authoredPose, 'S_000').ordered).toEqual([pose]);
      expect(sample('S_000', 0, 0, 110).waits).toEqual([
        { ...pose, action: 0, postTicks: 0 },
      ]);
      variables.setEv(4087, 1);
      const scriptedPose = (args: number[]) =>
        dispatch({ ...authoredPose, args }, 'S_000').waits;
      expect(scriptedPose([0x404 + 66, 0x010b, 0xffff, 0xffff])).toEqual([
        { ...pose, action: 11, focus: undefined, postTicks: 0 },
      ]);
      expect(scriptedPose([474, 6, 0xffff, 0xffff])).toEqual([
        { ...pose, focus: undefined, preTicks: 8 },
      ]);
      expect(scriptedPose([474, 0xffff, 1, 1])).toEqual([]);
      variables.setEv(4087, 0);
      poseUnit.state = 3;
      expect(dispatch(authoredPose, 'S_000').waits).toEqual([]);
      memory.write(poseUnit.address, savedPoseUnit);
      expect(sample('S_000', 1, 5, 154).waits).toEqual([
        { kind: 'battle-start' },
      ]);
      map.resetObstacles();
      variables.setEv(4050, 0x12340508);
      expect(sample('S_002', 0, 0, 32).effects).toEqual([
        {
          kind: 'battle-map-mark',
          cell: { x: 5, y: 8 },
          marker: null,
          patch: 188,
        },
        {
          kind: 'battle-map-mark',
          cell: { x: 6, y: 8 },
          marker: null,
          patch: 188,
        },
        {
          kind: 'battle-map-mark',
          cell: { x: 5, y: 9 },
          marker: null,
          patch: 188,
        },
        {
          kind: 'battle-map-mark',
          cell: { x: 6, y: 9 },
          marker: null,
          patch: 188,
        },
        { kind: 'battle-refresh' },
      ]);
      expect([
        variables.ev(4050),
        bytes(0x4b3d21, 20),
        [
          [188, 5, 8],
          [188, 6, 8],
          [188, 5, 9],
          [188, 6, 9],
        ],
      ]).toEqual(lateReference.terrain);
      sample('S_002', 1, 1, 52);
      expect([map.rawTerrainAt({ x: 6, y: 9 }), bytes(0x4b3d30, 5)]).toEqual(
        lateReference.revert,
      );
      const mine = { x: 9, y: 7 };
      const [mineEffect] = sample('S_035', 0, 0, 50).effects ?? [];
      expect([
        map.rawTerrainAt(mine),
        mineEffect?.kind === 'battle-map-mark' && mineEffect.marker,
        bytes(map.mineAddress(mine), 2),
      ]).toEqual(lateReference.mine);
      const fire = { x: 8, y: 24 };
      variables.setEv(4036, 0);
      const fireEffects = sample('S_027', 0, 0, 599).effects;
      expect(fireEffects).toEqual([
        { kind: 'battle-map-mark', cell: fire, marker: 2 },
        { kind: 'audio', channel: 'se', id: 0x13 },
        { kind: 'battle-refresh' },
      ]);
      const mark = fireEffects?.[0];
      expect([
        map.rawTerrainAt(fire),
        mark?.kind === 'battle-map-mark' && mark.marker,
      ]).toEqual(lateReference.fire);

      const returningUnit = game.unit(1);
      returningUnit.personId = 146;
      const blink = sample('S_000', 1, 5, 132);
      expect(blink.waits).toEqual([
        { kind: 'battle-camera', cell: returningUnit.position },
        { kind: 'battle-unit-blink', slot: 1 },
      ]);
      returningUnit.state = 3;
      map.rebuildOccupancy();
      const missingBlink = sample('S_000', 1, 5, 132);
      expect(missingBlink.waits).toEqual([]);
      expect([
        blink.test,
        [[returningUnit.position.x, returningUnit.position.y]],
        missingBlink.test,
      ]).toEqual(lateReference.blink);
      const deploy = deploymentEntry(0);
      memory.w16(deploy, returningUnit.personId);
      memory.w8(deploy + 8, 0);
      variables.setEv(4095, 0);
      memory.w8(SP + returningUnit.personId, 99);
      const revived = sample('S_000', 1, 9, 11);
      expect(revived.ordered).toEqual([
        { kind: 'audio', channel: 'se', id: 0xf },
        { kind: 'battle-camera', cell: returningUnit.position },
        { kind: 'battle-refresh' },
      ]);
      expect([
        revived.test,
        returningUnit.state,
        returningUnit.position.x,
        returningUnit.position.y,
        returningUnit.facing,
        memory.r8(SP + returningUnit.personId),
        [[returningUnit.position.x, returningUnit.position.y]],
      ]).toEqual(lateReference.revive);

      const relativeMover = game.unit(62);
      relativeMover.personId = 837;
      game.unit(61).personId = 111;
      const relativeMove = sample('S_058', 1, 48, 12);
      expect(relativeMove.ordered.map((effect) => effect.kind)).toEqual([
        'battle-camera',
        'battle-walk',
        'battle-refresh',
      ]);
      const relativeCameras = relativeMove.waits.flatMap((effect) =>
        'cell' in effect && effect.kind === 'battle-camera'
          ? [[effect.cell.x, effect.cell.y]]
          : [],
      );
      expect([
        relativeMove.test,
        relativeMover.position.x,
        relativeMover.position.y,
        relativeMover.facing,
        relativeCameras,
      ]).toEqual(lateReference.relative_move);

      game.unit(0).personId = 6;
      game.unit(65).personId = 121;
      memory.w16(CURRENT_PERSON, 6);
      memory.w8(0x500ac0, 0);
      const comparePair = () => sample('S_014', 1, 20, 1, 'conditions').test;
      memory.w8(0x501bf9, 1);
      memory.w16(0x4927f0, 65);
      memory.w8(0x501bfa, 0);
      const pairs = [comparePair()];
      memory.w8(0x501bfa, 1);
      pairs.push(comparePair());
      memory.w8(0x501bf9, 2);
      memory.w8(0x497af8 + 1, 0);
      memory.w8(0x497af8 + 0xd, 0xff);
      pairs.push(comparePair());
      memory.w16(0x497af8 + 0xd, 65 | 0xff00);
      pairs.push(comparePair());
      expect(pairs).toEqual(lateReference.pairs);

      const animations = [
        ...sample('S_000', 1, 5, 30).waits,
        ...sample('S_066', 0, 0, 169).waits,
      ];
      expect(animations).toEqual([
        {
          kind: 'battle-cell-effect',
          animation: 'mcall',
          id: 5,
          cell: { x: 10, y: 8 },
        },
        { kind: 'battle-camera', cell: { x: 13, y: 14 } },
        {
          kind: 'battle-cell-effect',
          animation: 'meff',
          id: 22,
          cell: { x: 13, y: 14 },
        },
      ]);
      expect(
        animations.map((effect) => {
          if (effect.kind === 'battle-camera')
            return [effect.cell.x, effect.cell.y];
          if (effect.kind !== 'battle-cell-effect')
            throw new Error(effect.kind);
          return effect.animation === 'mcall'
            ? ['mcall', effect.id]
            : ['meff', effect.id, effect.cell.x, effect.cell.y];
        }),
      ).toEqual(lateReference.effects);

      variables.setEv(4054, 700);
      memory.w16(0x510d00, 0x400);
      memory.w8(0x5083fe, 0);
      sample('S_102', 0, 0, 61);
      expect(sample('S_102', 0, 0, 61).changed).toBe(false);
      expect([
        game.person(700).name,
        memory.r8(0x5083fe),
        bytes(0x510d00, 9),
      ]).toEqual(lateReference.name);
      expect(sample('S_028', 1, 25, 118).effects).toEqual([
        { kind: 'battle-pictures' },
      ]);
      expect(bytes(0x507180, 20)).toEqual(lateReference.picture);
      memory.fill(0x507180 + 32 * 19, 32, 0xff);
      sample('S_057', 1, 9, 45);
      expect(bytes(0x507180 + 32 * 19, 32)).toEqual(Array(32).fill(0));

      const aiExempt = game.unit(64);
      for (const candidate of [enemy, aiExempt]) {
        candidate.position = { x: 8, y: 30 };
        candidate.point = { x: 3, y: 4 };
        candidate.setByte(0x20, 0);
        candidate.setByte(0x21, 0);
      }
      enemy.ai = 0;
      aiExempt.ai = 7;
      expect(sample('S_018', 1, 23, 61).effects).toEqual([
        { kind: 'battle-refresh' },
      ]);
      expect([
        enemy.point.x,
        enemy.point.y,
        enemy.byte(0x20),
        enemy.byte(0x21),
        aiExempt.point.x,
        aiExempt.point.y,
      ]).toEqual(lateReference.ai);

      memory.write(0x5076c0, Uint8Array.of(32, 0, 32, 0xff, 0xff));
      sample('S_102', 0, 0, 123);
      sample('S_088', 2, 0, 2);
      expect(bytes(0x5076c0, 5)).toEqual(lateReference.voices);

      const edge = dispatchReference.edge_cases;
      map.resetObstacles();
      const overlapCell = { x: 12, y: 12 };
      map.setTerrain(overlapCell, 4);
      function dispatchMark(x: number, y: number, revert = 0) {
        return dispatch({
          op: 0x21,
          name: 'map_mark',
          off: 0,
          args: [x, y, revert],
        });
      }
      function obstacle(type: number, revert = 0) {
        return dispatch({
          op: 0x58,
          name: 'op_58',
          off: 0,
          args: [type, revert, 7, overlapCell.x, overlapCell.y, 0, 1],
        });
      }
      dispatchMark(11, 12);
      dispatchMark(overlapCell.x, overlapCell.y);
      obstacle(5);
      dispatchMark(11, 12, 1);
      obstacle(2);
      const overlapping = memory.snapshot();
      expect(map.obstacleArtwork()).toEqual({
        patches: [{ cell: overlapCell, patch: 2 }],
        markers: [{ cell: overlapCell, marker: 2 }],
      });
      const observeMark = () => [
        map.rawTerrainAt(overlapCell),
        map.markerAt(overlapCell) ?? null,
        bytes(0x4b3d21, 15),
      ];
      const overlap = [observeMark()];
      for (let index = 0; index < 3; ++index) {
        const removal =
          index === 1
            ? obstacle(5, 1)
            : dispatchMark(overlapCell.x, overlapCell.y, 1);
        expect(removal.effects?.[0]).toEqual({
          kind: 'battle-map-mark',
          cell: overlapCell,
          marker: null,
          ...(index === 1 ? { removedPatch: 2 } : {}),
        });
        expect(map.obstacleArtwork()).toEqual({
          patches: index === 0 ? [{ cell: overlapCell, patch: 2 }] : [],
          markers: [],
        });
        overlap.push(observeMark());
      }
      expect(overlap).toEqual(edge.overlap);
      expect(dispatchMark(overlapCell.x, overlapCell.y, 1).effects).toEqual([
        { kind: 'battle-refresh' },
      ]);
      memory.restore(overlapping);
      expect(map.obstacleArtwork()).toEqual({
        patches: [{ cell: overlapCell, patch: 2 }],
        markers: [{ cell: overlapCell, marker: 2 }],
      });
      dispatchMark(overlapCell.x, overlapCell.y, 1);
      expect(observeMark()).toEqual(edge.overlap[1]);
      dispatchMark(overlapCell.x, overlapCell.y, 1);
      dispatchMark(overlapCell.x, overlapCell.y, 1);

      const scripted = game.unit(0);
      scripted.position = { x: 1, y: 12 };
      scripted.hp = 100;
      scripted.flags = 0x2b;
      scripted.ai = 5;
      scripted.point = { x: 3, y: 4 };
      scripted.target = 61;
      const watchedMine = { x: 3, y: 12 };
      dispatchMark(watchedMine.x, watchedMine.y);
      map.placeObstacle(watchedMine, 0, 0xcd);
      const mineAddress = map.mineAddress(watchedMine);
      memory.w16(mineAddress, 208 | (2 << 8));
      function move(
        x: number,
        y: number,
        facing: number,
        observe?: (effect: CommonEffect) => void,
      ) {
        return dispatch(
          {
            op: 0x32,
            name: 'actor_move',
            off: 0,
            args: [1, 0, 0, x, y, facing],
          },
          'S_106',
          'body',
          observe,
        );
      }
      const mineWaits: unknown[][] = [];
      const mineMove = move(5, 12, 3, (effect) => {
        if (
          effect.kind !== 'battle-camera' &&
          effect.kind !== 'battle-cell-effect'
        )
          return;
        mineWaits.push([
          effect.kind === 'battle-camera' ? 'camera' : 'meff',
          effect.cell.x,
          effect.cell.y,
          scripted.position.x,
          scripted.position.y,
          scripted.hp,
          scripted.flags,
          memory.r16(mineAddress),
          memory.r8(0x500c48),
        ]);
      });
      expect(mineMove.ordered).toEqual([
        { kind: 'battle-camera', cell: { x: 1, y: 12 } },
        {
          kind: 'battle-walk',
          slot: 0,
          path: [
            { cell: { x: 2, y: 12 }, facing: 1 },
            { cell: watchedMine, facing: 1 },
          ],
        },
        { kind: 'battle-refresh' },
        { kind: 'battle-camera', cell: watchedMine },
        { kind: 'battle-map-mark', cell: watchedMine, marker: null },
        { kind: 'audio', channel: 'se', id: 0x3a },
        {
          kind: 'battle-cell-effect',
          cell: watchedMine,
          animation: 'meff',
          id: 0x3a,
        },
        { kind: 'battle-refresh' },
      ]);
      expect(mineWaits).toEqual(edge.mine_waits);
      expect([
        scripted.position.x,
        scripted.position.y,
        scripted.hp,
        scripted.facing,
        scripted.flags,
        scripted.ai,
        scripted.point.x,
        scripted.point.y,
        scripted.target,
        memory.r16(mineAddress),
        memory.r8(0x500c48),
      ]).toEqual(edge.mine_move);
      expect([
        map.rawTerrainAt(watchedMine),
        map.markerAt(watchedMine) ?? null,
        bytes(0x4b3d21, 10),
      ]).toEqual(edge.mine_terrain);

      game.unit(60).position = { x: 5, y: 14 };
      scripted.position = { x: 1, y: 14 };
      move(5, 14, 0xffff);
      expect([
        scripted.position.x,
        scripted.position.y,
        scripted.facing,
      ]).toEqual(edge.occupied);
      scripted.position = { x: 1, y: 14 };
      for (const wall of [
        { x: 1, y: 13 },
        { x: 2, y: 14 },
        { x: 1, y: 15 },
        { x: 0, y: 14 },
      ])
        map.setTerrain(wall, edge.wall);
      expect(move(5, 14, 2).waits).toEqual([]);
      expect([
        scripted.position.x,
        scripted.position.y,
        scripted.facing,
      ]).toEqual(edge.unreachable);
      game.unit(60).position = { x: 5, y: 15 };
      map.setTerrain({ x: 2, y: 14 }, map.rawTerrainAt(scripted.position));
      for (const wall of [
        { x: 2, y: 13 },
        { x: 3, y: 14 },
        { x: 2, y: 15 },
      ])
        map.setTerrain(wall, edge.wall);
      move(5, 14, 0xffff);
      expect(edge.unreachable_fallback).toEqual([2, 14, 1]);
      expect([
        scripted.position.x,
        scripted.position.y,
        scripted.facing,
      ]).toEqual(edge.unreachable_fallback);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);
