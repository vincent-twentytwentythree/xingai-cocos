extends Node
## Observer installed by override.cfg in a disposable project.

signal halt # A play hook remains suspended while Godot exits at the boundary.

const INPUT_FRAMES := 600
const ACTION_FRAMES := 1800
const WAIT_ROW := 6
const MOVE_STEP := 8
const ADJACENT := [Vector2i.UP, Vector2i.RIGHT, Vector2i.DOWN, Vector2i.LEFT]

var _move_turn := false
var _samples: Array[Dictionary] = []
var _sample_index := 0
var _action: Dictionary = {}
var _stay_slots := OS.get_environment("XINGAI_OPENINGS_STAY_SLOTS").split(",", false)


func _ready() -> void:
	print("@@OPENING_PROFILE ", ProjectSettings.globalize_path("user://"))
	set_process(not Game.autoplay)


func play_event(kind: String, value: Variant) -> void:
	print("@@OPENING_PLAY ", JSON.stringify([kind, value]))


func story_ready(stage: StoryStage) -> void:
	_stop({"kind": "story-player", "scene": stage.vm.scene,
		"toolbar": stage._toolbar_on and not stage._toolbar_hidden,
		"rng": Mem.r32(Rules.SEED)})


func battle_ready(stage: BattleStage) -> void:
	_stop(_battle_board(stage))


func _battle_board(stage: BattleStage) -> Dictionary:
	var units := []
	for unit in stage.units:
		if unit.state == BUnit.STATE_ON_MAP:
			units.append({"slot": unit.slot, "pid": unit.pid, "x": unit.pos.x,
				"y": unit.pos.y, "hp": unit.hp})
	return {"kind": "battle-player", "round": stage.turn, "turn": stage.turn,
		"map": stage.map_id, "units": units, "rng": Mem.r32(Rules.SEED)}


func begin_moves(stage: BattleStage) -> bool:
	if OS.get_environment("XINGAI_OPENINGS_MOVES").is_empty() or _move_turn:
		return false
	_move_turn = true
	var units: Array[BUnit] = []
	var excluded := []
	for unit in stage.input._player_units():
		var occupant := stage.unit_at(unit.pos)
		if occupant == unit and unit.side() == 1 and unit.hp > 0 and not unit.acted and not unit.confused():
			units.append(unit)
		else:
			excluded.append({"slot": unit.slot, "pid": unit.pid, "cell": _cell(unit.pos),
				"occupant": occupant.slot if occupant else null, "acted": unit.acted,
				"confused": unit.confused(), "hp": unit.hp, "side": unit.side()})
	if not excluded.is_empty():
		play_event("selectionExclusions", excluded)
	for i in range(0, units.size(), MOVE_STEP):
		_samples.append({"ordinal": i, "slot": units[i].slot, "pid": units[i].pid})
	if not _stay_slots.is_empty():
		play_event("staySlots", Array(_stay_slots).map(func(slot: String) -> int: return int(slot)))
	play_event("initialBoard", _battle_board(stage))
	if _samples.is_empty():
		play_event("moveBlocker", "No unit in the first player phase could be selected on the map")
		return false
	# The game already initialized its deterministic autoplay seed. From this
	# point BattleInput uses the same event path as a human player.
	Game.autoplay = false
	_run_moves.call_deferred(stage)
	return true


func _cell(cell: Vector2i) -> Array[int]:
	return [cell.x, cell.y]


func _run_moves(stage: BattleStage) -> void:
	var bot := InputBot.new(stage, "")
	stage.add_child(bot)
	for i in _samples.size():
		_sample_index = i
		var sample := _samples[i]
		var unit := stage.units[sample.slot]
		_action = sample.merged({"from": _cell(unit.pos), "to": null, "legal": [],
			"commands": [], "error": null})
		if unit.pid != sample.pid or not stage.input._player_units().has(unit) or unit.confused() or unit.acted or stage.unit_at(unit.pos) != unit:
			_action.error = "Sampled unit is no longer commandable"
			_record_action()
			continue
		if not await _move_unit(stage, bot, unit):
			return
	_stop(_battle_board(stage))


func _move_unit(stage: BattleStage, bot: InputBot, unit: BUnit) -> bool:
	var origin := unit.pos
	if not await _await_input(func() -> bool: return stage.input.idle):
		return _move_failed(stage, "Battle did not return to its player input loop")
	_action.commands.append({"kind": "select", "cell": _cell(origin)})
	await _tap_cell(stage, bot, origin)
	if not await _await_input(func() -> bool: return stage.input.display == 1 and stage.current_unit == unit):
		return _move_failed(stage, "Selecting the unit did not open its move range")

	var legal: Array[Vector2i] = [origin]
	for cell in stage.input.shown_reach:
		if cell != origin and Movement.dest_valid(unit, cell):
			legal.append(cell)
	legal.sort_custom(func(a: Vector2i, b: Vector2i) -> bool: return a.x < b.x if a.y == b.y else a.y < b.y)
	_action.legal = legal.map(_cell)
	var destination := origin
	if not _stay_slots.has(str(unit.slot)):
		for offset in ADJACENT:
			var neighbor: Vector2i = origin + offset
			if legal.has(neighbor) and Movement.trap_count(unit, neighbor) == 0 and not Mines.known(unit, neighbor):
				destination = neighbor
				break
	_action.to = _cell(destination)
	_action.commands.append({"kind": "move", "cell": _cell(destination)})
	await _tap_cell(stage, bot, destination)

	var menu := stage.ui.menu
	var reached_menu := await _await_input(func() -> bool: return menu._active or _action.is_empty())
	if _action.is_empty():
		return true
	if not reached_menu or menu.items.size() <= WAIT_ROW:
		return _move_failed(stage, "The move did not open the command menu")
	if unit.pos != destination or menu.items[WAIT_ROW] != BattleInput.MENU_LABELS[WAIT_ROW] or not menu._visible(WAIT_ROW):
		return _move_failed(stage, "The command menu did not offer Wait at the requested destination")
	_action.commands.append({"kind": "wait", "row": WAIT_ROW})
	await bot._tap(menu._row_rect(WAIT_ROW).get_center())
	for frame in ACTION_FRAMES:
		if _action.is_empty():
			return true
		if frame % 12 == 0:
			await _advance_move_action(stage, bot, unit)
		await get_tree().process_frame
	if _action.is_empty():
		return true
	return _move_failed(stage, "The Wait command did not complete its battle checkpoint")


