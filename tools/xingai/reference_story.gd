extends "res://reference_player.gd"
## Observe the normal title/load/camp flow in a disposable project.

var expected_visit: Dictionary = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_VISIT"))
var expected_first_wait: Dictionary = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_FIRST_WAIT"))
var expected_automatic: Array = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_AUTOMATIC"))
var requested_choices: Dictionary = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_CHOICES"))
var choice_visits := {}
var automatic_answers := {}
var camp_actor := OS.get_environment("XINGAI_CAPTURE_ACTOR").to_int()
var camp_actors: Array = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_ACTORS"))
var requested_roster: Array = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_SORTIE_ROSTER"))
var requested_accessory := OS.get_environment("XINGAI_CAPTURE_ACCESSORY")
var requested_equipment: Array = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_EQUIP_PEOPLE"))
var equipment_stage: Node
var auto_camp := OS.get_environment("XINGAI_CAPTURE_AUTO_CAMP") == "1"
var camp_visits := {}
var camp_location := ""
var decline_skip := -1
var stop_at_entry := OS.get_environment("XINGAI_CAPTURE_STOP_AT_ENTRY") == "1"
var actor_clicks := 0
var stage_entries := 0
var first_wait_seen := false
var sortie_opened := false
var terminal_exit := false


func title(menu: Control) -> void:
	if started:
		await terminal_title(menu)
		return
	if not logo_rendered:
		fail("Expected the title after the natural logo playback")
		return
	started = true
	await get_tree().process_frame
	var point := Vector2(menu.X + menu.W / 2.0, menu.Y0 + menu.STEP + menu.H / 2.0)
	wait_request("title", {"control": "load"})
	await mouse_input("title-load", point, true)


func before_scripted_exit(main: Node) -> void:
	if terminal_exit or stage_entries == 0 or not first_wait_seen or not Game.ending_reached \
			or not is_instance_valid(main.stage) or main.stage.is_queued_for_deletion():
		fail("Scripted ending did not run in a live story stage")
		return
	terminal_exit = true
	snapshot("scenario-exit", {"file": location.scenario, "operation": "op_6a",
		"endingReached": Game.ending_reached, "beforeStageTeardown": true})


func terminal_title(menu: Control) -> void:
	if not terminal_exit:
		fail("Unexpected return to the title without a scripted ending")
		return
	await get_tree().process_frame
	await get_tree().process_frame
	var main := menu.get_parent()
	var background: Sprite2D = main._title_bg
	var return_state := {"menuVisible": menu.is_visible_in_tree(), "menuActive": menu._active,
		"backgroundVisible": background != null and background.is_visible_in_tree() and background.texture != null,
		"stageReleased": main.stage == null and main.get_node_or_null("Stage") == null,
		"endingReached": Game.ending_reached, "track": audio.current_track,
		"playing": audio.bgm_player.playing}
	if not (return_state.menuVisible and return_state.menuActive and return_state.backgroundVisible
			and return_state.stageReleased and return_state.endingReached
			and return_state.track == 18 and return_state.playing):
		fail("Expected a visible, active title after the ending stage was released: " + str(return_state))
		return
	save_frame("terminal-title")
	record("terminal-title", return_state)
	mark_complete()


func menu_wait(menu: Control) -> void:
	await get_tree().process_frame
	if stage_entries != 0 or Array(menu.items) != ["继续游戏", "读取进度"] or not menu._active:
		fail("Unexpected native menu: " + str(menu.items))
		return
	wait_request("load-menu", {"options": Array(menu.items)})
	await mouse_input("continue-autosave", menu._row_rect(0).get_center(), true, {"row": 0})


func native_load(slot: int, path: String) -> void:
	if slot != Game.AUTO_SLOT or Game.autoplay or Game.demo:
		fail("Replay did not take the normal title autosave path")
		return
	record("native-load", {"slot": slot, "bodySha256": FileAccess.get_sha256(path)})


func begin_scenario(file: String, index: int) -> void:
	stage_entries += 1
	super.begin_scenario(file, index)


