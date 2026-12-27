"""Report visible Chrome openings separately from connected campaign results."""
import argparse
import json
from pathlib import Path
from shlex import quote

from PIL import Image, ImageStat

from .compare_openings import prompt_identity
from .report import ROOT, document, file_hash, require


def check_frame(path):
    with Image.open(path) as frame:
        require(frame.size == (640, 480), 'Unexpected screenshot size')
        gray = frame.convert('L')
        # Ignore page borders. A solid canvas can have contrasting letterboxing.
        center = gray.crop((32, 24, 608, 456))
        contrast = ImageStat.Stat(center).stddev[0]
        require(contrast >= 4, 'Blank or low-contrast opening')
        return round(contrast, 2)


def check_screen(scenario, expected, record):
    require(record['id'] == scenario and record['matched'] and record['errors'] == [],
            record.get('failure') or 'Browser error')
    seen = record['observed']
    index = 2 * int(scenario[2:]) + int(scenario.startswith('S_'))
    require(not seen['fault'] and seen['entries'][0] == {'id': scenario, 'index': index},
            'Incorrect stage or session fault')
    require(prompt_identity(seen['prompt']) == prompt_identity(expected), 'Different opening')
    if expected['kind'] == 'transition':
        if expected['next'] == 'title':
            require(record['screen']['phase'] == 'title', 'Did not return to title')
        else:
            require(len(seen['entries']) > 1 and seen['entries'][1]['id'] == expected['next'],
                    'Different destination')
    else:
        # The UI can still be revealing a longer line.
        start = ''.join(expected['text'].split())[:6]
        require(start and start in ''.join(record['screen']['text'].split()), 'Opening text not visible')


def generate(runs, build, out):
    register = document(ROOT / 'docs/SCENARIO_TESTS.json')
    refs = {s['id']: s['godot'] for s in document(ROOT / 'docs/SCENARIO_OPENINGS.json')['scenarios']}
    remaining = {s['id'] for s in register['scenarios'] if s['coverage'] in ('untested', 'blocked')}
    main = file_hash(build / 'assets/main/index.js')
    checks = {}
    for folder in runs:
        run = document(folder / 'run.json')
        require(run['main'] == main, 'Web script changed between runs')
        for scenario in run['ids']:
            require(scenario in refs, 'Unknown scenario')
            record_path = folder / (scenario + '.json')
            screenshot = record_path.with_suffix('.png')
            source = ROOT / refs[scenario]['path']
            require(file_hash(source) == refs[scenario]['sha256'], 'Godot reference changed')
            native = document(source)
            require(native['id'] == scenario and not native['error'], 'Wrong Godot reference')
            row = checks[scenario] = dict(id=scenario, godot=refs[scenario], prompt=native['prompt'],
                                          record=record_path.relative_to(ROOT).as_posix(), status='review')
            try:
                record = document(record_path)
                require(record['godot'] == refs[scenario], 'Different reference')
                check_screen(scenario, native['prompt'], record)
                require(file_hash(screenshot) == record['frame'], 'Screenshot changed')
                row.update(contrast=check_frame(screenshot), screenshot=screenshot.relative_to(ROOT).as_posix(),
                           sha256=record['frame'], status='passed')
            except (ValueError, OSError, KeyError, IndexError) as error:
                row['error'] = str(error)
    passed = {s for s, row in checks.items() if row['status'] == 'passed'}
    pending = remaining - passed
    rows = sorted(checks.values(), key=lambda r: r['id'])
    result = dict(scope='chrome-opening', main=main, passed=len(passed), pending=sorted(pending),
                  runs=[folder.relative_to(ROOT).as_posix() for folder in runs], scenarios=rows)
    lines = ['# Chrome scenario openings', '',
             f'**{len(passed)} of {len(rows)} Chrome openings passed.** '
             f'The runs used the same Cocos web script (`{main[:12]}`).', '',
             'Each run launches the Cocos web export in a fresh Chrome profile with the same development '
             'party and starting scenario as the saved Godot recording. It clicks New Game and checks the '
             'loaded file, first prompt or scripted destination, browser errors and the rendered screen. '
             'Text can still be appearing, so we check the first six non-space characters on screen. '
             'A blank or low-contrast frame requires review. The screenshots below show the actual Chrome frames.', '',
             'These passes cover opening the scenario. [Connected campaign tests](SCENARIO_TESTS.md) '
             'track playthroughs separately. The [results](SCENARIO_SMOKE.json) retain the original Godot '
             'references, web script hash, frame checksums and run directories.', '',
             '## Repeat the opening check', '', 'Serve the export locally and use a new evidence directory. '
             'Use `--all` for the complete inventory, replace it with file IDs such as `S_041 R_042` for a retry, '
             'or omit it to check only files without a connected pass.', '',
             '```sh', 'out=.xingai/evidence/smoke-$(date +%Y%m%d-%H%M%S)',
             f'XINGAI_CHROME_GRAPHICS=default node tools/xingai/browser/scenario-smoke.mjs {quote(run["base"])} "$out" 3 --all',
             f'python3 -m tools.xingai.compare_smoke --build {quote(str(build))} "$out"', '```', '',
             '| Scenario | Opening | Result | Evidence |', '| --- | --- | --- | --- |']
    for row in rows:
        prompt = row['prompt']
        label = prompt.get('next', prompt.get('text', ''))[:28].replace('|', ' ').replace('\n', ' ')
        links = f"[Godot](../{row['godot']['path']}) · [Chrome](../{row['record']})"
        if 'screenshot' in row:
            links += f" · [Screen](../{row['screenshot']})"
        lines.append(f"| {row['id']} | {label} | {row.get('error', 'Passed')} | {links} |")
    out.mkdir(exist_ok=True, parents=True)
    (out / 'SCENARIO_SMOKE.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    (out / 'SCENARIO_SMOKE.md').write_text('\n'.join(lines) + '\n')
    print(lines[2])
    return int(bool(pending) or len(passed) != len(rows))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runs', type=Path, nargs='+')
    parser.add_argument('--build', required=True, type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'docs')
    args = parser.parse_args()
    raise SystemExit(generate([path.resolve() for path in args.runs], args.build, args.output))
