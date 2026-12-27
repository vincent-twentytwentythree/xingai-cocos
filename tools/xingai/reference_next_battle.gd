extends "res://reference_battle.gd"
## Cold-load the native autosave and record or replay player input.

var duel_capture = preload("res://reference_duel.gd").new(self)
var stage_entries := 0
var first_round := 0
var active_slot := -1
var showing_game_over := false
var pending_ability: Dictionary = {}
var ability_ids: Array = []
var ability_list_clicked := false
var ability_target_clicked := false
var picture_times: Dictionary = {}
var picture_polls: Array = []
var poll_number := 0


# Frame writes during a poll participate in the native change journal. Only
# timer inputs and their order are observed. The journal itself stays private.
func picture_poll(start: bool) -> void:
	if start:
		poll_number += 1
	if not picture_times.is_empty():
		picture_polls.append([poll_number, start, picture_times])
		picture_times = {}


func picture_tick(slot: int, now: int) -> void:
	if not picture_times.has(slot):
		picture_times[slot] = []
	picture_times[slot].append(now)


func flush_picture_times() -> void:
	if not picture_times.is_empty() or not picture_polls.is_empty():
		var batch := {"beforeCommand": cursor, "slots": picture_times}
		if not picture_polls.is_empty():
			batch["polls"] = picture_polls
		record("picture-clock", batch)
		picture_times = {}
		picture_polls = []


func snapshot(label: String, details: Dictionary = {}) -> void:
	if label == "scenario-exit":
		flush_picture_times()
	super.snapshot(label, details)


func title(menu: Control) -> void:
	if not opening_logo_finished or not Audio.bgm_player.playing or started:
		fail("Expected the native title after the logo and before loading")
		return
	started = true
	await get_tree().process_frame
	var point := Vector2(menu.X + menu.W / 2.0, menu.Y0 + menu.STEP + menu.H / 2.0)
	wait_request("title", {"control": "load"})
	await mouse_input("title-load", point, true)


func native_load(slot: int, path: String) -> void:
	if slot != Game.AUTO_SLOT or Game.autoplay or Game.demo or Game.god:
		fail("Expected an ordinary autosave Continue")
		return
	record("native-load", {"slot": slot, "bodySha256": FileAccess.get_sha256(path)})


func stage_checkpoint(file: String, index: int, extra: Dictionary) -> bool:
	stage_entries += 1
	var save: Variant = Game.read_save(Game.AUTO_SLOT)
	if not extra.is_empty() or not save is Dictionary or save.get("extra") != {} \
			or save.get("scenario") != index or save.get("mem") != Mem.snapshot():
		fail("Native stage-entry save differs from the live state")
		return true
	if stage_entries == 1:
		if file != tape.scenario or index != int(tape.index):
			fail("Continue entered the wrong battle")
			return true
		return false
	for path in [Game.save_path(Game.AUTO_SLOT), Game._info_path(Game.AUTO_SLOT)]:
		var copy := output.get_base_dir().path_join(path.get_file())
		if DirAccess.copy_absolute(ProjectSettings.globalize_path(path), copy) != OK:
			fail("Could not copy the native successor save")
			return true
	stop_capture("destination-entry", {"file": file, "index": index, "beforeStageStart": true})
	return true


func starting_game_over() -> void:
	showing_game_over = true


func stop_capture(reason: String, details: Dictionary = {}) -> void:
	if reason == "player-idle" and cursor > 0:
		flush_picture_times()
	if tape.replay and (cursor < tape.commands.size() or (not tape.extend and cursor != tape.commands.size())):
		fail("Replay ended with unapplied commands")
		return
	flush_instructions()
	var data := {"reason": reason}
	data.merge(details)
	record("capture-stop", data)
	complete = true
	get_tree().quit()


func check_outcome(_stage: Node) -> void:
	pass


func aftermath(_wait_kind: String) -> bool:
	return false


func observes_windows() -> bool:
	return true