func stage_checkpoint(file: String, index: int, extra: Dictionary) -> bool:
	var save: Variant = Game.read_save(Game.AUTO_SLOT)
	if not extra.is_empty() or not save is Dictionary or save.get("extra") != {} \
			or save.get("scenario") != index or save.get("mem") != Mem.snapshot() \
			or Game.autoplay or Game.demo:
		fail("The normal stage-entry autosave does not match live state")
		return true
	if stage_entries == 1:
		if file != expected_visit.file or index != int(expected_visit.index):
			fail("Native load reached the wrong scenario")
			return true
		return false
	if not first_wait_seen:
		var hop := stage_entries - 2
		if not expected_first_wait.is_empty() or hop >= expected_automatic.size() \
				or expected_automatic[hop].file != file or int(expected_automatic[hop].index) != index:
			fail("Unexpected successor before the verified first wait: " + file)
			return true
	var stopping := sortie_opened or stop_at_entry or file.begins_with("S_")
	var folder := output
	if not stopping:
		folder = output.path_join("entries").path_join("%02d-%s" % [stage_entries - 1, file])
		if not file.begins_with("R_") or DirAccess.make_dir_recursive_absolute(folder) != OK:
			fail("Reached a non-story destination before the camp sortie: " + file)
			return true
	for path in [Game.save_path(Game.AUTO_SLOT), Game._info_path(Game.AUTO_SLOT)]:
		if not FileAccess.file_exists(path) or DirAccess.copy_absolute(
				ProjectSettings.globalize_path(path), folder.path_join(path.get_file())) != OK:
			fail("Could not copy the native stage-entry autosave: " + path)
			return true
	if stopping:
		record("destination-entry", {"file": file, "index": index, "beforeStageStart": true})
		mark_complete()
		return true
	record("intermediate-entry", {"file": file, "index": index, "folder": folder.substr(output.length() + 1)})
	return false


func script_loaded(_file: String) -> bool:
	return false


func snapshot(label: String, details: Dictionary = {}) -> void:
	if label == "scenario-exit":
		details = details.duplicate()
		var viewport := get_viewport().get_visible_rect().size
		details["viewport"] = [int(viewport.x), int(viewport.y)]
	super.snapshot(label, details)


func observes_windows() -> bool:
	return true


func wait_request(kind: String, payload: Dictionary) -> void:
	if auto_camp and kind == "choice":
		decline_skip = non_skip_row(payload.options)
	if stage_entries > 0 and not first_wait_seen:
		if stage_entries <= expected_automatic.size():
			fail("Unexpected wait on a verified automatic story: " + location.scenario)
			return
		if expected_first_wait.is_empty():
			# The previous probe stopped at the stage entry, before the first wait.
			first_wait_seen = true
			super.wait_request(kind, payload)
			return
		var expected: Dictionary = expected_first_wait.payload
		if location.scene != int(expected_first_wait.scene) \
				or location.section != int(expected_first_wait.section) \
				or location.instruction != int(expected_first_wait.instruction) \
				or kind != expected.kind or payload.get("speaker") != int(expected.speaker) \
				or payload.get("text") != expected.text or payload.get("style") != int(expected.style):
			fail("First story wait differs from the verified visit: %s %s" % [location, payload])
			return
		first_wait_seen = true
	super.wait_request(kind, payload)


func requested_row(count := 0) -> int:
	var site := "%d.%d.%d" % [location.scene, location.section, location.instruction]
	var key: String = location.scenario + ":" + site
	# A story may send the player back to its own entry for a wrong answer.
	# Change the default only on a fresh visit. Keep explicit choices intact.
	if auto_camp and count > 1 and not requested_choices.has(key) and not requested_choices.has(site):
		var previous: Dictionary = automatic_answers.get(key, {})
		if previous.get("stage") != stage_entries:
			var answer := (int(previous.get("row", -1)) + 1) % count
			automatic_answers[key] = {"stage": stage_entries, "row": answer}
		return int(automatic_answers[key].row)
	var rows: Variant = requested_choices.get(key, requested_choices.get(site, 0))
	if rows is Array:
		var visit := int(choice_visits.get(key, 0))
		choice_visits[key] = visit + 1
		return int(rows[visit]) if visit < rows.size() else -1
	return int(rows)


func next_choice(count: int) -> int:
	var row := decline_skip if decline_skip != -1 else requested_row(count)
	decline_skip = -1
	if row < 0 or row >= count:
		fail("Choice row %d is unavailable at %s" % [row, location])
		return -1
	choices += 1
	return row


