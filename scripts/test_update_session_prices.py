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
        def chart(root, job, ceiling, execute, client):
            calls.append((job, ceiling, execute))
            return {'status': 'downloaded' if execute else 'quote_only', 'estimatedCostUsd': '0.40'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), downloader=chart)
        self.assertEqual(result['status'], 'pending_budget')
        self.assertEqual(Decimal(result['estimatedCostUsd']), Decimal('0.80'))
        self.assertTrue(all(not call[2] for call in calls))

    def test_valid_session_downloads_with_remaining_budget(self):
        calls = []
        def chart(root, job, ceiling, execute, client):
            calls.append((job, ceiling, execute))
            return {'status': 'downloaded' if execute else 'quote_only', 'estimatedCostUsd': '0.20'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), downloader=chart)
        self.assertEqual(result['status'], 'downloaded')
        self.assertEqual(Decimal(result['estimatedCostUsd']), Decimal('0.40'))
        downloads = [call for call in calls if call[2]]
        self.assertEqual(len(downloads), 2)
        self.assertTrue(all(call[0]['dataset'] == 'XNAS.BASIC' and call[0]['schema'] == 'ohlcv-1m' for call in calls))
        self.assertEqual(Decimal(str(downloads[1][1])), Decimal('0.50'))

    def test_previous_download_counts_toward_ceiling(self):
        calls = []
        def chart(root, job, ceiling, execute, client):
            calls.append((job, ceiling, execute))
            return {'status': 'downloaded' if execute else 'quote_only', 'estimatedCostUsd': '0.40'}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / 'data/prices/tickers/A/2026-12-02/databento/XNAS.BASIC/trades'
            folder.mkdir(parents=True)
            raw = folder / 'trades.dbn.zst'
            raw.write_bytes(b'cached')
            (folder / 'download.json').write_text(json.dumps({'symbol': 'A', 'date': '2026-12-02', 'dataset': 'XNAS.BASIC', 'sha256': sha(raw), 'estimatedCostUsd': '0.40'}))
            result = session_prices(root, '2026-12-02', ['A'], client=object(), downloader=chart)
        self.assertEqual(result['status'], 'pending_budget')
        self.assertEqual(Decimal(result['cachedCostUsd']), Decimal('0.40'))
        self.assertTrue(all(not call[2] for call in calls))

    def test_unavailable_source_stops_all_downloads(self):
        calls = []
        def chart(root, job, ceiling, execute, client):
            calls.append((job, ceiling, execute))
            return {'status': 'window_not_fully_available'}
        with tempfile.TemporaryDirectory() as directory:
            result = session_prices(Path(directory), '2026-12-02', ['A', 'B'], client=object(), downloader=chart)
        self.assertEqual(result['status'], 'pending_preflight')
        self.assertTrue(all(not call[2] for call in calls))
