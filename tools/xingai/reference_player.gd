extends Node
## Runs only inside the disposable Godot diagnostic project.

var branch := OS.get_environment("XINGAI_CAPTURE_ROUTE")
var output := OS.get_environment("XINGAI_CAPTURE_OUTPUT")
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


func script_loaded(file: String) -> bool:
	var destination := "R_107" if branch == "accept" else "R_110"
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
	if location.scenario != "R_150" and not (branch == "decline-random" and location.scenario == "R_110"):
		fail("Unexpected choice outside the opening selection")
		return
	var route := [0] if branch == "accept" else [1, 0, 0]
	if branch == "decline-random":
		route.append_array([0, 0, 0, 0, 1])
	if choices >= route.size():
		fail("Unexpected extra opening choice")
		return
	var index: int = route[choices]
	if index >= window._rows.size():
		fail("Opening choice row is unavailable")
		return
	var ordinal := choices
	choices += 1
	await get_tree().process_frame
	await get_tree().process_frame
	save_frame("choice-%d" % ordinal)
	var row: Rect2 = window._rows[index]
	await mouse_input("choice", row.get_center(), true,
		{"choice": ordinal, "row": index, "options": window._labels})


func actor_wait(stage: Node) -> void:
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


func system_dialog(window: Control) -> void:
	if window._buttons.size() > 1 and not (branch == "decline-random" and location.scenario == "R_110"):
		fail("Unexpected modal choice")
		return
	var button: Rect2 = window._buttons[0][0]
	await mouse_input("confirm_dialog", button.get_center(), true, {"button": window._buttons[0][1]})