func system_dialog(window: Control) -> void:
	var labels: Array = window._buttons.map(func(row: Array) -> String: return row[1])
	var lines := Array(window._lines)
	wait_request("system-dialog", {"options": labels, "text": lines})
	await get_tree().process_frame
	if not is_instance_valid(window) or not window.is_visible_in_tree():
		fail("System dialog is not visible")
		return
	var row := requested_row()
	if row < 0 or row >= labels.size():
		fail("System dialog row %d is unavailable at %s" % [row, location])
		return
	var button: Rect2 = window._buttons[row][0]
	var targets: Array = window._buttons.map(func(control: Array) -> Array: return rectangle(control[0]))
	measure_control(window._rect, targets, row, "", lines, {"buttonLabels": labels})
	await mouse_input("confirm_dialog", button.get_center(), true, {"row": row, "button": labels[row]})


func training_command(window: Control, round_number: int, landscape: int, begun: bool, fighters: Array) -> void:
	await get_tree().process_frame
	if not is_instance_valid(window) or not window.is_visible_in_tree() or window.mode != 1 or window.scripted != 1:
		fail("Expected a visible scripted normal training window")
		return
	var command := "attack" if begun else "start"
	var commands := []
	var controls := []
	var targets := []
	var labels := []
	var hit := -1
	var point := Vector2.ZERO
	var names := {0x507: command, 0x508: "strategy", 0x509: "item", 0x50b: "flee"}
	var origin: Vector2 = window._client_origin()
	for id in window._buttons:
		var button: Array = window._buttons[id]
		var bounds: Rect2 = button[0]
		bounds.position += origin
		var enabled: bool = window.enabled.get(id, false)
		var command_name: String = names.get(id, "")
		if enabled:
			commands.append(command_name)
		if id == 0x507:
			hit = targets.size()
			point = bounds.get_center()
		targets.append(rectangle(bounds))
		labels.append(button[1])
		controls.append({"command": command_name, "label": button[1], "enabled": enabled, "bounds": rectangle(bounds)})
	if commands != [command] or hit < 0 or window._button_at(point) != 0x507:
		fail("Normal training window did not offer the expected command: " + command)
		return
	wait_request("training-command", {"entry": "script", "mode": 1, "landscape": landscape,
		"round": round_number, "fighters": fighters, "commands": commands})
	measure_control(window.win_rect, targets, hit, "", labels, {"trainingControls": controls})
	await mouse_input("training-command", point, true, {
		"command": command, "label": labels[hit], "round": round_number})


func training_result(player: int, opponent: int, landscape: int, mode: int, result: int) -> void:
	record("training-result", {"player": player, "opponent": opponent, "landscape": landscape,
		"mode": mode, "result": result})


func non_skip_row(options: Array) -> int:
	# -1 leaves the ordinary choice policy intact. Never guess a skip dialog.
	var skip := false
	var enter_battle := -1
	for i in options.size():
		var label := str(options[i]).strip_edges().replace("过", "過")
		if label in ["不跳過", "不跳過本關"]:
			return i
		# R_073 offers entry to a named battle alongside a bare skip button.
		if options.size() == 2 and label.begins_with("进入「") and label.ends_with("战」"):
			enter_battle = i
		if label.contains("跳過") or label.contains("跳到下一關"):
			skip = true
	if skip and enter_battle >= 0:
		return enter_battle
	return -2 if skip else -1


func next_camp_person(stage: Node) -> int:
	var key := "%s:%d" % [location.scenario, stage.vm.scene]
	if key != camp_location:
		camp_location = key
		camp_visits.clear()
	var selected := -1
	var best := INF
	for section in stage.vm.sections(stage.vm.scene):
		for condition in section.conditions:
			if condition.name != "test_clicked":
				continue
			# Use the same argument lookup as StoryStage.op_test_clicked.
			# R_125 includes a person ID read from an event variable.
			var person: int = stage.u16(condition, 0)
			if int(camp_visits.get(person, 0)) >= 6:
				continue
			var actor: Node = stage.actors.get(person)
			if actor == null or stage.actor_at(actor.screen_rect().get_center()) != person:
				continue
			# Prefer distinct ordinary conversations before repeating a person.
			var priority := 0
			for instruction in section.body:
				var predicate: Dictionary = instruction.get("cond", {})
				if predicate.get("name") != "choice":
					continue
				var labels := Array(str(predicate.args[0]).split("\n"))
				priority = maxi(priority, 1 if non_skip_row(labels) == -1 else 2)
			var score := int(camp_visits.get(person, 0)) * 3 + priority
			if score < best:
				best = score
				selected = person
	return selected


