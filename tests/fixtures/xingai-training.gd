extends Node

func _case(mode: int, seed: int, commands: Array[int]) -> Dictionary:
	Game.new_game_state()
	Mem.w8(0x4ac63c, 2)
	Mem.set_ev(4087, mode)
	Mem.set_ev(4086, 0x0a141e28)
	Mem.set_ev(4085, 5)
	Rules.srand(seed)
	Game.person(33).exp = 96
	Mem.w8(Training.START_FLAG, 1)
	Training._scene_mode_push()
	Mem.w32(Training.DC, Mem.person_addr(33))
	Mem.w32(Training.DC + 4, Mem.person_addr(3))
	Mem.w8(Training.DC + 8, 1)
	Mem.w8(Training.DC + 0xa, 1)
	Mem.w32(Training.DC + 0x1c, Training._p1023())
	Mem.w8(Training.DC + 0x10, mode)
	Mem.w8(Training.DC + 0x11, 1)
	var fight := Training.new()
	fight.mode = mode
	fight.scripted = 1
	Effects.battle = Training.Field.new()
	fight._field = true
	fight._init_dialog()
	var rows := [_row(fight)]
	for command in commands:
		if fight._done:
			break
		if not fight.enabled.get(command, false):
			command = 0x507
		await fight._command(command)
		rows.append(_row(fight))
	fight._destroy()
	fight.free()
	return {"steps": rows, "final": [Mem.ev(4084), Mem.ev(4085), Mem.ev(4086), Mem.ev(4087), Mem.r32(Rules.SEED)]}

func _row(fight: Training) -> Array:
	var p := Game.person(33)
	return [
		Mem.r8(Training.DC + 0xa), fight._uhp(Training.U0), fight._usp(Training.U0),
		fight._ux(Training.U0), fight._uhp(Training.U60), fight._usp(Training.U60),
		fight._ux(Training.U60), p.level, p.exp, fight._done,
	]

func _ready() -> void:
	Game.autoplay = true
	var attacks: Array[int] = []
	for i in 11:
		attacks.append(0x507)
	var duel: Array[int] = [0x507, 0x508, 0x509, 0x50a, 0x508, 0x50a, 0x507, 0x509, 0x50a, 0x507, 0x508]
	print("TRAINING ", JSON.stringify([
		await _case(1, 123456, attacks),
		await _case(2, 123456, duel),
	]))
	get_tree().quit()
