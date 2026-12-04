"""Checks for reviewed local chart corrections."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import chart_corrections as corrections


class ChartCorrectionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        chart = self.root / 'data/prices/tickers/TEST/2026-12-01/chart.json'
        chart.parent.mkdir(parents=True)
        self.bar = {'time': 1796115600, 'open': '4', 'high': '10', 'low': '3', 'close': '5', 'volume': 100}
        chart.write_text(json.dumps({'symbol': 'TEST', 'date': '2026-12-01', 'dataset': 'XNAS.BASIC', 'bars': [self.bar]}))
        index = {'tickers': {'TEST': {'2026-12-01': {'sources': [{'id': 'databento:XNAS.BASIC', 'dataset': 'XNAS.BASIC', 'file': str(chart.relative_to(self.root))}]}}}}
        (self.root / 'data/prices/index.json').write_text(json.dumps(index))
        self.chart = chart
        self.payload = {'symbol': 'TEST', 'date': '2026-12-01', 'source': 'databento:XNAS.BASIC', 'time': self.bar['time'], 'original': {k: self.bar[k] for k in ('open', 'high', 'low', 'close')}, 'high': '6.5', 'low': '3.5'}
        self.root_patch = patch.object(corrections, 'ROOT', self.root)
        self.store_patch = patch.object(corrections, 'STORE', self.root / 'data/prices/chart-corrections.json')
        self.root_patch.start()
        self.store_patch.start()
        self.addCleanup(self.root_patch.stop)
        self.addCleanup(self.store_patch.stop)
        self.addCleanup(self.directory.cleanup)

    def test_save_replace_and_restore_preserve_source(self):
        original = self.chart.read_bytes()
        self.assertEqual(corrections.save_correction(self.payload)[0]['high'], '6.5')
        self.assertEqual(len(corrections.save_correction(self.payload)), 1)
        self.assertEqual(corrections.save_correction({**self.payload, 'restore': True}), [])
        self.assertEqual(self.chart.read_bytes(), original)

    def test_batch_is_atomic_and_preserves_existing_corrections(self):
        second = {**self.bar, 'time': self.bar['time'] + 60}
        chart = json.loads(self.chart.read_text())
        chart['bars'].append(second)
        self.chart.write_text(json.dumps(chart))
        original_chart = self.chart.read_bytes()
        first = {key: self.payload[key] for key in ('time', 'original', 'high', 'low')}
        other = {**first, 'time': second['time'], 'original': {key: second[key] for key in ('open', 'high', 'low', 'close')}}
        identity = {key: self.payload[key] for key in ('symbol', 'date', 'source')}
        with self.assertRaises(ValueError):
            corrections.save_correction_batch({**identity, 'changes': [first, {**other, 'original': {}}]})
        self.assertFalse(corrections.STORE.exists())
        self.assertEqual(len(corrections.save_correction_batch({**identity, 'changes': [first, other]})), 2)
        self.assertEqual(corrections.get_state()['reviews'][0]['version'], corrections.LATEST_VERSION.value)
        self.assertTrue(corrections.get_state()['reviews'][0]['sourceCurrent'])
        before = corrections.STORE.read_bytes()
        with self.assertRaises(ValueError):
            corrections.save_correction_batch({**identity, 'changes': [first]})
        self.assertEqual(corrections.STORE.read_bytes(), before)
        self.assertEqual(self.chart.read_bytes(), original_chart)

    def test_batch_updates_existing_correction_and_restores_original(self):
        saved = corrections.save_correction(self.payload)[0]
        identity = {key: self.payload[key] for key in ('symbol', 'date', 'source')}
        expected = {key: saved[key] for key in ('high', 'low', 'original')}
        change = {key: self.payload[key] for key in ('time', 'original', 'high', 'low')}
        change.update(high='7', expected=expected)
        updated = corrections.save_correction_batch({**identity, 'changes': [change]})[0]
        self.assertEqual(updated['high'], '7')
        with self.assertRaises(ValueError):
            corrections.save_correction_batch({**identity, 'changes': [change]})
        change.update(high=self.bar['high'], low=self.bar['low'], expected={key: updated[key] for key in ('high', 'low', 'original')})
        self.assertEqual(corrections.save_correction_batch({**identity, 'changes': [change]}), [])

    def test_reset_removes_only_selected_source_review_and_corrections(self):
        corrections.save_correction(self.payload)
        state = corrections.read_state()
        other = {**state['corrections'][0], 'symbol': 'OTHER'}
        state['corrections'].append(other)
        state['reviews'].append({'symbol': 'OTHER', 'date': self.payload['date'], 'source': self.payload['source'], 'version': 'V0.1'})
        corrections.write_state(state)
        original = self.chart.read_bytes()
        corrections.reset_chart(self.payload)
        result = corrections.read_state()
        self.assertEqual(result['corrections'], [other])
        self.assertEqual([item['symbol'] for item in result['reviews']], ['OTHER'])
        self.assertEqual(self.chart.read_bytes(), original)

    def test_versions_start_at_zero_and_follow_each_source(self):
        initial = corrections.get_state()
        self.assertEqual(initial['initialVersion'], 'V0.0')
        self.assertEqual(initial['latestVersion'], 'V0.1')
        self.assertEqual(initial['reviews'], [])
        corrections.review_chart(self.payload)
        state = corrections.get_state()
        self.assertEqual(len(state['reviews']), 1)
        self.assertEqual(state['reviews'][0]['version'], 'V0.1')
        self.assertTrue(state['reviews'][0]['sourceCurrent'])
        self.chart.write_text(self.chart.read_text() + ' ')
        self.assertFalse(corrections.get_state()['reviews'][0]['sourceCurrent'])
        corrections.review_chart(self.payload)
        self.assertTrue(corrections.get_state()['reviews'][0]['sourceCurrent'])

    def test_legacy_corrections_remain_at_initial_version(self):
        corrections.STORE.write_text(json.dumps({'schemaVersion': 1, 'corrections': []}))
        self.assertEqual(corrections.get_state()['reviews'], [])
        corrections.save_correction(self.payload)
        self.assertEqual(corrections.get_state()['reviews'][0]['version'], 'V0.1')

    def test_stale_corrections_prevent_review(self):
        corrections.save_correction(self.payload)
        chart = json.loads(self.chart.read_text())
        chart['bars'][0]['high'] = '11'
        self.chart.write_text(json.dumps(chart))
        self.assertFalse(corrections.get_state()['reviews'][0]['sourceCurrent'])
        with self.assertRaises(ValueError):
            corrections.review_chart(self.payload)

    def test_corrected_range_may_exclude_original_body(self):
        saved = corrections.save_correction({**self.payload, 'high': '3.8', 'low': '3.5'})
        self.assertEqual(saved[0]['high'], '3.8')
        self.assertEqual(saved[0]['original']['open'], '4')
        self.assertEqual(saved[0]['original']['close'], '5')
        self.assertEqual(json.loads(self.chart.read_text())['bars'][0], self.bar)

    def test_reject_invalid_or_stale_values(self):
        for change in ({'high': '3'}, {'low': '7'}, {'low': '-1'}, {'high': 'NaN'}, {'original': {}}, {'source': 'other'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                corrections.save_correction({**self.payload, **change})
        self.assertFalse(corrections.STORE.exists())


if __name__ == '__main__':
    unittest.main()
