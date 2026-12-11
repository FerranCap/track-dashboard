import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import data_versions as versions


class DataVersionsTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / 'data').mkdir()
        (self.root / 'data/source.txt').write_text('one')
        (self.root / 'builder.py').write_text('builder')
        (self.root / 'data/result.txt').write_text('result')
        self.sources = mock.patch.object(versions, 'SOURCES', {'sample': ('data/source.txt',)})
        self.studies = mock.patch.object(versions, 'STUDIES', {'study': {
            'sources': ('sample',), 'code': ('builder.py',), 'outputs': ('data/result.txt',),
            'command': ('fake',)}})
        self.sources.start()
        self.studies.start()

    def tearDown(self):
        self.sources.stop()
        self.studies.stop()
        self.temporary.cleanup()

    def test_source_revision_and_unverified_study(self):
        first = versions.status(self.root)
        self.assertEqual(first['sources']['sample']['version'], 'V0.1')
        self.assertEqual(first['studies']['study']['status'], 'pending')
        (self.root / 'data/source.txt').write_text('two')
        second = versions.status(self.root)
        self.assertEqual(second['sources']['sample']['version'], 'V0.2')
        self.assertEqual(versions.status(self.root)['sources']['sample']['version'], 'V0.2')

    def test_status_reports_real_source_and_study_progress(self):
        events = []
        versions.status(self.root, progress=lambda *event: events.append(event))
        self.assertEqual(events, [('source', 'sample', 'running'), ('source', 'sample', 'done'),
                                  ('study', 'study', 'running'), ('study', 'study', 'done')])

    def test_trade_generation_timestamp_does_not_change_fingerprint(self):
        path = self.root / 'data/trades.json'
        path.write_text('{"generatedAt":"first","trades":[]}')
        first = versions.fingerprint(self.root, [path])
        path.write_text('{"generatedAt":"second","trades":[]}')
        self.assertEqual(first, versions.fingerprint(self.root, [path]))
        path.write_text('{"generatedAt":"second","trades":[1]}')
        self.assertNotEqual(first, versions.fingerprint(self.root, [path]))

    def test_only_verified_results_are_current_and_changes_invalidate(self):
        success = mock.Mock(returncode=0, stdout='', stderr='')
        with mock.patch.object(versions.subprocess, 'run', return_value=success) as run:
            versions.rebuild('study', self.root)
        self.assertEqual(run.call_count, 2)
        self.assertEqual(versions.status(self.root)['studies']['study']['status'], 'current')
        (self.root / 'data/result.txt').write_text('changed')
        self.assertEqual(versions.status(self.root)['studies']['study']['status'], 'pending')

    def test_unrelated_source_does_not_invalidate_study(self):
        (self.root / 'data/other.txt').write_text('first')
        versions.SOURCES['other'] = ('data/other.txt',)
        try:
            success = mock.Mock(returncode=0, stdout='', stderr='')
            with mock.patch.object(versions.subprocess, 'run', return_value=success):
                versions.rebuild('study', self.root)
            (self.root / 'data/other.txt').write_text('second')
            self.assertEqual(versions.status(self.root)['studies']['study']['status'], 'current')
            (self.root / 'data/source.txt').write_text('changed')
            self.assertEqual(versions.status(self.root)['studies']['study']['status'], 'pending')
        finally:
            del versions.SOURCES['other']

    def test_failed_check_does_not_record_rebuild(self):
        ok = mock.Mock(returncode=0, stdout='', stderr='')
        failed = mock.Mock(returncode=1, stdout='', stderr='stale')
        with mock.patch.object(versions.subprocess, 'run', side_effect=[ok, failed]):
            with self.assertRaises(RuntimeError):
                versions.rebuild('study', self.root)
        state = json.loads((self.root / versions.STATE).read_text())
        self.assertNotIn('study', state['studies'])

    def test_source_change_during_rebuild_does_not_record_result(self):
        def change(*_args, **_kwargs):
            (self.root / 'data/source.txt').write_text('changed')
            return mock.Mock(returncode=0, stdout='', stderr='')
        with mock.patch.object(versions.subprocess, 'run', side_effect=change):
            with self.assertRaises(RuntimeError):
                versions.rebuild('study', self.root)
        self.assertNotIn('study', versions.read_state(self.root)['studies'])


if __name__ == '__main__':
    unittest.main()
