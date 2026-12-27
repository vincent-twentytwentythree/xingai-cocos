"""Independent WG_START smoke checks. These never advance the campaign ledger."""
import argparse
import json
from pathlib import Path
import re

from .report import ROOT, document, file_hash, require
from .sampling import STRIDES

STRIDE = STRIDES['eighth']


def prompt_identity(prompt):
    # WG_TRACE_TEXT turns embedded line breaks into spaces.
    result = dict(prompt)
    if 'text' in result:
        result['text'] = result['text'].replace('\r\n', '\n').replace('\n', ' ').strip()
    return result


def compare(scenario, native, session, play=False):
    left, right = native['ops'], session['ops']
    row = {'id': scenario, 'godotCount': len(left), 'cocosCount': len(right),
           'samples': list(range(0, len(left), STRIDE)), 'difference': None}
    for label, trace in (('Godot', native), ('Cocos', session)):
        require(trace['id'] == scenario, f'{label} trace has the wrong scenario ID')
        if trace['error'] or not trace['ops'] or not trace['prompt']:
            row['difference'] = f"{label} {trace['error'] or 'incomplete opening'}"
            return row
    if play:
        row['boundary'] = native['prompt']['kind']
        row['timerInputs'] = len(native.get('pictureClock', []))
        if native.get('pictureClock', []) != session.get('pictureClock', []):
            row['difference'] = 'Map picture clock inputs'
            return row
        row['units'] = len(native['prompt'].get('units', []))
        row['choices'] = len(native['choices'])
        for key in ('initialSeed', 'seed', 'choices'):
            if native[key] != session[key]:
                row['difference'] = key
                return row
    if len(left) != len(right):
        row['difference'] = 'Command count'
    elif left != right:
        # Both short, complete traces are already in memory. Flag any extra
        # differences even when they fall between the recorded checkpoints.
        index = next(i for i, pair in enumerate(zip(left, right)) if pair[0] != pair[1])
        row['difference'] = f'Command {index + 1}'
    elif prompt_identity(native['prompt']) != prompt_identity(session['prompt']):
        row['difference'] = 'First prompt or transition'
        if play:
            row['difference'] = 'Boundary ' + ', '.join(sorted(
                key for key in native['prompt'].keys() | session['prompt'].keys()
                if native['prompt'].get(key) != session['prompt'].get(key)))
    return row


def generate(godot, cocos, destination, play=False):
    ids = [row['id'] for row in document(ROOT / 'docs/SCENARIO_TESTS.json')['scenarios']]
    require(len(set(ids)) == len(ids) == 249 and all(re.fullmatch(r'[RS]_\d{3}', s) for s in ids),
            'Expected the 249 unique scenario IDs')
    rows = []
    for scenario in ids:
        paths = {key: folder / (scenario + '.json') for key, folder in [('godot', godot), ('cocos', cocos)]}
        row = compare(scenario, document(paths['godot']), document(paths['cocos']), play)
        for key, path in paths.items():
            row[key] = {'path': path.resolve().relative_to(ROOT).as_posix(), 'sha256': file_hash(path)}
        if play:
            row['samples'] = {'start': 0, 'step': STRIDE, 'count': len(row['samples'])}
        rows.append(row)
    matched = sum(row['difference'] is None for row in rows)
    def count(row):
        return row['samples']['count'] if play else len(row['samples'])
    samples = sum(map(count, rows))
    total = sum(row['godotCount'] for row in rows)
    lines = ['# Independent scenario openings', '',
             f'**{matched} of {len(ids)} openings matched** across {samples:,} sampled sites in {total:,} executed Godot commands.',
             '', 'Each file starts from a new game with the same development party (IDs 0 through 11). '
             'Godot uses its built-in `WG_START` launcher. The Cocos check runs the campaign session against packaged resources. '
             'Both stop at the first prompt, caption or transition. We record commands 1, 9, 17 and so on. '
             'We also compare the complete sequence of scene, section, instruction and operation names and the first prompt or destination. '
             'Embedded line breaks in prompt text become spaces as in the native trace.',
             '', 'These independent starts do not verify campaign access, victories, later commands, rendered frames or audio. '
             'See the [campaign results and full replay queue](SCENARIO_TESTS.md) for connected runs. '
             'The [opening register](SCENARIO_OPENINGS.json) preserves zero-based sample positions and capture checksums.',
             '', '## Reproduce locally', '', '```sh',
             'd=.xingai/evidence/openings-$(date +%Y%m%d-%H%M%S)', 'mkdir "$d"',
             'python3 -m tools.xingai.reference_openings --output "$d/native"',
             'XINGAI_OPENINGS_OUTPUT="$d/cocos" npx vitest run tests/integration/xingai/scenario-openings.test.ts',
             'python3 -m tools.xingai.compare_openings --godot "$d/native" --cocos "$d/cocos"', '```', '',
             '| Scenario | Checkpoints | Godot commands | Cocos commands | Result |',
             '| --- | ---: | ---: | ---: | --- |']
    name = 'SCENARIO_OPENINGS'
    if play:
        name = 'SCENARIO_STARTS'
        units = sum(row.get('units', 0) for row in rows)
        ticks = sum(row.get('timerInputs', 0) for row in rows)
        choices = sum(row.get('choices', 0) for row in rows)
        lines[:6] = ['# Independent play to the first turn or camp', '',
                     f'**{matched} of {len(ids)} starts matched** across {samples:,} sampled sites in {total:,} Godot commands.',
                     '', 'These runs extend the [opening check](SCENARIO_OPENINGS.md) through the first player turn, '
                     'story camp or scenario exit. Both games start with the same development party (IDs 0 through 11). '
                     'We record commands 1, 9, 17 and so on and also check the full sequence of executed script sites and operations. '
                     f'The register covers {choices:,} decisions and {units:,} deployed units. '
                     f'The headless session uses {ticks:,} recorded animation timer calls. It calculates picture frames using the packaged animation tables. '
                     'The checks include initial and battle seeds, selected choices, and the final boundary. '
                     'For battles we compare the map, turn, random state and all on-map unit slots, people, cells and HP. '
                     'For camps we compare the scene, toolbar and random state. For exits we compare the destination.', '']
        lines = [line.replace('SCENARIO_OPENINGS.json', name + '.json').replace('opening register', 'start register')
                 .replace('reference_openings --output', 'reference_openings --play --output')
                 .replace('XINGAI_OPENINGS_OUTPUT=', 'XINGAI_OPENINGS_CLOCK="$d/native" XINGAI_OPENINGS_PLAY=1 XINGAI_OPENINGS_OUTPUT=')
                 .replace('compare_openings --godot', 'compare_openings --play --godot') for line in lines]
    for row in rows:
        lines.append(f"| {row['id']} | {count(row)} | [{row['godotCount']}](../{row['godot']['path']}) "
                     f"| [{row['cocosCount']}](../{row['cocos']['path']}) | {row['difference'] or 'Matched'} |")
    result = {'version': 1, 'scope': 'independent-starts' if play else 'independent-openings', 'stride': STRIDE, 'matched': matched, 'scenarios': rows}
    destination.mkdir(exist_ok=True, parents=True)
    (destination / (name + '.json')).write_text(json.dumps(result, indent=2) + '\n')
    (destination / (name + '.md')).write_text('\n'.join(lines) + '\n')
    print(lines[2])
    return int(matched != len(ids))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--play', action='store_true')
    parser.add_argument('--godot', type=Path, required=True)
    parser.add_argument('--cocos', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=ROOT / 'docs')
    args = parser.parse_args()
    raise SystemExit(generate(args.godot, args.cocos, args.output, args.play))