func _tap_cell(stage: BattleStage, bot: InputBot, cell: Vector2i) -> void:
	await stage.view.center_on(cell, false)
	await get_tree().process_frame
	var screen := stage.view.get_canvas_transform() * stage.view.cell_center(cell)
	await bot._tap(screen)


func _await_input(ready: Callable) -> bool:
	for _frame in INPUT_FRAMES:
		if ready.call():
			return true
		await get_tree().process_frame
	return false


func _advance_move_action(stage: BattleStage, bot: InputBot, unit: BUnit) -> void:
	for window in stage.ui._win_root.get_children():
		if window.is_queued_for_deletion() or not window.is_visible_in_tree():
			continue
		if window is ChoiceWin66 and window._active and not window._rows.is_empty():
			_action.commands.append({"kind": "script-choice", "row": 0})
			await bot._tap(window._rows[0].get_center())
			return
		if window is SysDialog66 and not window._buttons.is_empty() and window._options.is_empty():
			_action.commands.append({"kind": "confirm"})
			await bot._tap(window._buttons[0][0].get_center())
			return
		if window is Win66 and not window is ChoiceWin66:
			_action.commands.append({"kind": "confirm"})
			await bot._key("ui_accept")
			return
	if stage.ui.dialog.visible or stage.ui._popup_box.visible:
		_action.commands.append({"kind": "confirm"})
		await bot._key("ui_accept")
	elif stage.input.display == 1 and stage.current_unit == unit:
		_action.commands.append({"kind": "move-again", "cell": _cell(unit.pos)})
		await _tap_cell(stage, bot, unit.pos)


func move_committed(stage: BattleStage, unit: BUnit) -> bool:
	if _action.is_empty() or _action.slot != unit.slot:
		return false
	_action.after = _cell(unit.pos)
	# BattleInput calls this only after an accepted command. A script can
	# clear the acted flag during the checkpoint, so keep the final value.
	_action.acted = unit.acted
	if not _action.commands.any(func(command: Dictionary) -> bool: return command.kind == "wait"):
		_action.error = "The move consumed the unit's action before Wait"
	_record_action()
	if _sample_index == _samples.size() - 1:
		_stop(_battle_board(stage))
		return true
	if stage.battle_finished():
		play_event("moveBlocker", "The battle ended during a sampled action")
		_stop(_battle_board(stage))
		return true
	return false


func _record_action() -> void:
	play_event("move", _action)
	_action = {}


func _move_failed(stage: BattleStage, reason: String) -> bool:
	_action.error = reason
	_record_action()
	play_event("moveBlocker", reason)
	_stop(_battle_board(stage))
	return false


func _stop(prompt: Dictionary) -> void:
	print("@@OPENING_PROMPT ", JSON.stringify(prompt))
	set_process(false)
	get_tree().quit()


func _process(_delta: float) -> void:
	if Game.main == null or Game.main.stage == null:
		return
	var stage: ScriptHost = Game.main.stage
	var ui: GameUI = Game.main.ui
	var prompt := _visible_prompt(ui)
	if prompt.is_empty() and stage.menu_ready():
		prompt = {"kind": "battle-player" if stage is BattleStage else "story-player"}
	if not prompt.is_empty():
		_stop(prompt)


func _visible_prompt(ui: GameUI) -> Dictionary:
	for window in ui._win_root.get_children():
		if window.is_queued_for_deletion() or not window.is_visible_in_tree():
			continue
		if window is ChoiceWin66:
			return {"kind": "choice", "options": window._labels}
		if window is SysDialog66:
			if not window._options.is_empty():
				var options: Array = window._options.map(func(option: Array) -> String: return option[1])
				return {"kind": "choice", "options": options}
			return {"kind": "message", "text": "\n".join(window._lines)}
		if window is Win66:
			var lines := PackedStringArray()
			for line in window.texts:
				var value := ""
				for glyph in line.g:
					value += glyph[0]
				lines.append(value)
			var value := "\n".join(lines)
			if not value.strip_edges().is_empty():
				return {"kind": "caption" if window == ui._cap else "dialogue", "text": value}
		if window is RewardScreen and not window.items.is_empty():
			return {"kind": "banner", "text": window.items[0][0]}
	for holder in ui._title_root.get_children():
		if holder.is_queued_for_deletion():
			continue
		for label in holder.get_children():
			if label is Label and not label.text.strip_edges().is_empty():
				return {"kind": "chapter", "text": label.text}
	if ui.menu.visible:
		return {"kind": "choice", "options": ui.menu.items}
	if ui._popup_box.visible and not ui._popup_label.text.strip_edges().is_empty():
		return {"kind": "message", "text": ui._popup_label.text}
	if ui._banner.visible and not ui._banner.text.strip_edges().is_empty():
		return {"kind": "banner", "text": ui._banner.text}
	return {}
