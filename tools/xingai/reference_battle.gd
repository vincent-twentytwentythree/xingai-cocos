extends "res://reference_city.gd"
## Replays a battle tape through the original controls and observes the runtime.

const UNIT_EXTRAS := ["facing", "maxHp", "maxMp", "target", "order"]
var tape: Dictionary = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_TAPE"))
var cursor := 0
var pending_move := false
var pending_wait := false
var grid := []
var memory_values := {}
var reported_draws := 0
var battle_round := 0
var opened_end_menu := false
var result_seen := false
var visibility_evidence := OS.get_environment("XINGAI_CAPTURE_VISIBILITY") == "1"
var saves_successor := OS.get_environment("XINGAI_CAPTURE_SUCCESSOR_SAVE") == "1"
var dialogue_hold_ms := OS.get_environment("XINGAI_CAPTURE_DIALOGUE_HOLD_MS").to_int()
var message_hold_ms := OS.get_environment("XINGAI_CAPTURE_MESSAGE_HOLD_MS").to_int()
var window_open_camera := Vector2.ZERO
var sampled_dialogues := {}
var instructions := []


func trace_format() -> Dictionary:
	return {"version": 2, "unitFields": UNIT_FIELDS + UNIT_EXTRAS,
		"gridFields": ["cellIndex", "terrain", "occupant"], "emptyOccupant": 255}


func choice_row(labels: Array) -> int:
	var route: Array = tape.choices
	if choices >= route.size():
		fail("Unexpected choice %d in %s with options %s" % [choices, location.scenario, labels])
		return -1
	var index: int
	if tape.version == 2:
		var choice: Dictionary = route[choices]
		if choice.file != location.scenario or choice.scene != location.scene:
			fail("Choice %d appeared at %s instead of %s" % [choices, location, choice])
			return -1
		index = choice.selected[0]
	else:
		index = route[choices]
	if index >= labels.size():
		fail("Choice %d row %d is absent from %s" % [choices, index, labels])
		return -1
	choices += 1
	return index


func actor_wait(stage: Node) -> void:
	if aftermath("actor"):
		return
	fail("Unexpected story actor wait in %s" % location.scenario)


func section(scene: int, index: int) -> void:
	super.section(scene, index)
	if tape.version == 2 and location.scenario == tape.scenario:
		record("section", {"index": index})


func begin_scenario(file: String, index: int) -> void:
	super.begin_scenario(file, index)
	if tape.version == 2 and (file == tape.scenario or result_seen):
		campaign_state("scenario-entry")


func capture_successor_save(file: String, index: int, extra: Dictionary) -> void:
	if not saves_successor or not result_seen or file != tape.expected.successor.file:
		return
	var expected_profile := OS.get_environment("XINGAI_CAPTURE_PROFILE")
	if not expected_profile.begins_with("XingaiBattleCapture-") or ProjectSettings.get_setting("application/config/name") != expected_profile:
		fail("Successor save capture requires an isolated project")
		return
	var body := Game.save_path(Game.AUTO_SLOT)
	var captured: Variant = Game.read_save(Game.AUTO_SLOT)
	var folder := output.get_basename()
	if index != int(tape.expected.successor.index) or not extra.is_empty() or not captured is Dictionary:
		fail("Missing native successor entry checkpoint")
		return
	if captured.get("scenario") != index or captured.get("extra") != {} or captured.get("mem") != Mem.snapshot():
		fail("Native autosave does not match the live successor entry")
		return
	if DirAccess.make_dir_recursive_absolute(folder) != OK:
		fail("Could not create successor checkpoint directory")
		return
	for path in [body, Game._info_path(Game.AUTO_SLOT)]:
		if not FileAccess.file_exists(path) or DirAccess.copy_absolute(ProjectSettings.globalize_path(path), folder.path_join(path.get_file())) != OK:
			fail("Could not copy native successor checkpoint " + path)
			return


func battle_instruction(scene: int, section_index: int, block: String, pc: int, ins: Dictionary) -> void:
	if not visibility_evidence or location.scenario != tape.scenario:
		return
	instructions.append([scene, section_index, block, pc, ins.get("off"), int(ins["op"])])
	if instructions.size() >= 4096:
		flush_instructions()


