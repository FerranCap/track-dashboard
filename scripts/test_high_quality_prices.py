"""Verify direct-feed aggregation and New York day boundaries."""
import unittest
from high_quality_prices import aggregate, window, VENUES, DATASET


class HighQualityPricesTests(unittest.TestCase):
    def test_four_feed_coverage_has_no_repeated_venues(self):
        self.assertEqual(set(VENUES), {'XNAS.BASIC', 'ARCX.PILLAR', 'XNYS.PILLAR', 'EDGX.PITCH'})
        self.assertEqual(set(VENUES['XNAS.BASIC']), {'XNAS', 'XBOS', 'XPSX', 'FINN', 'FINC'})
        venues = [venue for group in VENUES.values() for venue in group]
        self.assertEqual(len(venues), len(set(venues)))
        self.assertEqual(DATASET, 'DIRECT.BASIC3')

    def test_fixed_point_order_and_volume(self):
        unit = 60_000_000_000
        records = [(unit + 20, 2, 0, 1, 0, 10000000001, 5),
                   (unit + 10, 1, 1, 1, 0, 9999999999, 3),
                   (unit + 30, 3, 0, 1, 1, 10000000000, 2)]
        bars = aggregate(records)
        self.assertEqual(bars, [dict(ts_event=60, open=9999999999, high=10000000001,
                                     low=9999999999, close=10000000000, volume=10)])

    def test_dst_day_boundaries(self):
        start, end = window('2026-03-08')
        self.assertEqual((end - start).total_seconds(), 23 * 3600)

    def test_invalid_trade_rejected(self):
        with self.assertRaises(ValueError):
            aggregate([(1, 1, 0, 0, 0, 0, 1)])
