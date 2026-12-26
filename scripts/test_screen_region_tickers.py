import unittest
from screen_ocr import read_table

from launch_desktop import screen_region_change_readings, screen_region_changes, screen_region_prices, screen_region_tickers


def word(text, x, y, width=30, height=10):
    return {'text': text, 'x': x, 'y': y, 'width': width, 'height': height}


class ScreenRegionTickerTests(unittest.TestCase):
    def test_column_major_ocr_uses_screen_positions(self):
        lines = [
            {'words': [word('Ticker', 70, 5)]},
            {'words': [word('FBLG', 90, 25)]},
            {'words': [word('XIFR', 90, 40)]},
            {'words': [word('—', 72, 55, 8), word('JDZG', 90, 55)]},
            {'words': [word('Company', 140, 5, 50)]},
            {'words': [word('INC', 145, 25)]},
        ]
        self.assertEqual(screen_region_tickers(lines), ['FBLG', 'XIFR', 'JDZG'])

    def test_row_major_order_and_ambiguous_row(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5)]},
            {'words': [word('ABC', 85, 25), word('ONE', 110, 25, 10), word('Corp', 145, 25)]},
            {'words': [word('XYZ', 85, 40), word('Corp', 145, 40)]},
        ]
        self.assertEqual(screen_region_tickers(lines), ['XYZ'])

    def test_requires_an_adjacent_header(self):
        self.assertEqual(screen_region_tickers([{'words': [word('Ticker', 70, 5), word('ABC', 70, 25)]}]), [])

    def test_isolated_icon_does_not_hide_ticker(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5)]},
            {'words': [word('A', 66, 25, 6), word('AXNX', 86, 25, 30)]},
            {'words': [word('A', 66, 40, 6), word('W', 86, 40, 10)]},
        ]
        self.assertEqual(screen_region_tickers(lines), ['AXNX'])

    def test_change_values_match_ticker_rows(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5), word('Chan*', 400, 5), word('Volume', 500, 5)]},
            {'words': [word('ABC', 85, 25), word('125.25%', 410, 25, 45)]},
            {'words': [word('XYZ', 85, 40), word('-3.50%', 410, 40, 45)]},
            {'words': [word('ZERO', 85, 55), word('0.00%', 410, 55, 45)]},
            {'words': [word('MISS', 85, 70), word('invalid', 410, 70)]},
        ]
        self.assertEqual(screen_region_changes(lines), {'ABC': 125.25, 'XYZ': -3.5, 'ZERO': 0.0})

    def test_change_requires_bounded_column_and_unambiguous_value(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5), word('Change', 400, 5), word('Volume', 500, 5)]},
            {'words': [word('ABC', 85, 25), word('1%', 410, 25), word('2%', 450, 25)]},
        ]
        self.assertEqual(screen_region_changes(lines), {})
        lines[0]['words'].pop()
        self.assertEqual(screen_region_changes(lines), {})

    def test_change_header_and_percent_can_be_joined_or_separate(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5), word('Price', 350, 5), word('Change%', 400, 5, 50), word('Volume', 500, 5)]},
            {'words': [word('WNW', 85, 25), word('0.81', 350, 25), word('40.72%', 405, 25, 45)]},
            {'words': [word('ABC', 85, 40), word('1.50', 350, 40), word('25.10', 405, 40, 30), word('%', 438, 40, 8)]},
        ]
        self.assertEqual(screen_region_changes(lines), {'WNW': 40.72, 'ABC': 25.10})
        self.assertEqual(screen_region_prices(lines), {'WNW': 0.81, 'ABC': 1.50})

    def test_prices_are_read_from_matching_rows(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5), word('Price', 350, 5), word('Change', 400, 5)]},
            {'words': [word('ABC', 85, 25), word('0.04', 355, 25), word('125%', 410, 25)]},
            {'words': [word('XYZ', 85, 40), word('$10.83', 355, 40), word('95%', 410, 40)]},
            {'words': [word('MISS', 85, 55), word('unknown', 355, 55)]},
        ]
        self.assertEqual(screen_region_prices(lines), {'ABC': 0.04, 'XYZ': 10.83})
        lines[0]['words'].pop()
        self.assertEqual(screen_region_prices(lines), {})

    def test_unclear_percent_symbols_are_marked_as_estimates(self):
        lines = [
            {'words': [word('Ticker', 70, 5), word('Company', 140, 5), word('Change', 400, 5), word('%', 432, 5, 6), word('Volume', 500, 5)]},
            {'words': [word('XIFR', 85, 25), word('96.0196', 410, 25, 45)]},
            {'words': [word('AXNX', 85, 40), word('77.12', 410, 40, 35)]},
            {'words': [word('CLRB', 85, 55), word('68.28%', 410, 55, 45)]},
            {'words': [word('OTHER', 85, 70), word('23.4567', 410, 70, 45)]},
        ]
        verified, estimates = screen_region_change_readings(lines)
        self.assertEqual(verified, {'CLRB': 68.28})
        self.assertEqual(estimates, {'XIFR': 96.01, 'AXNX': 77.12})
        self.assertEqual(screen_region_changes(lines), verified)


