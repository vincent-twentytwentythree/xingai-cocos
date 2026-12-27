extends RefCounted
## Observe the clone's renderer and Game.clicks without supplying input.

var capture: Node
var active := {}
var phase := ""


func _init(probe: Node) -> void:
	capture = probe


func _time_ms() -> float:
	return Time.get_ticks_usec() / 1000.0


func begin_page(side: int, speaker: int, page: int, mode: int, speed: int, lines: Array) -> void:
	if mode == 0 or capture.location.scenario != capture.tape.scenario:
		return
	active = {"side": side, "speaker": speaker, "page": page, "mode": mode, "speed": speed,
		"lines": lines.duplicate(), "startedAtMs": _time_ms(), "inputs": []}
	phase = "typing"


func draw_page(side: int, lines: Array, left: Vector2, right: Vector2, fill_width: int,
		tail: Vector2, has_left: bool, has_right: bool, has_tail: bool) -> void:
	if active.is_empty() or phase == "close" or side != int(active.side):
		return
	var body := [left.x, left.y, right.x + 16 - left.x, 64]
	var pieces := {}
	if has_left:
		pieces["left"] = [left.x, left.y, 16, 64]
	if has_right:
		pieces["right"] = [right.x, right.y, 16, 64]
	if has_tail:
		pieces["tail"] = [tail.x, tail.y, 16, 16]
	var text_origins := []
	for row in lines.size():
		text_origins.append([left.x + 16, left.y + 5 + 20 * row])
	active["geometry"] = {"body": body, "fill": [left.x + 16, left.y, fill_width, 64],
		"pieces": pieces, "textOrigins": text_origins}
	active["paintedLines"] = lines.duplicate()
	if not active.has("firstPaintAtMs"):
		active["firstPaintAtMs"] = _time_ms()
	if lines == active.lines and not active.has("fullTextPaintAtMs"):
		active["fullTextPaintAtMs"] = _time_ms()


func begin_hold(skipped: bool, nominal_ms: int) -> void:
	if active.is_empty():
		return
	active["holdStartedAtMs"] = _time_ms()
	active["nominalHoldMs"] = nominal_ms
	active["typingEnd"] = "input" if skipped else "complete"
	phase = "hold"


func finish_page(lines: Array) -> void:
	if active.is_empty():
		return
	active["finishedAtMs"] = _time_ms()
	active["holdEnd"] = "input" if _has_input("hold") else "timer"
	active["finalLines"] = lines.duplicate()
	capture.record("duel-page", active)
	active = {}
	phase = ""


func begin_close() -> void:
	if capture.location.scenario != capture.tape.scenario:
		return
	active = {"startedAtMs": _time_ms(), "nominalHoldMs": 3000, "inputs": []}
	phase = "close"


func finish_close() -> void:
	if phase != "close":
		return
	active["finishedAtMs"] = _time_ms()
	active["holdEnd"] = "input" if _has_input("close") else "timer"
	capture.record("duel-close", active)
	active = {}
	phase = ""


func note_input(event: InputEvent) -> void:
	if active.is_empty():
		return
	var input := {"phase": phase, "atMs": _time_ms()}
	if event is InputEventMouseButton:
		input["control"] = "right-click" if event.button_index == MOUSE_BUTTON_RIGHT else "left-click"
	elif event is InputEventKey:
		input["control"] = "key"
		input["key"] = OS.get_keycode_string(event.keycode)
	else:
		input["control"] = "ui_cancel" if event.is_action_pressed("ui_cancel") else "ui_accept"
	active.inputs.append(input)


func _has_input(input_phase: String) -> bool:
	for input in active.inputs:
		if input.phase == input_phase:
			return true
	return false
