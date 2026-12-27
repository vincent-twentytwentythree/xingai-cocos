extends Node

class OpeningVM extends EexVM:
	var steps: Array[int] = []

	func _call(ins: Dictionary) -> Variant:
		if int(ins["op"]) in [0x08, 0x0b, 0x19, 0x38, 0x3e, 0x4c, 0x4d, 0x52, 0x77, 0x78]:
			steps.append(int(ins["probe_pc"]))
		return await super._call(ins)

class ProbeView extends BattleView:
	var camera_calls: Array
	var patch_calls: Array = []
	var tracked_mover: BUnit
	var tracked_mine: Vector2i
	var walk_observations: Array = []
	func _draw_overlay() -> void:
		pass

	func center_on(cell: Vector2i, _animate := true) -> void:
		camera_calls.append([cell.x, cell.y])
		record_walk("camera", cell)

	func record_walk(kind: String, cell: Vector2i) -> void:
		if tracked_mover == null:
			return
		walk_observations.append([kind, cell.x, cell.y, tracked_mover.pos.x, tracked_mover.pos.y,
			tracked_mover.hp, tracked_mover.flags, Mem.r16(Mines.rec_addr(tracked_mine)), Mem.r8(Rules.WALKED)])

	func add_patch(entry: int, cell: Vector2i) -> Node:
		patch_calls.append([entry, cell.x, cell.y])
		return null

class Stage extends BattleStage:
	var unit_refreshes := 0
	var strategy_moves: Array
	var real_scripted_move := false
	var ai_attacks := []
	var ai_strategies := []

	func _ready() -> void:
		Effects.battle = self
		view = ProbeView.new()
		add_child(view)
		hud = BattleHUD.new()
		add_child(hud)
		for slot in Mem.UNIT_SLOTS:
			units.append(BUnit.at(slot))

	func refresh_units() -> void:
		unit_refreshes += 1

	func refresh_pictures() -> void:
		pass

	func ai_preview(_u: BUnit, mode: int, t: int, s: int) -> void:
		if mode == 1:
			ai_attacks.append(t)
		if mode == 2:
			ai_strategies.append([s, t])

	func _battle_seed() -> int:
		return 123456

	func ui_message(_style: int, _text: String) -> void:
		pass

	func op_dialog(_ins: Dictionary) -> void:
		pass

	func op_unit_status(_ins: Dictionary) -> void:
		pass

	func op_battle_goal_text(ins: Dictionary) -> void:
		goal_text = sarg(ins, 0)

	func op_ui_5a(_ins: Dictionary) -> void:
		pass

	func wait(_seconds: float) -> void:
		pass

	func result_panel(_u: BUnit, _kind: int, _hp: int, _mp: int, _exp: int, _wexp: int, _aexp: int, _long_wait := false) -> void:
		pass

	func scripted_move(u: BUnit, goal: Vector2i, d: int) -> void:
		if real_scripted_move:
			await super.scripted_move(u, goal, d)
			return
		strategy_moves.append(["scripted", u.slot, goal.x, goal.y, d])

class RollbackInput extends BattleInput:
	var moved: Array

	func _click() -> Array:
		return [Vector2i(4, 3), MOUSE_BUTTON_LEFT]

	func command_menu(u: BUnit, _enabled: Array) -> int:
		moved = turn_state(u)
		return 0xff

	static func turn_state(u: BUnit) -> Array:
		return [u.pos.x, u.pos.y, u.dir, u.flags, Mem.r8(Rules.WALKED),
			Mem.r8(BattleStage.LAST_ACTION), Rules.slot_at(Vector2i(3, 3)),
			Rules.slot_at(Vector2i(4, 3))]

class StrategyInput extends BattleInput:
	var calls: Array
	var accept := true

	func move_select(u: BUnit, codes: Array, mp: int, mode: int) -> bool:
		calls.append(["move", u.slot, codes, mp, mode, Mem.r8(Rules.FORCED_MOVE)])
		if mp == 0xff and accept:
			u.pos = Vector2i(2, 3)
			u.flags |= 4
		return accept

	func pick_target(u: BUnit, codes: Array, mode: int, _s := -1, _item_mode := 0) -> int:
		calls.append(["attack", u.slot, codes, mode, Mem.r32(Rules.SEED)])
		return 60 if accept and st.units[60].hp > 0 else 0xff

class StrategyProbe extends BattleStrategy:
	func _look(_cell: Vector2i) -> void:
		pass

	func _msg(_text: String) -> void:
		pass

	func _ticks(_n: int) -> void:
		pass

	func _meff(_n: int, _cells: Array, _with_hit: bool, _numbers := true) -> bool:
		return true

	func _se(_n: int) -> void:
		pass

class CellEffectProbe extends BattleStrategy:
	func _on_screen(_cell: Vector2i) -> bool:
		return true

	func _meff(n: int, cells: Array, _with_hit: bool, _numbers := true) -> bool:
		var cell: Vector2i = cells[0]
		var view := st.view as ProbeView
		view.camera_calls.append(["meff", n, cell.x, cell.y])
		view.record_walk("meff", cell)
		return true

	func _mcall(n: int, _point: Vector2) -> void:
		(st.view as ProbeView).camera_calls.append(["mcall", n % 100])

class BattleMainProbe extends RefCounted:
	var stage: BattleStage

class StrikeProbe extends BattleActions:
	func _panel(_u: BUnit, _kind: int, _hp: int, _mp: int, _e: int, _w: int, _ae: int) -> void:
		pass

	func auto_use(_u: BUnit, _attacker: BUnit = null) -> void:
		pass

	func _knock_back(_t: BUnit, _a: BUnit) -> bool:
		return false

class ExchangeProbe extends BattleActions:
	var strikes := []

	func _panel(_u: BUnit, _kind: int, _hp: int, _mp: int, _e: int, _w: int, _ae: int) -> void:
		pass

	func _apply(c: Combat) -> void:
		var mode := 2 if Mem.r8(STRIKES) != 0 else (1 if Mem.r32(Rules.COUNTER_DEPTH) != 0 else 0)
		for i in c.targets.size():
			strikes.append([c.a.slot, c.targets[i].slot, mode, c.dmg[i], c.raw[i], c.mp[i]])
		await super._apply(c)

func reward_state(u: BUnit) -> Array:
	var p := u.person
	var store := BattleStage.merit_store(u.pid)
	return [p.level, p.exp, p.kills, Array(Mem.slice(p.base + 0x2e, 6)),
		Array(Mem.slice(store, 10)) if store >= 0 else [],
		Array(Mem.slice(p.base + 0x11, 21)), Mem.r8(u.addr + 0x24)]

func item_fixtures(stage: Stage, baseline: Dictionary) -> Array:
	var out := []
	var probe := ExchangeProbe.new(stage)
	stage.strategy = StrategyProbe.new(stage)
	stage.actions = probe
	for fixture in [[190, 0], [192, 0], [193, 0], [195, 0], [161, 0], [166, 0], [160, 0],
			[167, 0], [168, 0], [169, 0], [170, 0], [174, 0], [200, 1], [202, 1],
			[190, 2], [190, 3], [190, 4], [190, 5], [190, 6], [208, 1], [168, 7], [109, 0], [205, 1], [206, 1], [207, 1]]:
		Mem.restore(baseline)
		var a: BUnit = stage.units[0]
		var d: BUnit = stage.units[60]
		var id: int = fixture[0]
		var mode: int = fixture[1]
		var t := d if mode in [1, 5] else a
		if mode != 7:
			a.pid = 0
			a.person.army = 0
			a.person.cls = 0
		a.person.level = 15
		a.person.exp = 92
		a.hp = 1 if mode != 6 else a.max_hp()
		a.mp = 1
		a.person.sp = 200
		a.status = 0
		a.inflict(BUnit.ST_POISON)
		d.hp = 80
		Mem.w8(0x493a50 + id, 0 if mode in [3, 4, 5] else 2)
		Mem.set_ev(4035, 1 if mode == 4 else 0)
		Mem.set_ev(4074, 0)
		Mem.set_ev(4093, 1)
		Mem.set_ev(4094, 0)
		Mem.w32(Rules.SEED, 123456)
		var cell := d.pos if id not in [205, 208] else (a.pos + Vector2i(1, 0) if id == 205 else Vector2i(2, 3))
		stage.view.marks.clear()
		stage.terrain_changes.clear()
		if id == 208:
			stage.view.set_terrain(cell, 0)
		if id in [205, 206, 207]:
			var owner := 2 if id == 205 else 0
			var mine := 220 if id == 207 else 208
			var kind := 0xcd if owner == 2 else (Mines.kind_of(mine) - 0x37) & 0xff
			stage.place_obstacle(cell, stage.view.terrain_at(cell), kind, true, true)
			Mem.w16(Mines.rec_addr(cell), mine | (owner << 8))
		var used := false
		var usable := probe.item_usable(id, t)
		if mode in [0, 7]:
			used = await probe.use_item(a, id, t)
		elif mode == 1:
			used = await probe.use_item_at(a, id, cell)
		else:
			personal_skill(0x6c, t.pid, id)
			await probe.auto_use(t, a)
		out.append({"case": fixture, "used": used, "usable": usable,
			"bag": BattleActions.bag_count(id), "context": Array(Mem.slice(BattleActions.ITEM_CTX, 4)),
			"units": [a, d].map(func(u): return [u.hp, u.mp, u.status, u.person.sp, u.buff(0), u.dir, u.person.cls]),
			"rewards": [a, d].map(reward_state), "seed": Mem.r32(Rules.SEED),
			"mine": [Mem.r16(Mines.rec_addr(cell)), BattleActions.bag_count(208)],
			"learn": Array(Mem.slice(Effects.LEARN, 4))})
	stage.view.marks.clear()
	return out

