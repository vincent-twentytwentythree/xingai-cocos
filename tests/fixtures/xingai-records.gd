extends Node

const Unit = preload("res://unit.gd")
const Special = preload("res://special.gd")
const Rules = preload("res://rules.gd")

func _hash(bytes: PackedByteArray) -> String:
	var context := HashingContext.new()
	context.start(HashingContext.HASH_SHA256)
	context.update(bytes)
	return context.finish().hex_encode()

func _state() -> Dictionary:
	return {
		"heap": _hash(Mem.slice(Mem.HEAP, Mem.HEAP_SIZE)),
		"ranges": [_hash(Mem.slice(0x48b000, 0x33000)), _hash(Mem.slice(0x501000, 0x30000))],
		"party": Game.party_ids(), "averageLevel": Game.party_avg_level(),
	}

func _trade() -> Dictionary:
	var vendor = load("res://trade.gd").new()
	add_child(vendor)
	Game.shops_db = Assets.json("data/shops.json")
	Game.scenario = 4
	Game.gold = 50000
	Game.set_membership(0, 0, 1)
	Game.person(0).level = 38
	for pair in [[4092, 2], [4091, 1], [4090, 2], [4089, 1]]:
		Mem.set_ev(pair[0], pair[1])
	var equipment := []
	var chosen := 255
	var text = load("res://item_text.gd")
	for k in 16:
		var id: int = vendor.shop_equipment(k)
		if id != 255:
			equipment.append([id, text.buy_price(id)])
			if chosen == 255 and Game._can_use(Game.person(0), id):
				chosen = id
	var items := []
	for id in vendor.shop_items():
		items.append([id, text.buy_price(id)])
	var iid: int = items[0][0]
	await vendor._buy_equipment({"item": chosen, "usable": true, "lvl": 1, "exp": 0})
	await vendor._buy_items({"item": iid})
	var slot: int = Game.bag_free_slot()
	Game.bag_put(1, 4, 20)
	await vendor._sell_equipment({"item": 1, "lvl": 4, "slot": slot})
	await vendor._sell_items({"item": iid})
	return {"equipment": equipment, "items": items, "keepers": [
		vendor.shop_person(0), vendor.shop_person(1)], "chosen": chosen, "state": _state()}

func _ready() -> void:
	Game.classes_db = Assets.json("data/classes.json")
	Game.items_db = Assets.json("data/items.json")
	Game.new_game_state()
	var initial := _state()
	var p = Game.person(0)
	Mem.w16(p.base + 0x11, 0x1234)
	var raw_stat: int = p.get_stat_word(0)
	p.set_raw(0, 71)
	p.hp_base = 0x12345678
	p.face = 100
	Mem.w16(Mem.FACE_TABLE, 39)
	Game.reset_person(0)
	p = Game.person(0)
	p.level = 28
	Mem.w8(0x5083fc, 2)
	Game.set_membership(0, 0, 1)
	Game.gold = 1000003
	Game.scenario = 255
	Mem.set_ev(4095, -23)
	Mem.set_pt(480, p.base + 0x2c)
	Mem.w8(Mem.pt(480), 35)
	Mem.w8(Mem.r32(Mem.SHOP_PTR) + 0x1a, 0xef)
	var modifiers := [0xff, 0, 0xfd, 0, 0, 0xff, 5, 2, 0, 0, 0xff, 0xff]
	for i in modifiers.size():
		Mem.w8(0x507ec0 + i, modifiers[i])
	p.level_up(3)
	var first_growth := _hash(Mem.slice(p.base, Mem.PERSON_SIZE))
	p.cls = 2
	Mem.w16(0x508400, 30)
	Mem.set_ev(4094, 1)
	p.level_up(300)
	p.cls = 3
	Mem.w32(p.base + 0x1b, 0x12345678)
	Game.equip_by_code(0, 0, 14, 2, 2)
	Game.equip_by_code(0, 1, 2, 0xff, 2)
	Game.equip_by_code(0, 2, 2, 0xff, 2)
	Mem.set_ev(4081, 1)
	Game.change_class(0, 2)
	var class_change := _hash(Mem.slice(p.base, Mem.PERSON_SIZE))
	Game.equip_by_code(0, 0, 1, 1, 1)
	Game.equip_by_code(0, 1, 70, 0xfe, 1)
	var collected := Special.sv_read()[109 + 0x10]
	Mem.set_flag(0, true)
	Mem.set_flag(65535, true)
	Mem.set_flag((0x493af0 - Mem.FLAGS) * 8, true)
	Game.consumable_add(0xa0, 200)
	Game.bag_put(9, 3, 22)
	Game.bag_put(3, 2, 11)
	Game.remove_bag_slot(0)
	Game.bag_put(4, 1, 5)
	Game.bag_put(255, 255, 255)

	var unit := Unit.new()
	unit.slot = 249
	Mem.w8(Mem.MAP_WH, 5)
	Mem.w8(Mem.MAP_WH + 1, 5)
	unit.pid = 0
	unit.pos = Vector2i(1, 1)
	unit.state = 2
	unit.pos = Vector2i(2, 3)
	unit.side()
	unit.kind = 3
	Mem.set_ev(4053, 1)
	var side := unit.side()
	unit.hp = 0x80000000
	unit.mp = -1
	unit.set_buff(3, 5)
	unit.status = 0x84
	unit.moved = true
	unit.acted = true

	var gold: int = Game.gold
	var bag: Array = Game.bag_entries()
	var consumables: int = Game.consumable_count(0xa0)
	var grid := _hash(Mem.slice(Mem.MAP_BUF + 0xc80, 25))
	var current := _state()
	var input_shops: Array = Assets.json("data/shops.json")
	var shops := PackedByteArray()
	for shop in input_shops:
		shops.append_array(str(shop["raw"]).hex_decode())
	var random := []
	for bound in [100, 2, 1, 0, -5, 0x10000, 100, 57]:
		random.append([bound, Rules.rand(bound), Mem.r32(Rules.SEED)])
	Game.new_game_state()
	var reset := _state()

	print("RECORD_COMPARISON ", JSON.stringify({
		"initial": initial, "current": current, "firstGrowth": first_growth, "reset": reset, "shops": _hash(shops),
		"gold": gold, "bag": bag, "consumables": consumables, "rawStat": raw_stat, "classChange": class_change, "collected": collected,
		"grid": grid, "side": side, "random": random, "trade": await _trade(),
	}))
	get_tree().quit()
