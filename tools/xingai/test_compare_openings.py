from copy import deepcopy
from unittest import TestCase

from tools.xingai.compare_openings import compare


class OpeningComparisonTests(TestCase):
    def setUp(self):
        self.native = {'id': 'S_031', 'ops': [[0, 0, i, 'dialog'] for i in range(18)],
                       'prompt': {'kind': 'dialogue', 'text': 'one two'}, 'error': None}
        self.session = deepcopy(self.native)

    def result(self):
        return compare('S_031', self.native, self.session)

    def test_stride_and_line_breaks(self):
        self.session['prompt']['text'] = 'one\r\ntwo'
        self.assertIsNone(self.result()['difference'])
        self.assertEqual(self.result()['samples'], [0, 8, 16])

    def test_lost_or_changed_command_between_samples(self):
        self.session['ops'][1][2] += 1
        self.assertEqual(self.result()['difference'], 'Command 2')
        self.session['ops'].pop()
        self.assertEqual(self.result()['difference'], 'Command count')

    def test_prompt_and_exit_identity(self):
        self.session['prompt']['text'] = 'two one'
        self.assertTrue(self.result()['difference'])
        self.native['prompt'] = {'kind': 'transition', 'next': 'R_031'}
        self.session['prompt'] = {'kind': 'transition', 'next': 'R_077'}
        self.assertTrue(self.result()['difference'])

    def test_failed_or_empty_openings_cannot_match(self):
        self.session['error'] = 'Timeout'
        self.assertTrue(self.result()['difference'])
        self.session['error'] = None
        self.native['ops'] = self.session['ops'] = []
        self.assertTrue(self.result()['difference'])

    def test_play_checks_seed_decisions_and_each_unit(self):
        self.native.update(initialSeed=1, seed=64, choices=[{'selected': [0]}],
                           prompt={'kind': 'battle-player', 'map': 31, 'round': 1, 'turn': 1, 'rng': 2,
                                   'units': [{'slot': 0, 'pid': 3, 'x': 2, 'y': 1, 'hp': 10}]})
        session = deepcopy(self.native)
        self.assertIsNone(compare('S_031', self.native, session, True)['difference'])
        session['prompt']['units'][0]['hp'] -= 1
        self.assertEqual(compare('S_031', self.native, session, True)['difference'], 'Boundary units')
        session['choices'][0]['selected'] = [1]
        self.assertEqual(compare('S_031', self.native, session, True)['difference'], 'choices')
        session['seed'] += 1
        self.assertEqual(compare('S_031', self.native, session, True)['difference'], 'seed')

    def test_tactical_credit_requires_inputs_and_completed_actions(self):
        from tools.xingai.compare_moves import check_moves

        self.native.update(initialSeed=1, seed=64, choices=[], initialBoard={'units': [{'slot': 4}]},
                           moves=[{'ordinal': 0, 'slot': 4, 'from': [1, 2], 'to': [1, 3],
                                   'legal': [[1, 2], [1, 3]], 'after': [1, 3], 'acted': True,
                                   'commands': [{'kind': 'select', 'cell': [1, 2]},
                                                {'kind': 'move', 'cell': [1, 3]}, {'kind': 'wait'}]}])
        def verify():
            return check_moves('S_031', self.native, deepcopy(self.native))['difference']

        self.assertIsNone(verify())
        web = deepcopy(self.native)
        self.native['moves'][0]['commands'].extend([{'kind': 'confirm'}] * 2)
        web['moves'][0]['commands'].append({'kind': 'confirm'})
        row = check_moves('S_031', self.native, web)
        self.assertIsNone(row['difference'])
        self.assertEqual((row['inputs'], row['gameplayCommands']), (5, 3))
        self.assertEqual(row['confirmations'], {'godot': [2], 'cocos': [1]})
        self.native['moves'][0]['acted'] = False
        self.assertIsNone(verify())
        del self.native['moves'][0]['acted']
        self.assertTrue(verify())
        self.native['moves'][0]['acted'] = True
        self.native['moves'][0]['ordinal'] = 1
        self.assertTrue(verify())
        self.native['moves'] = []
        self.assertTrue(verify())