func exchange_fixtures(stage: Stage, baseline: Dictionary) -> Array:
	var cases := [
		{"name": "counter"},
		{"name": "auto-item", "rewardTest": true, "effects": [[0x6c, 0, 190], [0x6c, 60, 190]],
			"fixed": 60, "attackerHp": 130},

		{"name": "counter-suppressed", "effects": [[0x26, 0, 1]]},
		{"name": "counter-confused", "status": 0x30},
		{"name": "counter-out-of-range", "x": 5},
		{"name": "counter-depth-two", "effects": [[0x25, 0, 1], [0x35, 60, 1]], "attackerHp": 800},
		{"name": "double-accumulator", "charge": true},
		{"name": "double-deck", "deck": true, "effects": [[0x26, 0, 1]]},
		{"name": "double-defense", "effects": [[0x35, 0, 1], [0x31, 60, 1]]},
		{"name": "preemption", "effects": [[0x1a, 60, 1]]},
		{"name": "lead-kill", "hp": 1, "effects": [[0x18, 0, 1]]},
		{"name": "fervent", "effects": [[0x17, 0, 1], [0x26, 0, 1]]},
		{"name": "pierce", "area": 4},
		{"name": "transfer", "effects": [[0x57, 60, 20]], "fixed": 40},
		{"name": "knock-back", "effects": [[0x61, 0, 1]]},
		{"name": "drain-reflect-gold", "effects": [[0x13, 60, 25], [0x14, 0, 50], [0x15, 0, 1], [0x26, 0, 1], [0x57, 60, 0]],
			"attackerHp": 100, "fixed": 40},
		{"name": "sealed-pursuit", "effects": [[0x5d, 0, 1]], "sealed": true},
		{"name": "new-confusion", "effects": [[0xf, 0, 100]]},
		{"name": "support", "effects": [[0x3b, 20, 1]]},
	]
	var out := []
	Game.autoplay = true
	for example in cases:
		Mem.restore(baseline)
		var a: BUnit = stage.units[0]
		var d: BUnit = stage.units[60]
		var e: BUnit = stage.units[61]
		var b: BUnit = stage.units[20]
		var selected := [a, d, e, b]
		if example.get("rewardTest", false):
			a.pid = 0
			a.person.army = 0
			a.person.exp = 98
			Mem.w8(a.person.base + 2, 0x1f)
			Mem.w8(a.person.base + 0x30, 98)
			Mem.w8(a.person.base + 0x33, 96)
			Mem.w16(BattleStage.merit_store(a.pid), 500)
		Mem.w8(0x493a50 + 190, 2)
		Mem.set_ev(4035, 0)
		for u in stage.units:
			if u.slot not in [0, 20, 60, 61] and u.state == 2:
				u.state = 1
		a.pos = Vector2i(3, 3)
		d.pos = Vector2i(example.get("x", 4), 3)
		e.pos = Vector2i(3, 4) if not example.has("area") else Vector2i(5, 3)
		b.pos = Vector2i(4, 2)
		# Keep the empty cell behind the primary open for the breakthrough case.
		for u in selected:
			u.state = 2
			u.hp = 200
			u.status = 0
			u.ai = 7
			u.dir = 2
			Mem.w8(0x508a00 + u.slot, 0)
			Mem.fill(Rules.ACC + 4 * u.slot, 4, 0)
			Mem.w8(0x407881 + u.cls(), 0)
		for y in range(2, 5):
			for x in range(2, 6):
				stage.view.set_terrain(Vector2i(x, y), 0)
		stage._rebuild_grid()
		a.hp = example.get("attackerHp", 250)
		if example.get("sealed", false):
			a.status = 0xc
		d.hp = example.get("hp", 200)
		d.status = example.get("status", 0)
		if example.has("area"):
			Mem.w8(0x407881 + a.cls(), example["area"])
		for effect in example.get("effects", []):
			personal_skill(effect[0], stage.units[effect[1]].pid, effect[2])
		if example.has("fixed"):
			personal_skill(0x16, a.pid, example["fixed"])
			Mem.w8(0x4cb6bf, 1)
		Mem.w32(Rules.SEED, 123456)
		Mem.w32(Rules.COUNTER_DEPTH, 0)
		Mem.w32(BattleActions.PRIMARY_DMG, 0)
		Mem.w8(BattleActions.COUNTER_FLAG, 0)
		Mem.w8(Rules.ITEM_MODE, 0)
		Mem.w8(Rules.WALKED, 0)
		Mem.w16(Rules.VTILE, 0xffff)
		Rules.set_attack_mode(0)
		Mem.set_ev(4077, 2)
		Mem.set_ev(4074, 1 if example.get("rewardTest", false) else 0)
		Mem.set_ev(4087, 0)
		Mem.set_ev(4018, 1 if example.get("charge", false) else 2)
		if example.get("charge", false):
			Mem.w8(Rules.ACC + a.slot * 4, 99)
		if example.get("deck", false):
			Mem.set_ev(4077, 0)
			Mem.w8(Rules.DECK_CUR, 51)
			Mem.w8(Rules.DECKS + 51, 100)
			Mem.w8(Rules.DECKS, 1)
			Mem.w8(Rules.DECKS + 1, 100)
			Mem.w8(Rules.DECKS + 2, 1)
		Mem.w8(0x501a76, 0)
		var probe := ExchangeProbe.new(stage)
		await probe.attack(a, d)
		var units := []
		for u in selected:
			units.append([u.hp, u.mp, u.status, u.dir, u.pos.x, u.pos.y, u.state,
				Mem.r8(Rules.HITS + u.slot), Mem.r8(Rules.ACC + u.slot * 4)])
		out.append({"case": example, "strikes": probe.strikes, "units": units,
			"random": Mem.r32(Rules.SEED), "counter": Mem.r8(BattleActions.COUNTER_FLAG),
			"depth": Mem.r32(Rules.COUNTER_DEPTH), "strikeCount": Mem.r8(BattleActions.STRIKES),
			"deck": Mem.r8(Rules.DECK_CUR), "gold": Game.gold, "rewards": selected.map(reward_state), "bag": BattleActions.bag_count(190)})
	return out

func strategy_fixtures(stage: Stage, baseline: Dictionary) -> Dictionary:
	Mem.restore(baseline)
	var caster: BUnit = stage.units[0]
	var enemy: BUnit = stage.units[60]
	var strategy := BattleStrategy.new(stage)
	var rows := []
	for id in 144:
		var extension := []
		for index in 10:
			extension.append(Rules.mg(index, id))
		var targets := []
		for center in [caster.pos, enemy.pos]:
			targets.append(strategy.targets_for(id, caster, center).map(func(unit): return unit.slot))
		var pick := strategy.pick_mode(id)
		var has_picker := pick == 0 or not Rules.collect(caster, caster.pos,
			[Rules.strat_range(caster, id), 0xff, 0xff, 0xff], 0 if pick == 2 else 1).is_empty()
		rows.append({
			"record": Game.strategy(id),
			"extension": extension,
			"pick": pick,
			"picker": has_picker,
			"range": Rules.strat_range(caster, id),
			"area": Rules.strat_area(caster, id),
			"mp": Rules.mp_cost(caster, id),
			"menu": Rules.can_cast(caster, id),
			"situation": Rules.situation(id, caster) == "",
			"targets": targets,
			"rates": [Rules.strat_hit_rate(caster, enemy, id), Rules.strat_hit_rate(caster, caster, id),
				Rules.strat_hit_rate(enemy, caster, id)],
		})
	var known := Rules.known_strategies(caster)
	var ai := Rules.known_strategies(enemy, false).filter(func(id): return enemy.mp >= int(Rules.strat(id).mp))
	var rolls := []
	for example in [[12, 2, 0], [31, 0, 0], [53, 2, 1], [0, 2, 1]]:
		Mem.set_ev(4018, example[2])
		Mem.set_ev(4077, example[1])
		Mem.set_ev(4087, 0)
		Mem.w8(Rules.STRAT_CTX + 0xc, enemy.slot)
		Mem.w32(Rules.SEED, 123456)
		Mem.w8(Rules.ACC + enemy.slot * 4 + 3, 80)
		Mem.w8(Rules.DECK_CUR, 51)
		Mem.w8(Rules.DECKS + 51, 100)
		var hit := Rules.strat_hit_test(caster, enemy, example[0])
		rolls.append([hit, Mem.r32(Rules.SEED), Mem.r8(Rules.DECK_CUR), Mem.r8(Rules.ACC + enemy.slot * 4 + 3)])
	Mem.restore(baseline)
	Mem.set_ev(4087, 0)
	Mem.w8(Rules.B + 0x11, 0)
	Mem.w8(Rules.B + 4, 2)
	Mem.w8(0x48e100 + 2, 2)
	Mem.w8(0x501ae1, 9)
	Game.gold = 999
	caster.hp = 2
	caster.mp = 3
	var context := [Rules.situation(0, caster) == "", Rules.situation(86, caster) == "",
		Rules.situation(94, caster) == "", Rules.situation(95, caster) == "",
		Rules.can_cast(caster, 0)]
	personal_skill(0x2e, caster.pid, 50)
	personal_skill(0x5c, caster.pid, 2)
	personal_skill(0xa8, caster.pid, 2)
	personal_skill(0x2a, caster.pid, 1)
	Game.gold = 1000
	context.append_array([Rules.situation(0, caster) == "", Rules.situation(94, caster) == "",
		Rules.situation(95, caster) == "", Rules.mp_cost(caster, 0),
		Rules.can_cast(caster, 0), Rules.strat_range(caster, 2), Rules.strat_area(caster, 2)])
	caster.status = 4
	Mem.w8(0x501ae1, 10)
	context.append_array([Rules.can_cast(caster, 0), Rules.situation(95, caster) == ""])
	return {"rows": rows, "known": known, "ai": ai, "rolls": rolls, "context": context}

