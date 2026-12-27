extends Node
## Runs only inside the disposable Godot diagnostic project.

var branch := OS.get_environment("XINGAI_CAPTURE_ROUTE")
var output := OS.get_environment("XINGAI_CAPTURE_OUTPUT")
var replay := OS.get_environment("XINGAI_CAPTURE_SCENARIO")
var replay_destination := OS.get_environment("XINGAI_CAPTURE_DESTINATION")
var location := {"scenario": null, "scene": null, "section": null, "instruction": null}
var choices := 0
var inputs := 0
var draws := 0
var states := 0
var game: Node
var memory: Node
var audio: Node
var started := false
var complete := false
var mixer := AudioEffectCapture.new()
var logo_rendered := false
var opening_wait := ""
var replay_sortie_opened := false
var replay_entered := false


func _ready() -> void:
	game = get_node("/root/Game")
	memory = get_node("/root/Mem")
	audio = get_node("/root/Audio")
	mixer.buffer_length = 8.0
	AudioServer.add_bus_effect(0, mixer)
	diagnostic("environment", {
		"profile": ProjectSettings.globalize_path("user://"),
		"display": DisplayServer.get_name(),
		"audio": AudioServer.get_driver_name(),
	})


func diagnostic(kind: String, data: Dictionary) -> void:
	print("@@XINGAI_DIAGNOSTIC ", JSON.stringify({"kind": kind, "data": data}))


func record(kind: String, data: Dictionary) -> void:
	var event := location.duplicate()
	event.merge({"kind": kind, "data": data})
	print("@@XINGAI ", JSON.stringify(event))


func section(scene: int, index: int) -> void:
	location["scene"] = scene
	location["section"] = index
	location["instruction"] = null


func begin_scenario(file: String, index: int) -> void:
	location = {"scenario": file, "scene": null, "section": null, "instruction": null}
	snapshot("scenario-entry", {"index": index})
	if OS.get_environment("XINGAI_CAPTURE_ENTRY_SAVE") == file:
		for path in [Game.save_path(Game.AUTO_SLOT), Game._info_path(Game.AUTO_SLOT)]:
			if DirAccess.copy_absolute(ProjectSettings.globalize_path(path),
					output.path_join(path.get_file())) != OK:
				fail("Could not archive the stage-entry autosave: " + path)
				return


func script_loaded(file: String) -> bool:
	var destination := "R_107" if branch == "accept" else "R_110"
	if not replay.is_empty():
		if file == replay:
			replay_entered = true
		if not replay_entered:
			return false
		destination = replay_destination
	if file != destination:
		return false
	location["scene"] = 0
	record("destination_entry", {"destination": file, "scriptLoaded": true})
	if branch == "decline-random":
		return false
	mark_complete()
	return true


func mark_complete() -> void:
	complete = true
	record("capture_complete", {"destination": location.scenario, "randomDraws": draws})
	get_tree().quit()


func snapshot(label: String, details: Dictionary = {}) -> void:
	var state := {"scenarioIndex": game.scenario, "gold": game.gold, "party": game.party,
		"inventory": game.inventory, "historyCount": game.history.size(), "settings": [],
		"flags": {}, "eventVariables": {}, "consumables": {}}
	var gs: int = memory.get_script().get_script_constant_map()["GS"]
	for i in 4:
		state.settings.append(memory.r8(gs + i))
	for i in [1709, 1710, 1749]:
		state.flags[str(i)] = memory.flag(i)
	for i in [4025, 4027, 4051, 4071]:
		state.eventVariables[str(i)] = memory.ev(i)
	for i in range(0xa0, 0xff):
		var count: int = game.consumable_count(i)
		if count != 0:
			state.consumables[str(i)] = count
	var id := "%02d-%s.json" % [states, label]
	states += 1
	var dump: Dictionary = memory.snapshot()
	var text := JSON.stringify(dump)
	var f := FileAccess.open(output.path_join(id), FileAccess.WRITE)
	if f == null:
		fail("Could not write state dump " + id)
		return
	f.store_string(text)
	f.close()
	state["memoryDump"] = id
	state["memoryDigest"] = text.sha256_text()
	record("state", {"checkpoint": label, "state": state, "details": details})