func flush_instructions() -> void:
	if instructions.is_empty():
		return
	record("battle-instructions", {"rows": instructions})
	instructions.clear()


func snapshot(label: String, details: Dictionary = {}) -> void:
	super.snapshot(label, details)
	if tape.version == 2 and location.scenario == tape.scenario and label == "scenario-exit":
		flush_instructions()
		campaign_state(label)


func campaign_state(label: String) -> void:
	var file_name := "%s-%s.json" % [location.scenario, label]
	var folder := output.get_basename()
	if DirAccess.make_dir_recursive_absolute(folder) != OK:
		fail("Could not create state dump directory " + folder)
		return
	var value := JSON.stringify(Mem.snapshot())
	var file := FileAccess.open(folder.path_join(file_name), FileAccess.WRITE)
	if file == null:
		fail("Could not write state dump " + file_name)
		return
	file.store_string(value)
	file.close()
	record("campaign-state", {"checkpoint": label, "memoryDump": file_name,
		"memoryDigest": value.sha256_text(), "gold": Game.gold, "party": Array(Game.party),
		"scenarioIndex": Game.scenario})


func aftermath(wait_kind: String) -> bool:
	if tape.version != 2:
		return false
	if not result_seen or location.scenario == tape.scenario:
		return false
	if location.scenario != tape.expected.successor.file or cursor != tape.commands.size() or choices != tape.choices.size():
		fail("Unexpected aftermath at %s after %d choices and %d commands" % [location, choices, cursor])
		return true
	record("aftermath-ready", {"wait": wait_kind, "rngDraws": draws})
	complete = true
	get_tree().quit()
	return true


func random_request(bound: int, value: int, before: int, after: int, consumed: bool) -> void:
	if consumed:
		draws += 1
	record("random", {"ordinal": draws if consumed else null, "bound": bound,
		"value": value, "before": before, "after": after, "consumed": consumed})


func note_seed(seed_value: int, map_id: int) -> void:
	reported_draws = draws
	record("battle-seed", {"seed": seed_value, "map": map_id})


func mouse_input(label: String, point: Vector2, button: bool, details: Dictionary = {}) -> void:
	var data := details.duplicate()
	if tape.version == 2 and battle_round > 0 and location.scenario == tape.scenario:
		data["round"] = battle_round
	data["event"] = "left_click" if button else "move"
	data["logical"] = [point.x, point.y]
	data["ordinal"] = inputs
	if data.has("dialogueTiming"):
		var timing: Dictionary = data.dialogueTiming
		timing["actionAtMs"] = Time.get_ticks_usec() / 1000.0
		timing["heldMs"] = timing.actionAtMs - timing.readyAtMs
	if data.has("messageTiming"):
		var timing: Dictionary = data.messageTiming
		timing["actionCamera"] = camera_point()
		timing["actionAtMs"] = Time.get_ticks_usec() / 1000.0
		timing["heldMs"] = timing.actionAtMs - timing.readyAtMs
	inputs += 1
	if label in ["reveal_text", "advance_text", "advance_popup"]:
		record("input", {"action": label, "details": data})
	await super.mouse_input(label, point, button, data)


func visible_check(check: String, observed: Dictionary) -> void:
	if tape.version == 2 and location.scenario == tape.scenario:
		var size := get_viewport().get_visible_rect().size
		record("visible", {"check": check, "viewport": [int(size.x), int(size.y)], "observed": observed})


func observes_windows() -> bool:
	return super.observes_windows() or (tape.version == 2 and location.scenario == tape.scenario) \
		or (saves_successor and result_seen and location.scenario == tape.expected.successor.file)


func wait_request(kind: String, payload: Dictionary) -> void:
	super.wait_request(kind, payload)
	if visibility_evidence and kind == "dialogue" and location.scenario == tape.scenario:
		var stage: BattleStage = Game.main.stage
		window_open_camera = stage.view.camera.position


func is_single_glyph_page(window: Win66) -> bool:
	var glyphs := 0
	for line: Dictionary in window.texts:
		glyphs += (line["g"] as Array).size()
	return glyphs == 1