func strategy_cast_fixtures(stage: Stage, baseline: Dictionary) -> Array:
	var out := []
	var previous := stage.actions
	var previous_view := stage.view
	var previous_input := stage.input
	var previous_autoplay := Game.autoplay
	stage.actions = StrikeProbe.new(stage)
	for fixture in [[12, 60], [12, 60, 11], [15, 60], [34, 60], [44, 60], [54, 60], [55, 20], [60, 20], [65, 20], [76, 20], [84, 0], [86, 0], [136, 0], [5, 60], [16, 0], [94, -1], [95, -1], [142, 0], [143, 0], [15, 60, 1], [65, 20, 2], [44, 60, 3],
			[33, 60, 4], [33, 60, 5], [33, 60, 6], [52, 60], [52, 60, 12],
			[74, 0, 4], [74, 0, 5], [75, 0, 4], [75, 0, 5], [77, 20, 4], [77, 20, 5], [77, 20, 7],
			[78, 0], [79, 0], [80, 0], [81, 0], [82, 0], [87, 0], [88, 0], [90, 0], [91, 0], [92, 0], [93, 0],
			[96, 0], [97, 0], [96, 0, 8], [97, 0, 9], [97, 0, 10]]:
		Mem.restore(baseline)
		var caster: BUnit = stage.units[0]
		var watched: Array[int] = [0, 20, 60, 61, 62]
		var positions := [Vector2i(3, 3), Vector2i(3, 2), Vector2i(4, 3), Vector2i(4, 4), Vector2i(4, 2)]
		for unit in stage.units:
			unit.state = 0
		Mem.w16(Mem.MAP_WH, 8 | (8 << 8))
		Mem.fill(Mem.MAP_BUF + 0x640, 64, 0)
		Mem.fill(Mem.MAP_BUF + 0xc80, 0x640, 0xff)
		Mem.w8(0x420acc, 15)
		for i in watched.size():
			var unit: BUnit = stage.units[watched[i]]
			assert(unit.pid >= 0)
			unit.pos = positions[i]
			unit.state = 2
			unit.flags = 6 if i == 1 else 0
			unit.hp = mini(unit.max_hp(), 140)
			unit.mp = 30
			unit.status = 0
		caster.ai = 7
		caster.mp = 110 if fixture[0] == 16 else (50 if fixture[0] >= 94 else 35)
		if fixture[0] >= 142:
			personal_skill(0x50, caster.pid, 0x80)
		var mode: int = fixture[2] if fixture.size() > 2 else 0
		stage.input = null
		Game.autoplay = previous_autoplay
		var calls := []
		stage.strategy_moves = calls
		if mode in [4, 5, 7]:
			Game.autoplay = false
			var controller := StrategyInput.new(stage)
			controller.calls = calls
			controller.accept = mode != 5
			stage.input = controller
		if fixture[0] == 77:
			stage.units[20].ai = 7
			stage.units[62].pos = Vector2i(5, 2)
			stage.units[60].pos = Vector2i(4, 2)
			if mode != 7:
				stage.units[20].flags = 4
		if fixture[0] == 33 and mode == 6:
			caster.ai = 1
			stage.units[60].hp = 1
		if mode == 8:
			caster.kind = 2
		if mode in [9, 10]:
			var pid := 0x300 | Rules.mg(Rules.MG_HURT, fixture[0])
			Mem.w16(stage._entry(21), pid)
			stage.units[21].pid = pid
			stage.units[21].state = 3
			Mem.set_ev(4080, 1 if mode == 10 else 0)
		if mode == 11:
			stage.actions = BattleActions.new(stage)
			Game.autoplay = true
			personal_skill(0x6c, stage.units[60].pid, 190)
			Mem.w8(0x493a50 + 190, 2)
			caster.person.exp = 98
		else:
			stage.actions = StrikeProbe.new(stage)
		if mode == 1:
			personal_skill(0x3a, caster.pid, 1)
		if mode == 3:
			personal_skill(0x5e, stage.units[fixture[1]].pid, 13)
		Mem.w8(0x500fcc, 1 if mode == 2 else 0)
		Game.gold = 1200
		stage.view = null if fixture[1] == -1 else previous_view
		stage.units[20].hp = 30
		stage.units[20].mp = 1
		stage.units[20].inflict(BUnit.ST_POISON)
		Mem.set_ev(4087, 0)
		Mem.set_ev(4077, 2)
		Mem.set_ev(4018, 0)
		Mem.w8(0x501a75, 1)
		Mem.w8(Rules.B + 4, 0)
		Mem.w8(Rules.B + 0x11, 0)
		for i in 6:
			Mem.w8(0x48e100 + i, i % 3)
		Mem.w16(Rules.VTILE, 0xffff)
		Mem.w32(Rules.SEED, 2 if fixture[0] == 52 else 123456)
		Mem.fill(Rules.ACC, 1000, 50)
		if fixture[0] == 52:
			stage.units[60].pos = Rules.range_cells(Rules.strat_range(caster, 52), caster.pos)[0]
		var center := Vector2i(2, 3) if fixture[1] == -1 else stage.units[fixture[1]].pos
		var strategy := StrategyProbe.new(stage)
		stage.real_scripted_move = mode == 12
		if stage.real_scripted_move:
			stage.ai = BattleAI.new(stage)
			stage.strategy = strategy
		var performed: bool
		if mode == 2:
			performed = await strategy.cast_at(caster, stage.units[fixture[1]], fixture[0])
		else:
			performed = await strategy.cast(fixture[0], caster, center)
		stage.real_scripted_move = false
		var states := []
		var targets := []
		for slot in watched:
			var u: BUnit = stage.units[slot]
			states.append([u.hp, u.mp, u.flags, u.status, u.pos.x, u.pos.y, Array(Mem.slice(u.addr + 0x18, 6)), Mem.r8(Mem.SP + u.pid), u.state])
		for i in 0xfb:
			var slot := Mem.r8(Rules.STRAT_CTX + 0xd + i)
			if slot == 0xff:
				break
			targets.append([slot, Mem.r8(Rules.STRAT_CTX + 0x401 + i), Mem.r32s(Rules.STRAT_CTX + 0x108 + i * 4)])
		var summons := []
		if fixture[0] in [96, 97]:
			for u in stage.units:
				if u.state != 2 or u.pid != (0x300 | Rules.mg(Rules.MG_HURT, fixture[0])):
					continue
				var e: int = stage._entry(u.slot)
				summons.append([u.slot, u.pid, u.kind, u.dir, u.ai, u.hp, u.mp, u.pos.x, u.pos.y,
					u.person.level, u.person.cls, Array(Mem.slice(e, 16))])
		out.append({"case": fixture, "performed": performed, "states": states, "targets": targets, "summons": summons,
			"rewards": watched.map(func(slot): return reward_state(stage.units[slot])),
			"weather": [stage.weather_level, stage.weather()], "random": Mem.r32(Rules.SEED),
			"accumulators": watched.map(func(slot): return Array(Mem.slice(Rules.ACC + 4 * slot, 4))),
			"lastAction": Mem.r8(BattleStage.LAST_ACTION), "gold": Game.gold,
			"calls": calls, "forced": Mem.r8(Rules.FORCED_MOVE),
			"terrain": [Rules.raw_terrain(Vector2i(2, 3)), Mem.r8(0x501ae1),
				Array(Mem.slice(0x501ae2, 3)), Array(Mem.slice(0x4b3d21, 5))]})
	stage.actions = previous
	stage.view = previous_view
	stage.input = previous_input
	Game.autoplay = previous_autoplay
	return out

