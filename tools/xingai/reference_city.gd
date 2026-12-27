extends "res://reference_player.gd"
## Drives only visible player controls in an isolated copy. State functions only observe.

const ROUTE := [0, 6, 6, 1, 1, 1, 0, 1, 1, 0]
const UNIT_FIELDS := ["slot", "person", "kind", "ai", "state", "x", "y", "hp", "mp",
	"sp", "flags", "status", "buffs", "class", "level"]
var trace: FileAccess
var last_units := {}
var sortie_opened := false
var had_battle := false
var waited := false
var fast := false
var opening_logo_finished := false


func _ready() -> void:
	trace = FileAccess.open(output, FileAccess.WRITE)
	if trace == null:
		fail("Could not write trace")
		return
	var profile := OS.get_environment("XINGAI_CAPTURE_PROFILE")
	if not profile.is_empty() and ProjectSettings.globalize_path("user://").trim_suffix("/").get_file() != profile:
		fail("Capture did not start with a separate player profile")
		return
	if Game.autoplay or Game.demo or Game.god:
		fail("Capture requires the normal player mode")
		return
	record("format", trace_format())


func trace_format() -> Dictionary:
	return {"version": 1, "unitFields": UNIT_FIELDS}


func record(kind: String, data: Dictionary) -> void:
	trace.store_line(JSON.stringify({"scenario": location.scenario, "scene": location.scene,
		"section": location.section, "instruction": location.instruction, "kind": kind, "data": data}))
	trace.flush()


func fail(reason: String) -> void:
	printerr("CAPTURE FAILED: ", reason)
	get_tree().quit(2)


func begin_scenario(file: String, index: int) -> void:
	location = {"scenario": file, "scene": null, "section": null, "instruction": null}
	had_battle = had_battle or file == "S_107"
	record("scenario-entry", {"index": index, "party": Game.party, "gold": Game.gold})


func script_loaded(file: String) -> bool:
	record("script-loaded", {"file": file})
	return false


func snapshot(label: String, details: Dictionary = {}) -> void:
	record(label, details)


func random_request(_bound: int, _value: int, _before: int, _after: int, consumed: bool) -> void:
	if consumed:
		draws += 1


func watch_movie(name: String, player: VideoStreamPlayer) -> void:
	record("movie-start", {"name": name})
	player.finished.connect(movie_finished.bind(name), CONNECT_ONE_SHOT)


func movie_finished(name: String) -> void:
	opening_logo_finished = opening_logo_finished or name == "logo"
	record("movie-finish", {"name": name})


func title(menu: Control) -> void:
	if not opening_logo_finished or not Audio.bgm_player.playing:
		fail("Title was reached before the opening logo finished or without BGM")
		return
	await get_tree().process_frame
	await get_tree().process_frame
	await mouse_input("new-game-hover", Vector2(520, 110), false)
	await get_tree().process_frame
	if menu.hot != 0:
		fail("New Game hover did not reach title menu")
		return
	await mouse_input("new-game", Vector2(520, 110), true)


func mouse_input(label: String, point: Vector2, button: bool, details: Dictionary = {}) -> void:
	var window_point := get_viewport().get_screen_transform() * point
	if label not in ["reveal_text", "advance_text", "advance_popup"]:
		record("input", {"action": label, "details": details})
	if not button:
		var motion := InputEventMouseMotion.new()
		motion.position = window_point
		motion.global_position = window_point
		Input.parse_input_event(motion)
		return
	for pressed in [true, false]:
		var event := InputEventMouseButton.new()
		event.button_index = MOUSE_BUTTON_LEFT
		event.pressed = pressed
		event.position = window_point
		event.global_position = window_point
		Input.parse_input_event(event)
		await get_tree().process_frame


func aftermath(wait_kind: String) -> bool:
	if not had_battle or location.scenario != "R_107":
		return false
	if choices != ROUTE.size():
		fail("Aftermath was reached with an incomplete choice route")
		return true
	record("aftermath-ready", {"wait": wait_kind})
	complete = true
	get_tree().quit()
	return true


func confirm_at(node: Node, label: String, point := Vector2(320, 240)) -> void:
	if aftermath(label):
		return
	await super.confirm_at(node, label, point)


func battle_dialog(dialog: Control) -> void:
	if aftermath("battle-dialog"):
		return
	await get_tree().process_frame
	var point: Vector2 = dialog._box.get_center()
	if dialog._typing:
		await mouse_input("reveal_text", point, true)
	if dialog.visible:
		await mouse_input("advance_text", point, true)


func choice_row(labels: Array) -> int:
	if choices >= ROUTE.size() or ROUTE[choices] >= labels.size():
		fail("Unexpected choice %d in %s with options %s" % [choices, location.scenario, labels])
		return -1
	var index: int = ROUTE[choices]
	choices += 1
	return index


func choice(window: Control) -> void:
	if aftermath("choice"):
		return
	var index := choice_row(window._labels)
	if index < 0:
		return
	await get_tree().process_frame
	var row: Rect2 = window._rows[index]
	await mouse_input("choice", row.get_center(), true, {"row": index, "options": window._labels})