func actor_wait(stage: Node) -> void:
	await get_tree().process_frame
	var button: Button = stage._toolbar[3]
	location = {"scenario": location.scenario, "scene": stage.vm.scene, "section": null, "instruction": null}
	var pending_actor := actor_clicks < camp_actors.size()
	# process_frame fires before StoryStage._process refreshes the toolbar.
	# Allow it to apply the new waiting state before assuming another actor is needed.
	if not pending_actor and (button.disabled or not button.is_visible_in_tree()):
		await get_tree().process_frame
	if not pending_actor and not sortie_opened and button.is_visible_in_tree() and not button.disabled:
		if (not requested_accessory.is_empty() or not requested_equipment.is_empty()) and equipment_stage == null:
			var equipment_button: Button = stage._toolbar[2]
			if not equipment_button.is_visible_in_tree() or equipment_button.disabled:
				fail("Camp equipment toolbar is unavailable")
				return
			equipment_stage = stage
			await equipment_click("equipment-open", equipment_button.get_global_rect(), equipment_button.tooltip_text)
			return
		sortie_opened = true
		var bounds := button.get_global_rect()
		wait_request("camp", {"control": "sortie", "label": button.tooltip_text})
		measure_camp([bounds], [camp_target("sortie-open", bounds, button.tooltip_text, true)], 0)
		await mouse_input("sortie-open", bounds.get_center(), true)
		return
	var person := next_camp_person(stage) if auto_camp else camp_actor
	if not camp_actors.is_empty():
		person = int(camp_actors[actor_clicks]) if pending_actor else -1
	var actor: Node = stage.actors.get(person)
	var limit := 40 if auto_camp else 8
	if not sortie_opened and actor != null and (not camp_actors.is_empty() or actor_clicks < limit):
		var point: Vector2 = actor.screen_rect().get_center()
		if stage.actor_at(point) == person:
			actor_clicks += 1
			camp_visits[person] = int(camp_visits.get(person, 0)) + 1
			wait_request("camp", {"control": "actor", "person": person})
			var size := get_viewport().get_visible_rect().size
			var view := Rect2(0, stage.VIEW_Y, size.x, 400)
			var bounds: Rect2 = actor.screen_rect()
			record("window", {"viewport": [size.x, size.y],
				"actor": {"person": person, "bounds": rectangle(bounds.intersection(view)),
					"hitBounds": rectangle(bounds.grow(-4).intersection(view))}})
			await mouse_input("story-actor", point, true, {"person": person})
			return
	fail("Unsupported camp wait in %s scene %d. Visible actors: %s" % [
		location.scenario, stage.vm.scene, stage.actors.keys()])


func equipment_click(action: String, bounds: Rect2, label: String, details := {}) -> void:
	var size := get_viewport().get_visible_rect().size
	record("window", {"viewport": [size.x, size.y], "equipment": {
		"action": action, "bounds": rectangle(bounds), "label": label, "enabled": true, "details": details}})
	await mouse_input(action, bounds.get_center(), true, details)


func equipment_scroll(dialog: Control, list: Dlg66.ListView, direction: int) -> bool:
	var bounds := list.body_rect()
	var point := bounds.get_center()
	if dialog._ctrl_at(point) != 0x5b1:
		fail("Warehouse wheel has no legal hit target")
		return false
	var details := {"person": dialog.panel.pid, "direction": direction, "top": list.top,
		"rowCount": list.rows.size(), "visibleRows": list.visible_rows()}
	var size := get_viewport().get_visible_rect().size
	record("window", {"viewport": [size.x, size.y], "equipment": {
		"action": "equipment-scroll", "bounds": rectangle(bounds), "label": "", "enabled": true, "details": details}})
	var data := details.duplicate()
	data.merge({"ordinal": inputs, "action": "equipment-scroll", "device": "mouse",
		"event": "wheel", "logical": [point.x, point.y]})
	inputs += 1
	record("input", data)
	var position_on_window := get_viewport().get_screen_transform() * point
	var wheel := InputEventMouseButton.new()
	wheel.button_index = MOUSE_BUTTON_WHEEL_DOWN if direction > 0 else MOUSE_BUTTON_WHEEL_UP
	wheel.position = position_on_window
	wheel.global_position = position_on_window
	wheel.pressed = true
	Input.parse_input_event(wheel)
	await get_tree().process_frame
	var expected_top := clampi(int(details.top) + 3 * direction, 0, int(details.rowCount) - int(details.visibleRows))
	if list.top == int(details.top) or list.top != expected_top:
		fail("Physical warehouse wheel did not display the expected rows")
		return false
	var release := wheel.duplicate() as InputEventMouseButton
	release.pressed = false
	Input.parse_input_event(release)
	record("equipment-scroll-result", {"top": list.top})
	return true