func physical_fixtures(stage: Stage, baseline: Dictionary) -> Array:
	var out := []
	var cases := [
		[0, 60, 123456, 0, 0, 0, 2],
		[20, 60, 3, 0, 0, 1, 2],
		[60, 0, 1, 0, 0, 2, 2],
		[60, 0, 15, 0, 0, 0, 2],
		[0, 60, 345, 0, 0, 0, 0],
		[20, 60, 321, 0, 0, 0, 1],
		[60, 0, 1234, 2, 21, 0, 2],
		[20, 60, 15, 0, 0, 0, 2, 0],
	]
	for example in cases:
		Mem.restore(baseline)
		var a: BUnit = stage.units[example[0]]
		var d: BUnit = stage.units[example[1]]
		d.mp = maxi(0, (d.mp & 0xffff) - 2)
		if example.size() > 7:
			d.set_buff(3, example[7])
		Mem.w32(Rules.SEED, example[2])
		Rules.set_attack_mode(example[3], example[4])
		Mem.w8(BattleActions.STRIKES, 1 if example[5] == 2 else 0)
		Mem.w32(Rules.COUNTER_DEPTH, 1 if example[5] == 1 else 0)
		Mem.w16(Rules.VTILE, 0xffff)
		Mem.set_ev(4077, example[6])
		Mem.set_ev(4018, 1 if example[6] == 1 else 0)
		Mem.set_ev(4087, 0)
		Mem.w8(Rules.ACC + d.slot * 4 + 1, 0)
		Mem.w8(Rules.ACC + a.slot * 4 + 2, 99)
		Mem.w8(Rules.DECK_CUR, 51)
		Mem.w8(Rules.DECKS + 51, 100)
		Mem.w8(Rules.DECKS, 100)
		Mem.w8(Rules.DECKS + 1, 1)
		Mem.w32(BattleActions.PRIMARY_DMG, 0)
		Mem.w8(Rules.COMBAT, a.slot)
		var c := BattleActions.Combat.new()
		c.a = a
		c.targets.append(d)
		var probe := StrikeProbe.new(stage)
		var hit := Rules.phys_hit_rate(a, d)
		var crit := Rules.crit_rate(a, d)
		var preview := Rules.calc_damage(a, d, true, example[5])
		var before := d.person.sp
		probe._compute(c)
		await probe._apply(c)
		var state := [d.hp, d.mp, d.status, a.status, d.person.sp - before,
			Mem.r8(Rules.HITS + d.slot), Mem.r32(BattleActions.PRIMARY_DMG)]
		var random := [Mem.r32(Rules.SEED), Mem.r8(Rules.DECK_CUR),
			Mem.r8(Rules.ACC + d.slot * 4 + 1), Mem.r8(Rules.ACC + a.slot * 4 + 2)]
		var heal := BattleActions.new(stage)
		var hp := heal._amount({"type": 0x1a, "value": 0xff}, d)
		var mp := heal._amount({"type": 0x1b, "value": 3}, d)
		d.inflict(BUnit.ST_POISON | BUnit.ST_CONFUSION)
		d.cure(BUnit.ST_CONFUSION)
		out.append({"case": example, "rates": [hit, crit], "preview": preview,
			"strike": [c.dmg[0], c.raw[0], c.mp[0], c.crit], "state": state,
			"random": random, "recovery": [hp, mp, d.status]})
	return out

func ai_fixtures(stage: Stage, baseline: Dictionary) -> Array:
	var examples := [
		{"name": "ally-equal-targets", "actor": 20, "code": 2, "pass": 0,
			"units": [[20, 3, 3], [60, 2, 3], [61, 4, 3]]},
		{"name": "enemy-target-priority", "actor": 60, "code": 2, "pass": 0,
			"units": [[60, 3, 3], [0, 4, 3], [20, 2, 3]], "target": 0},
		{"name": "ally-move-and-attack", "actor": 20, "code": 1, "pass": 0,
			"units": [[20, 3, 3], [60, 6, 3]], "target": 60},
		{"name": "enemy-approach", "actor": 60, "code": 1, "pass": 1,
			"units": [[60, 2, 3], [0, 17, 3]]},
		{"name": "enemy-point-arrival", "actor": 60, "code": 4, "pass": 1,
			"units": [[60, 2, 3], [0, 5, 3]], "point": [4, 3]},
		{"name": "ally-heal", "actor": 20, "code": 2, "pass": 0,
			"units": [[20, 3, 3], [0, 4, 3], [60, 3, 4]], "spell": 55, "wounded": 0},
		{"name": "enemy-spell", "actor": 60, "code": 2, "pass": 0,
			"units": [[60, 3, 3], [0, 5, 3], [20, 3, 5]], "spell": 12, "target": 20},
		{"name": "ally-sealed-healer", "actor": 20, "code": 2, "pass": 1,
			"units": [[20, 3, 3], [0, 4, 3]], "spell": 55, "wounded": 0, "sealed": true},
		{"name": "ally-move-to-heal", "actor": 20, "code": 1, "pass": 0,
			"units": [[20, 3, 3], [0, 8, 3], [60, 3, 4]], "spell": 55, "wounded": 0, "target": 0},
		{"name": "enemy-cure", "actor": 60, "code": 2, "pass": 0,
			"units": [[60, 3, 3], [61, 4, 3], [0, 3, 4]], "spell": 63, "poisoned": 61, "target": 61},
	]
	for family in range(1, 11):
		examples.append({"name": "family-%d" % family, "actor": 60, "code": 2, "pass": 0,
			"units": [[60, 3, 3], [61, 4, 3], [0, 4, 4], [20, 15, 3]], "family": family})
	examples.append({"name": "family-move-priority", "actor": 20, "code": 1, "pass": 0,
		"units": [[20, 3, 3], [0, 8, 3], [60, 3, 4]], "spell": 55, "wounded": 0, "target": 0, "family": 1})
	examples.append({"name": "family-arrival-on-second-pass", "actor": 60, "code": 4, "pass": 1,
		"units": [[60, 2, 3], [0, 5, 3]], "point": [4, 3], "family": 5})
	examples.append({"name": "family-sealed", "actor": 60, "code": 2, "pass": 1,
		"units": [[60, 3, 3], [0, 3, 4]], "family": 1, "sealed": true})
	examples.append({"name": "martial-pick", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 3, 4]], "family": 0})
	examples.append({"name": "family-forbidden", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 3, 4]], "family": 1, "forbid": true})
	examples.append({"name": "training-forces-slot-zero", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 14, 3], [20, 3, 4]], "training": true})
	examples.append({"name": "siege-helper", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 3, 4], [61, 4, 4]], "siege": true})
	examples.append({"name": "siege-preemptive-spell", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 3, 4], [61, 4, 4]], "siege": true, "preempt": 12})
	examples.append({"name": "siege-preemptive-knockout", "actor": 60, "code": 2, "pass": 0,
		"units": [[60, 3, 3], [0, 3, 4], [61, 4, 4]], "siege": true, "preempt": 12, "hp": 1})
	var out := []
	var previous_actions := stage.actions
	var previous_strategy := stage.strategy
	var previous_autoplay := Game.autoplay
	Game.autoplay = true
	stage.strategy = StrategyProbe.new(stage)
	for example in examples:
		Mem.restore(baseline)
		stage.actions = ExchangeProbe.new(stage)
		stage.ai_attacks.clear()
		stage.ai_strategies.clear()
		for u: BUnit in stage.units:
			if u.state == 2:
				u.state = 1
		var selected: Array[BUnit] = []
		for location in example.units:
			var u: BUnit = stage.units[location[0]]
			selected.append(u)
			u.pos = Vector2i(location[1], location[2])
			u.state = 2
			u.hp = 250
			u.mp = 0
			u.status = 0
			u.flags = 0
			u.target = 0xff
			u.ai = 7
			u.dir = 2
			u.person.sp = 0
			u.person.weapon = -1
			Mem.w8(0x508a00 + u.slot, 0)
			Mem.fill(Rules.ACC + 4 * u.slot, 4, 0)
			Mem.w8(0x407881 + u.cls(), 0)
		var actor: BUnit = selected[0]
		actor.ai = example.code
		actor.hp = example.get("hp", actor.hp)
		actor.target = example.get("target", 0xff)
		if example.has("point"):
			actor.point = Vector2i(example.point[0], example.point[1])
		if example.name == "ally-equal-targets":
			selected[2].pid = selected[1].pid
			Mem.w16(BattleStage.READER + 0x3d06, selected[1].pid)
		if example.has("spell"):
			var s: int = example.spell
			actor.mp = 120
			var category := Rules.mg(Rules.MG_AI1, s)
			Mem.fill(0x4d14e0 + 144 * Rules.MG_AI1, 144, 0xff)
			Mem.w8(0x4d14e0 + 144 * Rules.MG_AI1 + s, category)
			Mem.w8(Effects.LEARN, 0xff)
			Mem.w8(Effects.LEARN + 1, s)
			Mem.w8(Effects.LEARN + 2, 0)
			Mem.w16(Effects.LEARN + 3, actor.pid)
			Mem.w16(Effects.LEARN + 5, 0xffff)
			Mem.w8(0x420acc, 15)
			Mem.w8(Rules.B + 0x11, 0)
			Mem.w8(Rules.B + 4, 0)
			Mem.w8(0x48e100, 0)
			Mem.fill(Rules.STRAT_CTX, 0x10, 0xff)
			if example.has("wounded"):
				stage.units[example.wounded].hp = 10
			if example.has("poisoned"):
				stage.units[example.poisoned].inflict(BUnit.ST_POISON)
			if example.get("sealed", false):
				actor.status = 4
		for y in Rules.map_h():
			for x in Rules.map_w():
				stage.view.set_terrain(Vector2i(x, y), 0)
		stage._rebuild_grid()
		Mem.set_ev(4061, 255)
		Mem.set_ev(4077, 2)
		Mem.set_ev(4087, int(example.get("training", false)))
		if example.get("siege", false):
			for h in selected:
				Mem.w8(0x4d20c0 + 40 * 7 + h.family(), 0)
		if example.has("preempt"):
			var defender := stage.units[0]
			defender.mp = 120
			personal_skill(0x5e, defender.pid, example.preempt + 1)
			if example.has("hp"):
				personal_skill(0x1c, defender.pid, 100)
				Mem.w8(0x4d14e0 + 144 * Rules.MG_HURT + example.preempt, 255)
			Mem.w8(0x420acc, 15)
			Mem.w8(Rules.B + 0x11, 0)
			Mem.w8(Rules.B + 4, 0)
			Mem.w8(0x48e100, 0)
			Mem.fill(Rules.STRAT_CTX, 0x10, 0xff)
		Mem.w8(Rules.B + 0x10, 1 if actor.slot < 60 else 2)
		Mem.w8(0x500c47, example.pass)
		Mem.w32(Rules.SEED, 123456)
		Mem.w16(Rules.VTILE, 0xffff)
		Rules.set_attack_mode(0, 0)
		var order := []
		if example.has("family"):
			Mem.w8(0x4d20c0 + 40 * 8 + actor.family(), example.family)
			Mem.set_ev(4059, int(example.get("forbid", false)))
			Mem.set_ev(4061, 30)
			actor.person.sp = 255
			for target in selected:
				if target != actor:
					target.hp = 75
					target.inflict(BUnit.ST_POISON)
					target.flags = 6
				for stat in 6:
					target.set_buff(stat, 3)
			if example.get("sealed", false):
				actor.status = 4
			if example.family == 0:
				Mem.w8(Mem.r32(0x500c37) + 16 + 15, actor.family())
			if example.family == 9:
				selected[1].pid = selected[3].pid
				selected[1].ai = 2
				selected[1].person.sp = 0
			var ordering := BattleAI.new(stage)
			ordering.compute_order(actor.slot < 60)
			for target in selected:
				order.append(target.order)
			stage.set_current(actor)
			if Rules.can_use_skill(actor) == 1:
				Rules.set_attack_mode(2, Rules.pick_skill(actor))
		var ai := BattleAI.new(stage)
		Rules.probe_draws.clear()
		Rules.probe_random = true
		await ai.act(actor)
		Rules.probe_random = false
		var states := []
		for u in selected:
			states.append([u.pos.x, u.pos.y, u.hp, u.mp, u.dir, u.flags, u.ai, u.status])
		var result := {"case": example, "destination": [ai.dest.x, ai.dest.y], "target": stage.ai_attacks[0] if not stage.ai_attacks.is_empty() else -1,
			"spell": stage.ai_strategies[0] if not stage.ai_strategies.is_empty() else [],
			"strikes": stage.actions.strikes.duplicate(), "states": states, "seed": Mem.r32(Rules.SEED), "draws": Rules.probe_draws.duplicate()}
		if example.get("siege", false):
			result["siege"] = [Mem.r8(0x500e9c), Mem.r8(0x500e9d), Mem.r8(BattleStage.LAST_ACTION), Mem.r8(BattleActions.SIEGE_PRE)]
		if example.get("training", false):
			result["training"] = [stage.actions.strikes[0][1], Mem.r8(BattleStage.LAST_ACTION)]
		if example.has("family"):
			result["special"] = [Mem.r8(BattleStage.LAST_ACTION), Mem.r8(0x500c41), actor.person.sp, order]
			result["buffs"] = selected.map(func(target: BUnit) -> Array: return Array(Mem.slice(target.addr + 0x18, 6)))
		if example.get("family", -1) == 9:
			var retry: BUnit = selected[1]
			var retry_result := []
			if retry.state == 2 and retry.ai != 7 and (retry.flags & 6) == 0 and retry.order < actor.order:
				Rules.set_attack_mode(0)
				Mem.w8(0x500c47, 1)
				stage.ai_attacks.clear()
				Rules.probe_draws.clear()
				Rules.probe_random = true
				await ai.act(retry)
				Rules.probe_random = false
				retry_result = [retry.flags, stage.ai_attacks.duplicate(), selected[2].hp, Mem.r32(Rules.SEED), Rules.probe_draws.duplicate()]
			result["retry"] = retry_result
		out.append(result)
	Mem.restore(baseline)
	stage.strategy = previous_strategy
	stage.actions = previous_actions
	Game.autoplay = previous_autoplay
	return out