func wait_request(kind: String, payload: Dictionary) -> void:
	if not observes_windows():
		return
	opening_wait = kind
	record("wait", {"kind": kind, "payload": payload})


func observes_windows() -> bool:
	return location.scenario == "R_150" or (not replay.is_empty() and location.scenario == replay)


func rectangle(bounds: Rect2) -> Array:
	return [bounds.position.x, bounds.position.y, bounds.size.x, bounds.size.y]


func measure_window(window: Control, point: Vector2, passive := false) -> void:
	if observes_windows():
		record("window", window_measurements(window, point, passive))


func window_measurements(window: Control, point: Vector2, passive: bool) -> Dictionary:
	var boxes := []
	var targets := []
	var hit := -1
	var text := []
	var speaker := ""
	var bounds: Rect2 = window.get_global_rect()
	var pointer_viewport := get_viewport().get_visible_rect()
	if window is ChoiceWin66:
		boxes.append(rectangle(window._box))
		for row in window._rows:
			targets.append(rectangle(row))
		hit = window._row_at(point)
	else:
		if not passive:
			targets.append(rectangle(bounds))
			hit = 0 if bounds.has_point(point) and window.mouse_filter == Control.MOUSE_FILTER_STOP else -1
		if window.capture_frame.has_area():
			boxes.append(rectangle(window.capture_frame))
		var portrait_dialogue := opening_wait in ["dialogue", "dialogue-three"]
		for part in window.parts:
			if portrait_dialogue and part[0] == "tex":
				boxes.append(rectangle(part[2]))
			elif portrait_dialogue and part[0] == "glyphs":
				for glyph in part[1].g:
					speaker += glyph[0]
			elif opening_wait == "caption" and part[0] == "rect":
				boxes.append(rectangle(part[1]))
	for line in window.texts:
		if opening_wait == "caption" and not window.texts.is_empty() and line != window.texts.back():
			continue
		var label := ""
		for index in int(line.shown):
			label += line.g[index][0]
		text.append(label)
	if opening_wait == "dialogue-three":
		speaker = speaker.strip_edges()
	var geometry := {"viewport": [pointer_viewport.size.x, pointer_viewport.size.y],
		"boxes": boxes, "hitTargets": targets, "hit": hit, "speaker": speaker, "lines": text}
	if passive:
		geometry["passive"] = true
	return geometry


func random_request(bound: int, value: int, before: int, after: int, consumed: bool) -> void:
	if consumed:
		draws += 1
	record("random", {"ordinal": draws if consumed else null, "purpose": "Rules.rand",
		"bound": bound, "value": value, "before": before, "after": after, "consumed": consumed})


func random_committed() -> void:
	if branch != "decline-random" or location.scenario != "R_110":
		return
	snapshot("random-commit", {"value": memory.ev(4025)})
	if draws >= 2:
		mark_complete()


func fail(reason: String) -> void:
	diagnostic("failure", {"reason": reason})
	get_tree().quit(2)


func save_frame(label: String) -> void:
	var image := get_viewport().get_texture().get_image()
	if image == null or image.is_empty() or image.save_png(output.path_join(label + ".png")) != OK:
		fail("Could not write frame " + label)
		return
	diagnostic("frame", {"label": label, "width": image.get_width(), "height": image.get_height()})


