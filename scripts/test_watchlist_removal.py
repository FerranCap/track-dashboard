import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import launch_desktop


class WatchlistRemovalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.cache = self.root / '.cache/watchlist'
        self.cache.mkdir(parents=True)
        self.entries = self.cache / 'entries.json'
        self.entries.write_text(json.dumps([{'ticker': 'ABC'}, {'ticker': 'XYZ'}]), encoding='utf-8')
        for ticker, key in [('ABC', 'a' * 64), ('XYZ', 'b' * 64)]:
            capture = self.cache / 'captures' / ticker
            capture.mkdir(parents=True)
            (capture / 'image.png').write_bytes(b'image')
            (capture / 'image.bars.json').write_text('{}', encoding='utf-8')
            studies = self.cache / 'studies'
            studies.mkdir(exist_ok=True)
            (studies / (key + '.json')).write_text(json.dumps({'symbol': ticker}), encoding='utf-8')
            parts = studies / (key + '-parts')
            parts.mkdir()
            (parts / 'part.json').write_text(json.dumps({'symbol': ticker}), encoding='utf-8')
        historical = self.root / 'data/studies/precalculated/movement'
        historical.mkdir(parents=True)
        (historical / 'ABC.json').write_text('{}', encoding='utf-8')
        self.patches = [patch.object(launch_desktop, 'ROOT', self.root), patch.object(launch_desktop, 'WATCHLIST_FILE', self.entries)]
        for item in self.patches:
            item.start()
        self.server = launch_desktop.http.server.ThreadingHTTPServer(('127.0.0.1', 0), launch_desktop.DashboardHandler)
        self.worker = threading.Thread(target=self.server.serve_forever)
        self.worker.start()
        self.port = patch.object(launch_desktop, 'PORT', self.server.server_port)
        self.port.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()
        self.port.stop()
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def remove(self):
        origin = f'http://127.0.0.1:{self.server.server_port}'
        request = urllib.request.Request(origin + '/api/watchlist', data=json.dumps({'action': 'remove', 'ticker': 'ABC'}).encode(), headers={'Origin': origin, 'Content-Type': 'application/json'}, method='POST')
        return urllib.request.urlopen(request)

    def test_removes_only_ticker_owned_cache(self):
        with self.remove() as response:
            self.assertTrue(json.load(response)['saved'])
        self.assertEqual(json.loads(self.entries.read_text()), [{'ticker': 'XYZ'}])
        self.assertFalse((self.cache / 'captures/ABC').exists())
        self.assertFalse((self.cache / 'studies' / ('a' * 64 + '.json')).exists())
        self.assertFalse((self.cache / 'studies' / ('a' * 64 + '-parts')).exists())
        self.assertTrue((self.cache / 'captures/XYZ/image.png').exists())
        self.assertTrue((self.cache / 'studies' / ('b' * 64 + '-parts')).exists())
        self.assertTrue((self.root / 'data/studies/precalculated/movement/ABC.json').exists())

    def test_running_study_prevents_removal(self):
        with launch_desktop.PATTERN_PROGRESS_LOCK:
            launch_desktop.PATTERN_PROGRESS['test'] = {'ticker': 'ABC'}
        try:
            with self.assertRaises(urllib.error.HTTPError):
                self.remove()
            self.assertTrue((self.cache / 'captures/ABC/image.png').exists())
            self.assertEqual(len(json.loads(self.entries.read_text())), 2)
        finally:
            with launch_desktop.PATTERN_PROGRESS_LOCK:
                launch_desktop.PATTERN_PROGRESS.pop('test', None)


if __name__ == '__main__':
    unittest.main()
