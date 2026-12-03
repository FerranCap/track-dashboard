"""Verify cumulative cost and retry safety for traded-session downloads."""
import json
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

from high_quality_prices import sha
from update_session_prices import session_prices


class SessionPriceTests(unittest.TestCase):
    def test_preflight_sums_tickers_before_any_download(self):
        calls = []
        def chart(args, root, client):
            calls.append(args)
            return {'quotes': {'source': {'cost': '0.40'}}, 'totalUsd': '0.40'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), chart_update=chart)
        self.assertEqual(result['status'], 'pending_budget')
        self.assertEqual(Decimal(result['estimatedCostUsd']), Decimal('0.80'))
        self.assertTrue(all('--execute-download' not in args for args in calls))

    def test_valid_session_downloads_with_remaining_budget(self):
        calls = []
        def chart(args, root, client):
            calls.append(args)
            return {'quotes': {'source': {'cost': '0.20'}}, 'totalUsd': '0.20'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), chart_update=chart)
        self.assertEqual(result['status'], 'downloaded')
        self.assertEqual(Decimal(result['estimatedCostUsd']), Decimal('0.40'))
        downloads = [args for args in calls if '--execute-download' in args]
        self.assertEqual(len(downloads), 2)
        self.assertEqual(Decimal(downloads[1][downloads[1].index('--max-cost-usd') + 1]), Decimal('0.50'))

    def test_previous_download_counts_toward_ceiling(self):
        calls = []
        def chart(args, root, client):
            calls.append(args)
            return {'quotes': {'source': {'cost': '0.40'}}, 'totalUsd': '0.40'}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / 'data/prices/tickers/A/2026-12-02/databento/XNAS.BASIC/trades'
            folder.mkdir(parents=True)
            raw = folder / 'trades.dbn.zst'
            raw.write_bytes(b'cached')
            (folder / 'download.json').write_text(json.dumps({'symbol': 'A', 'date': '2026-12-02', 'dataset': 'XNAS.BASIC', 'sha256': sha(raw), 'estimatedCostUsd': '0.40'}))
            result = session_prices(root, '2026-12-02', ['A'], client=object(), chart_update=chart)
        self.assertEqual(result['status'], 'pending_budget')
        self.assertEqual(Decimal(result['cachedCostUsd']), Decimal('0.40'))
        self.assertTrue(all('--execute-download' not in args for args in calls))

    def test_unavailable_source_stops_all_downloads(self):
        calls = []
        def chart(args, root, client):
            calls.append(args)
            return {'quotes': {'source': {'error': 'unavailable'}}, 'totalUsd': '0'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), chart_update=chart)
        self.assertEqual(result['status'], 'pending_preflight')
        self.assertTrue(all('--execute-download' not in args for args in calls))