func movement_snapshot(u: BUnit, points: int, zones := 1, area := false) -> Dictionary:
	Movement.flood(u, u.pos, points, 2 if area else 0, Vector2i(0xff, 0xff), zones)
	var actions := BattleActions.new(Effects.battle)
	var cells := []
	for c in Movement.reached():
		var path := []
		var previous := u.pos
		for step in Movement.path_to(u, c):
			path.append([step.x, step.y, actions.dir_to(previous, step)])
			previous = step
		cells.append([c.x, c.y, Movement.grid_at(c), Movement.dest_valid(u, c), path])
	var attack := []
	for c in Rules.attack_cells(u, u.pos):
		attack.append([c.x, c.y])
	return {"points": u.move_points(), "cells": cells, "attack": attack, "weather": Rules.weather()}

func movement_fixtures(stage: Stage) -> Dictionary:
	for unit in stage.units:
		unit.state = 0
	Mem.w16(Mem.MAP_WH, 7 | (6 << 8))
	Mem.fill(Mem.MAP_BUF + 0x640, 7 * 6, 0)
	Mem.fill(Mem.MAP_BUF + 0xc80, 0x640, 0xff)
	var lead: BUnit = stage.units[0]
	lead.person.cls = 0
	for slot in 3:
		Mem.w8(lead.person.base + 0x2e + 3 * slot, 0xff)
	lead.pos = Vector2i(3, 3)
	lead.flags = 0
	lead.status = 0
	lead.ai = 7
	lead.set_buff(5, 3)
	lead.state = 2
	var ally: BUnit = stage.units[20]
	ally.pos = Vector2i(2, 3)
	ally.state = 2
	var enemy: BUnit = stage.units[60]
	enemy.pos = Vector2i(5, 3)
	enemy.state = 2
	Mem.w8(Mem.MAP_BUF + 0x640 + 2 * 7 + 3, 4)
	Mem.w8(Mem.MAP_BUF + 0x640 + 3 * 7 + 4, 5)
	Mem.w8(Mem.MAP_BUF + 0x640 + 3 * 7 + 1, 30)
	Mem.set_ev(4019, 0)
	Mem.set_ev(4087, 0)
	Mem.w32(Rules.MOVE_RECT, 0)
	Mem.w8(Rules.FORCED_MOVE, 0)
	Mem.w16(Rules.VTILE, 0xffff)
	var climates := []
	for level in 6:
		Mem.w8(Rules.B + 4, level)
		climates.append(movement_snapshot(lead, 6))
	var ranges := []
	for code in 0x26:
		var cells := []
		for c in Rules.codes_cells([code, 0, 1, 0xff], Vector2i(0, 1), true):
			cells.append([c.x, c.y])
		ranges.append(cells)
	var profiles := []
	for terrain in 34:
		profiles.append(Rules.terrain_pct(lead, terrain))
	Mem.w8(Rules.FORCED_MOVE, 1)
	var forced := movement_snapshot(lead, 6)
	Mem.w8(Rules.FORCED_MOVE, 0)
	Mem.w32(Rules.MOVE_RECT, 2 | (1 << 8) | (3 << 16) | (4 << 24))
	var rectangle := movement_snapshot(lead, 6)
	Mem.w32(Rules.MOVE_RECT, 0)
	var mine_cell := Vector2i(3, 1)
	Mem.w16(Mines.rec_addr(mine_cell), 208 | (1 << 8))
	var known_mine := movement_snapshot(lead, 6)
	Mem.w16(Mines.rec_addr(mine_cell), 208 | (2 << 8))
	var hidden_mine := movement_snapshot(lead, 6)
	Mem.w16(Mines.rec_addr(mine_cell), 0)
	enemy.kind = 5
	Mem.set_ev(4019, 1)
	Mem.w8(0x501ad8 + enemy.slot, 0)
	var home_side := movement_snapshot(lead, 6)
	Mem.set_ev(4019, 0)
	enemy.kind = 2
	var actions := BattleActions.new(stage)
	var facing := []
	lead.dir = 3
	for target in [lead.pos, Vector2i(3, 1), Vector2i(5, 5), Vector2i(3, 5), Vector2i(1, 1)]:
		actions.face(lead, target)
		facing.append(lead.dir)
	lead.ai = 1
	Mem.w16(lead.addr + 9, 2 | (2 << 8))
	Mem.w16(lead.addr + 0x20, 4 | (4 << 8))
	var activity := []
	for zones in 4:
		activity.append(movement_snapshot(lead, 6, zones, true))
	lead.status = 5
	var sealed := movement_snapshot(lead, lead.move_points())
	return {
		"climates": climates, "ranges": ranges, "profiles": profiles,
		"forced": forced, "rectangle": rectangle, "activity": activity, "sealed": sealed,
		"knownMine": known_mine, "hiddenMine": hidden_mine, "homeSide": home_side, "facing": facing,
	}

func personal_skill(sid: int, pid: int, value: int) -> void:
	var row := Mem.r32(Effects.ROWS_PTR) + 16 * sid
	Mem.fill(row, 16, 0xff)
	Mem.w16(row, pid)
	Mem.w8(row + 2, value)

func rollback_fixture(stage: Stage, baseline: Dictionary) -> Dictionary:
	var previous := Mem.snapshot()
	var scene := stage.vm.scene
	Mem.restore(baseline)
	for unit in stage.units:
		if unit.slot != 0:
			unit.state = 0
	var lead := stage.units[0]
	lead.pos = Vector2i(3, 3)
	lead.dir = 0
	lead.flags = 0
	Mem.w32(Rules.MOVE_RECT, 0)
	stage.view.set_terrain(lead.pos, 0)
	stage.view.set_terrain(Vector2i(4, 3), 0)
	stage.ai = BattleAI.new(stage)
	stage.actions = BattleActions.new(stage)
	stage.vm.scene = 1
	var input := RollbackInput.new(stage)
	var acted := await input.unit_command(lead)
	var restored := RollbackInput.turn_state(lead)
	Mem.restore(previous)
	stage.vm.scene = scene
	return {"moved": input.moved, "restored": restored, "acted": acted}