func choice_row(labels: Array) -> int:
	var site := "%d.%d.%d" % [location.scene, location.section, location.instruction]
	var row := int(tape.choiceRows.get(site, 0))
	if row < 0 or row >= labels.size():
		fail("Choice row %d unavailable at %s" % [row, site])
		return -1
	choices += 1
	record("setup-decision", {"site": site, "row": row, "label": labels[row], "options": labels})
	return row


func choice(window: Control) -> void:
	var index := choice_row(window._labels)
	if index < 0:
		return
	await get_tree().process_frame
	var row: Rect2 = window._rows[index]
	var point := row.get_center()
	if not window._active or window._row_at(point) != index:
		fail("Choice row has no active hit target")
		return
	measure_window(window, point)
	await mouse_input("choice", point, true, {"row": index, "options": window._labels})


func window_measurements(window: Control, point: Vector2, passive: bool) -> Dictionary:
	var measured := super.window_measurements(window, point, passive)
	if window.has_meta("capture_message2"):
		var tiles := []
		for part in window.parts:
			if part[0] == "tex" and part[1] != null and window.capture_frame.encloses(part[2]):
				tiles.append(rectangle(part[2]))
		measured["popupTiles"] = tiles
	return measured


func setup_options(window: Control) -> void:
	await get_tree().process_frame
	wait_request("setup-options", {"options": window._options.map(func(row: Array): return row[1])})
	await super.setup_options(window)


func system_dialog(window: Control) -> void:
	await get_tree().process_frame
	wait_request("system-dialog", {"text": Array(window._lines),
		"options": window._buttons.map(func(row: Array): return row[1])})
	if showing_game_over:
		var stage: BattleStage = Game.main.stage
		battle_event(stage, "game-over-result")
		await RenderingServer.frame_post_draw
		save_visibility_frame("game-over")
		stop_capture("game-over")
		return
	await super.system_dialog(window)


func select_roster(dialog: Control) -> void:
	await get_tree().process_frame
	wait_request("sortie", {"candidates": Array(dialog.cands), "forced": dialog.cands.slice(0, dialog.nforced),
		"maximum": dialog.maxn})
	for candidate in range(dialog.nforced, dialog.maxn):
		var position: int = dialog.disp.find(candidate)
		var cell := Vector2(28 + position % 8 * 64, 28 + floori(position / 8.0) * 72)
		var point: Vector2 = dialog._up.position + cell * dialog._k
		if position < 0 or dialog._cand_at(point) != candidate or dialog._sort_at(point) >= 0:
			fail("Sortie candidate has no visible hit target")
			return
		await mouse_input("sortie-select", point, true, {"person": dialog.cands[candidate], "candidate": candidate})
		if not dialog.chosen.has(candidate):
			fail("Sortie candidate was not selected")
			return
	var button: Dictionary = dialog.ctrl(1)
	if not button.enabled:
		fail("Sortie roster cannot be confirmed")
		return
	await mouse_input("sortie-confirm", (button.r as Rect2).get_center(), true)


func command(stage: Node, fallback: Dictionary, kinds: Array) -> Dictionary:
	var chosen := fallback
	if tape.replay and (cursor < tape.commands.size() or not tape.extend):
		if cursor >= tape.commands.size() or tape.commands[cursor].round != stage.turn:
			fail("Missing replay command %d for round %d" % [cursor, stage.turn])
			return {}
		chosen = tape.commands[cursor].command
	if chosen.get("kind") not in kinds:
		fail("Illegal command %s at %s" % [chosen, kinds])
		return {}
	return chosen


func commit(stage: Node, selected: Dictionary) -> void:
	flush_picture_times()
	record("player-command", {"round": stage.turn, "command": selected})
	cursor += 1