func equip_accessory(dialog: Control) -> void:
	await get_tree().process_frame
	var legacy := not requested_accessory.is_empty()
	var requests := [[0, requested_accessory.to_int()]] if legacy else requested_equipment
	if equipment_stage == null or requests.is_empty() or dialog.panel.pid != 0:
		fail("Unexpected equipment dialog or initial person")
		return
	for index in requests.size():
		var person := int(requests[index][0])
		var item := int(requests[index][1])
		var slot := ItemText66.category(item)
		var target_index: int = dialog.panel.pids.find(person)
		if target_index < 0 or slot < 0 or slot > 2 or (legacy and slot != 2):
			fail("Person %d or item %d unavailable for requested equipment" % [person, item])
			return
		var selected: int = dialog.panel.pids.find(dialog.panel.pid)
		while selected != target_index:
			var forward := target_index > selected
			var step := 1 if forward else -1
			var control: Dictionary = dialog.ctrl(0x404 if forward else 0x403)
			if not control.enabled:
				fail("Requested equipment person is unreachable")
				return
			var selected_person: int = dialog.panel.pids[selected + step]
			await equipment_click("equipment-next" if forward else "equipment-previous", control.r,
				control.text, {"person": selected_person})
			if dialog.panel.pid != selected_person:
				fail("Physical person selection did not update the equipment dialog")
				return
			selected += step
		var suffix := "" if legacy else "-%02d" % (index + 1)
		if not await equip_warehouse_row(dialog, person, item, slot, legacy, suffix):
			return
	var close: Dictionary = dialog.ctrl(2)
	if not close.enabled:
		fail("Equipment close button is disabled")
		return
	await equipment_click("equipment-close", close.r, close.text)
	if not equipment_stage._waiting_click:
		fail("Closing equipment did not restore the camp")
		return
	await actor_wait(equipment_stage)


func equip_warehouse_row(dialog: Control, person: int, item: int, slot: int, legacy: bool, suffix: String) -> bool:
	var worn := Mem.person_addr(person) + 0x2e + 3 * slot
	if Mem.r8(worn) == item:
		fail("Person %d already wears item %d" % [person, item])
		return false
	var list: Dlg66.ListView = dialog.list(0x5b1)
	var index := -1
	var bottom := mini(list.top + list.visible_rows(), list.rows.size())
	for visible_index in range(list.top, bottom):
		if list.rows[visible_index]["data"].item == item and list.row_enabled(visible_index):
			index = visible_index
			break
	if index < 0 and not legacy:
		for candidate in list.rows.size():
			if list.rows[candidate]["data"].item == item and list.row_enabled(candidate):
				index = candidate
				break
	if index < 0:
		fail("No usable warehouse row for item %d" % item)
		return false
	while index < list.top or index >= list.top + list.visible_rows():
		if not await equipment_scroll(dialog, list, -1 if index < list.top else 1):
			return false
	var body := list.body_rect()
	var row: Dictionary = list.rows[index]["data"]
	var bounds := Rect2(body.position + Vector2(0, (index - list.top) * list.ROW),
		Vector2(body.size.x, list.ROW)).intersection(body)
	var details := {"person": person, "item": item, "warehouseSlot": row.slot, "name": Game.item(item).name}
	if not legacy:
		details["equipmentSlot"] = slot
	save_frame("equipment-before" + suffix)
	await equipment_click("equipment-equip", bounds, details.name, details)
	if Mem.r8(worn) != item or Mem.r8(Game.BAG + 3 * int(row.slot)) == item \
			or (slot < 2 and (Mem.r8(worn + 1) != row.lvl or Mem.r8(worn + 2) != row.exp)):
		fail("Physical warehouse click did not equip the requested item")
		return false
	record("equipment-result", details)
	save_frame("equipment-after" + suffix)
	return true


