import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

import data_versions as versions
import launch_desktop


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


class DataVersionEndpointTests(unittest.TestCase):
    def test_update_requires_local_origin_and_known_action(self):
        server = launch_desktop.http.server.ThreadingHTTPServer(('127.0.0.1', 0), launch_desktop.DashboardHandler)
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            origin = f'http://127.0.0.1:{server.server_port}'
            with mock.patch.object(launch_desktop, 'PORT', server.server_port), \
                    mock.patch.object(launch_desktop, 'start_data_version_job', return_value=True) as start:
                def request(action, request_origin):
                    return urllib.request.Request(origin + '/api/data-versions',
                        data=json.dumps({'action': action}).encode(), method='POST',
                        headers={'Content-Type': 'application/json', 'Origin': request_origin})
                with urllib.request.urlopen(request('reversion', origin)) as response:
                    self.assertEqual(response.status, 202)
                start.assert_called_once_with('reversion')
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(request('reversion', 'https://example.com'))
                self.assertEqual(error.exception.code, 403)
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(request('unknown', origin))
                self.assertEqual(error.exception.code, 400)
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(request('capital_context', origin))
                self.assertEqual(error.exception.code, 400)
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == '__main__':
    unittest.main()