func player_idle(stage: Node) -> void:
	battle_round = stage.turn
	await get_tree().process_frame
	while stage.view._cam_tween != null and stage.view._cam_tween.is_running():
		await get_tree().process_frame
	var selectable := []
	var preferred: BUnit
	# The autoplay helper stops at slot 59, but the manual click handler does not.
	var all_slots: bool = tape.get("allPlayerSlots", false)
	var candidates: Array = stage.units if all_slots else stage.input._player_units()
	for unit: BUnit in candidates:
		if all_slots and (not unit.active() or unit.side() != 1 or unit.ai != 7 or (unit.flags & 0x80) != 0):
			continue
		if unit.acted or unit.confused() or stage.unit_at(unit.pos) != unit:
			continue
		selectable.append({"slot": unit.slot, "cell": [unit.pos.x, unit.pos.y]})
		if preferred == null:
			preferred = unit
	var camera: Vector2 = stage.view.camera.position
	battle_event(stage, "player-input", {"selectable": selectable,
		"objectives": stage.victory_text if stage.victory_text != "" else stage.goal_text,
		"camera": [camera.x, camera.y], "menuInput": "right-click-empty-cell"})
	wait_request("player-idle", {"round": stage.turn, "selectable": selectable})
	if first_round == 0:
		first_round = stage.turn
		await RenderingServer.frame_post_draw
		save_visibility_frame("first-player-turn")
	if stage.turn >= first_round + int(tape.playRounds):
		stop_capture("player-idle", {"round": stage.turn, "phase": stage.phase, "result": stage.result})
		return
	var fallback := {"kind": "select", "slot": preferred.slot} if preferred != null else {"kind": "end-phase"}
	var chosen := command(stage, fallback, ["select", "end-phase"])
	if chosen.is_empty():
		return
	if chosen.kind == "end-phase":
		await open_end_menu(stage)
		return
	var slot := int(chosen.get("slot", -1))
	if not selectable.any(func(row: Dictionary) -> bool: return row.slot == slot):
		fail("Slot %d is not selectable in round %d" % [slot, stage.turn])
		return
	active_slot = slot
	var unit: BUnit = stage.units[slot]
	commit(stage, chosen)
	var before := inputs
	await click_cell(stage, unit.pos, "select-unit", {"slot": slot})
	for frame in range(180):
		if inputs > before + 2 or complete or not is_instance_valid(stage):
			return
		await get_tree().process_frame
	if stage.input.idle:
		save_visibility_frame("unhandled-selection")
		fail("Selection did not reach the board for slot %d at %s" % [slot, unit.pos])


func attackable(unit: BUnit, cell: Vector2i) -> Array:
	return Rules.collect(unit, cell, Rules.attack_codes(unit), 0)


func best_cell(stage: Node, unit: BUnit, legal: Array) -> Vector2i:
	var held: Array = tape.get("holdSlots", [])
	if held.any(func(slot: Variant) -> bool: return int(slot) == unit.slot):
		return unit.pos
	var target: BUnit
	var nearest := 1 << 30
	for other: BUnit in stage.units:
		if not other.active() or not other.is_enemy_of(unit):
			continue
		var distance := Grid.manhattan(other.pos, unit.pos)
		if distance < nearest:
			nearest = distance
			target = other
	if target == null:
		return unit.pos
	var best := unit.pos
	var score := 1 << 30
	for cell: Vector2i in legal:
		var enemies := attackable(unit, cell)
		var value := Grid.manhattan(cell, target.pos)
		if not enemies.is_empty():
			value -= 10000
		if value < score or (value == score and cell == unit.pos):
			score = value
			best = cell
	return best


