from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from PIL import Image

from tools.xingai.compare_smoke import check_frame, check_screen


class SmokeComparison(TestCase):
    def setUp(self):
        self.prompt = dict(kind='dialogue', text='父亲，这段路真是漫长')
        self.record = dict(id='S_041', matched=True, errors=[], screen=dict(text='曹彰\n父亲，这段路'),
                           observed=dict(fault=None, entries=[dict(id='S_041', index=83)], prompt=self.prompt))

    def test_revealing_dialogue_requires_visible_text(self):
        check_screen('S_041', self.prompt, self.record)
        self.record['screen']['text'] = ''
        with self.assertRaisesRegex(ValueError, 'not visible'):
            check_screen('S_041', self.prompt, self.record)

    def test_correct_caption_cannot_mask_wrong_file_or_crash(self):
        self.record['observed']['entries'][0]['id'] = 'S_040'
        with self.assertRaisesRegex(ValueError, 'Incorrect stage'):
            check_screen('S_041', self.prompt, self.record)
        self.record['errors'].append('Uncaught exception')
        with self.assertRaisesRegex(ValueError, 'Browser error'):
            check_screen('S_041', self.prompt, self.record)

    def test_transition_needs_observed_destination(self):
        target = dict(kind='transition', next='R_042')
        self.record['observed']['prompt'] = target
        with self.assertRaisesRegex(ValueError, 'destination'):
            check_screen('S_041', target, self.record)
        self.record['observed']['entries'].append(dict(id='R_042', index=84))
        check_screen('S_041', target, self.record)

    def test_white_border_does_not_hide_black_screen(self):
        with TemporaryDirectory() as path:
            png = Path(path) / 'screen.png'
            frame = Image.new('L', (640, 480), 255)
            frame.paste(0, (10, 10, 630, 470))
            frame.save(png)
            with self.assertRaisesRegex(ValueError, 'Blank'):
                check_frame(png)
            frame.paste(175, (100, 100, 250, 250))
            frame.save(png)
            self.assertGreater(check_frame(png), 4)