func dispatch_fixture(stage: Stage, baseline: Dictionary) -> Dictionary:
	var previous := Mem.snapshot()
	Mem.restore(baseline)
	var scene: Dictionary = Assets.json("scripts/S_106.json")
	var opening: Array = scene.scenes[0].sections[0].body
	var battle: Array = scene.scenes[1].sections
	var view := stage.view as ProbeView
	view.map_w = 26
	view.map_h = 26
	Mem.w16(0x4b422c, 26 | (26 << 8))
	Mem.fill(Mem.MAP_BUF + 0x640, 26 * 26, 0)
	Mem.fill(0x4b3d21, 250 * 5, 0xff)
	Mem.fill(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE, 0)
	for unit in stage.units:
		unit.pid = -1
	for row in [[0, 0, 1, 1], [1, 18, 3, 3], [60, 829, 8, 8], [61, 200, 9, 9],
			[62, 797, 17, 20], [63, 782, 6, 6], [64, 800, 5, 6], [65, 119, 2, 1]]:
		var unit: BUnit = stage.units[row[0]]
		unit.pid = row[1]
		unit.kind = 0 if unit.slot < 20 else 2
		unit.pos = Vector2i(row[2], row[3])
		unit.state = 2
		unit.hp = 100
	stage._rebuild_grid()
	stage.ai = BattleAI.new(stage)
	stage.actions = BattleActions.new(stage)
	for id in [782, 800, 797]:
		Game.person(id).army = 1
	for id in [1, 19]:
		Game.person(id).army = 0
	Mem.set_ev(4087, 0)
	Mem.set_ev(4031, 0)
	Mem.set_ev(4094, 0)
	Mem.w32(Rules.MOVE_RECT, 0)
	var out := {}
	var display: BUnit = stage.units[1]
	display.set_byte(0x1f, 1)
	stage.op_op_1b(battle[134].body[1])
	out["display"] = display.byte(0x1f)
	view.camera_calls.clear()
	await stage.op_scroll_to(opening[529])
	Mem.set_ev(4087, 1)
	await stage.op_scroll_to(opening[529])
	Mem.set_ev(4087, 0)
	var marker := Vector2i(24, 19)
	stage.op_map_mark(opening[609])
	out["mark"] = [view.terrain_at(marker), view.marks.get(marker), Array(Mem.slice(0x4b3d21, 5))]
	stage.op_map_mark(battle[101].body[251])
	out["revert"] = [view.terrain_at(marker), view.marks.has(marker), Array(Mem.slice(0x4b3d21, 5))]
	var loose: Dictionary = battle[0].body[1577].cond
	var strict: Dictionary = Assets.json("scripts/S_014.json").scenes[1].sections[14].conditions[1]
	for id in [0, 119]:
		Game.person(id).cls = 0
		Mem.fill(Game.person(id).base + 0x2e, 9, 0xff)
	out["adjacent"] = [stage.op_test_adjacent(loose), stage.op_test_adjacent(strict)]
	stage.units[65].pos = Vector2i(2, 2)
	out["adjacent"].append(stage.op_test_adjacent(strict))
	var mover: BUnit = stage.units[62]
	mover.ai = 5
	mover.flags = 0x2b
	mover.point = Vector2i(3, 4)
	mover.target = 61
	stage.real_scripted_move = true
	await stage.op_actor_move(opening[418])
	stage.real_scripted_move = false
	out["move"] = [mover.pos.x, mover.pos.y, mover.dir, mover.ai, mover.flags,
		mover.point.x, mover.point.y, mover.target, Mem.r16(BattleStage.CUR_PERSON),
		Mem.r8(Rules.CUR_UNIT), Mem.r8(BattleStage.LAST_ACTION), Mem.r8(Rules.WALKED)]
	out["camera"] = view.camera_calls.duplicate()
	var person := Game.person(835)
	person.level = 96
	person.exp = 8
	stage.op_level_up(battle[76].body[11])
	out["level"] = Array(Mem.slice(person.base + 0x11, 0x10))
	Game.reset_sortie_params()
	Mem.w32(Game.SORTIE_RING, 15)
	Mem.w32(Game.SORTIE_RING + 4, 15)
	var prepare: Dictionary = Assets.json("scripts/S_090.json").scenes[0].sections[0].body[1]
	await stage.op_battle_prepare(prepare)
	out["sortie"] = [Mem.r8(Game.SORTIE_MAX), Mem.r16(Game.SORTIE_LIST),
		Mem.r16(Game.SORTIE_LIST + 2), Mem.r16(Game.SORTIE_LIST + 4),
		Mem.r32(Game.SORTIE_RING), Mem.r32(Game.SORTIE_RING + 4)]
	var enemy: BUnit = stage.units[63]
	enemy.flags = 0x80
	stage.op_unit_op_4e(battle[0].body[1596])
	out["ai"] = [enemy.ai, enemy.target, enemy.flags]
	stage.op_unit_op_4e(battle[101].body[363])
	out["ai_area"] = [enemy.ai, enemy.target, enemy.flags, stage.units[64].ai]
	out["late"] = await late_dispatch_fixture(stage, view)
	out["edge_cases"] = await dispatch_edge_cases(stage, view)
	Mem.restore(previous)
	return out

func dispatch_edge_cases(stage: Stage, view: ProbeView) -> Dictionary:
	var out := {}
	Mem.fill(0x4b3d21, 250 * 5, 0xff)
	stage.terrain_changes.clear()
	view.marks.clear()
	var cell := Vector2i(12, 12)
	view.set_terrain(cell, 4)
	stage.op_map_mark({"args": [11, 12, 0]})
	stage.op_map_mark({"args": [12, 12, 0]})
	stage.op_op_58({"args": [5, 0, 7, 12, 12, 0, 1]})
	stage.op_map_mark({"args": [11, 12, 1]})
	stage.op_op_58({"args": [2, 0, 7, 12, 12, 0, 1]})
	out["overlap"] = [[view.terrain_at(cell), view.marks.get(cell), Array(Mem.slice(0x4b3d21, 15))]]
	for i in 3:
		if i == 1:
			stage.op_op_58({"args": [5, 1, 7, 12, 12, 0, 1]})
		else:
			stage.op_map_mark({"args": [12, 12, 1]})
		out["overlap"].append([view.terrain_at(cell), view.marks.get(cell), Array(Mem.slice(0x4b3d21, 15))])

	var mover: BUnit = stage.units[0]
	mover.pos = Vector2i(1, 12)
	mover.hp = 100
	mover.flags = 0x2b
	mover.ai = 5
	mover.point = Vector2i(3, 4)
	mover.target = 61
	var mine := Vector2i(3, 12)
	stage.op_map_mark({"args": [mine.x, mine.y, 0]})
	stage.place_obstacle(mine, 0, 0xcd, true, false)
	Mem.w16(Mines.rec_addr(mine), 208 | (2 << 8))
	view.tracked_mover = mover
	view.tracked_mine = mine
	stage.real_scripted_move = true
	await stage.op_actor_move({"args": [1, 0, 0, 5, 12, 3]})
	out["mine_waits"] = view.walk_observations.duplicate()
	out["mine_move"] = [mover.pos.x, mover.pos.y, mover.hp, mover.dir, mover.flags, mover.ai,
		mover.point.x, mover.point.y, mover.target, Mem.r16(Mines.rec_addr(mine)), Mem.r8(Rules.WALKED)]
	out["mine_terrain"] = [view.terrain_at(mine), view.marks.get(mine), Array(Mem.slice(0x4b3d21, 10))]
	view.tracked_mover = null

	stage.units[60].pos = Vector2i(5, 14)
	mover.pos = Vector2i(1, 14)
	await stage.op_actor_move({"args": [1, 0, 0, 5, 14, 0xffff]})
	out["occupied"] = [mover.pos.x, mover.pos.y, mover.dir]

	mover.pos = Vector2i(1, 14)
	for terrain in 34:
		if Rules.move_cost(mover, terrain) == 0xff:
			out["wall"] = terrain
			for direction in Rules.DIR4:
				view.set_terrain(mover.pos + direction, terrain)
			break
	await stage.op_actor_move({"args": [1, 0, 0, 5, 14, 2]})
	out["unreachable"] = [mover.pos.x, mover.pos.y, mover.dir]
	stage.units[60].pos = Vector2i(5, 15)
	view.set_terrain(Vector2i(2, 14), view.terrain_at(mover.pos))
	for wall in [Vector2i(2, 13), Vector2i(3, 14), Vector2i(2, 15)]:
		view.set_terrain(wall, out["wall"])
	await stage.op_actor_move({"args": [1, 0, 0, 5, 14, 0xffff]})
	out["unreachable_fallback"] = [mover.pos.x, mover.pos.y, mover.dir]
	stage.real_scripted_move = false
	return out

func dispatch_sample(scenario: int, scene: int, section: int, index: int, block := "body") -> Dictionary:
	return Assets.json("scripts/S_%03d.json" % scenario).scenes[scene].sections[section][block][index]

