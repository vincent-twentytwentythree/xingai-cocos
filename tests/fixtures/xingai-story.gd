extends Node

const RpgActor = preload("res://rpg_actor.gd")
var actors := {}
var in_click := false
var click_pid := -1
var vm := self
var clicked_result := false

func u16(ins: Dictionary, index: int) -> int:
	return int(ins.args[index]) & 0xffff

func poll() -> bool:
	clicked_result = op_test_clicked({"args": [32]}) and not op_test_clicked({"args": [33]})
	return clicked_result

func _actor(pid: int, x: int, y: int, d: int, act: int) -> RpgActor:
	var actor := RpgActor.new()
	add_child(actor)
	actor.setup(pid, 7, x, y, d, act)
	actors[pid] = actor
	return actor

func _row(actor) -> Array:
	return [actor.gx, actor.gy, int(actor.position.x), int(actor.position.y), actor.dir, actor.action, actor.frame]

func _ready() -> void:
	var mask := Image.new()
	assert(mask.load("res://mask.png") == OK)
	mask.convert(Image.FORMAT_L8)
	RpgActor.grid = mask.get_data()
	var digest := HashingContext.new()
	digest.start(HashingContext.HASH_SHA256)
	digest.update(RpgActor.grid)
	var mask_hash := digest.finish().hex_encode()
	RpgActor.grid = PackedByteArray()
	RpgActor.grid_x = 30
	RpgActor.grid_y = 30
	RpgActor.grid.resize(1800)
	RpgActor.grid[(30 * 18 + 12) * 2 + 1] = 0xf0
	var from := _actor(32, 10, 20, 1, 2)
	var other := _actor(33, 9, 21, 2, 18)
	var initial := _row(from)
	var route: Variant = RpgActor.route(10, 20, 16, 20)
	var missing: Variant = RpgActor.route(10, 20, 30, 20)
	await from.walk_to(16, 20, 0xffff, true)
	var final := _row(from)
	var hit := actor_at(from.position + Vector2(10, -10))
	var hidden := actor_at(other.position + Vector2(10, -10))
	var margin := actor_at(Vector2(400, 39))
	Mem.w8(Mem.GS, 0x13)
	var before := op_test_clicked({"args": [32]})
	await click(hit)
	var snapshot := {
		"initial": initial, "final": final, "route": route, "missing": missing,
		"hit": hit, "hidden": hidden, "margin": margin, "maskHash": mask_hash,
		"before": before, "clicked": clicked_result, "restored": Mem.r8(Mem.GS),
	}
	print("STORY_COMPARISON " + JSON.stringify(snapshot))
	get_tree().quit()