func confirm_at(node: Node, label: String, point := Vector2(320, 240)) -> void:
	# The native typewriter paints a one-glyph page before its first tick.
	# Let it finish naturally so a deferred reveal cannot reach the ready page.
	if label == "reveal_text" and message_hold_ms > 0 and location.scenario == tape.scenario \
			and opening_wait == "dialogue" and is_instance_valid(node) and node is Win66 \
			and is_single_glyph_page(node):
		return
	if message_hold_ms > 0 and location.scenario == tape.scenario and node is Win66 and label in ["advance_text", "advance_popup"]:
		var timing := await hold_message(node)
		if timing.is_empty():
			return
		if node.has_meta("capture_dialogue"):
			sample_dialogue(node)
		measure_window(node, point)
		await mouse_input(label, point, true, {"messageTiming": timing})
		return
	if dialogue_hold_ms > 0 and location.scenario == tape.scenario and label == "advance_text" and node.has_meta("capture_dialogue"):
		await read_dialogue(node, point)
		return
	if visibility_evidence and result_seen and location.scenario != tape.scenario and node is Win66:
		await RenderingServer.frame_post_draw
		if is_instance_valid(node) and node.is_visible_in_tree():
			save_visibility_frame("aftermath-first")
	if visibility_evidence and location.scenario == tape.scenario and label == "advance_text" and opening_wait == "dialogue" and node is Win66:
		var stage: BattleStage = Game.main.stage
		var tween: Tween = stage.view._cam_tween
		var portrait := Rect2()
		for part in node.parts:
			if part[0] == "tex" and part[2].size == Vector2(120, 120):
				portrait = part[2]
				break
		var viewport := get_viewport().get_visible_rect()
		var read_state := "in-view" if viewport.encloses(portrait) else "outside"
		if portrait.has_area() and not sampled_dialogues.has(read_state):
			sampled_dialogues[read_state] = true
			var before: Vector2 = stage.view.camera.position
			while tween != null and tween.is_running():
				await get_tree().process_frame
			await RenderingServer.frame_post_draw
			if is_instance_valid(node) and node.is_visible_in_tree():
				var after: Vector2 = stage.view.camera.position
				record("settled-dialogue", {"openCamera": [window_open_camera.x, window_open_camera.y],
					"readyCamera": [before.x, before.y], "settledCamera": [after.x, after.y],
					"portrait": rectangle(portrait), "readState": read_state})
				save_visibility_frame("battle-dialogue-" + read_state)
	await super.confirm_at(node, label, point)


func read_dialogue(node: Win66, point: Vector2) -> void:
	var ready_at := Time.get_ticks_usec() / 1000.0
	var stage: BattleStage = Game.main.stage
	var ready_camera: Vector2 = stage.view.camera.position
	var clicks := Game.clicks
	while Time.get_ticks_usec() / 1000.0 - ready_at < dialogue_hold_ms:
		await get_tree().process_frame
	if not is_instance_valid(node) or not node.is_visible_in_tree() or Game.clicks != clicks:
		fail("The ready dialogue changed during the input hold")
		return
	sample_dialogue(node)
	measure_window(node, point)
	await mouse_input("advance_text", point, true, {"dialogueTiming": {
		"requestedMs": dialogue_hold_ms, "readyAtMs": ready_at,
		"readyCamera": [ready_camera.x, ready_camera.y]}})


func camera_point() -> Array:
	var stage: BattleStage = Game.main.stage
	var position: Vector2 = stage.view.camera.position
	return [position.x, position.y]


func hold_message(node: Control) -> Dictionary:
	# Fast playback can render 120 fixed steps per second. While timing a
	# message, use the native 30 Hz so its 1.4 s auto-dismiss does not run
	# through the requested 600 ms wall-clock reading interval.
	var fixed := OS.get_environment("XINGAI_CAPTURE_FIXED_HOLD") == "1"
	var frame := 0
	var ready_at := Time.get_ticks_usec() / 1000.0
	var ready_camera := camera_point()
	var clicks := Game.clicks
	# When the camera is still moving, keep the normal reading interval so
	# the following dialogue anchors to the same settled board in both games.
	var stage: BattleStage = Game.main.stage
	var pan: Tween = stage.view._cam_tween
	var interval := message_hold_ms
	if interval in [75, 150, 300] and pan != null and pan.is_running():
		interval = 600
	while Time.get_ticks_usec() / 1000.0 - ready_at < interval:
		if fixed:
			frame += 1
			var remaining := int((ready_at + frame * (1000.0 / 30.0)) * 1000.0) - Time.get_ticks_usec()
			if remaining > 0:
				OS.delay_usec(remaining)
		await get_tree().process_frame
	if not is_instance_valid(node) or not node.is_visible_in_tree() or Game.clicks != clicks:
		fail("The ready battle message changed during the input hold")
		return {}
	var receipt := {"requestedMs": message_hold_ms, "readyAtMs": ready_at, "readyCamera": ready_camera}
	if interval > message_hold_ms:
		receipt["panHoldMs"] = interval
	return receipt


