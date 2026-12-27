"""Check independent first-turn inputs. Never combine these with campaign passes."""
import argparse
import json
from pathlib import Path

from .compare_openings import STRIDE, compare
from .report import ROOT, document, file_hash, require


def actions(moves):
    # Godot receives raw reveal and advance taps. The headless session gets a
    # single acknowledgement per prompt. Preserve both counts in the report.
    return [{**m, 'commands': [c for c in m['commands'] if c != {'kind': 'confirm'}]} for m in moves]


def confirmations(moves):
    return [m.get('commands', []).count({'kind': 'confirm'}) for m in moves]


def check_moves(scenario, native, session):
    row = compare(scenario, native, session, True)
    row['samples'] = len(row['samples'])
    moves = [m for m in native.get('moves', []) if 'ordinal' in m]
    row['ordinals'] = [move['ordinal'] for move in moves]
    row['inputs'] = sum(len(move['commands']) for move in moves)
    row['legalCells'] = sum(len(move['legal']) for move in moves)
    row['moved'] = sum(move.get('from') != move.get('after') for move in moves if 'after' in move)
    web = session.get('moves') or []
    row['confirmations'] = {'godot': confirmations(moves), 'cocos': confirmations(web)}
    row['gameplayCommands'] = row['inputs'] - sum(row['confirmations']['godot'])
    row['selectionExclusions'] = native.get('selectionExclusions', [])
    row['staySlots'] = native.get('staySlots', [])
    blocker = native.get('moveBlocker') or session.get('moveBlocker')
    reason = row['difference']
    if blocker:
        reason = blocker
    elif len(moves) != len(native.get('moves', [])):
        reason = 'Incomplete tactical input'
    elif not reason:
        if not moves or not native.get('initialBoard') or not native['initialBoard'].get('units'):
            reason = 'No sampled actor'
        elif native['initialBoard'] != session.get('initialBoard'):
            reason = 'Initial board'
        elif row['ordinals'] != list(range(0, len(moves) * STRIDE, STRIDE)):
            reason = 'Incorrect sample positions'
        elif len({move['slot'] for move in moves}) != len(moves):
            reason = 'Repeated slot'
        elif not web or actions(moves) != actions(web):
            reason = 'Different actor, movement, command or result'
        else:
            for move in moves:
                commands = move['commands']
                # Scripts may clear the acted flag again during the checkpoint.
                if move.get('error') or type(move.get('acted')) is not bool or 'after' not in move:
                    reason = 'Action incomplete'
                elif move['to'] not in move['legal'] or move['after'] != move['to']:
                    reason = 'Destination mismatch'
                elif [c['kind'] for c in commands[:3]] != ['select', 'move', 'wait']:
                    reason = 'Missing command'
                elif commands[0]['cell'] != move['from'] or commands[1]['cell'] != move['to']:
                    reason = 'Selected or clicked cell mismatch'
                if reason:
                    break
    row['difference'] = reason
    return row


