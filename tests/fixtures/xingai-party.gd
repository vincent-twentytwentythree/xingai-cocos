extends Node

var cands: Array[int] = [0, 1, 2, 3]
var disp: Array[int] = [0, 1, 2, 3]
var sort_cur := 0
var sort_keys := [0, 2]

func _ready() -> void:
	for pid in cands:
		var base := Mem.person_addr(pid)
		Mem.w8(base + 0x2a, 0)
		Mem.w8(base + 0x2b, 3 if pid == 2 else 0)
		Mem.w8(base + 0x2c, 3 if pid == 1 else 2)
	Mem.fill(Game.BAG, Game.BAG_SLOTS * 3, 255)
	Mem.fill(Game.SORTIE_FORCED, 40, 255)
	Mem.fill(Game.SORTIE_EXCLUDED, 40, 255)
	Mem.w16(0x501801, 65535)
	Mem.w8(Mem.person_addr(0) + 0x2e, 1)
	Mem.w8(Mem.person_addr(0) + 0x2f, 1)
	Mem.w8(Mem.person_addr(0) + 0x30, 10)
	Mem.w8(Mem.person_addr(1) + 0x2e, 1)
	Mem.w8(Mem.person_addr(1) + 0x2f, 2)
	Mem.w8(Mem.person_addr(1) + 0x30, 20)
	Mem.w8(Mem.person_addr(3) + 0x2e, 2)
	Mem.w8(Mem.person_addr(3) + 0x2f, 3)
	Mem.w8(Mem.person_addr(3) + 0x30, 30)
	Game.bag_put(1, 8, 77)
	for pid in cands:
		record_default(pid)
	Mem.w16(Game.SORTIE_FORCED, 1)
	Mem.w16(Game.SORTIE_EXCLUDED, 0)
	Mem.w8(Game.SORTIE_MAX, 1)
	auto_equip(2)
	var forced_only := snapshot()
	Mem.w8(0x501a6d, 1)
	auto_equip(2)
	var all := snapshot()
	_sort(sort_keys[1])
	_sort(sort_cur)
	var initial_sort := disp.duplicate()
	_sort_click(0)
	var by_person := disp.duplicate()
	_sort_click(1)
	var by_level := disp.duplicate()
	print("PARTY_REFERENCE " + JSON.stringify({
		"forcedOnly": forced_only, "all": all,
		"initialSort": initial_sort, "byPerson": by_person, "byLevel": by_level,
	}))
	get_tree().quit()

func snapshot() -> Dictionary:
	var worn := []
	for pid in cands:
		var address := Mem.person_addr(pid) + 0x2e
		var id := Mem.r8(address)
		worn.append(null if id == 255 else [id, Mem.r8(address + 1), Mem.r8(address + 2)])
	var warehouse := []
	for slot in Game.BAG_SLOTS:
		var address := Game.BAG + 3 * slot
		var id := Mem.r8(address)
		if id != 255:
			warehouse.append([slot, id, Mem.r8(address + 1), Mem.r8(address + 2)])
	return {"worn": worn, "warehouse": warehouse}
