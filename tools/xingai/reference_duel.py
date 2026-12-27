"""Passive, clone-only observations of the original duel renderer and input."""
from pathlib import Path

PROBE = Path(__file__).with_suffix(".gd")

HOOKS = {
    "battle/duel_layer.gd": [
        (
            "\t\tvar skip := false\n\t\tvar c := Game.clicks",
            "\t\tXingaiCapture.duel_capture.begin_page(s, pids[s], page, mode_, spd, pl)\n"
            "\t\tvar skip := false\n\t\tvar c := Game.clicks",
        ),
        (
            "\t\tif spd < 3:\n\t\t\tawait _skippable([5, 12, 20][spd])\n\t\tpage += 1",
            "\t\tXingaiCapture.duel_capture.begin_hold(skip, ([500, 1200, 2000][spd] if spd < 3 else 0))\n"
            "\t\tif spd < 3:\n\t\t\tawait _skippable([5, 12, 20][spd])\n"
            "\t\tXingaiCapture.duel_capture.finish_page(bubbles[s])\n\t\tpage += 1",
        ),
        (
            "\t\tif tail:\n\t\t\tc.draw_texture(tail, box + BUBBLE_TAIL[s])",
            "\t\tif tail:\n\t\t\tc.draw_texture(tail, box + BUBBLE_TAIL[s])\n"
            "\t\tXingaiCapture.duel_capture.draw_page(s, lines, box + Vector2(lx, y), box + Vector2(rx, y),\n"
            "\t\t\tfw + 1, box + BUBBLE_TAIL[s], lcap != null, rcap != null, tail != null)",
        ),
        (
            "\tactive = false\n\tawait _skippable(30)\n\tvisible = false",
            "\tactive = false\n\tXingaiCapture.duel_capture.begin_close()\n"
            "\tawait _skippable(30)\n\tXingaiCapture.duel_capture.finish_close()\n\tvisible = false",
        ),
    ],
    "core/game.gd": [
        (
            "\t\t\tclicks += 1\n\telif ev.is_action_pressed(\"ui_accept\") or ev.is_action_pressed(\"ui_cancel\"):\n\t\tclicks += 1",
            "\t\t\tclicks += 1\n\t\t\t_note_duel_input(ev)\n"
            "\telif ev.is_action_pressed(\"ui_accept\") or ev.is_action_pressed(\"ui_cancel\"):\n"
            "\t\tclicks += 1\n\t\t_note_duel_input(ev)\n\n\n"
            "func _note_duel_input(ev: InputEvent) -> void:\n"
            "\tvar capture := get_node_or_null(\"/root/XingaiCapture\")\n"
            "\tif capture != null:\n\t\tcapture.duel_capture.note_input(ev)",
        ),
    ],
}