func player_stay(stage: Node, unit: BUnit, reach: Dictionary, why: int) -> void:
	if why != -1:
		fail("Selected slot %d cannot move (reason %d)" % [unit.slot, why])
		return
	var legal: Array = []
	var occupied := {}
	for other: BUnit in stage.units:
		if other != unit and other.active():
			occupied[other.pos] = true
	for cell: Vector2i in reach:
		if cell == unit.pos or Movement.dest_valid(unit, cell):
			legal.append(cell)
	legal.sort_custom(func(a: Vector2i, b: Vector2i) -> bool:
		return a.y < b.y or (a.y == b.y and a.x < b.x))
	# The original can require a second move after an action. Continue at its actual prompt.
	# Avoid visible occupants even if the native occupancy cache has not caught up.
	var available := legal.filter(func(cell: Vector2i) -> bool: return cell == unit.pos or not occupied.has(cell))
	# The native view highlights the flood range. Native clicks use the occupancy grid;
	# the automation separately avoids landing on an ally whose sprite is still there.
	var payload := {"slot": unit.slot, "from": [unit.pos.x, unit.pos.y],
		"reachedCells": cells(reach.keys()), "legalDestinations": cells(legal),
		"automationDestinations": cells(available)}
	battle_event(stage, "player-movement", payload)
	wait_request("player-movement", payload)
	var best := best_cell(stage, unit, available)
	var chosen := command(stage, {"kind": "move", "cell": [best.x, best.y]}, ["move"])
	if chosen.is_empty():
		return
	var target := Vector2i(int(chosen.cell[0]), int(chosen.cell[1]))
	if not legal.has(target):
		fail("Unreachable movement cell %s for slot %d" % [target, unit.slot])
		return
	active_slot = unit.slot
	commit(stage, chosen)
	await click_cell(stage, target, "move-unit", {"slot": unit.slot})


func command_menu(menu: Control) -> void:
	await get_tree().process_frame
	if stage_entries == 0:
		if Array(menu.items) != ["继续游戏", "读取进度"] or not menu._active:
			fail("Unexpected title load menu")
			return
		wait_request("load-menu", {"options": Array(menu.items)})
		await mouse_input("continue-autosave", menu._row_rect(0).get_center(), true, {"row": 0})
		return
	var stage: BattleStage = Game.main.stage
	if not ability_ids.is_empty():
		await ability_menu(menu)
		return
	if not pending_ability.is_empty():
		fail("Targeted command returned to a menu without succeeding: %s" % pending_ability)
		return
	var controls := []
	for row in menu.items.size():
		if menu._visible(row):
			controls.append({"label": menu.items[row], "enabled": menu._is_enabled(row),
				"box": rectangle(menu._row_rect(row))})
	wait_request("command-menu", {"title": menu.title, "box": rectangle(menu._rect), "controls": controls})
	var index := -1
	var action := "battle-command"
	if menu.title == BattleInput.MSG_END:
		var selected := command(stage, {"kind": "end-phase"}, ["end-phase"])
		if selected.is_empty():
			return
		index = menu.items.find("是")
		commit(stage, selected)
		active_slot = -1
	elif menu.items[0] == BattleInput.SYSTEM_MENU[0]:
		index = 0
		action = "battle-system-command"
	elif Array(menu.items) == BattleInput.MENU_LABELS:
		var can_attack: bool = menu._is_enabled(menu.items.find("攻击"))
		var kind := "attack" if can_attack else "wait"
		var selected := command(stage, {"kind": kind}, ["attack", "wait", "strategy", "item", "skill"])
		if selected.is_empty():
			return
		var labels := {"attack": "攻击", "wait": "待命", "strategy": "策略", "item": "道具", "skill": "必杀"}
		index = menu.items.find(labels[selected.kind])
		if index >= 0 and menu._visible(index) and menu._is_enabled(index):
			if selected.kind in ["strategy", "item", "skill"]:
				pending_ability = selected
				ability_list_clicked = false
				ability_target_clicked = false
			else:
				commit(stage, selected)
	if index < 0 or not menu._visible(index) or not menu._is_enabled(index):
		fail("No legal choice in menu %s: %s" % [menu.title, Array(menu.items)])
		return
	await mouse_input(action, menu._row_rect(index).get_center(), true,
		{"row": index, "label": menu.items[index], "title": menu.title, "slot": active_slot})


func ability_list(kind: String, unit: BUnit, ids: Array) -> void:
	if pending_ability.get("kind") != kind or unit.slot != active_slot or ability_list_clicked:
		fail("Unexpected %s list for slot %d" % [kind, unit.slot])
		return
	ability_ids = ids