def generate(godot, cocos, destination):
    ids = [s['id'] for s in document(ROOT / 'docs/SCENARIO_TESTS.json')['scenarios'] if s['id'].startswith('S_')]
    require(len(ids) == len(set(ids)) == 123, 'Expected 123 battle files')
    rows = []
    for scenario in ids:
        a, b = (folder / (scenario + '.json') for folder in (godot, cocos))
        native = document(a)
        if not b.exists():
            row = {'id': scenario, 'ordinals': [], 'difference': native.get('moveBlocker') or 'No Cocos recording'}
        else:
            row = check_moves(scenario, native, document(b))
        for key, path in (('godot', a), ('cocos', b)):
            if path.is_file():
                row[key] = {'path': path.resolve().relative_to(ROOT).as_posix(), 'sha256': file_hash(path)}
        rows.append(row)
    passed = [row for row in rows if row['difference'] is None]
    controls = sum(r['gameplayCommands'] for r in passed)
    actions = sum(len(row['ordinals']) for row in passed)
    cells = sum(row['legalCells'] for row in passed)
    moved = sum(row['moved'] for row in passed)
    differing = [r['id'] for r in passed if r['confirmations']['godot'] != r['confirmations']['cocos']]
    lines = ['# Independent tactical inputs', '',
             f'**{len(passed)} of {len(rows)} battle files matched** on {actions} sampled actors. '
             f'The paired replays executed {controls:,} tactical commands in each game, excluding text confirmations. '
             f'Those actions covered {cells:,} legal destination entries, {moved} moves and {actions - moved} waits in place.', '',
             'From the [independent starts](SCENARIO_STARTS.md), Godot attempts the first eligible player unit and every eighth '
             'unit after it in slot order. A unit must be alive, commandable and occupy its own square. '
             'The register records exclusions. It selects the unit, tries a legal adjacent square in north, east, south, west '
             'order and waits. If no adjacent square is open it stays in place. Cocos replays the commands in its campaign '
             'session. We check the initial and final boards, available cells, actions, script sites, choices and random state. '
             'A blocked input or a scenario exit before player control earns no tactical pass. '
             'These results are separate from [campaign progress](SCENARIO_TESTS.md). '
             'In S_119 the first adjacent move triggered an interception before Wait. A separate run kept slot 1 in place. '
             'The [original attempt](../.xingai/evidence/t28-pictures/plays-moves-native/S_119.json) is retained.', '',
             f'{len(differing)} tactical matches had different confirmation counts. The native UI can take separate taps '
             'to reveal and advance text. The headless session acknowledges prompts. We report the counts separately '
             'and require all tactical controls, script choices and board outcomes to match.', '',
             'The [machine-readable list](SCENARIO_MOVES.json) includes zero-based player ordinals and trace checksums.', '',
             '## Reproduce locally', '', '```sh', 'd=.xingai/evidence/moves-$(date +%Y%m%d-%H%M%S)', 'mkdir "$d"',
             'python3 -m tools.xingai.reference_openings --moves --output "$d/native"',
             'python3 -m tools.xingai.reference_openings --moves --scenario S_119 --stay-slot 1 --output "$d/stay"',
             'cp "$d/stay/S_119.json" "$d/stay/S_119.log" "$d/native/"',
             'XINGAI_OPENINGS_PLAY=1 XINGAI_OPENINGS_MOVES="$d/native" XINGAI_OPENINGS_OUTPUT="$d/cocos" npx vitest run tests/integration/xingai/scenario-openings.test.ts',
             'python3 -m tools.xingai.compare_moves --godot "$d/native" --cocos "$d/cocos"', '```', '',
             '| File | Unit ordinals | Gameplay commands | Traces | Result |', '| --- | --- | ---: | --- | --- |']
    for row in rows:
        traces = ' · '.join(f"[{label}](../{row[key]['path']})" for key, label in [('godot', 'Godot'), ('cocos', 'Cocos')] if key in row)
        status = (row['difference'] or 'Matched').replace('|', '\\|').replace('\n', ' ')[:150]
        if row['id'] in differing:
            taps = row['confirmations']
            status = f"Tactics matched · {sum(taps['godot'])} taps / {sum(taps['cocos'])} acknowledgements"
        positions = ', '.join(map(str, row['ordinals'])) or '—'
        lines.append(f"| {row['id']} | {positions} | {row.get('gameplayCommands', '—')} | {traces} | {status} |")
    result = {'version': 1, 'scope': 'independent-moves', 'stride': STRIDE, 'matched': len(passed), 'gameplayCommands': controls, 'confirmationDifferences': differing, 'scenarios': rows}
    destination.mkdir(exist_ok=True, parents=True)
    (destination / 'SCENARIO_MOVES.json').write_text(json.dumps(result, indent=2) + '\n')
    (destination / 'SCENARIO_MOVES.md').write_text('\n'.join(lines) + '\n')
    print(lines[2])
    return int(len(passed) != len(ids))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--godot', type=Path, required=True)
    parser.add_argument('--cocos', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=ROOT / 'docs')
    args = parser.parse_args()
    raise SystemExit(generate(args.godot, args.cocos, args.output))