func select_roster(dialog: Control) -> void:
	await get_tree().process_frame
	var people: Array = dialog.cands.duplicate()
	people.sort()
	wait_request("sortie", {"candidates": people, "forced": dialog.cands.slice(0, dialog.nforced),
		"maximum": dialog.maxn})
	var candidates := range(dialog.nforced, dialog.maxn)
	if not requested_roster.is_empty():
		var minimum := maxi(dialog.nforced, maxi(1, dialog.maxn * 2 / 3))
		if requested_roster.size() < minimum or requested_roster.size() > dialog.maxn:
			fail("Requested sortie roster has an illegal size")
			return
		candidates = []
		for index in requested_roster.size():
			var person := int(requested_roster[index])
			var candidate: int = dialog.cands.find(person)
			if candidate < 0 or (index < dialog.nforced and candidate != index) or (index >= dialog.nforced and candidate < dialog.nforced):
				fail("Requested sortie does not match available or forced candidates: " + str(person))
				return
			if index >= dialog.nforced:
				candidates.append(candidate)
	for candidate in candidates:
		var position: int = dialog.disp.find(candidate)
		var cell := Vector2(8 + position % 8 * 64 + 20, 8 + (position / 8) * 72 + 20)
		var point: Vector2 = dialog._up.position + cell * dialog._k
		if position < 0 or dialog._cand_at(point) != candidate or dialog._sort_at(point) >= 0:
			fail("Sortie candidate has no legal hit target: " + str(dialog.cands[candidate]))
			return
		measure_sortie(dialog, position)
		await mouse_input("sortie-select", point, true, {"person": dialog.cands[candidate], "candidate": candidate})
		if not dialog.chosen.has(candidate):
			fail("Sortie click did not select the expected person")
			return
	var button: Dictionary = dialog.ctrl(1)
	var point := (button.r as Rect2).get_center()
	if not button.enabled or not button.visible or dialog._ctrl_at(point) != 1:
		fail("Sortie roster cannot be confirmed")
		return
	measure_sortie(dialog, dialog.disp.size())
	await mouse_input("sortie-confirm", point, true)


func camp_target(action: String, bounds: Rect2, label: String, enabled: bool) -> Dictionary:
	return {"action": action, "bounds": rectangle(bounds), "label": label, "enabled": enabled}


func measure_camp(boxes: Array, targets: Array, hit: int, roster := {}) -> void:
	var size := get_viewport().get_visible_rect().size
	record("window", {"viewport": [size.x, size.y], "boxes": boxes.map(rectangle),
		"camp": {"targets": targets, "hit": hit, "roster": roster}})


func measure_sortie(dialog: Control, hit: int) -> void:
	var targets := []
	for position in dialog.disp.size():
		var candidate: int = dialog.disp[position]
		# Match the upper picture's hit grid, including the cropped last column.
		var offset := Vector2(8 + position % 8 * 64, 8 + (position / 8) * 72)
		var cell := Rect2(dialog._up.position + offset * dialog._k, Vector2(64, 72) * dialog._k)
		var person: int = dialog.cands[candidate]
		var enabled: bool = candidate >= dialog.nforced and (dialog.chosen.has(candidate) or dialog.chosen.size() < dialog.maxn)
		var target := camp_target("sortie-select", cell.intersection(dialog._up), Game.person(person).name, enabled)
		target["person"] = person
		targets.append(target)
	var button: Dictionary = dialog.ctrl(1)
	targets.append(camp_target("sortie-confirm", button.r, button.text, button.enabled and button.visible))
	# Dlg66 draws the border three pixels outside the client and caption.
	var client: Rect2 = dialog.client_rect()
	var frame := Rect2(client.position - Vector2(3, dialog.CAP_H + 3), client.size + Vector2(6, dialog.CAP_H + 6))
	measure_camp([frame, dialog._up, dialog._lo], targets, hit,
		{"selected": dialog.chosen.map(func(candidate: int) -> int: return dialog.cands[candidate]), "maximum": dialog.maxn})


func sortie_result(selected: Array, forced: Array, maximum: int, parameter: int, showed_dialog: bool) -> void:
	record("sortie-result", {"selected": selected, "forced": forced, "maximum": maximum,
		"parameter": parameter, "showedDialog": showed_dialog})