func ability_menu(menu: Control) -> void:
	var kind: String = pending_ability.kind
	var ids := ability_ids
	ability_ids = []
	var expected_title: String = {"strategy": "策略", "item": "道具", "skill": "必杀"}[kind]
	if not menu._active or not menu.title.begins_with(expected_title) or ids.size() != menu.items.size():
		fail("Unexpected %s menu: %s" % [kind, menu.title])
		return
	var id := int(pending_ability.id)
	var index := ids.find(id)
	if index < 0 or not menu._is_enabled(index):
		fail("Planned %s %d has no enabled menu row" % [kind, id])
		return
	for _step in ids.size():
		if menu._visible(index):
			break
		if not await scroll_ability_row(menu, kind, id, index):
			return
	if not menu._visible(index):
		fail("Native scrolling did not expose planned %s %d" % [kind, id])
		return
	var controls := []
	for row in ids.size():
		if menu._visible(row):
			controls.append({"id": ids[row], "label": menu.items[row], "row": row,
				"enabled": menu._is_enabled(row), "box": rectangle(menu._row_rect(row))})
	wait_request(kind + "-select", {"slot": active_slot, "title": menu.title,
		"box": rectangle(menu._rect), "controls": controls})
	var stage: BattleStage = Game.main.stage
	var untargeted_strategy := kind == "strategy" and stage.strategy.pick_mode(id) == 0
	var untargeted_item := kind == "item" and int(Game.item(id).get("type", 0)) == 0x42
	if untargeted_strategy or untargeted_item:
		fail("Planned %s %d does not have a native target picker" % [kind, id])
		return
	var point: Vector2 = menu._row_rect(index).get_center()
	if menu._row_at(point) != index:
		fail("Planned %s %d has no native hit target" % [kind, id])
		return
	ability_list_clicked = true
	await mouse_input(kind + "-select", point, true,
		{"slot": active_slot, "id": id, "row": index, "label": menu.items[index], "title": menu.title})


func scroll_ability_row(menu: Control, kind: String, id: int, row: int) -> bool:
	var key := KEY_UP if row < menu._top else KEY_DOWN
	var previous: int = menu.sel
	var top: int = menu._top
	for pressed in [true, false]:
		var event := InputEventKey.new()
		event.keycode = key
		event.pressed = pressed
		Input.parse_input_event(event)
		await get_tree().process_frame
	if not menu._active or menu.sel == previous:
		fail("Native %s menu did not respond to the arrow key for ID %d" % [kind, id])
		return false
	record("input", {"action": "scroll-ability-menu", "details": {"ordinal": inputs,
		"round": battle_round, "event": "key_press", "key": "ArrowUp" if key == KEY_UP else "ArrowDown",
		"kind": kind, "id": id, "slot": active_slot, "row": row,
		"selection": [previous, menu.sel], "top": [top, menu._top]}})
	inputs += 1
	return true


func ability_target_slot(stage: BattleStage, unit: BUnit, cell: Vector2i,
		mode: int, id: int, item_mode: int, area: int, ally: bool) -> int:
	if not stage.view.in_bounds(cell):
		return 0xff
	var kind: String = pending_ability.kind
	var occupant: BUnit = stage.unit_at(cell)
	if mode >= 4:
		var check := stage.strategy.cell_check(id, cell)
		if check == 1:
			return 0xff
		if check >= 2:
			# The regular ally item handler requires a unit result.
			return 0xff if kind == "item" and item_mode == 0 else 0xfe
	elif kind != "skill" and occupant == null and area != 0 \
			and stage.input._empty_cell_ok(unit, cell, area, mode, ally, id, item_mode):
		return 0xfe
	if occupant == null or ally != (occupant.side() == unit.side()):
		return 0xff
	if item_mode > 1 and Rules.evb(4052) != 4 and occupant.kind != 0:
		return 0xff
	if kind == "strategy" and Rules.target_valid(id, unit, occupant) != "":
		return 0xff
	if kind == "item" and item_mode == 0 and not stage.actions.item_usable(id, occupant, 1):
		return 0xff
	return occupant.slot