class MultiPassTests(unittest.TestCase):
    def batch(self, *words, mode='normal'):
        return {'mode': mode, 'lines': [{'words': list(words)}]}

    def header(self):
        return self.batch(word('Ticker', 70, 5), word('Company', 140, 5),
                          word('Price', 350, 5), word('Change%', 400, 5, 50),
                          word('Volume', 500, 5, 40))

    def test_complementary_passes_and_grouped_volume(self):
        result = read_table([
            self.header(),
            self.batch(word('45.5496', 410, 25), word('0.76', 350, 25)),
            self.batch(word('BQ', 90, 26)),
            self.batch(word('24.', 465, 25, 16), word('948,947', 482, 25, 55),
                       word('76', 355, 25), mode='wide'),
            self.batch(word('45.54%', 410, 25), mode='percent'),
        ])
        self.assertEqual(result['volumes'], {'BQ': 24948947})
        self.assertEqual(result['changes'], {'BQ': 45.54})
        self.assertEqual(result['prices'], {'BQ': .76})
        self.assertIn('BQ 0.76 45.54% 24,948,947', result['text'])
        self.assertFalse(result['warnings'])

    def test_conflicting_readings_do_not_drive_filters(self):
        result = read_table([
            self.header(),
            self.batch(word('BQ', 90, 25), word('0.76', 350, 25), word('45.54%', 410, 25)),
            self.batch(word('BQ', 90, 25), word('76', 350, 25), word('-45.54%', 410, 25)),
        ])
        self.assertEqual(result['tickers'], ['BQ'])
        self.assertFalse(result['changes'])
        self.assertFalse(result['prices'])
        self.assertTrue(result['warnings'])

    def test_percent_confirmation_must_match_value(self):
        result = read_table([self.header(), self.batch(word('ABC', 85, 25), word('23.4596', 410, 25)),
                             self.batch(word('28.45%', 410, 25), mode='percent')])
        self.assertEqual(result['changeEstimates'], {'ABC': 23.45})
        self.assertFalse(result['changes'])

    def test_icons_and_split_symbols(self):
        result = read_table([
            self.header(),
            self.batch(word('ABC', 90, 25), word('XYZ', 90, 40), word('BQ', 90, 55),
                       word('A', 70, 70, 7), word('M', 90, 85, 9), word('BOT', 101, 85, 22)),
            self.batch(word('MBOT', 90, 85)),
        ])
        self.assertEqual(result['tickers'], ['ABC', 'XYZ', 'BQ', 'MBOT'])

    def test_duplicate_and_disputed_symbols_are_excluded(self):
        result = read_table([self.header(), self.batch(word('ABC', 90, 25), word('ABC', 90, 40),
                                                       word('XYZ', 90, 55)),
                             self.batch(word('XYI', 90, 55))])
        self.assertFalse(result['tickers'])
        self.assertTrue(result['warnings'])

    def test_free_text_survives_without_headers(self):
        result = read_table([self.batch(word('Company', 140, 25)), self.batch(word('Inc', 185, 25))])
        self.assertEqual(result['text'], 'Company Inc')
        self.assertFalse(result['tickers'])

    def test_isolated_volume_needs_two_complete_readings(self):
        body = self.batch(word('CLRB', 90, 25))
        first = dict(word('98', 470, 25, 14), inkLeft=470, inkRight=538)
        tail = dict(word('696154', 490, 25, 48), inkLeft=470, inkRight=538)
        split = self.batch(first, tail, mode='digits')
        partial = self.batch(tail, mode='digits')
        joined = self.batch(dict(word('98696154', 470, 25, 68), inkLeft=470, inkRight=538), mode='digits')
        for attempts in ([partial, partial], [split, partial], [joined]):
            result = read_table([self.header(), body, *attempts])
            self.assertFalse(result['volumes'])
            self.assertNotIn('696154', result['text'])
        result = read_table([self.header(), body, split, partial, joined])
        self.assertEqual(result['volumes'], {'CLRB': 98696154})
        self.assertIn('98,696,154', result['text'])

    def test_label_pass_does_not_change_trading_fields(self):
        result = read_table([self.header(), self.batch(word('BQ', 90, 25), word('*cialty', 170, 25),
                                                       word('Retail', 210, 25), word('0.76', 350, 25)),
                             self.batch(word('BO', 90, 25), word('Specialty', 170, 25),
                                        word('76', 350, 25), mode='labels')])
        self.assertEqual(result['prices'], {'BQ': .76})
        self.assertIn('Specialty Retail', result['text'])

    def test_ratio_dashes_are_not_negative_prices(self):
        result = read_table([self.header(), self.batch(word('BQ', 90, 25), word('0.76', 350, 25)),
                             self.batch(word('PIE', 310, 5), word('-', 334, 25, 5), mode='ratio')])
        self.assertIn('P/E Price', result['text'])
        self.assertIn('BQ - 0.76', result['text'])
        self.assertEqual(result['prices'], {'BQ': .76})

    def test_clipped_header_keeps_volume_and_percent_boundaries(self):
        for heading in ('Chan...', 'Chan…', 'Chang..', 'Change %'):
            with self.subTest(heading=heading):
                header = self.batch(word('Ticker', 52, 16), word('Company', 121, 16),
                                    word('Market...', 718, 16, 50), word('Price', 824, 16),
                                    word(heading, 878, 16, 40), word('Volume', 963, 16, 44))
                body = self.batch(word('SGLY', 71, 40), word('4.24', 826, 40, 26),
                                  word('126.7496', 868, 40, 53), word('21,', 940, 40, 15),
                                  word('883,204', 957, 40, 50))
                check = self.batch(word('126.74%', 868, 40, 53), mode='percent')
                result = read_table([header, body, check])
                self.assertEqual(result['prices'], {'SGLY': 4.24})
                self.assertEqual(result['changes'], {'SGLY': 126.74})
                self.assertEqual(result['volumes'], {'SGLY': 21883204})
                self.assertFalse(result['warnings'])
                self.assertEqual(read_table([header, body])['changeEstimates'], {'SGLY': 126.74})

    def test_industry_and_cap_disambiguation_stays_in_column(self):
        header = self.batch(word('Ticker', 52, 16), word('Company', 121, 16),
                            word('Industry', 449, 16), word('Country', 644, 16),
                            word('Market…', 718, 16, 50))
        body = self.batch(word('ABC', 71, 40), word('Fumishings,', 121, 40),
                          word('Fumishings,', 449, 40), word('4.328', 736, 40))
        result = read_table([header, body, self.batch(word('4.32B', 736, 40))])
        self.assertIn('ABC Fumishings, Furnishings, 4.32B', result['text'])
        self.assertEqual(result['lines'][1]['words'][-1]['alternative'], '4.328')


if __name__ == '__main__':
    unittest.main()