func setup_options(window: Control) -> void:
	if aftermath("setup-options"):
		return
	var labels: Array = window._options.map(func(row: Array) -> String: return row[1])
	var index := choice_row(labels)
	if index < 0:
		return
	await get_tree().process_frame
	var row: Rect2 = window._options[index][0]
	await mouse_input("setup-option", row.get_center(), true, {"row": index, "options": labels})
	if not window._checked[index]:
		fail("Setup choice did not reach its radio button")
		return
	var button: Rect2 = window._buttons[0][0]
	await mouse_input("setup-confirm", button.get_center(), true, {"row": index})


func system_dialog(window: Control) -> void:
	if aftermath("system-dialog"):
		return
	var button: Rect2 = window._buttons[0][0]
	await mouse_input("confirm-dialog", button.get_center(), true, {"button": window._buttons[0][1]})


func actor_wait(stage: Node) -> void:
	if aftermath("actor"):
		return
	if location.scenario != "R_107" or sortie_opened:
		fail("Unexpected story actor wait in %s" % location.scenario)
		return
	var button: Button = stage._toolbar[3]
	await get_tree().process_frame
	if not button.is_visible_in_tree() or button.disabled:
		fail("Camp sortie button is unavailable")
		return
	sortie_opened = true
	await mouse_input("sortie-open", button.get_global_rect().get_center(), true)


func key_input(label: String, key: Key, pressed: bool) -> void:
	record("input", {"action": label, "pressed": pressed})
	var event := InputEventKey.new()
	event.keycode = key
	event.pressed = pressed
	Input.parse_input_event(event)


func field_point(stage: Node, cell: Vector2i) -> Vector2:
	return stage.view.get_canvas_transform() * stage.view.cell_center(cell)


func player_idle(stage: Node) -> void:
	await get_tree().process_frame
	while stage.view._cam_tween != null and stage.view._cam_tween.is_running():
		await get_tree().process_frame
	if not waited:
		var unit: BUnit = stage.unit_at(Vector2i(11, 0))
		if unit == null or unit.ai != 7:
			fail("The city commander at (11, 0) is not selectable")
			return
		await mouse_input("select-commander", field_point(stage, unit.pos), true, {"slot": unit.slot})
		return
	# The system menu opens from a right click on an empty tile.
	for y in stage.view.map_h:
		for x in stage.view.map_w:
			var cell := Vector2i(x, y)
			var point := field_point(stage, cell)
			if stage.unit_at(cell) == null and Rect2(12, 20, 616, 385).has_point(point):
				await mouse_input("hover-empty-tile", point, false)
				await get_tree().process_frame
				key_input("open-battle-menu", KEY_ESCAPE, true)
				await get_tree().process_frame
				key_input("open-battle-menu", KEY_ESCAPE, false)
				return
	fail("No visible empty tile for opening the battle menu")


func player_stay(stage: Node, unit: BUnit, reach: Dictionary, why: int) -> void:
	if waited or why != -1 or unit.pos != Vector2i(11, 0):
		fail("Unexpected city commander move selection")
		return
	var legal := []
	for cell in reach:
		if cell != unit.pos and Movement.dest_valid(unit, cell):
			legal.append(cell)
	battle_event(stage, "commander-movement", {"slot": unit.slot, "legalDestinations": cells(legal)})
	await get_tree().process_frame
	await mouse_input("stay-in-place", field_point(stage, unit.pos), true, {"slot": unit.slot})


func command_menu(menu: Control) -> void:
	if aftermath("menu"):
		return
	if location.scenario != "S_107":
		fail("Unexpected command menu in %s with options %s" % [location.scenario, menu.items])
		return
	var index: int = menu.items.find("待命")
	if index >= 0:
		waited = true
	elif menu.items[0] == "结束回合" or menu.title == "结束所有部队的命令吗？":
		index = 0
	else:
		fail("Unexpected battle menu: %s / %s" % [menu.title, menu.items])
		return
	await get_tree().process_frame
	await mouse_input("battle-command", menu._row_rect(index).get_center(), true,
		{"row": index, "label": menu.items[index], "title": menu.title})


func cells(path: Array) -> Array:
	return path.map(func(cell: Vector2i) -> Array: return [cell.x, cell.y])


func unit_row(u: BUnit) -> Array:
	return [u.slot, u.pid, u.kind, u.ai, u.state, u.pos.x, u.pos.y, u.hp, u.mp,
		u.person.sp, u.flags, u.status, [u.buff(0), u.buff(1), u.buff(2), u.buff(3), u.buff(4), u.buff(5)],
		u.person.cls, u.person.level]


func battle_data(stage: Node) -> Dictionary:
	var changes := []
	for u: BUnit in stage.units:
		if u.pid == -1 or u.state == 0:
			if last_units.erase(u.slot):
				changes.append([u.slot])
			continue
		var row := unit_row(u)
		if row != last_units.get(u.slot):
			changes.append(row)
			last_units[u.slot] = row
	return {"round": stage.turn, "phase": stage.phase, "map": stage.map_id, "units": changes,
		"rngDraws": draws, "rngState": Mem.r32(Rules.SEED)}


func battle_event(stage: Node, kind: String, details: Dictionary = {}) -> void:
	var data := battle_data(stage)
	data.merge(details)
	record(kind, data)
	if kind == "phase-start" and stage.phase == BattleStage.PH_FRIEND and not fast:
		fast = true
		key_input("fast-forward", KEY_SPACE, true)
	elif kind in ["player-ready", "battle-loop-exit"] and fast:
		fast = false
		key_input("fast-forward", KEY_SPACE, false)