func ability_target(stage: BattleStage, unit: BUnit, cells: Array, mode: int,
		id: int, item_mode: int, area: int, ally: bool) -> void:
	if not ability_list_clicked or pending_ability.is_empty() or int(pending_ability.id) != id \
			or unit.slot != active_slot or ability_target_clicked:
		fail("Unexpected native target picker for ID %d, mode %d" % [id, mode])
		return
	var kind: String = pending_ability.kind
	var targets := []
	var legal := []
	var by_cell := {}
	for cell: Vector2i in cells:
		var slot := ability_target_slot(stage, unit, cell, mode, id, item_mode, area, ally)
		if slot == 0xff or by_cell.has(cell):
			continue
		by_cell[cell] = slot
		var point := [cell.x, cell.y]
		legal.append(point)
		if slot != 0xfe:
			targets.append({"slot": slot, "cell": point, "hp": stage.units[slot].hp})
	wait_request(kind + "-target", {"slot": active_slot, "id": id, "mode": mode,
		"itemMode": item_mode, "targets": targets, "legalCells": legal})
	var selected := Vector2i(int(pending_ability.cell[0]), int(pending_ability.cell[1]))
	if not by_cell.has(selected):
		fail("Planned %s %d has no legal native target at %s" % [kind, id, selected])
		return
	ability_target_clicked = true
	await click_cell(stage, selected, kind + "-target",
		{"slot": active_slot, "id": id, "target": by_cell[selected]})


func ability_performed(stage: BattleStage, unit: BUnit, kind: String, id: int,
		cell: Vector2i, performed: bool) -> void:
	var observed := {"kind": kind, "id": id, "cell": [cell.x, cell.y]}
	if not performed or not ability_target_clicked or active_slot != unit.slot \
			or pending_ability.get("kind") != kind or int(pending_ability.id) != id \
			or int(pending_ability.cell[0]) != cell.x or int(pending_ability.cell[1]) != cell.y:
		fail("Native targeted command did not complete as planned: %s" % observed)
		return
	record("ability-result", {"round": stage.turn, "slot": unit.slot, "command": observed})
	commit(stage, observed)
	pending_ability = {}
	ability_list_clicked = false
	ability_target_clicked = false


func ability_finished() -> void:
	if not pending_ability.is_empty():
		fail("Native targeted command ended without a successful target: %s" % pending_ability)


func attack_target(stage: Node, unit: BUnit, targets: Array, mode: int) -> void:
	if mode != 1 or targets.is_empty():
		fail("Unexpected target picker mode %d" % mode)
		return
	var options := targets.map(func(enemy: BUnit) -> Dictionary:
		return {"slot": enemy.slot, "cell": [enemy.pos.x, enemy.pos.y], "hp": enemy.hp})
	# Direct occupants and accepted clicks differ for area weapons. Ask the
	# original picker about empty tiles only after it has opened for a hostile.
	var legal: Array = []
	var area := Rules.phys_area(unit)
	for cell: Vector2i in Rules.codes_cells(Rules.attack_codes(unit), unit.pos):
		if not stage.view.in_bounds(cell):
			continue
		var occupant: BUnit = stage.unit_at(cell)
		if occupant != null:
			if occupant.side() != unit.side():
				legal.append([cell.x, cell.y])
		elif area != 0 and stage.input._empty_cell_ok(unit, cell, area, mode, false, -1, 0):
			legal.append([cell.x, cell.y])
	wait_request("attack-target", {"slot": unit.slot, "targets": options, "legalCells": legal})
	var target: BUnit = targets[0]
	for enemy: BUnit in targets:
		if enemy.hp < target.hp:
			target = enemy
	var chosen := command(stage, {"kind": "target", "slot": target.slot}, ["target"])
	if chosen.is_empty():
		return
	var slot := int(chosen.get("slot", -1))
	if not options.any(func(row: Dictionary) -> bool: return row.slot == slot):
		fail("Target slot %d is outside the actual attack range" % slot)
		return
	target = stage.units[slot]
	commit(stage, chosen)
	await click_cell(stage, target.pos, "attack-target", {"slot": unit.slot, "target": target.slot})


