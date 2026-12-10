import unittest
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo
from build_market_statistics import daily_movement, metrics, summary


class MarketStatisticsTests(unittest.TestCase):
    def test_corrected_minute_bars_and_missing_close(self):
        zone = ZoneInfo('America/New_York')
        def bar(hour, minute, opening, high, low, close):
            timestamp = int(datetime(2026, 12, 1, hour, minute, tzinfo=zone).timestamp())
            return {'time': timestamp, 'open': opening, 'high': high, 'low': low, 'close': close}
        bars = [bar(8, 0, '10', '15', '10', '14'), bar(9, 30, '14', '16', '13', '15'), bar(9, 34, '15', '16', '14', '15')]
        chart = {'symbol': 'ABC', 'date': '2026-12-01', 'dataset': 'XNAS.BASIC', 'interval': '1m', 'bars': bars}
        source = {'dataset': 'XNAS.BASIC'}
        correction = {'time': bars[0]['time'], 'original': {k: str(bars[0][k]) for k in ('open', 'high', 'low', 'close')}, 'low': '10', 'high': '12'}
        result = metrics(chart, '2026-12-01', 'ABC', source, [correction], Decimal('10'))
        self.assertEqual(result['premarketExtension'], 20)
        self.assertEqual(result['after5'], float(Decimal(100) / Decimal(14)))
        self.assertTrue(result['breakPremarketHigh'])
        self.assertIsNone(result['closeChange'])
        correction['original']['high'] = '99'
        with self.assertRaises(ValueError):
            metrics(chart, '2026-12-01', 'ABC', source, [correction], Decimal('10'))
        bars[0]['close'] = '16'
        with self.assertRaises(ValueError):
            metrics(chart, '2026-12-01', 'ABC', source, [], Decimal('10'))

    def test_daily_movement_interpolates_only_between_corrected_closes(self):
        zone = ZoneInfo('America/New_York')
        start = int(datetime(2026, 12, 1, 9, 30, tzinfo=zone).timestamp())
        bars = [{'time': start, 'open': '10', 'high': '10', 'low': '10', 'close': '10'},
                {'time': start + 120, 'open': '14', 'high': '14', 'low': '14', 'close': '14'}]
        correction = {'time': start + 120, 'original': {k: str(bars[1][k]) for k in ('open', 'high', 'low', 'close')}, 'low': '12', 'high': '12'}
        values = daily_movement({'bars': bars}, '2026-12-01', [correction], Decimal('10'))
        self.assertEqual(values, {570: (Decimal('0'), False), 571: (Decimal('10'), True), 572: (Decimal('20'), False)})

    def test_missing_values_do_not_change_denominators(self):
        values = {'premarketExtension': 50, 'closeChange': None, 'closeFromPremarketHigh': None, 'highFromOpen': None, 'closeFromHigh': None, 'after5': 2, 'after15': None, 'after30': None, 'after60': None, 'breakPremarketHigh': True, 'abovePreviousClose': None}
        result = summary([{'metrics': values}, {'metrics': None}])
        self.assertEqual(result['sessions'], 2)
        self.assertEqual(result['premarketExtension']['count'], 1)
        self.assertEqual(result['closeChange']['count'], 0)
        self.assertEqual(result['breakPremarketHigh']['percent'], 100)


if __name__ == '__main__':
    unittest.main()
