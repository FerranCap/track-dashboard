import http.client
import json
import threading
import time
import tempfile
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import launch_desktop as app
from watchlist_pattern_study import write_checkpoint


class DrainHandler(app.DashboardHandler):
    started = threading.Event()
    release = threading.Event()

    def do_GET(self):
        if self.path == '/slow' and not app.DRAINING:
            self.started.set()
            self.release.wait(5)
            self.send_json(200, {'finished': True})
        else:
            super().do_GET()


class DesktopDrainTest(unittest.TestCase):
    def test_completed_checkpoint_returns_only_integrity_checked_result(self):
        app.DRAINING = False
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            checkpoint = base / 'studies' / 'study.json'
            state = {'version': 1, 'symbol': 'TEST', 'config': {}, 'state': 'complete',
                     'processed': 1, 'total': 1, 'result': {'matches': [], 'observed': []}}
            write_checkpoint(checkpoint, state)
            server = ThreadingHTTPServer(('127.0.0.1', 0), app.DashboardHandler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with patch.object(app, 'WATCHLIST_FILE', base / 'entries.json'):
                    def get_checkpoint():
                        connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
                        connection.request('GET', '/api/watchlist-pattern-checkpoint?ticker=TEST')
                        response = connection.getresponse()
                        data = json.loads(response.read())['checkpoint']
                        connection.close()
                        return data
                    self.assertEqual(get_checkpoint()['result'], state['result'])
                    self.assertFalse(get_checkpoint()['verifiedThisRun'])
                    checksum = json.loads(checkpoint.read_text())['checksum']
                    app.VERIFIED_STUDIES[app.study_key('TEST', {})] = checksum
                    self.assertTrue(get_checkpoint()['verifiedThisRun'])
                    app.invalidate_pattern_studies()
                    self.assertFalse(get_checkpoint()['verifiedThisRun'])
                    write_checkpoint(checkpoint, dict(state, state='running'))
                    self.assertEqual(get_checkpoint()['result'], state['result'])
                    self.assertFalse(get_checkpoint()['verifiedThisRun'])
                    tampered = json.loads(checkpoint.read_text())
                    tampered['result']['matches'] = ['modified']
                    checkpoint.write_text(json.dumps(tampered))
                    self.assertNotIn('result', get_checkpoint())
            finally:
                server.shutdown()
                server.server_close()
                thread.join(3)

    def test_waits_for_active_request_and_rejects_new_work(self):
        app.DRAINING = False
        DrainHandler.started.clear()
        DrainHandler.release.clear()
        server = ThreadingHTTPServer(('127.0.0.1', 0), DrainHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        results = {}

        def request(name, method, path, body=None, headers=None):
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            results[name] = (response.status, response.read())
            connection.close()

        slow = threading.Thread(target=request, args=('slow', 'GET', '/slow'))
        drain = threading.Thread(target=request, args=('drain', 'POST', '/api/desktop-drain', '{}',
                                  {'Origin': 'http://127.0.0.1:8765', 'Content-Type': 'application/json'}))
        try:
            slow.start()
            self.assertTrue(DrainHandler.started.wait(2))
            drain.start()
            deadline = time.monotonic() + 2
            while not app.DRAINING and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertTrue(app.DRAINING)
            self.assertTrue(drain.is_alive())
            request('new', 'GET', '/api/desktop-health')
            self.assertEqual(results['new'][0], 503)
            DrainHandler.release.set()
            slow.join(3)
            drain.join(3)
            self.assertFalse(drain.is_alive())
            self.assertEqual(results['slow'][0], 200)
            self.assertEqual(json.loads(results['drain'][1]), {'drained': True})
        finally:
            DrainHandler.release.set()
            slow.join(3)
            drain.join(3)
            server.shutdown()
            server.server_close()
            thread.join(3)
            app.DRAINING = False

    def test_drain_requests_checkpoint_before_worker_exits(self):
        app.DRAINING = False
        server = ThreadingHTTPServer(('127.0.0.1', 0), app.DashboardHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        started = threading.Event()
        result = {}
        job = 'a' * 32

        def worker(args, **kwargs):
            request = json.loads(kwargs['input'])
            cancel = Path(request['cancelFile'])
            started.set()
            deadline = time.monotonic() + 4
            while not cancel.exists() and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertTrue(cancel.exists())
            return SimpleNamespace(stdout=b'{"paused":true}', returncode=0)

        def run_study():
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
            payload = {'ticker': 'TEST', 'job': job, 'config': {'whole': True, 'sameTicker': False,
                       'minutes': 10, 'horizon': 30, 'limit': 20, 'timeWindow': 0}}
            headers = {'Origin': 'http://127.0.0.1:8765', 'Content-Type': 'application/json'}
            connection.request('POST', '/api/watchlist-pattern', json.dumps(payload), headers)
            response = connection.getresponse()
            result['study'] = json.loads(response.read())
            connection.close()

        study = threading.Thread(target=run_study)
        try:
            with tempfile.TemporaryDirectory() as directory, patch.object(app.subprocess, 'run', side_effect=worker), patch.object(app, 'WATCHLIST_FILE', Path(directory) / 'entries.json'):
                app.WATCHLIST_FILE.write_text(json.dumps([{'ticker': 'TEST'}]), encoding='utf-8')
                study.start()
                self.assertTrue(started.wait(2))
                connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
                headers = {'Origin': 'http://127.0.0.1:8765', 'Content-Type': 'application/json'}
                connection.request('POST', '/api/desktop-drain', '{}', headers)
                response = connection.getresponse()
                self.assertEqual(json.loads(response.read()), {'drained': True})
                connection.close()
                study.join(3)
                self.assertEqual(result['study'], {'paused': True})
                self.assertNotIn(job, app.PATTERN_PROGRESS)
                self.assertFalse(app.ACTIVE_STUDY_KEYS)
        finally:
            study.join(5)
            server.shutdown()
            server.server_close()
            thread.join(3)
            app.DRAINING = False


if __name__ == '__main__':
    unittest.main()