func board_click_camera(world: Vector2, viewport: Vector2, safe: Rect2, overview: Rect2,
		clamp_camera: Callable) -> Vector2:
	var centered: Vector2 = clamp_camera.call(world - viewport / 2)
	var point := world - centered
	if not overview.has_point(point):
		return centered
	var best := centered
	var distance := INF
	for uncovered: Vector2 in [
		Vector2(overview.position.x - 8, point.y), Vector2(overview.end.x + 8, point.y),
		Vector2(point.x, overview.position.y - 8), Vector2(point.x, overview.end.y + 8),
	]:
		var camera: Vector2 = clamp_camera.call(world - uncovered)
		var projected := world - camera
		var shift := camera.distance_squared_to(centered)
		if safe.has_point(projected) and not overview.has_point(projected) and shift < distance:
			best = camera
			distance = shift
	return best


func click_cell(stage: Node, cell: Vector2i, label: String, details: Dictionary) -> void:
	await get_tree().process_frame
	var safe := Rect2(20, 20, 600, 365)
	var point := field_point(stage, cell)
	# The modeless overview takes mouse input even when a playable unit is underneath it.
	var overview: Control = stage.overview
	var covered := Rect2()
	if is_instance_valid(overview) and overview.is_visible_in_tree():
		covered = overview.get_global_rect()
	if not safe.has_point(point) or covered.has_point(point):
		var size := get_viewport().get_visible_rect().size
		var current: Vector2 = stage.view.camera.position
		var center: Vector2 = stage.view.cell_center(cell)
		var destination := board_click_camera(center, size, safe, covered, stage.view.clamp_cam)
		if covered.has_point(center - destination):
			var close_point: Vector2 = overview.get_global_transform() * overview._close_box().get_center()
			await mouse_input("close-overview", close_point, true, {"round": stage.turn})
			if overview.is_visible_in_tree():
				fail("Could not close the overview covering map cell %s" % cell)
				return
			covered = Rect2()
			destination = current if safe.has_point(point) else stage.view.clamp_cam(center - size / 2)
		if destination != current or not safe.has_point(point):
			if not await pan_to_cell(stage, cell, safe, covered, destination):
				return
			point = field_point(stage, cell)
	if not get_viewport().get_visible_rect().has_point(point) or covered.has_point(point):
		fail("Map cell %s is not exposed at the observed click point %s" % [cell, point])
		return
	var data := details.duplicate()
	data["cell"] = [cell.x, cell.y]
	await mouse_input(label, point, true, data)


func pan_to_cell(stage: Node, cell: Vector2i, safe: Rect2, covered: Rect2, destination: Vector2) -> bool:
	var middle := Vector2(320, 220)
	if covered.has_point(middle):
		middle = Vector2(safe.position.x + 12, safe.end.y - 12)
	if covered.has_point(middle):
		fail("No board drag point outside the overview for cell %s" % cell)
		return false
	var transform := get_viewport().get_screen_transform()
	var drag: Vector2 = destination - stage.view.camera.position
	record("input", {"action": "pan-board", "details": {"ordinal": inputs, "logical": [middle.x, middle.y],
		"delta": [drag.x, drag.y], "event": "middle_drag", "round": stage.turn}})
	inputs += 1
	var down := InputEventMouseButton.new()
	down.position = transform * middle
	down.global_position = down.position
	down.button_index = MOUSE_BUTTON_MIDDLE
	down.pressed = true
	Input.parse_input_event(down)
	await get_tree().process_frame
	var motion := InputEventMouseMotion.new()
	motion.position = down.position
	motion.global_position = down.position
	motion.relative = -(transform.basis_xform(drag))
	motion.button_mask = MOUSE_BUTTON_MASK_MIDDLE
	Input.parse_input_event(motion)
	await get_tree().process_frame
	var up := InputEventMouseButton.new()
	up.position = down.position
	up.global_position = down.position
	up.button_index = MOUSE_BUTTON_MIDDLE
	Input.parse_input_event(up)
	await get_tree().process_frame
	return true