func late_dispatch_fixture(stage: Stage, view: ProbeView) -> Dictionary:
	var out := {}
	Mem.fill(0x4b3d21, 250 * 5, 0xff)
	stage.terrain_changes.clear()
	Mem.set_ev(4050, 0x12340508)
	stage.op_op_58(dispatch_sample(2, 0, 0, 32))
	out["terrain"] = [Mem.ev(4050), Array(Mem.slice(0x4b3d21, 20)), view.patch_calls.duplicate()]
	stage.op_op_58(dispatch_sample(2, 1, 1, 52))
	out["revert"] = [view.terrain_at(Vector2i(6, 9)), Array(Mem.slice(0x4b3d30, 5))]
	stage.op_op_58(dispatch_sample(35, 0, 0, 50))
	out["mine"] = [view.terrain_at(Vector2i(9, 7)), view.marks[Vector2i(9, 7)],
		Array(Mem.slice(Mines.rec_addr(Vector2i(9, 7)), 2))]
	Mem.set_ev(4036, 0)
	stage.op_op_58(dispatch_sample(27, 0, 0, 599))
	out["fire"] = [view.terrain_at(Vector2i(8, 24)), view.marks[Vector2i(8, 24)]]

	var s000_blink := dispatch_sample(0, 1, 5, 132)
	var unit: BUnit = stage.units[1]
	unit.pid = 146
	view.camera_calls.clear()
	out["blink"] = [await stage.op_op_5c(s000_blink), view.camera_calls.duplicate()]
	unit.state = 3
	out["blink"].append(await stage.op_op_5c(s000_blink))
	stage._rebuild_grid()
	var deploy := stage._entry(0)
	Mem.w16(deploy, unit.pid)
	Mem.w8(deploy + 8, 0)
	Mem.set_ev(4095, 0)
	Mem.w8(Mem.SP + unit.pid, 99)
	view.camera_calls.clear()
	var revive := await stage.op_op_6d(dispatch_sample(0, 1, 9, 11))
	out["revive"] = [revive, unit.state, unit.pos.x, unit.pos.y, unit.dir,
		Mem.r8(Mem.SP + unit.pid), view.camera_calls.duplicate()]
	var mover: BUnit = stage.units[62]
	mover.pid = 837
	stage.units[61].pid = 111
	view.camera_calls.clear()
	stage.real_scripted_move = true
	var move := await stage.op_op_6d(dispatch_sample(58, 1, 48, 12))
	stage.real_scripted_move = false
	out["relative_move"] = [move, mover.pos.x, mover.pos.y, mover.dir, view.camera_calls.duplicate()]

	var actor: BUnit = stage.units[0]
	var target: BUnit = stage.units[65]
	actor.pid = 6
	target.pid = 121
	stage.set_current(actor)
	var pair := dispatch_sample(14, 1, 20, 1, "conditions")
	Mem.w8(BattleStage.LAST_ACTION, 1)
	Mem.w8(Rules.COMBAT, target.slot)
	Mem.w8(Rules.COMBAT + 1, actor.slot)
	Mem.w8(BattleStage.LAST_ACTION + 1, 0)
	out["pairs"] = [stage.op_test_action_pair(pair)]
	Mem.w8(BattleStage.LAST_ACTION + 1, 1)
	out["pairs"].append(stage.op_test_action_pair(pair))
	Mem.w8(BattleStage.LAST_ACTION, 2)
	Mem.w8(Rules.STRAT_CTX + 1, actor.slot)
	Mem.w8(Rules.STRAT_CTX + 0xd, 0xff)
	out["pairs"].append(stage.op_test_action_pair(pair))
	Mem.w8(Rules.STRAT_CTX + 0xd, target.slot)
	Mem.w8(Rules.STRAT_CTX + 0xe, 0xff)
	out["pairs"].append(stage.op_test_action_pair(pair))

	stage.strategy = CellEffectProbe.new(stage)
	view.camera_calls.clear()
	await stage.op_op_6b(dispatch_sample(0, 1, 5, 30))
	await stage.op_op_6b(dispatch_sample(66, 0, 0, 169))
	out["effects"] = view.camera_calls.duplicate()

	Mem.set_ev(4054, 700)
	Mem.w16(ExtCommand.RENAMES, 0x400)
	Mem.w8(ExtCommand.RENAME_COUNT, 0)
	await ExtCommand.run(stage, dispatch_sample(102, 0, 0, 61))
	await ExtCommand.run(stage, dispatch_sample(102, 0, 0, 61))
	out["name"] = [TextExpand.full_name(700), Mem.r8(ExtCommand.RENAME_COUNT),
		Array(Mem.slice(ExtCommand.RENAMES, 9))]

	var main := BattleMainProbe.new()
	main.stage = stage
	var previous_main: Variant = Game.main
	Game.main = main
	await ExtCommand.run(stage, dispatch_sample(28, 1, 25, 118))
	out["picture"] = Array(Mem.slice(ExtCommand.PICTURES, 20))
	Game.main = previous_main
	var ai_unit: BUnit = stage.units[63]
	var ai_exempt: BUnit = stage.units[64]
	for candidate in [ai_unit, ai_exempt]:
		candidate.pos = Vector2i(8, 30)
		candidate.point = Vector2i(3, 4)
		candidate.set_byte(0x20, 0)
		candidate.set_byte(0x21, 0)
	ai_unit.ai = 0
	ai_exempt.ai = 7
	await ExtCommand.run(stage, dispatch_sample(18, 1, 23, 61))
	out["ai"] = [ai_unit.point.x, ai_unit.point.y, ai_unit.byte(0x20), ai_unit.byte(0x21),
		ai_exempt.point.x, ai_exempt.point.y]

	Mem.w16(ExtCommand.VOICES, 32)
	Mem.w8(ExtCommand.VOICES + 2, 32)
	Mem.w16(ExtCommand.VOICES + 3, 0xffff)
	await ExtCommand.run(stage, dispatch_sample(102, 0, 0, 123))
	await ExtCommand.run(stage, dispatch_sample(88, 2, 0, 2))
	out["voices"] = Array(Mem.slice(ExtCommand.VOICES, 5))
	return out

func effect_fixtures(stage: Stage) -> Dictionary:
	var lead: BUnit = stage.units[0]
	var ally: BUnit = stage.units[20]
	var enemy: BUnit = stage.units[60]
	lead.status = 0
	lead.ai = 7
	lead.person.cls = 2
	for slot in 3:
		Mem.w16(lead.person.base + 0x2e + 3 * slot, [35 | (7 << 8), 40 | (6 << 8), 109][slot])
	Mem.set_ev(4062, 0)
	Mem.set_ev(4058, 0)
	var sid := 190
	personal_skill(sid, lead.pid, 2)
	var row := Mem.r32(Effects.ROWS_PTR) + 16 * sid
	Mem.w16(row + 12, 4 << 8)
	Mem.fill(Effects.ADDED, 0x800, 0xff)
	Effects.added_set(lead.pid, sid, 3, 2, true)
	var exclusive := Effects.EXCL + 16 * sid
	Mem.fill(exclusive, 16, 0xff)
	Mem.w32(exclusive, lead.pid | (35 << 16) | (8 << 24))
	Mem.w32(exclusive + 8, 35 | (40 << 8) | (0xff << 16) | (16 << 24))
	var modes := []
	for mode in 8:
		modes.append([Effects.query2(lead, sid, 0x33, mode, 0), Effects.item_value(lead.pid, 0x33, mode)])
	var presence := Effects.query2(lead, sid, 0x33, 1, 1)
	Mem.set_ev(4058, 1)
	var exact := Effects.query2(lead, sid, 0x33, 0, 0)
	Mem.w8(Effects.ADDED + 3, 0)
	var expired := Effects.query2(lead, sid, 0x33, 0, 0)
	var learner := Mem.r32(0x500c37) + 79 * 16
	Mem.fill(learner, 16, 0xff)
	Mem.w16(learner, lead.pid)
	Mem.w8(learner + 2, lead.person.level + 1)
	var learns := [Rules.knows_skill(lead.pid, 79)]
	Mem.w8(learner + 2, lead.person.level)
	learns.append(Rules.knows_skill(lead.pid, 79))
	Mem.w8(learner + 15, lead.family())
	Mem.w16(learner, 0xffff)
	learns.append(Rules.knows_skill(lead.pid, 79))
	Mem.w8(Rules.CUR_UNIT, lead.slot)
	Rules.set_attack_mode(2, 21)
	var special := Rules.attack_codes(lead)
	personal_skill(0x5b, lead.pid, 1)
	personal_skill(0xab, lead.pid, 4)
	personal_skill(0x3e, lead.pid, 1)
	personal_skill(0x3f, lead.pid, 1)
	var modified := [Rules.attack_codes(lead), Rules.terrain_at(lead.pos), Rules.terrain_pct(lead, 4)]
	enemy.pos = lead.pos + Vector2i(1, 0)
	personal_skill(0x60, enemy.pid, 1)
	var pinned := [Rules.attack_codes(lead), Rules.terrain_pct(lead, 4)]
	personal_skill(0x36, lead.pid, 1)
	var passing := movement_snapshot(lead, 6)
	var suppress := Mem.r32(Effects.ROWS_PTR) + 16 * 89
	personal_skill(88, lead.pid, 1)
	personal_skill(89, enemy.pid, 1)
	Mem.set_ev(4062, 1024)
	var suppressed := [Effects.query2(lead, sid, 0x33, 0, 0), Rules.terrain_at(lead.pos), Rules.attack_codes(lead)]
	Mem.fill(suppress, 16, 0xff)
	Mem.w16(row + 3, ally.pid)
	Mem.w8(row + 5, 64)
	Mem.w16(row + 6, enemy.pid)
	Mem.w8(row + 8, 32)
	var imitated := Effects.query2(lead, sid, 0x33, 0, 0)
	var levels := []
	for item in [33, 35, 36, 81, 93]:
		var values := []
		for level in [1, 6, 7, 9, 10]:
			values.append(Effects.value_at_level(Game.item(item), level))
		levels.append(values)
	return {
		"modes": modes, "presence": presence, "exact": exact, "expired": expired,
		"learns": learns, "special": special, "modified": modified, "pinned": pinned,
		"passing": passing, "suppressed": suppressed, "imitated": imitated, "levels": levels,
	}

