import csv
import tempfile
import unittest
from pathlib import Path

from update_pipeline import write_json
from update_spike_prices import spike_job


class SpikePriceJobTests(unittest.TestCase):
    def test_only_exact_untraded_event_is_allowed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data/spikes').mkdir(parents=True)
            with (root / 'data/spikes/events.csv').open('w', newline='', encoding='utf-8') as stream:
                writer = csv.DictWriter(stream, fieldnames=['Date', 'Ticker'])
                writer.writeheader()
                writer.writerow({'Date': '2026-11-27', 'Ticker': 'TEST'})
            write_json(root / 'data/trades.json', {'trades': []})
            job = spike_job(root, '2026-11-27', 'TEST', 'XNAS.BASIC')
            self.assertEqual(job['start'], '2026-11-27T00:00:00-05:00')
            self.assertEqual(job['end'], '2026-11-28T00:00:00-05:00')
            with self.assertRaises(ValueError):
                spike_job(root, '2026-11-26', 'TEST', 'XNAS.BASIC')
            write_json(root / 'data/trades.json', {'trades': [{'date': '2026-11-27', 'symbol': 'TEST'}]})
            with self.assertRaises(ValueError):
                spike_job(root, '2026-11-27', 'TEST', 'XNAS.BASIC')


if __name__ == '__main__':
    unittest.main()
