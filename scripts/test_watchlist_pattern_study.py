import json
import tempfile
import unittest
import hashlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

from watchlist_pattern_study import run, run_parallel, StudyPaused, StudyStale, write_checkpoint, PREVIOUS_ALGORITHM_SHA256, COMPATIBLE_SOURCE_SHA256
from build_session_volume import build as build_volume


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
        self.config = {'whole': True, 'minutes': 10, 'limit': 20, 'timeWindow': 0, 'sameTicker': False, 'minimumDollarMillions': 0}

    def tearDown(self):
        self.temporary.cleanup()

    def test_exact_pattern_and_future(self):
        progress = []
        result = run('TEST', self.config, self.root, progress=lambda current, total: progress.append((current, total)))
        self.assertEqual(len(result['matches']), 1)
        self.assertAlmostEqual(result['matches'][0]['distance'], 0)
        self.assertEqual(len(result['matches'][0]['history']), 3)
        self.assertAlmostEqual(result['matches'][0]['history'][-1], 20)
        self.assertAlmostEqual(result['summary']['median'], 10)
        self.assertEqual(result['currentPrice'], 12)
        self.assertEqual(result['observed'][-1], {'minute': 572, 'price': 12})
        self.assertEqual(progress, [(0, 1), (1, 1)])

    def test_parallel_results_match_serial_and_resume(self):
        index_path = self.root / 'data/prices/index.json'
        index = json.loads(index_path.read_text())
        chart = json.loads((self.folder / 'chart.json').read_text())
        for ticker in ('OTHER', 'THIRD'):
            path = self.root / f'data/prices/tickers/{ticker}/2026-01-02/chart.json'
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps(dict(chart, symbol=ticker)))
            index['tickers'][ticker] = {'2026-01-02': {'sources': [{'id': 'databento:XNAS.BASIC',
                'dataset': 'XNAS.BASIC', 'file': str(path.relative_to(self.root))}]}}
        index_path.write_text(json.dumps(index))
        checkpoint = self.root / '.cache/watchlist/studies/parallel.json'
        expected = run('TEST', self.config, self.root)
        actual = run_parallel('TEST', self.config, self.root, checkpoint=checkpoint, workers=2)
        self.assertEqual(actual, expected)
        self.assertEqual(run_parallel('TEST', self.config, self.root, checkpoint=checkpoint, workers=2), expected)
        cancel = self.root / 'cancel'
        cancel.write_text('pause')
        with self.assertRaises(StudyPaused):
            run_parallel('TEST', self.config, self.root, checkpoint=checkpoint, cancel_file=cancel, workers=2)
        paused = json.loads(checkpoint.read_text())
        self.assertEqual(paused['state'], 'running')
        self.assertEqual(paused['result'], expected)

    def test_initial_price_filter_uses_each_candidate_start(self):
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        for bar in chart['bars']:
            for key in ('open', 'high', 'low', 'close'):
                bar[key] = str(float(bar[key]) * 1.25)
        path.write_text(json.dumps(chart))
        self.assertEqual(len(run('TEST', dict(self.config, priceMarginPercent=25), self.root)['matches']), 1)
        self.assertEqual(len(run('TEST', dict(self.config, priceMarginPercent=24.9), self.root)['matches']), 0)
        self.assertEqual(len(run('TEST', dict(self.config, priceMarginPercent=0), self.root)['matches']), 1)
        self.assertEqual(len(run('TEST', dict(self.config, priceMarginPercent=None), self.root)['matches']), 1)
        first = dict(chart['bars'][0], time=chart['bars'][0]['time'] - 60, open='5', high='5', low='5', close='5')
        chart['bars'].insert(0, first)
        path.write_text(json.dumps(chart))
        self.assertEqual(len(run('TEST', dict(self.config, priceMarginPercent=25), self.root)['matches']), 1)

    def test_minimum_dollar_volume_and_missing_values(self):
        default_config = {key: value for key, value in self.config.items() if key != 'minimumDollarMillions'}
        default_result = run('TEST', default_config, self.root)
        self.assertEqual((len(default_result['matches']), default_result['volumeSkipped']), (0, 1))
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        dollars = sum(float(bar['close']) * bar['volume'] for bar in chart['bars'])
        included = run('TEST', dict(self.config, minimumDollarMillions=dollars / 1_000_000), self.root)
        self.assertEqual(len(included['matches']), 1)
        excluded = run('TEST', dict(self.config, minimumDollarMillions=(dollars + 1) / 1_000_000), self.root)
        self.assertEqual((len(excluded['matches']), excluded['volumeSkipped'], excluded['volumeMissing']), (0, 1, 0))
        del chart['bars'][0]['volume']
        path.write_text(json.dumps(chart))
        missing = run('TEST', dict(self.config, minimumDollarMillions=0.00001), self.root)
        self.assertEqual((len(missing['matches']), missing['volumeSkipped'], missing['volumeMissing']), (0, 0, 1))
        self.assertEqual(len(run('TEST', self.config, self.root)['matches']), 1)

    def test_volume_filter_result_is_restored_from_checkpoint(self):
        checkpoint = self.root / '.cache/watchlist/studies/volume.json'
        config = dict(self.config, minimumDollarMillions=0.00001)
        first = run('TEST', config, self.root, checkpoint=checkpoint)
        self.assertEqual(first, run('TEST', config, self.root, checkpoint=checkpoint))

    def test_precomputed_volume_matches_fallback_and_invalidates_on_change(self):
        config = dict(self.config, minimumDollarMillions=0.001)
        expected = run('TEST', config, self.root)
        self.assertEqual(build_volume(root=self.root)['changed'], 1)
        self.assertEqual(run('TEST', config, self.root), expected)
        self.assertEqual(build_volume(root=self.root, check=True)['changed'], 0)
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        for bar in chart['bars']:
            bar['volume'] = 100_000
        path.write_text(json.dumps(chart))
        self.assertEqual(len(run('TEST', config, self.root)['matches']), 1)
        with self.assertRaisesRegex(ValueError, 'stale'):
            build_volume(root=self.root, check=True)
        build_volume(root=self.root)
        self.assertEqual(len(run('TEST', config, self.root)['matches']), 1)

    def test_precomputed_volume_rejects_stale_correction(self):
        build_volume(root=self.root)
        path = self.folder / 'chart.json'
        chart = json.loads(path.read_text())
        correction = {'symbol': 'TEST', 'date': '2026-01-02', 'source': 'databento:XNAS.BASIC',
                      'time': chart['bars'][0]['time'], 'original': {'close': 'wrong'}, 'high': '10', 'low': '10'}
        (self.root / 'data/prices/chart-corrections.json').write_text(json.dumps({'corrections': [correction]}))
        config = dict(self.config, minimumDollarMillions=0.001)
        self.assertEqual(run('TEST', config, self.root)['staleSkipped'], 1)
        build_volume(root=self.root)
        data = json.loads((self.root / 'data/generated/metrics/TEST.json').read_text())
        self.assertEqual(data['sessions']['2026-01-02']['status'], 'pending')
        self.assertEqual(run('TEST', config, self.root)['staleSkipped'], 1)

    def test_trade_and_spike_sessions_without_charts_are_pending(self):
        (self.root / 'data/trades.json').write_text(json.dumps({'trades': [
            {'symbol': 'TEST', 'date': '2026-01-03'}]}))
        spikes = self.root / 'data/spikes/events.csv'
        spikes.parent.mkdir(parents=True)
        spikes.write_text('Date,Ticker\n2026-01-03,TEST\n2026-01-04,OTHER\n')
        build_volume(root=self.root)
        test = json.loads((self.root / 'data/generated/metrics/TEST.json').read_text())
        other = json.loads((self.root / 'data/generated/metrics/OTHER.json').read_text())
        self.assertEqual(test['sessions']['2026-01-03']['status'], 'pending')
        self.assertEqual(other['sessions']['2026-01-04']['status'], 'pending')
        self.assertEqual(len(test['sessions']), 2)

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

    def test_equivalent_source_version_is_reused(self):
        checkpoint = self.root / '.cache/watchlist/studies/compatible.json'
        original = run('TEST', self.config, self.root, checkpoint=checkpoint)
        image = self.root / '.cache/watchlist/captures/TEST/capture.png'
        digest = hashlib.sha256()
        digest.update(bytes.fromhex(COMPATIBLE_SOURCE_SHA256[0]))
        for component in (image.with_suffix('.bars.json').read_bytes(), image.read_bytes(), image.with_suffix('.json').read_bytes(),
                          (self.root / 'data/prices/index.json').read_bytes(), b''):
            digest.update(hashlib.sha256(component).digest())
        digest.update(json.dumps(self.config, sort_keys=True, separators=(',', ':')).encode())
        checksum = hashlib.sha256((self.folder / 'chart.json').read_bytes()).hexdigest()
        digest.update(json.dumps(['TEST', '2026-01-02', 'databento:XNAS.BASIC', checksum], separators=(',', ':')).encode())
        saved = json.loads(checkpoint.read_text())
        saved['fingerprint'] = digest.hexdigest()
        write_checkpoint(checkpoint, saved)
        self.assertEqual(run('TEST', self.config, self.root, checkpoint=checkpoint), original)


if __name__ == '__main__':
    unittest.main()