func sample_dialogue(node: Win66) -> void:
	for part in node.parts:
		if part[0] == "tex" and part[2].size == Vector2(120, 120):
			var read_state := "in-view" if get_viewport().get_visible_rect().encloses(part[2]) else "outside"
			if not sampled_dialogues.has(read_state):
				sampled_dialogues[read_state] = true
				save_visibility_frame("battle-dialogue-" + read_state)
			break


func save_visibility_frame(label: String) -> void:
	var folder := output.get_basename()
	if DirAccess.make_dir_recursive_absolute(folder) != OK or get_viewport().get_texture().get_image().save_png(folder.path_join(label + ".png")) != OK:
		fail("Could not save frame " + label)


func measure_window(window: Control, point: Vector2, passive := false) -> void:
	if tape.version == 2 and location.scenario == tape.scenario and not window is Win66:
		return
	if visibility_evidence and location.scenario == tape.scenario and window is Win66:
		var stage: BattleStage = Game.main.stage
		var position: Vector2 = stage.view.camera.position
		var measurement := {"camera": [position.x, position.y]}
		if opening_wait == "dialogue":
			measurement["openCamera"] = [window_open_camera.x, window_open_camera.y]
		record("window-camera", measurement)
	super.measure_window(window, point, passive)


func battle_dialog(dialog: Control) -> void:
	visible_check("battle-dialog", {"speaker": dialog.speaker, "text": dialog._label.text,
		"box": rectangle(dialog._box)})
	if visibility_evidence and location.scenario == tape.scenario:
		await get_tree().process_frame
		var point: Vector2 = dialog._box.get_center()
		if dialog._typing:
			await mouse_input("reveal_text", point, true)
		if dialog.visible:
			var details := {}
			if message_hold_ms > 0:
				var timing := await hold_message(dialog)
				if timing.is_empty():
					return
				details["messageTiming"] = timing
			var stage: BattleStage = Game.main.stage
			var position: Vector2 = stage.view.camera.position
			var bounds := dialog.get_global_rect()
			record("battle-dialog-ready", {"text": dialog._label.text if dialog._label.visible_characters == -1 else "",
				"textureBounds": rectangle(dialog._box), "textBounds": rectangle(dialog._label.get_global_rect()),
				"hitTargets": [rectangle(bounds)], "camera": [position.x, position.y],
				"hit": 0 if bounds.has_point(point) and dialog.mouse_filter == Control.MOUSE_FILTER_STOP else -1})
			await mouse_input("advance_text", point, true, details)
		return
	await super.battle_dialog(dialog)


func result_window(box: Rect2, slot: int, name_text: String, level: int, class_name_text: String) -> void:
	visible_check("result-window", {"box": rectangle(box), "slot": slot, "name": name_text,
		"level": level, "class": class_name_text})


func player_idle(stage: Node) -> void:
	battle_event(stage, "player-input")
	if tape.version == 2:
		await route_player_idle(stage)
		return
	if pending_move or pending_wait:
		fail("The selected unit did not finish its command")
		return
	if cursor == tape.turns.size() and stage.turn == tape.stopAtRound:
		if choices != tape.choices.size():
			fail("Battle reached with an incomplete story choice tape")
			return
		record("capture-stop", {"round": stage.turn, "phase": stage.phase, "result": stage.result})
		complete = true
		get_tree().quit()
		return
	if cursor >= tape.turns.size() or stage.turn != tape.turns[cursor].round:
		fail("Unexpected player input in round %d" % stage.turn)
		return
	var command: Dictionary = tape.turns[cursor]
	var unit: BUnit = stage.units[command.slot]
	var cell := Vector2i(command.from[0], command.from[1])
	if unit.pos != cell or stage.unit_at(cell) != unit or unit.ai != 7 or unit.acted:
		fail("Round %d slot %d is not selectable at %s" % [stage.turn, unit.slot, cell])
		return
	await get_tree().process_frame
	while stage.view._cam_tween != null and stage.view._cam_tween.is_running():
		await get_tree().process_frame
	pending_move = true
	await mouse_input("select-unit", field_point(stage, cell), true,
		{"slot": unit.slot, "cell": [cell.x, cell.y]})


