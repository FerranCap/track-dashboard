import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_volume_and_manifest as builder
from build_session_volume import calculate


class VolumeManifestTests(unittest.TestCase):
    def test_only_one_minute_charts_are_accepted(self):
        chart = {'symbol': 'TEST', 'date': '2026-12-01', 'dataset': 'XNAS.BASIC', 'interval': '1d',
                 'bars': [{'time': 1796135400, 'close': '2', 'volume': 10}]}
        result = calculate(chart, 'TEST', '2026-12-01', {'dataset': 'XNAS.BASIC'}, [])
        self.assertEqual(result['status'], 'pending')

    def test_synchronizes_metrics_without_changing_other_entries(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / 'data/generated'
            (folder / 'metrics').mkdir(parents=True)
            target = folder / 'manifest.json'
            target.write_text(json.dumps({'schemaVersion': 1, 'files': {'trade-index.json': 'keep', 'metrics/OLD.json': 'old'},
                                          'dependencies': {'metrics/OLD.json': 'old', 'other': 'keep'}}))
            (folder / 'metrics/TEST.json').write_text(json.dumps({'symbol': 'TEST', 'sessions': {}}))
            with patch.object(builder, 'build_volume'):
                with self.assertRaises(ValueError):
                    builder.build(root, check=True)
                builder.build(root)
                builder.build(root, check=True)
            manifest = json.loads(target.read_text())
            self.assertEqual(manifest['files']['trade-index.json'], 'keep')
            self.assertEqual(manifest['dependencies']['other'], 'keep')
            self.assertNotIn('metrics/OLD.json', manifest['files'])
            self.assertIn('metrics/TEST.json', manifest['files'])


if __name__ == '__main__':
    unittest.main()