func report_mix(label: String) -> void:
	var frames := mixer.get_buffer(mixer.get_frames_available())
	var rate := roundi(AudioServer.get_mix_rate())
	var samples := PackedByteArray()
	samples.resize(frames.size() * 4)
	var peak := 0.0
	var sum := 0.0
	for i in frames.size():
		var frame := frames[i]
		peak = maxf(peak, maxf(absf(frame.x), absf(frame.y)))
		sum += frame.length_squared()
		samples.encode_s16(4 * i, roundi(clampf(frame.x, -1.0, 1.0) * 32767.0))
		samples.encode_s16(4 * i + 2, roundi(clampf(frame.y, -1.0, 1.0) * 32767.0))
	var wave := AudioStreamWAV.new()
	wave.format = AudioStreamWAV.FORMAT_16_BITS
	wave.mix_rate = rate
	wave.stereo = true
	wave.data = samples
	if wave.save_to_wav(output.path_join(label + ".wav")) != OK:
		fail("Could not archive audio " + label)
	diagnostic("audio_mix", {"label": label, "frames": frames.size(), "peak": peak,
		"sampleRate": rate, "rms": sqrt(sum / maxf(2.0 * frames.size(), 1.0))})
	mixer.clear_buffer()


func watch_movie(name: String, player: VideoStreamPlayer) -> void:
	record("movie_start", {"name": name, "playing": player.is_playing()})
	if name == "logo":
		mixer.clear_buffer()
		player.finished.connect(movie_finished.bind(name), CONNECT_ONE_SHOT)
		while player.is_playing() and player.stream_position < 0.65:
			await get_tree().process_frame
		if player.is_playing():
			await get_tree().process_frame
			save_frame("logo")
			logo_rendered = true


func movie_finished(name: String) -> void:
	record("movie_finish", {"name": name, "natural": true})
	report_mix(name)


func mouse_input(label: String, point: Vector2, button: bool, details: Dictionary = {}) -> void:
	var position_on_window := get_viewport().get_screen_transform() * point
	var data := details.duplicate()
	data.merge({"ordinal": inputs, "action": label, "device": "mouse",
		"event": "left_click" if button else "move", "logical": [point.x, point.y]})
	inputs += 1
	record("input", data)
	diagnostic("mouse_position", {"ordinal": data.ordinal,
		"window": [position_on_window.x, position_on_window.y]})
	if not button:
		var motion := InputEventMouseMotion.new()
		motion.position = position_on_window
		motion.global_position = position_on_window
		Input.parse_input_event(motion)
		return
	for pressed in [true, false]:
		var event := InputEventMouseButton.new()
		event.button_index = MOUSE_BUTTON_LEFT
		event.pressed = pressed
		event.position = position_on_window
		event.global_position = position_on_window
		Input.parse_input_event(event)
		await get_tree().process_frame


func confirm_at(node: Node, label: String, point := Vector2(320, 240)) -> void:
	# The caller starts its existing wait before this deferred input is delivered.
	await get_tree().process_frame
	if is_instance_valid(node) and not node.is_queued_for_deletion():
		if observes_windows() and label != "reveal_text" and node is Control:
			measure_window(node, point)
		await mouse_input(label, point, true)


func title(menu: Control) -> void:
	if started:
		fail("Unexpected return to title")
		return
	started = true
	if not logo_rendered or not audio.bgm_player.playing or audio.current_track != 18:
		fail("Expected completed logo and playing title music")
		return
	await get_tree().process_frame
	await get_tree().process_frame
	save_frame("title")
	record("title", {"track": audio.current_track, "playing": audio.bgm_player.playing,
		"logicalViewport": [640, 480]})
	await get_tree().create_timer(0.12).timeout
	report_mix("title")
	var point := Vector2(520, 110)
	mouse_input("new_game_hover", point, false)
	await get_tree().create_timer(0.12).timeout
	if menu.hot != 0:
		fail("New Game did not receive the hover input")
		return
	await get_tree().process_frame
	save_frame("title-hover")
	report_mix("title-hover")
	await mouse_input("new_game", point, true)


func choice(window: Control) -> void:
	if not observes_windows() and not (branch == "decline-random" and location.scenario == "R_110"):
		fail("Unexpected choice outside the opening selection")
		return
	var index := next_choice(window._rows.size())
	if index < 0:
		return
	var ordinal := choices - 1
	await get_tree().process_frame
	await get_tree().process_frame
	while is_instance_valid(window) and not window._active:
		await get_tree().process_frame
	save_frame("choice-%d" % ordinal)
	var row: Rect2 = window._rows[index]
	measure_window(window, row.get_center())
	await mouse_input("choice", row.get_center(), true,
		{"choice": ordinal, "row": index, "options": window._labels})