func route_command() -> Dictionary:
	return tape.commands[cursor].command if cursor < tape.commands.size() else {}


func route_player_idle(stage: Node) -> void:
	battle_round = stage.turn
	var command := route_command()
	if command.is_empty() or tape.commands[cursor].round != battle_round:
		fail("Unexpected player input in round %d at command %d" % [battle_round, cursor])
		return
	await get_tree().process_frame
	while stage.view._cam_tween != null and stage.view._cam_tween.is_running():
		await get_tree().process_frame
	var selectable := []
	for unit: BUnit in stage.input._player_units():
		if not unit.acted:
			selectable.append({"slot": unit.slot, "cell": [unit.pos.x, unit.pos.y]})
	visible_check("player-controls", {"selectable": selectable, "menuInput": "right-click-empty-cell"})
	match command.kind:
		"select":
			var unit: BUnit = stage.units[command.slot]
			if not stage.input._player_units().has(unit) or unit.acted or stage.unit_at(unit.pos) != unit:
				fail("Round %d slot %d is not selectable" % [battle_round, command.slot])
				return
			cursor += 1
			pending_move = true
			await mouse_input("select-unit", field_point(stage, unit.pos), true,
				{"slot": unit.slot, "cell": [unit.pos.x, unit.pos.y]})
		"end-phase":
			await open_end_menu(stage)
		_:
			fail("Unexpected idle command: %s" % command)


func open_end_menu(stage: Node) -> void:
	var safe_area := get_viewport().get_visible_rect().grow(-20)
	for y in stage.view.map_h:
		for x in stage.view.map_w:
			var cell := Vector2i(x, y)
			var point := field_point(stage, cell)
			if stage.unit_at(cell) != null or not safe_area.has_point(point):
				continue
			record("input", {"action": "open-battle-menu", "details": {
				"event": "right_click", "ordinal": inputs, "round": battle_round,
				"cell": [x, y], "logical": [point.x, point.y]}})
			inputs += 1
			var window_point := get_viewport().get_screen_transform() * point
			for pressed in [true, false]:
				var event := InputEventMouseButton.new()
				event.button_index = MOUSE_BUTTON_RIGHT
				event.pressed = pressed
				event.position = window_point
				event.global_position = window_point
				Input.parse_input_event(event)
				await get_tree().process_frame
			return
	fail("No visible empty tile for the end phase menu in round %d" % battle_round)


func player_stay(stage: Node, unit: BUnit, reach: Dictionary, why: int) -> void:
	var target: Array
	if tape.version == 2:
		var command := route_command()
		if not pending_move or command.get("kind") != "move" or why != -1:
			fail("Unexpected movement prompt at command %d" % cursor)
			return
		target = [command.cell.x, command.cell.y]
	else:
		if not pending_move or unit.slot != tape.turns[cursor].slot or why != -1:
			fail("Unexpected player movement prompt")
			return
		target = tape.turns[cursor].to
	var cell := Vector2i(target[0], target[1])
	var legal: Array = []
	for candidate: Vector2i in reach:
		if candidate == unit.pos or Movement.dest_valid(unit, candidate):
			legal.append(candidate)
	legal.sort_custom(func(a: Vector2i, b: Vector2i) -> bool:
		return a.y < b.y or (a.y == b.y and a.x < b.x))
	battle_event(stage, "player-movement", {"slot": unit.slot, "legalDestinations": cells(legal)})
	visible_check("movement", {"slot": unit.slot, "legalDestinations": cells(legal)})
	if cell not in legal:
		fail("Tape destination %s is unreachable for slot %d" % [cell, unit.slot])
		return
	await get_tree().process_frame
	pending_move = false
	pending_wait = true
	if tape.version == 2:
		cursor += 1
	await mouse_input("move-unit", field_point(stage, cell), true,
		{"slot": unit.slot, "cell": target})