func _ready() -> void:
	var scenario: Dictionary = Assets.json("scripts/S_107.json")
	var body: Array = scenario.scenes[0].sections[0].body
	assert(body[2].name == "battle_init")
	var stage := Stage.new()
	add_child(stage)
	Game.autoplay = true
	Game.scenario = 215
	Game.person(157).level = 110
	Game.person(157).army = 0
	Mem.w16(Game.SORTIE_LIST, 157)
	Mem.w16(Game.SORTIE_LIST + 2, 0xffff)
	Mem.w8(Mem.EV + 4 * 4017, 50)
	for flag in [20, 248, 1749, 1752, 1753, 1762, 1900, 1901]:
		Mem.set_flag(flag, true)
	var map_buffer := Mem.MAP_BUF
	Mem.fill(0x494fd4, 250 * 16, 0xaa)
	Mem.fill(0x508a00, 0x200, 0xaa)
	Mem.fill(0x4934b0, 0x640, 0xaa)
	Mem.fill(map_buffer + 0x640, 0xc80, 0xaa)
	Mem.w8(Mem.person_addr(0x3ff) + 0x19, 0xaa)
	Mem.w16(0x500ad4, 0xffff)
	Mem.fill(Game.SORTIE_FORCED, 0x58, 0xaa)
	stage.op_battle_init(body[2])
	var reset := {
		"flags": [Mem.flag(20), Mem.flag(248), Mem.flag(1900), Mem.flag(1901)],
		"pages": Mem.r16(0x500ad4),
		"scratchPerson": Mem.r8(Mem.person_addr(0x3ff) + 0x19),
		"counters": Mem.slice(0x508a00, 0x200).count(0),
		"visibility": Mem.slice(0x4934b0, 0x640).count(0),
		"accumulators": Mem.slice(Rules.ACC, 1000).count(50),
		"sortieParams": [Mem.slice(Game.SORTIE_FORCED, 0x50).count(0xff), Mem.r32(Game.SORTIE_RING), Mem.r32(Game.SORTIE_RING + 4)],
		"deployment": [Mem.r32(0x494fd4), Mem.r32(0x494fe4), Mem.r32(0x494fd4 + 249 * 16)],
		"deploymentFields": [Mem.r32(0x494fd4 + 4), Mem.r32(0x494fd4 + 8), Mem.r32(0x494fd4 + 12)],
		"mapBytes": Mem.slice(map_buffer + 0x640, 0xc80).count(0xaa),
	}
	# The confirmed route has flags 1900 and 1901, so it uses instructions 7 and 148.
	assert(body[7].name == "battle_settings" and body[148].name == "change_scene")
	stage.op_battle_settings(body[7])
	var settings := [Mem.ev(4057), Mem.r8(0x501bf4), Mem.r16(0x494fd0)]
	settings.append_array(Array(Mem.slice(0x496c94, 12)))
	settings.append_array(Array(Mem.slice(0x496e21, 2)))
	for i in range(106, 112):
		Mem.set_ev(body[i].args[1], body[i].args[4])
	stage.op_battle_allies(body[131])
	stage.op_battle_enemies(body[132])
	stage.op_op_4b(body[134])
	stage.op_battle_equipment(body[137])
	stage.op_battle_equipment(body[138])
	var deployment := Array(Mem.slice(0x494fd4, 250 * 16))
	Mem.set_ev(4051, body[141].args[4])
	var view := stage.view
	await stage.op_change_scene(body[148])
	var map_id := view.map_id
	var terrain := Array(Mem.slice(map_buffer + 0x640, view.map_w * view.map_h))
	var occupancy := Array(Mem.slice(map_buffer + 0xc80, 0x640))
	var units := Array(Mem.slice(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE))
	var people := []
	var captured := {}
	for unit in stage.units:
		if unit.pid >= 0 and not captured.has(unit.pid):
			people.append([unit.pid, Array(Mem.slice(unit.person.base + 0x11, 0x24))])
			captured[unit.pid] = true
	var class_person := Game.person(119)
	var refreshes := stage.unit_refreshes
	Mem.fill(map_buffer + 0xc80, 0x640, 0xff)
	stage.op_op_52(body[151])
	var class_change := {
		"person": Array(Mem.slice(class_person.base + 0x11, 0x26)),
		"occupancy": Array(Mem.slice(map_buffer + 0xc80, 0x640)),
		"units": Array(Mem.slice(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE)),
		"refreshes": stage.unit_refreshes - refreshes,
	}
	var opening := OpeningVM.new()
	stage.vm = opening
	opening.host = stage
	assert(opening.load_script("S_107"))
	for pc in range(156, body.size()):
		body[pc]["probe_pc"] = pc
	var opening_result := await opening._run(body, 0, 0, 156, 1)
	assert(opening_result == 3)
	var after_opening := []
	for record in people:
		var person := Game.person(int(record[0]))
		after_opening.append([person.id, Array(Mem.slice(person.base + 0x11, 0x26))])
	var setup := {
		"steps": opening.steps,
		"people": after_opening,
		"units": Array(Mem.slice(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE)),
		"occupancy": Array(Mem.slice(map_buffer + 0xc80, 0x640)),
		"flags": [Mem.flag(1900), Mem.flag(1901), Mem.flag(507)],
		"events": [Mem.ev(4053), Mem.ev(4081), Mem.ev(202)],
	}
	await stage.op_unit_op_4d(body[288])
	setup["areaUnits"] = Array(Mem.slice(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE))
	var lead: BUnit = stage.units[0]
	var movement := movement_snapshot(lead, lead.move_points())
	var combat_baseline := Mem.snapshot()
	Mem.w16(0x4b5df0, 119)
	Mem.set_ev(4081, 1)
	var selector_change: Dictionary = body[151].duplicate(true)
	selector_change.args = [0x402, 42]
	stage.op_op_52(selector_change)
	class_change["recomputed"] = Array(Mem.slice(class_person.base + 0x11, 0x26))
	class_change["recomputedUnits"] = Array(Mem.slice(Mem.UNITS, Mem.UNIT_SLOTS * Mem.UNIT_SIZE))
	var cell := Vector2i(2, 3)
	view.set_terrain(cell, 0x1e)
	var slot := 60
	Mem.w8(Mem.UNITS + slot * Mem.UNIT_SIZE + 6, cell.x)
	Mem.w8(Mem.UNITS + slot * Mem.UNIT_SIZE + 7, cell.y)
	Mem.w8(Mem.UNITS + slot * Mem.UNIT_SIZE + 0xc, 2)
	stage._rebuild_grid()
	view.load_map(map_id, false)
	print("BATTLE_MAP ", JSON.stringify({
		"map": [view.map_id, view.map_w, view.map_h, Assets.image_key],
		"terrain": terrain, "occupancy": occupancy, "units": units, "people": people, "seed": Mem.r32(Rules.SEED),
		"settings": settings, "deployment": deployment,
		"classChange": class_change, "setup": setup,
		"mapState": [Mem.ev(4051), Mem.r16(0x510cfe), Mem.r8(Rules.B + 3)],
		"weather": [Mem.r8(Rules.B + 0x11), Mem.r8(Rules.B + 4), Rules.weather()], "reset": reset,
		"restored": [Rules.raw_terrain(cell), Rules.slot_at(cell), Rules.raw_terrain(Vector2i(-1, 0)), Rules.slot_at(Vector2i(-1, 0))],
	}))
	print("BATTLE_ROLLBACK ", JSON.stringify(await rollback_fixture(stage, combat_baseline)))
	print("BATTLE_MOVEMENT ", JSON.stringify({"deployed": movement, "grid": movement_fixtures(stage)}))
	print("BATTLE_EFFECTS ", JSON.stringify(effect_fixtures(stage)))
	print("BATTLE_ITEMS ", JSON.stringify(await item_fixtures(stage, combat_baseline)))
	print("BATTLE_PHYSICAL ", JSON.stringify(await physical_fixtures(stage, combat_baseline)))
	print("BATTLE_EXCHANGE ", JSON.stringify(await exchange_fixtures(stage, combat_baseline)))
	print("BATTLE_AI ", JSON.stringify(await ai_fixtures(stage, combat_baseline)))
	print("BATTLE_STRATEGIES ", JSON.stringify(strategy_fixtures(stage, combat_baseline)))
	print("BATTLE_STRATEGY_CASTS ", JSON.stringify(await strategy_cast_fixtures(stage, combat_baseline)))
	print("BATTLE_DISPATCH ", JSON.stringify(await dispatch_fixture(stage, combat_baseline)))
	stage.vm = null
	opening.host = null
	stage.queue_free()
	await get_tree().process_frame
	get_tree().quit()
