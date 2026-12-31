import json
from pathlib import Path
import tempfile
import unittest

from dilution_report import read_report, save_report


class DilutionHistoryTests(unittest.TestCase):
    def test_saving_new_day_preserves_previous_report(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first = {'ticker': 'ABC', 'issuer': 'Example', 'asOf': '2026-01-02',
                     'summary': 'First', 'sources': [{'label': 'Source', 'url': 'https://example.com/'}]}
            second = {**first, 'asOf': '2026-01-03', 'summary': 'Second'}
            save_report(root, 'ABC', first)
            save_report(root, 'ABC', second)
            self.assertEqual(read_report(root, 'ABC'), second)
            history = root / '.cache' / 'watchlist' / 'dilution' / 'history' / 'ABC'
            self.assertEqual(json.loads((history / '2026-01-02.json').read_text(encoding='utf-8')), first)
            self.assertEqual(json.loads((history / '2026-01-03.json').read_text(encoding='utf-8')), second)


if __name__ == '__main__':
    unittest.main()