func command_menu(menu: Control) -> void:
	if tape.version == 2:
		await route_command_menu(menu)
		return
	var index := -1
	if location.scenario == tape.scenario and cursor < tape.turns.size():
		if pending_wait:
			index = menu.items.find("待命")
		elif menu.title == "结束所有部队的命令吗？":
			index = menu.items.find("是")
	if index < 0:
		fail("Unexpected battle menu: %s / %s" % [menu.title, menu.items])
		return
	await get_tree().process_frame
	if pending_wait:
		pending_wait = false
	else:
		cursor += 1
	await mouse_input("battle-command", menu._row_rect(index).get_center(), true,
		{"row": index, "label": menu.items[index], "title": menu.title})


func route_command_menu(menu: Control) -> void:
	var command := route_command()
	var index := -1
	var action := "battle-command"
	if not command.is_empty() and tape.commands[cursor].round == battle_round:
		if pending_wait and command.kind == "wait":
			index = menu.items.find("待命")
		elif command.kind == "end-phase":
			if menu.title == BattleInput.MSG_END:
				index = menu.items.find("是")
			elif not opened_end_menu and menu.items[0] == "结束回合":
				index = 0
				action = "battle-system-command"
	if index < 0 or not menu._is_enabled(index) or not menu._visible(index):
		fail("Unexpected round %d menu for command %d: %s / %s" % [battle_round, cursor, menu.title, menu.items])
		return
	await get_tree().process_frame
	var controls := []
	for row in menu.items.size():
		if menu._visible(row):
			controls.append({"label": menu.items[row], "enabled": menu._is_enabled(row),
				"box": rectangle(menu._row_rect(row))})
	visible_check("command-menu", {"title": menu.title, "box": rectangle(menu._rect), "controls": controls})
	opened_end_menu = action == "battle-system-command"
	if not opened_end_menu:
		pending_wait = false
		cursor += 1
	await mouse_input(action, menu._row_rect(index).get_center(), true,
		{"row": index, "label": menu.items[index], "title": menu.title})


func unit_row(unit: BUnit) -> Array:
	return super.unit_row(unit) + [unit.dir, unit.max_hp(), unit.max_mp(), unit.target, unit.order]


func battle_event(stage: Node, kind: String, details: Dictionary = {}) -> void:
	var data := battle_data(stage)
	data["battleDraws"] = draws - reported_draws
	data["result"] = stage.result
	data["vmScene"] = stage.vm.scene
	if kind in ["deployment", "phase-start", "phase-ready", "phase-end", "player-end", "player-input"] or (
			tape.version == 2 and kind == "battle-loop-exit"):
		data["memory"] = memory_changes(stage)
		data["grid"] = grid_changes(stage.view)
	data.merge(details, true)
	record(kind, data)
	if tape.version == 2 and kind == "battle-loop-exit":
		result_seen = true
		check_outcome(stage)


func check_outcome(stage: Node) -> void:
	if stage.result != tape.expected.result or stage.turn != tape.expected.round:
		fail("Unexpected battle outcome %d in round %d" % [stage.result, stage.turn])


func memory_changes(stage: Node) -> Dictionary:
	var values := {"gold": Game.gold, "party": Array(Game.party), "weather": stage.weather(),
		"turnLimit": stage.turn_limit, "lastAction": Mem.r8(BattleStage.LAST_ACTION),
		"playerPhaseActive": Mem.r8(BattleStage.B + 0x520),
		"eventSide": Mem.ev(4077), "aiPass": Mem.r8(0x500c47)}
	var changes := {}
	for key in values:
		if values[key] != memory_values.get(key):
			changes[key] = values[key]
	memory_values = values
	return changes


func grid_changes(view: Node) -> Array:
	var changes := []
	var width: int = view.map_w
	var height: int = view.map_h
	if grid.is_empty():
		grid.resize(width * height)
		record("grid-format", {"width": width, "height": height})
	for y in height:
		for x in width:
			var index := y * width + x
			var terrain: int = view.terrain_at(Vector2i(x, y))
			var occupant := Mem.r8(Mem.MAP_BUF + 0xc80 + index)
			var row := [index, terrain, occupant]
			if row != grid[index]:
				grid[index] = row
				changes.append(row)
	return changes
