"""Validate the user-provided session risk history."""
import json
import unittest
from datetime import date
from pathlib import Path


class SessionRiskTests(unittest.TestCase):
    def test_reviewed_history(self):
        history = json.loads((Path(__file__).resolve().parents[1] / 'data' / 'session-risk.json').read_text(encoding='utf-8'))
        self.assertEqual(history, [
            {'effectiveDate': '2025-01-01', 'risk': 20},
            {'effectiveDate': '2025-09-01', 'risk': 50},
            {'effectiveDate': '2025-10-01', 'risk': 100},
            {'effectiveDate': '2026-01-01', 'risk': 200},
            {'effectiveDate': '2026-04-01', 'risk': 300},
            {'effectiveDate': '2026-11-23', 'risk': 154.45573568551575},
            {'effectiveDate': '2026-11-24', 'risk': 162.65047055105285},
            {'effectiveDate': '2026-11-25', 'risk': 171.46070437256822},
            {'effectiveDate': '2026-11-30', 'risk': 100},
            {'effectiveDate': '2026-12-01', 'risk': 175.7472219818824},
            {'effectiveDate': '2026-12-02', 'risk': 99.59009245640003},
            {'effectiveDate': '2026-12-03', 'risk': 70.29888879275296},
            {'effectiveDate': '2026-12-07', 'risk': 58.582407327294135},
            {'effectiveDate': '2026-12-08', 'risk': 61.9020770758408},
            {'effectiveDate': '2026-12-09', 'risk': 66.20083242832975},
            {'effectiveDate': '2026-12-10', 'risk': 68.18685740117964},
            {'effectiveDate': '2026-12-11', 'risk': 72.01289773313471},
            {'effectiveDate': '2026-12-14', 'risk': 75.39350321005132},
            {'effectiveDate': '2026-12-15', 'risk': 79.47731796726243},
        ])
        dates = [date.fromisoformat(entry['effectiveDate']) for entry in history]
        self.assertEqual(dates, sorted(set(dates)))
        self.assertTrue(all(entry['risk'] > 0 for entry in history))
        journal = json.loads((Path(__file__).resolve().parents[1] / 'data' / 'journal.json').read_text(encoding='utf-8'))
        prior = next(session for session in reversed(journal['sessions']) if session['status'] == 'evaluated' and session['date'] < '2026-12-03')
        latest = next(session for session in reversed(journal['sessions']) if session['status'] == 'evaluated' and session['date'] < '2026-12-07')
        current = next(session for session in journal['sessions'] if session['date'] == '2026-12-07')
        by_date = {entry['effectiveDate']: entry['risk'] for entry in history}
        self.assertAlmostEqual(by_date['2026-12-03'], 12 * prior['sizeAfter'])
        self.assertAlmostEqual(by_date['2026-12-07'], 10 * latest['sizeAfter'])
        self.assertAlmostEqual(by_date['2026-12-08'], 10 * current['sizeAfter'])
        next_sessions = {'2026-12-08': '2026-12-09', '2026-12-09': '2026-12-10',
                         '2026-12-10': '2026-12-11', '2026-12-11': '2026-12-14',
                         '2026-12-14': '2026-12-15'}
        for day, effective in next_sessions.items():
            self.assertAlmostEqual(by_date[effective],
                                   10 * next(session for session in journal['sessions'] if session['date'] == day)['sizeAfter'])


if __name__ == '__main__':
    unittest.main()
