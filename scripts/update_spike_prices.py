"""Download a single validated spike session through the price workflow."""
import argparse
import csv
import json
import sys
from datetime import datetime, time, timedelta
from pathlib import Path

local_dependencies = Path(__file__).resolve().parents[1] / '.cache/python-deps'
if local_dependencies.is_dir():
    sys.path.insert(0, str(local_dependencies))

from update_pipeline import ROOT, NY, digest, read_json
from update_prices import price_download


def spike_job(root, day, symbol, dataset):
    session = datetime.strptime(day, '%Y-%m-%d').date()
    if session.isoformat() != day or dataset not in ('XNAS.ITCH', 'XNAS.BASIC', 'EQUS.MINI'):
        raise ValueError('Invalid spike date or dataset.')
    with (root / 'data/spikes/events.csv').open(encoding='utf-8-sig', newline='') as source:
        matches = [row for row in csv.DictReader(source) if row['Date'] == day and row['Ticker'] == symbol]
    if len(matches) != 1:
        raise ValueError('The exact spike session must exist in the canonical register.')
    trades = read_json(root / 'data/trades.json')['trades']
    if any(trade['date'] == day and trade['symbol'] == symbol for trade in trades):
        raise ValueError('Use the trade price job for an overlapping traded session.')
    start = datetime.combine(session, time.min, tzinfo=NY)
    end = datetime.combine(session + timedelta(days=1), time.min, tzinfo=NY)
    fields = {'domain': 'prices', 'symbols': [symbol], 'start': start.isoformat(),
              'end': end.isoformat(), 'dataset': dataset, 'schema': 'ohlcv-1m',
              'windowBasis': 'calendar_days', 'spikeDate': day}
    fingerprint = digest(fields)
    return {'id': 'prices-' + fingerprint[:20], 'fingerprint': fingerprint, **fields}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--date', required=True)
    parser.add_argument('--ticker', required=True)
    parser.add_argument('--dataset', required=True)
    parser.add_argument('--max-cost-usd', type=float, default=0)
    parser.add_argument('--execute-download', action='store_true')
    args = parser.parse_args()
    job = spike_job(ROOT, args.date, args.ticker, args.dataset)
    print(json.dumps(price_download(ROOT, job, args.max_cost_usd, args.execute_download)))


if __name__ == '__main__':
    main()
