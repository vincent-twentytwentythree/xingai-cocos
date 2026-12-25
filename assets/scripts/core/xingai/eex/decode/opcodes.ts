// Source parameter tags from the local Godot converter's opcodes.json.
export interface EexOpcode {
  readonly name: string;
  readonly tags: readonly number[];
  readonly repeat?: number;
}

export const EEX_OPCODES: readonly EexOpcode[] = [
  { name: 'end', tags: [] }, // 00
  { name: 'if', tags: [] }, // 01
  { name: 'comment', tags: [5] }, // 02
  { name: 'else', tags: [] }, // 03
  { name: 'test_yes_no', tags: [38] }, // 04
  { name: 'test_flags', tags: [] }, // 05
  {
    name: 'battle_select_units',
    tags: [46, 4, 56, 56, 56, 56, 56, 57, 57, 57, 57, 57],
  }, // 06
  { name: 'test_pending', tags: [] }, // 07
  { name: 'set_menu', tags: [46] }, // 08
  { name: 'delay', tags: [4] }, // 09
  { name: 'clear_flags', tags: [] }, // 0a
  { name: 'set_flag', tags: [4, 39] }, // 0b
  { name: 'exit_section', tags: [] }, // 0c
  { name: 'next_scene', tags: [] }, // 0d
  { name: 'ui_0e', tags: [] }, // 0e
  { name: 'screen_mode', tags: [18] }, // 0f
  { name: 'nop', tags: [] }, // 10
  { name: 'goto_scenario', tags: [55] }, // 11
  { name: 'choice', tags: [5, 2] }, // 12
  { name: 'test_choice', tags: [4] }, // 13
  { name: 'dialog', tags: [5] }, // 14
  { name: 'unit_say', tags: [2, 2, 5] }, // 15
  { name: 'info', tags: [5] }, // 16
  { name: 'place_name', tags: [5] }, // 17
  { name: 'title_text', tags: [5] }, // 18
  { name: 'victory_cond_text', tags: [5] }, // 19
  { name: 'battle_goal_text', tags: [5] }, // 1a
  { name: 'op_1b', tags: [2, 39] }, // 1b
  { name: 'fade_out', tags: [] }, // 1c
  { name: 'fade_in', tags: [] }, // 1d
  { name: 'wait_frame', tags: [] }, // 1e
  { name: 'scroll_to', tags: [4, 4] }, // 1f
  { name: 'op_20', tags: [74] }, // 20
  { name: 'map_mark', tags: [4, 4, 16, 38, 38] }, // 21
  { name: 'set_weather', tags: [27] }, // 22
  { name: 'play_music', tags: [30, 4] }, // 23
  { name: 'play_sound', tags: [9] }, // 24
  { name: 'test_unit_at', tags: [2, 4, 4] }, // 25
  { name: 'test_unit_in_area', tags: [2, 4, 4, 4, 4] }, // 26
  { name: 'change_scene', tags: [45, 12, 26, 28, 21] }, // 27
  { name: 'op_28', tags: [54] }, // 28
  { name: 'op_29', tags: [2, 4, 4] }, // 29
  { name: 'op_2a', tags: [2, 4, 4] }, // 2a
  { name: 'op_2b', tags: [2] }, // 2b
  { name: 'caption', tags: [5, 38, 38, 38] }, // 2c
  { name: 'test_clicked', tags: [2] }, // 2d
  { name: 'test_adjacent', tags: [2, 2, 38] }, // 2e
  { name: 'op_2f', tags: [] }, // 2f
  { name: 'actor_appear', tags: [2, 4, 4, 43, 13] }, // 30
  { name: 'actor_select', tags: [44, 2, 4, 4, 4, 4, 3] }, // 31
  { name: 'actor_move', tags: [64, 2, 4, 4, 4, 43] }, // 32
  { name: 'actor_face', tags: [2, 13, 43] }, // 33
  { name: 'actor_action', tags: [2, 13] }, // 34
  { name: 'set_r_image', tags: [2, 19] }, // 35
  { name: 'test_attr', tags: [2, 35, 4, 36] }, // 36
  { name: 'test_resource', tags: [40, 4, 36] }, // 37
  { name: 'set_attr', tags: [2, 35, 52, 4] }, // 38
  { name: 'level_up', tags: [2, 4] }, // 39
  { name: 'set_resource', tags: [40, 52, 4] }, // 3a
  { name: 'join', tags: [2, 14, 62] }, // 3b
  { name: 'test_last_action', tags: [2, 14, 58] }, // 3c
  { name: 'get_item', tags: [23, 73, 38, 2] }, // 3d
  { name: 'set_equipment', tags: [2, 59, 73, 60, 73, 61] }, // 3e
  { name: 'test_turn', tags: [4, 36] }, // 3f
  { name: 'test_side', tags: [72] }, // 40
  { name: 'test_units_in_area', tags: [3, 4, 36, 63, 4, 4, 4, 4] }, // 41
  { name: 'test_event5', tags: [] }, // 42
  { name: 'test_event6', tags: [] }, // 43
  { name: 'battle_init', tags: [] }, // 44
  { name: 'battle_settings', tags: [38, 38, 4, 62, 50, 2, 50, 2, 71, 34] }, // 45
  {
    name: 'battle_allies',
    tags: [2, 38, 4, 4, 43, 62, 69, 7, 2, 4, 4],
    repeat: 20,
  }, // 46
  {
    name: 'battle_enemies',
    tags: [2, 38, 38, 4, 4, 43, 62, 69, 7, 2, 4, 4],
    repeat: 80,
  }, // 47
  { name: 'battle_equipment', tags: [2, 59, 73, 60, 73, 61] }, // 48
  { name: 'ui_49', tags: [] }, // 49
  { name: 'battle_prepare', tags: [4, 56, 56, 56, 56, 56, 57, 57, 57, 57, 57] }, // 4a
  { name: 'op_4b', tags: [4, 4, 4, 43, 38] }, // 4b
  { name: 'unit_op_4c', tags: [64, 2, 4] }, // 4c
  { name: 'unit_op_4d', tags: [65, 2, 4, 4, 4, 4, 4, 3, 47, 24, 48, 4, 4] }, // 4d
  { name: 'unit_op_4e', tags: [44, 2, 4, 4, 4, 4, 3, 7, 2, 4, 4] }, // 4e
  { name: 'unit_op_4f', tags: [2, 2, 43, 38, 38, 38] }, // 4f
  { name: 'unit_status', tags: [2, 70, 38, 38] }, // 50
  { name: 'op_51', tags: [] }, // 51
  { name: 'op_52', tags: [2, 3] }, // 52
  { name: 'unit_op_53', tags: [44, 2, 4, 4, 4, 4, 3, 38] }, // 53
  { name: 'ui_54', tags: [] }, // 54
  { name: 'unit_move', tags: [64, 2, 4, 4, 4, 43] }, // 55
  { name: 'op_56', tags: [71] }, // 56
  { name: 'op_57', tags: [34] }, // 57
  { name: 'op_58', tags: [66, 67, 68, 4, 4, 38, 38] }, // 58
  { name: 'op_59', tags: [4, 23, 73, 23, 73, 23, 73, 38] }, // 59
  { name: 'ui_5a', tags: [] }, // 5a
  { name: 'op_5b', tags: [4, 4, 4, 4, 38] }, // 5b
  { name: 'op_5c', tags: [2] }, // 5c
  { name: 'op_5d', tags: [52, 4] }, // 5d
  { name: 'test_action_pair', tags: [2, 2] }, // 5e
  { name: 'duel_start', tags: [] }, // 5f
  { name: 'duel_say', tags: [38, 5, 76] }, // 60
  { name: 'duel_end', tags: [] }, // 61
  { name: 'duel_62', tags: [38] }, // 62
  { name: 'duel_say2', tags: [38, 5, 38] }, // 63
  { name: 'duel_action', tags: [38, 76] }, // 64
  { name: 'duel_action2', tags: [38, 77, 38] }, // 65
  { name: 'duel_action3', tags: [38, 78, 38] }, // 66
  { name: 'chapter_title', tags: [4, 5] }, // 67
  { name: 'duel_setup', tags: [2, 2, 79] }, // 68
  { name: 'popup', tags: [5] }, // 69
  { name: 'op_6a', tags: [] }, // 6a
  { name: 'op_6b', tags: [4, 4, 75, 38] }, // 6b
  { name: 'op_6c', tags: [2, 2] }, // 6c
  { name: 'op_6d', tags: [64, 2, 4, 2, 4, 4, 43, 38] }, // 6d
  { name: 'test_random', tags: [4] }, // 6e
  { name: 'lose_item', tags: [23] }, // 6f
  { name: 'copy_person_word', tags: [2, 2, 4] }, // 70
  { name: 'special_func', tags: [4] }, // 71
  { name: 'ext_command', tags: [4, 5] }, // 72
  { name: 'test_sum', tags: [2, 4, 36, 38, 38, 38, 38, 38] }, // 73
  { name: 'set_save_enabled', tags: [38] }, // 74
  { name: 'set_s_image', tags: [2, 80] }, // 75
  { name: 'goto', tags: [4] }, // 76
  { name: 'int_var_op', tags: [81, 4, 83, 82, 4] }, // 77
  { name: 'data_transfer', tags: [4, 84, 2, 85] }, // 78
  { name: 'test_int_var', tags: [82, 4, 86, 82, 4] }, // 79
  { name: 'dialog3', tags: [5] }, // 7a
  { name: 'test_ext_command', tags: [4, 5] }, // 7b
];
