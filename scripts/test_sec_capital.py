"""Check SEC evidence dates, units and historical estimation boundaries."""
import copy
import json
import shutil
import subprocess
import unittest
from pathlib import Path

from build_sec_capital import build_context

ROOT = Path(__file__).resolve().parents[1]


class SecCapitalTests(unittest.TestCase):
    def setUp(self):
        self.history = json.loads((ROOT / 'data/sec/capital-history.json').read_text(encoding='utf-8'))
        self.dataset = json.loads((ROOT / 'data/trades.json').read_text(encoding='utf-8'))

    def test_reviewed_coverage_preserves_pilot_and_akan(self):
        symbols = list(dict.fromkeys(t['symbol'] for t in sorted(self.dataset['trades'], key=lambda t: t['opened'], reverse=True) if t['date'] <= '2026-11-25' and t['symbol'] != 'QQQ'))
        self.assertTrue(set(symbols[:2]) <= set(self.history['issuers']))
        self.assertEqual(set(self.history['issuers']), {'AMD', 'BENF', 'AKAN', 'PAAI', 'RETO', 'AEHL', 'WETO', 'AUID', 'AMOD', 'QXL', 'EZGO', 'OMH', 'UK'})
        akan = self.history['issuers']['AKAN']
        self.assertEqual([(x['shareClass'], x['value']) for x in akan['observations']],
                         [('Common Shares', 540841), ('Class B Special Shares', 244814)])
        self.assertEqual(akan['marketCapMethod'], 'unreviewed')
        generated = build_context(self.history, self.dataset)
        self.assertEqual(generated, json.loads((ROOT / 'data/sec/trade-capital.json').read_text(encoding='utf-8')))

        paai = self.history['issuers']['PAAI']
        estimated_float = next(x for x in paai['observations'] if x['metric'] == 'floatShares')
        self.assertAlmostEqual(estimated_float['value'], 81343120 / 6.20)
        self.assertEqual(estimated_float['asOf'], '2025-06-30')
        self.assertEqual(paai['marketCapMethod'], 'unreviewed')
        reto = self.history['issuers']['RETO']
        restated = next(x for x in reto['observations'] if x['id'] == 'reto-class-a-20260630-restated-20261102')
        self.assertEqual(restated['shareBasisDate'], '2026-11-02')
        self.assertEqual(reto['filings'][restated['filingId']]['filedOn'], '2026-11-18')
        september = [x for x in generated['trades'] if x['symbol'] == 'RETO' and x['entryAt'].startswith('2026-09-15')]
        self.assertTrue(all(x['sharesObservationId'] != restated['id'] and x['marketCapEstimate'] is None for x in september))
        aehl = self.history['issuers']['AEHL']
        class_a = next(x for x in aehl['observations'] if x['id'] == 'aehl-class-a-20260929')
        self.assertEqual((class_a['value'], class_a['asOf'], class_a['shareBasisDate']), (16459359, '2026-09-29', '2026-08-07'))
        self.assertTrue(any(event['type'] == 'at_the_market_offering' and event['affectsShareBasis'] for event in aehl['events']))
        latest_aehl = next(x for x in generated['trades'] if x['symbol'] == 'AEHL' and x['entryAt'].startswith('2026-11-30'))
        self.assertIsNone(latest_aehl['marketCapEstimate'])
        weto = self.history['issuers']['WETO']
        weto_shares = next(x for x in weto['observations'] if x['id'] == 'weto-shares-outstanding-2026-11-05')
        self.assertEqual((weto_shares['value'], weto_shares['asOf'], weto_shares['shareBasisDate']),
                         (14897999, '2026-11-05', '2026-08-03'))
        self.assertTrue(any(event['type'] == 'at_the_market_sales_paused' for event in weto['events']))
        weto_entry = next(x for x in generated['trades'] if x['symbol'] == 'WETO' and x['entryAt'].startswith('2026-11-23'))
        self.assertEqual(weto_entry['marketCapEstimate']['shares'], 14897999)
        self.assertEqual(weto_entry['marketCapEstimate']['shareCountAgeDays'], 18)
        self.assertEqual(weto_entry['marketCapEstimate']['value'], 14897999 * 0.6842)
        self.assertEqual(weto['marketCapMethod'], 'single_common_class')

    def test_independent_amounts_and_no_trade_mutations(self):
        baseline = copy.deepcopy(self.dataset)
        output = build_context(self.history, self.dataset)
        amd = next(t for t in output['trades'] if t['symbol'] == 'AMD' and t['entryAt'].startswith('2026-11-25'))
        self.assertEqual(amd['marketCapEstimate']['value'], 1640087251 * 373.35)
        self.assertEqual(amd['marketCapEstimate']['shareCountAgeDays'], 28)
        self.assertEqual(self.dataset, baseline)
        self.assertNotIn('QQQ', output['issuers'])
        benf = next(t for t in output['trades'] if t['symbol'] == 'BENF' and t['entryAt'].startswith('2026-11-24'))
        self.assertEqual(benf['marketCapEstimate']['shares'], 19146748)
        self.assertEqual(benf['marketCapEstimate']['scope'], 'quoted_class')
        observations = self.history['issuers']['AMD']['observations']
        estimate = next(x for x in observations if x['metric'] == 'floatShares')
        self.assertAlmostEqual(estimate['value'], 232300000000 / 143.81)

    def context_at(self, opened, price=10):
        self.dataset['trades'] = [{'id': 'test', 'symbol': 'AMD', 'opened': opened, 'entryPrice': price}]
        return build_context(self.history, self.dataset)['trades'][0]

    def test_as_of_is_not_publication_date(self):
        # January shares are not known before the February filing.
        self.assertIsNone(self.context_at('2026-02-03T10:00:00-05:00')['marketCapEstimate'])
        # Date-only publication cannot establish order on the filing day.
        self.assertIsNone(self.context_at('2026-02-04T10:00:00-05:00')['marketCapEstimate'])
        self.assertEqual(self.context_at('2026-02-05T10:00:00-05:00')['marketCapEstimate']['shares'], 1630410843)

    def test_exact_acceptance_boundary(self):
        before = self.context_at('2026-11-03T18:00:17-05:00')
        after = self.context_at('2026-11-03T18:00:18-05:00')
        self.assertEqual(before['marketCapEstimate']['shares'], 1630410843)
        self.assertEqual(after['marketCapEstimate']['shares'], 1640087251)

    def test_missing_zero_and_unreconciled_split(self):
        for price in (None, 0, float('nan')):
            self.assertIsNone(self.context_at('2026-11-25T10:00:00-05:00', price)['marketCapEstimate'])
        self.history['issuers']['AMD']['events'].append({
            'asOf': '2026-11-01', 'filingId': 'amd-2026-q3', 'affectsShareBasis': True,
            'description': 'Synthetic unreconciled split for boundary testing.'})
        result = self.context_at('2026-11-25T10:00:00-05:00')
        self.assertEqual(result['unavailableReason'], 'unreconciled_share_basis_change')
        self.assertIsNone(result['marketCapEstimate'])

    def test_identity_units_duplicates_and_arithmetic_rejected(self):
        original = copy.deepcopy(self.history)
        for mutation in ('cik', 'unit', 'duplicate', 'calculation'):
            self.history = copy.deepcopy(original)
            issuer = self.history['issuers']['AMD']
            if mutation == 'cik':
                issuer['cik'] = '999'
            elif mutation == 'unit':
                issuer['observations'][0]['unit'] = 'shares'
            elif mutation == 'duplicate':
                issuer['observations'].append(issuer['observations'][0])
            else:
                next(x for x in issuer['observations'] if x['basis'] == 'estimated')['value'] = 1
            with self.assertRaises(ValueError):
                build_context(self.history, self.dataset)

    @unittest.skipUnless(shutil.which('node'), 'Node is required for SEC disclosure rendering checks')
    def test_disclosure_rendering(self):
        subprocess.run(['node', str(Path(__file__).with_suffix('.js'))], check=True)


if __name__ == '__main__':
    unittest.main()
