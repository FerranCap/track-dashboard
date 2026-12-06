import json
import tempfile
import unittest
import hashlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

from watchlist_pattern_study import run, StudyPaused, StudyStale, write_checkpoint, PREVIOUS_ALGORITHM_SHA256


class WatchlistPatternStudyTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        folder = self.root / '.cache/watchlist/captures/TEST'
        folder.mkdir(parents=True)
        image = folder / 'capture.png'
        image.write_bytes(b'capture')
        image.with_suffix('.json').write_text(json.dumps({'ticker': 'TEST'}))
        image.with_suffix('.bars.json').write_text(json.dumps({'bars': [
            {'time': f'09:{30 + i:02d}', 'close': str(value)} for i, value in enumerate([10, 11, 12])]}))
        self.folder = self.root / 'data/prices/tickers/TEST/2026-01-02/databento/XNAS.BASIC/ohlcv-1m'
        self.folder.mkdir(parents=True)
        start = datetime(2026, 1, 2, 14, 30, tzinfo=timezone.utc)
        bars = [{'time': int((start + timedelta(minutes=i)).timestamp()), 'open': str(value), 'high': str(value),
                 'low': str(value), 'close': str(value), 'volume': 10}
                for i, value in enumerate([10, 11, 12, 12.6, 13.2])]
        chart = {'symbol': 'TEST', 'date': '2026-01-02', 'dataset': 'XNAS.BASIC', 'bars': bars}
        (self.folder / 'chart.json').write_text(json.dumps(chart))
        source = {'id': 'databento:XNAS.BASIC', 'dataset': 'XNAS.BASIC', 'file': str((self.folder / 'chart.json').relative_to(self.root))}
        index = {'tickers': {'TEST': {'2026-01-02': {'sources': [source]}}}}
        (self.root / 'data/prices/index.json').write_text(json.dumps(index))
        self.config = {'whole': True, 'minutes': 10, 'limit': 20, 'timeWindow': 0, 'sameTicker': False}

    def tearDown(self):
        self.temporary.cleanup()

    def test_exact_pattern_and_future(self):
        progress = []
        result = run('TEST', self.config, self.root, progress=lambda current, total: progress.append((current, total)))
        self.assertEqual(len(result['matches']), 1)
        self.assertAlmostEqual(result['matches'][0]['distance'], 0)
        self.assertAlmostEqual(result['summary']['median'], 10)
        self.assertEqual(result['currentPrice'], 12)
        self.assertEqual(result['observed'][-1], {'minute': 572, 'price': 12})
        self.assertEqual(progress, [(0, 1), (1, 1)])

    def test_missing_minute_is_not_interpolated(self):
        image = self.root / '.cache/watchlist/captures/TEST/capture.bars.json'
        data = json.loads(image.read_text())
        del data['bars'][1]
        image.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'minutos sin vela'):
            run('TEST', self.config, self.root)

    def test_different_ticker_rejected(self):
        metadata = self.root / '.cache/watchlist/captures/TEST/capture.json'
        metadata.write_text(json.dumps({'ticker': 'OTHER'}))
        with self.assertRaisesRegex(ValueError, 'no coincide'):
            run('TEST', self.config, self.root)

    def test_stale_correction_excludes_session(self):
        chart = json.loads((self.folder / 'chart.json').read_text())
        correction = {'symbol': 'TEST', 'date': '2026-01-02', 'source': 'databento:XNAS.BASIC',
                      'time': chart['bars'][0]['time'], 'original': {'open': 'wrong'}, 'high': '10', 'low': '10'}
        (self.root / 'data/prices/chart-corrections.json').write_text(json.dumps({'corrections': [correction]}))
        result = run('TEST', self.config, self.root)
        self.assertEqual(result['staleSkipped'], 1)
        self.assertEqual(result['matches'], [])

    def test_gap_in_historical_followup_preserves_later_data(self):
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        del chart['bars'][3]
        path.write_text(json.dumps(chart))
        result = run('TEST', self.config, self.root)
        self.assertEqual(result['horizon'], 2)
        self.assertIsNone(result['matches'][0]['future'][1])
        self.assertAlmostEqual(result['matches'][0]['future'][2], 10)

    def test_followup_extends_beyond_two_hours_without_crossing_session_end(self):
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        last = chart['bars'][-1]
        for minutes in (180, 640):
            chart['bars'].append(dict(last, time=last['time'] + minutes * 60))
        path.write_text(json.dumps(chart))
        result = run('TEST', self.config, self.root)
        self.assertEqual(result['horizon'], 182)
        self.assertAlmostEqual(result['matches'][0]['future'][-1], 10)

    def test_pause_resume_and_completed_result(self):
        checkpoint = self.root / '.cache/watchlist/studies/test.json'
        checks = iter([False, False, True])
        with self.assertRaises(StudyPaused):
            run('TEST', self.config, self.root, checkpoint=checkpoint, cancelled=lambda: next(checks, False))
        saved = json.loads(checkpoint.read_text())
        self.assertEqual(saved['state'], 'paused')
        self.assertEqual(saved['processed'], 1)
        resumed = run('TEST', self.config, self.root, checkpoint=checkpoint, cancelled=lambda: False)
        self.assertEqual(resumed, run('TEST', self.config, self.root))
        self.assertEqual(json.loads(checkpoint.read_text())['state'], 'complete')
        self.assertEqual(run('TEST', self.config, self.root, checkpoint=checkpoint), resumed)

    def test_changed_chart_rejects_checkpoint_until_explicit_restart(self):
        checkpoint = self.root / '.cache/watchlist/studies/test.json'
        checks = iter([False, False, True])
        with self.assertRaises(StudyPaused):
            run('TEST', self.config, self.root, checkpoint=checkpoint, cancelled=lambda: next(checks, False))
        chart = self.folder / 'chart.json'
        chart.write_text(chart.read_text() + ' ')
        with self.assertRaises(StudyStale):
            run('TEST', self.config, self.root, checkpoint=checkpoint)
        self.assertEqual(len(run('TEST', self.config, self.root, checkpoint=checkpoint, restart=True)['matches']), 1)

    def test_resume_mid_scan_preserves_top_results_and_session_count(self):
        index_path = self.root / 'data/prices/index.json'
        index = json.loads(index_path.read_text())
        original = json.loads((self.folder / 'chart.json').read_text())
        for day in (3, 4):
            date = f'2026-01-{day:02d}'
            folder = self.root / f'data/prices/tickers/TEST/{date}/databento/XNAS.BASIC/ohlcv-1m'
            folder.mkdir(parents=True)
            chart = dict(original, date=date, bars=[dict(bar, time=bar['time'] + (day - 2) * 86400) for bar in original['bars']])
            path = folder / 'chart.json'
            path.write_text(json.dumps(chart))
            source = {'id': 'databento:XNAS.BASIC', 'dataset': 'XNAS.BASIC', 'file': str(path.relative_to(self.root))}
            index['tickers']['TEST'][date] = {'sources': [source]}
        index_path.write_text(json.dumps(index))
        config = dict(self.config, limit=1)
        checkpoint = self.root / '.cache/watchlist/studies/mid.json'
        checks = iter([False, False, False, False, False, True])
        with self.assertRaises(StudyPaused):
            run('TEST', config, self.root, checkpoint=checkpoint, cancelled=lambda: next(checks, False))
        self.assertEqual(json.loads(checkpoint.read_text())['processed'], 2)
        resumed = run('TEST', config, self.root, checkpoint=checkpoint)
        self.assertEqual(resumed, run('TEST', config, self.root))
        self.assertEqual(resumed['eligibleSessions'], 3)
        self.assertEqual(len(resumed['matches']), 1)

    def test_modified_checkpoint_is_rejected(self):
        checkpoint = self.root / '.cache/watchlist/studies/test.json'
        checks = iter([False, False, True])
        with self.assertRaises(StudyPaused):
            run('TEST', self.config, self.root, checkpoint=checkpoint, cancelled=lambda: next(checks, False))
        saved = json.loads(checkpoint.read_text())
        saved['processed'] = 0
        checkpoint.write_text(json.dumps(saved))
        with self.assertRaisesRegex(StudyStale, 'integridad'):
            run('TEST', self.config, self.root, checkpoint=checkpoint)

    def test_completed_previous_study_keeps_results(self):
        checkpoint = self.root / '.cache/watchlist/studies/test.json'
        original = run('TEST', self.config, self.root, checkpoint=checkpoint)
        image = self.root / '.cache/watchlist/captures/TEST/capture.png'
        index_path = self.root / 'data/prices/index.json'
        digest = hashlib.sha256()
        digest.update(bytes.fromhex(PREVIOUS_ALGORITHM_SHA256))
        for component in (image.with_suffix('.bars.json').read_bytes(), image.read_bytes(), image.with_suffix('.json').read_bytes(), index_path.read_bytes(), b''):
            digest.update(hashlib.sha256(component).digest())
        digest.update(json.dumps(self.config, sort_keys=True, separators=(',', ':')).encode())
        checksum = hashlib.sha256((self.folder / 'chart.json').read_bytes()).hexdigest()
        digest.update(json.dumps(['TEST', '2026-01-02', 'databento:XNAS.BASIC', checksum], separators=(',', ':')).encode())
        saved = json.loads(checkpoint.read_text())
        saved['fingerprint'] = digest.hexdigest()
        saved['result'].pop('observed')
        saved['result'].pop('currentPrice')
        write_checkpoint(checkpoint, saved)
        self.assertEqual(run('TEST', self.config, self.root, checkpoint=checkpoint), original)


if __name__ == '__main__':
    unittest.main()