func next_choice(count: int) -> int:
	var route := [0] if branch == "accept" else [1, 0, 0]
	if branch == "decline-random":
		route.append_array([0, 0, 0, 0, 1])
	if not replay.is_empty():
		var planned: Array = JSON.parse_string(OS.get_environment("XINGAI_CAPTURE_CHOICES"))
		if replay == "R_150":
			route = planned
		else:
			route.append_array(planned)
	if choices >= route.size():
		fail("Unexpected extra opening choice")
		return -1
	var index: int = route[choices]
	if index >= count:
		fail("Opening choice row is unavailable")
		return -1
	choices += 1
	return index


func setup_options(window: Control) -> void:
	var labels: Array = window._options.map(func(row: Array) -> String: return row[1])
	var index := next_choice(labels.size())
	if index < 0:
		return
	await get_tree().process_frame
	var row: Rect2 = window._options[index][0]
	var button: Rect2 = window._buttons[0][0]
	var targets: Array = window._options.map(func(option: Array) -> Array: return rectangle(option[0]))
	targets.append(rectangle(button))
	measure_control(window._rect, targets, index, "", labels + [window._buttons[0][1]])
	await mouse_input("setup-option", row.get_center(), true, {"row": index, "options": labels})
	if not window._checked[index] or not window._ok_enabled():
		fail("Setup choice did not reach its radio button")
		return
	measure_control(window._rect, targets, labels.size(), "", labels + [window._buttons[0][1]])
	await mouse_input("setup-confirm", button.get_center(), true, {"row": index})


func measure_control(box: Rect2, targets: Array, hit: int, speaker: String, lines: Array, details: Dictionary = {}) -> void:
	var size := get_viewport().get_visible_rect().size
	var data := {"viewport": [size.x, size.y], "boxes": [rectangle(box)],
		"hitTargets": targets, "hit": hit, "speaker": speaker, "lines": lines}
	data.merge(details)
	record("window", data)


func actor_wait(stage: Node) -> void:
	if replay == "R_107" and location.scenario == replay and not replay_sortie_opened:
		await get_tree().process_frame
		var button: Button = stage._toolbar[3]
		if not button.is_visible_in_tree() or button.disabled:
			fail("Camp sortie button is unavailable")
			return
		replay_sortie_opened = true
		location = {"scenario": replay, "scene": stage.vm.scene, "section": null, "instruction": null}
		var bounds := button.get_global_rect()
		wait_request("sortie-open", {"label": button.tooltip_text})
		measure_control(bounds, [rectangle(bounds)], 0, "", [button.text])
		await mouse_input("sortie-open", bounds.get_center(), true)
		return
	if branch != "decline-random" or location.scenario != "R_110" or stage.vm.scene != 4:
		fail("Unexpected story actor wait")
		return
	var actor = stage.actors.get(703)
	if actor == null:
		fail("Expected actor is unavailable")
		return
	var bounds: Rect2 = actor.screen_rect()
	var point := bounds.get_center()
	if stage.actor_at(point) != 703:
		fail("Expected actor cannot be clicked at its visible center")
		return
	await mouse_input("story_actor", point, true, {"person": 703})


func sortie_result(selected: Array, forced: Array, maximum: int, parameter: int, showed_dialog: bool) -> void:
	if not replay.is_empty() and location.scenario == replay:
		record("sortie-result", {"selected": selected, "forced": forced, "maximum": maximum,
			"parameter": parameter, "showedDialog": showed_dialog})


func system_dialog(window: Control) -> void:
	if window._buttons.size() > 1 and not (branch == "decline-random" and location.scenario == "R_110"):
		fail("Unexpected modal choice")
		return
	var button: Rect2 = window._buttons[0][0]
	await mouse_input("confirm_dialog", button.get_center(), true, {"button": window._buttons[0][1]})
