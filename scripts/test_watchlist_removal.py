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

    def test_dilution_report_round_trip_and_rejected_updates(self):
        origin = f'http://127.0.0.1:{self.server.server_port}'
        endpoint = origin + '/api/dilution'
        report = dict(ticker='ABC', issuer='Example', asOf='2026-01-02', summary='Dilución',
                      sections=[dict(title='ATM', body='Example [1]')],
                      sources=[dict(label='Example', url='https://example.org/report')])

        def save(value):
            request = urllib.request.Request(endpoint, data=json.dumps(dict(ticker='ABC', report=value)).encode(),
                                             headers={'Origin': origin, 'Content-Type': 'application/json'})
            with urllib.request.urlopen(request) as response:
                return json.load(response)['saved']

        self.assertTrue(save(report))
        for change in [dict(ticker='XYZ'), dict(asOf='2026-01-01'), dict(sources=[])]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                save({**report, **change})
            self.assertEqual(error.exception.code, 400)
        for ticker, expected in [('ABC', report), ('XYZ', None)]:
            with urllib.request.urlopen(endpoint + '?ticker=' + ticker) as response:
                self.assertEqual(json.load(response)['report'], expected)

        level = dict(name='Series A', price='Strike $2', sharesM=2.5, estimated=False,
                     state='conditional', issue='2026-02-01', resale='Pending', condition='Approval')
        compact = dict(report, time='12:30', cash=dict(months=0, note='Example'), outstandingM=10,
                       levels=[level], newsReviewed=True,
                       news=[dict(date='2026-01-02', text='Today'), dict(date='2025-12-04', text='Day 30')])
        self.assertTrue(save(compact))
        for change in [dict(news=[dict(date=day, text='Outside')]) for day in ('2025-12-03', '2026-01-03')] + [
                dict(news=compact['news'] * 2),
                dict(levels=[dict(level, sharesM=-1)]), dict(cash=dict(months=False, note='Invalid')),
                dict(levels=[dict(level, resale='')]), dict(newsReviewed=None)]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                save({**compact, **change})
            self.assertEqual(error.exception.code, 400)
        with urllib.request.urlopen(endpoint + '?ticker=ABC') as response:
            self.assertEqual(json.load(response)['report'], compact)

    def test_removes_only_ticker_owned_cache(self):
        with self.remove() as response:
            self.assertTrue(json.load(response)['saved'])
        self.assertEqual(json.loads(self.entries.read_text()), [{'ticker': 'XYZ'}])
        self.assertFalse((self.cache / 'captures/ABC').exists())
        self.assertTrue((self.cache / 'captures/XYZ/image.png').exists())
        self.assertTrue((self.root / 'data/studies/precalculated/movement/ABC.json').exists())



if __name__ == '__main__':
    unittest.main()
