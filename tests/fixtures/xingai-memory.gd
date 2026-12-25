extends Node

const Memory = preload("res://mem.gd")
const Codec = preload("res://gbk.gd")

func _hash(bytes: PackedByteArray) -> String:
	var context := HashingContext.new()
	context.start(HashingContext.HASH_SHA256)
	context.update(bytes)
	return context.finish().hex_encode()

func _save_hashes(mem: Node) -> Dictionary:
	var save: Dictionary = mem.snapshot()
	var ranges := []
	for part in save.ranges:
		ranges.append(_hash(Marshalls.base64_to_raw(part)))
	var pages := {}
	for key in save.pages:
		pages[key] = _hash(Marshalls.base64_to_raw(save.pages[key]))
	return {"ranges": ranges, "heap": _hash(Marshalls.base64_to_raw(save.heap)), "pages": pages}

func _ready() -> void:
	var mem := Memory.new()
	mem.reset()
	var samples := [mem.r32(0x400000), mem.r32(0x4cea00), mem.r32(0x4cea04),
			mem.r32(0x4cea08), mem.r8(0x48b140), mem.r32(0x48b144), mem.r32(0x48b14c)]
	var initial := _save_hashes(mem)
	mem.journal_start()
	var addresses := [0x400001, 0x5427fe, 0x1000001, 0x10133fe, 0x2000fff, -2,
			0x48b003, 0x530ffe]
	for address in addresses:
		mem.w32(address, 0x1807f80ff)
		samples.append_array([mem.r8s(address), mem.r16s(address), mem.r32s(address),
				mem.r8(address), mem.r16(address), mem.r32(address)])
	mem.w32(0x4cea00, 0x2000123)
	mem.w16(mem.r32(0x4cea00), -12)
	mem.copy(0x2000fff, 0x2000ffe, 5)
	mem.fill(0x2001000, 2, -3)
	mem.w32(0x48b14c, 0x2000123)
	samples.append(mem.r16(mem.r32(0x48b14c)))
	var diff := mem.journal_stop_diff()
	var journal := {}
	for address in diff:
		journal[str(address)] = diff[address]
	var changed := _save_hashes(mem)
	var snapshot := mem.snapshot()
	mem.reset()
	var reset := _save_hashes(mem)
	mem.restore(snapshot)
	var restored := _save_hashes(mem)
	var restored_samples := [
		mem.r32(0x4cea00), mem.r32(0x48b14c), mem.r16(0x5427ff), mem.r32(0xfffffffe)]

	var gbk_bytes := PackedByteArray()
	for lead in range(0x81, 0xff):
		for trail in range(0x40, 0xff):
			gbk_bytes.append(lead)
			gbk_bytes.append(trail)
	var decoded := Codec.decode(gbk_bytes)
	var invalid := PackedByteArray([0x80, 0x81, 0x3f, 0x81, 0x7f, 0xff, 0xd6, 0xd0, 0, 0x41])
	var gbk := [decoded.sha256_text(), _hash(Codec.encode(decoded)),
			Codec.decode(invalid), Codec.encode("A中文🙂").hex_encode()]
	print("MEMORY_COMPARISON ", JSON.stringify({
		"samples": samples, "initial": initial, "changed": changed, "reset": reset,
		"restored": restored, "restoredSamples": restored_samples, "gbk": gbk, "journal": journal,
	}))
	mem.free()
	get_tree().quit()
