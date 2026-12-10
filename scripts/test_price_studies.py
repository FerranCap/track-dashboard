"""Validate minute studies and incremental freshness."""

import csv
from datetime import datetime
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import threading
import urllib.request

import chart_corrections
import launch_desktop
from zoneinfo import ZoneInfo

from build_price_studies import build_ticker, cached_study, status


class PriceStudyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for path in ('data/prices/tickers/TEST', 'data/spikes'):
            (self.root / path).mkdir(parents=True, exist_ok=True)
        self.write('data/trades.json', {'trades': [{'symbol': 'TEST', 'opened': '2026-12-03T10:00:00-05:00'}]})
        with (self.root / 'data/spikes/events.csv').open('w', newline='', encoding='utf-8') as stream:
            writer = csv.DictWriter(stream, fieldnames=['Date', 'Ticker', 'Previous_Close'])
            writer.writeheader()
            writer.writerows([{'Date':'2026-12-01','Ticker':'TEST','Previous_Close':'100'}, {'Date':'2026-12-02','Ticker':'TEST','Previous_Close':'100'}])
        self.first = self.create_chart('2026-12-01', [('09:30', '110'), ('09:31', '120')])
        self.second = self.create_chart('2026-12-02', [('09:30', '80')])
        self.third = self.create_chart('2026-12-03', [('09:30', '50')])
        self.write('data/prices/index.json', {'tickers': {'TEST': {date: {'sources': [source]} for date, source in [('2026-12-01', self.first), ('2026-12-02', self.second), ('2026-12-03', self.third)]}}})

    def write(self, name, value):
        (self.root / name).write_text(json.dumps(value), encoding='utf-8')

    def create_chart(self, date, entries):
        path = f'data/prices/tickers/TEST/{date}.json'
        bars = []
        for clock, close in entries:
            timestamp = int(datetime.fromisoformat(f'{date}T{clock}:00').replace(tzinfo=ZoneInfo('America/New_York')).timestamp())
            bars.append({'time': timestamp, 'open': close, 'high': close, 'low': close, 'close': close, 'volume': 1})
        self.write(path, {'symbol':'TEST', 'date':date, 'dataset':'XNAS.BASIC', 'interval':'1m', 'bars':bars})
        return {'id':'databento:XNAS.BASIC', 'dataset':'XNAS.BASIC', 'file':path}

    def test_missing_minutes_and_prior_close(self):
        self.assertEqual(status(self.root, 'TEST')['status'], 'missing')
        build_ticker(self.root, 'TEST')
        study = status(self.root, 'TEST')['study']
        self.assertEqual(study['includedSessions'], 3)
        self.assertEqual(study['reference'], 'first_corrected_chart_open')
        self.assertEqual([(row['minute'], row['count']) for row in study['minutes']], [(570, 3), (571, 1)])
        self.assertEqual(float(study['minutes'][0]['mean']), 0)
        self.assertEqual(float(study['minutes'][0]['median']), 0)
        self.assertAlmostEqual(float(study['minutes'][1]['mean']), 100 / 11)
        self.assertFalse(build_ticker(self.root, 'TEST'))

    def test_reference_is_first_open_even_when_first_close_differs(self):
        chart = json.loads((self.root / self.first['file']).read_text())
        chart['bars'][0]['open'] = '100'
        chart['bars'][0]['low'] = '100'
        self.write(self.first['file'], chart)
        build_ticker(self.root, 'TEST')
        study = status(self.root, 'TEST')['study']
        self.assertAlmostEqual(float(study['minutes'][0]['mean']), 10 / 3)
        self.assertEqual(float(study['movements'][0]['points'][0][1]), 5)

    def test_movements_use_corrected_high_low_and_preserve_gaps(self):
        chart = json.loads((self.root / self.first['file']).read_text())
        bar = chart['bars'][0]
        bar['high'], bar['low'] = '120', '100'
        self.write(self.first['file'], chart)
        correction = {'symbol':'TEST', 'date':'2026-12-01', 'source':self.first['id'], 'time':bar['time'], 'original':{key:bar[key] for key in ('open','high','low','close')}, 'high':'116', 'low':'100'}
        self.write('data/prices/chart-corrections.json', {'corrections':[correction]})
        build_ticker(self.root, 'TEST')
        session = status(self.root, 'TEST')['study']['movements'][0]
        self.assertEqual(session['date'], '2026-12-01')
        self.assertEqual(session['dataset'], 'XNAS.BASIC')
        self.assertAlmostEqual(float(session['points'][0][1]), -200 / 110)
        self.assertAlmostEqual(float(session['points'][1][1]), 1000 / 110)
        self.assertEqual([point[0] for point in session['points']], [570, 571])

    def test_interpolates_internal_gaps_without_extrapolation(self):
        self.create_chart('2026-12-02', [('09:30', '80'), ('09:32', '100')])
        build_ticker(self.root, 'TEST')
        rows = {row['minute']: row for row in status(self.root, 'TEST')['study']['minutes']}
        self.assertEqual(rows[571]['count'], 2)
        self.assertEqual(rows[571]['interpolated'], 1)
        self.assertAlmostEqual(float(rows[571]['mean']), (100 / 11 + 12.5) / 2)
        self.assertAlmostEqual(float(rows[571]['median']), (100 / 11 + 12.5) / 2)
        self.assertEqual(rows[572]['count'], 1)
        self.assertEqual(rows[572]['interpolated'], 0)
        self.assertNotIn(569, rows)
        self.assertNotIn(573, rows)

    def test_saving_correction_rebuilds_local_study(self):
        build_ticker(self.root, 'TEST')
        bar = json.loads((self.root / self.first['file']).read_text())['bars'][0]
        payload = {'symbol':'TEST', 'date':'2026-12-01', 'source':self.first['id'], 'time':bar['time'], 'original':{key:bar[key] for key in ('open','high','low','close')}, 'high':'90', 'low':'80'}
        server = launch_desktop.http.server.ThreadingHTTPServer(('127.0.0.1', 0), launch_desktop.DashboardHandler)
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            with patch.object(launch_desktop, 'ROOT', self.root), patch.object(launch_desktop, 'PORT', server.server_port), patch.object(chart_corrections, 'ROOT', self.root), patch.object(chart_corrections, 'STORE', self.root / 'data/prices/chart-corrections.json'):
                origin = f'http://127.0.0.1:{server.server_port}'
                request = urllib.request.Request(origin + '/api/chart-corrections', data=json.dumps(payload).encode(), headers={'Origin': origin, 'Content-Type':'application/json'}, method='POST')
                with urllib.request.urlopen(request) as response:
                    result = json.load(response)
                self.assertEqual(result['studyStatus'], 'current')
                self.assertEqual(float(status(self.root, 'TEST')['study']['minutes'][0]['mean']), 0)
        finally:
            server.shutdown()
            server.server_close()
            worker.join()

    def test_new_indexed_chart_invalidates_summary(self):
        with (self.root / 'data/spikes/events.csv').open('a', encoding='utf-8') as stream:
            stream.write('2026-12-04,TEST,100\n')
        build_ticker(self.root, 'TEST')
        self.assertIn('2026-12-04', status(self.root, 'TEST')['study']['missingCharts'])
        source = self.create_chart('2026-12-04', [('09:30', '100')])
        path = self.root / 'data/prices/index.json'
        index = json.loads(path.read_text(encoding='utf-8'))
        index['tickers']['TEST']['2026-12-04'] = {'sources': [source]}
        self.write('data/prices/index.json', index)
        self.assertEqual(status(self.root, 'TEST')['status'], 'stale')
        self.assertEqual(cached_study(self.root, 'TEST')['status'], 'unverified')
        build_ticker(self.root, 'TEST')
        study = status(self.root, 'TEST')['study']
        self.assertNotIn('2026-12-04', study['missingCharts'])
        self.assertEqual(study['minutes'][0]['count'], 4)

    def test_tampered_output_is_stale(self):
        build_ticker(self.root, 'TEST')
        target = self.root / 'data/studies/precalculated/movement/TEST.json'
        data = json.loads(target.read_text(encoding='utf-8'))
        data['minutes'][0]['mean'] = '999'
        target.write_text(json.dumps(data), encoding='utf-8')
        self.assertEqual(status(self.root, 'TEST')['status'], 'stale')
        self.assertEqual(cached_study(self.root, 'TEST')['status'], 'missing')
        with self.assertRaises(ValueError):
            build_ticker(self.root, 'TEST', check=True)
        build_ticker(self.root, 'TEST')
        self.assertEqual(float(status(self.root, 'TEST')['study']['minutes'][0]['mean']), 0)

    def test_freshness_does_not_depend_on_builder_source_file(self):
        build_ticker(self.root, 'TEST')
        original = Path.read_bytes
        def guarded(path):
            if path.name == 'build_price_studies.py':
                raise AssertionError('Freshness must not hash the builder source')
            return original(path)
        with patch.object(Path, 'read_bytes', guarded):
            self.assertEqual(status(self.root, 'TEST')['status'], 'current')

    def test_correction_and_new_chart_invalidate(self):
        build_ticker(self.root, 'TEST')
        chart = json.loads((self.root / self.first['file']).read_text())
        bar = chart['bars'][0]
        correction = {'symbol':'TEST', 'date':'2026-12-01', 'source':self.first['id'], 'time':bar['time'], 'original':{key:bar[key] for key in ('open','high','low','close')}, 'high':'90', 'low':'80'}
        self.write('data/prices/chart-corrections.json', {'corrections':[correction]})
        self.assertEqual(status(self.root, 'TEST')['status'], 'stale')
        build_ticker(self.root, 'TEST')
        self.assertEqual(float(status(self.root, 'TEST')['study']['minutes'][0]['mean']), 0)
        chart['bars'][0]['close'] = '111'
        self.write(self.first['file'], chart)
        self.assertEqual(status(self.root, 'TEST')['status'], 'stale')
        build_ticker(self.root, 'TEST')
        result = status(self.root, 'TEST')['study']
        self.assertEqual(len(result['staleCorrections']), 1)
        self.assertAlmostEqual(float(result['minutes'][0]['mean']), 100 / 330)


if __name__ == '__main__':
    unittest.main()
