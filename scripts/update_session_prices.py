"""Preflight traded-session XNAS.BASIC bars under a cumulative cost ceiling."""
import argparse
import json
import re
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from high_quality_prices import ROOT, VENUES, sha
from update_pipeline import NY, digest
from update_prices import price_download

DEFAULT_SESSION_LIMIT = Decimal('0.70')


def session_prices(root, day, symbols, ceiling=DEFAULT_SESSION_LIMIT, client=None, downloader=price_download):
    ceiling = Decimal(str(ceiling))
    if not ceiling.is_finite() or ceiling < 0:
        raise ValueError('Invalid session price budget')
    symbols = sorted(set(symbols))
    session = date.fromisoformat(day)
    if session.isoformat() != day or any(not re.fullmatch(r'[A-Z]+', symbol) for symbol in symbols):
        raise ValueError('Session date or ticker needs review')
    if not symbols:
        return {'status': 'no_trades', 'date': day}
    cached_cost = Decimal(0)
    for symbol in symbols:
        base = root / 'data/prices/tickers' / symbol / day / 'databento'
        for dataset in VENUES:
            manifest = base / dataset / 'trades/download.json'
            if manifest.exists():
                entry = json.loads(manifest.read_text(encoding='utf-8'))
                raw = base / dataset / 'trades/trades.dbn.zst'
                if (entry.get('symbol'), entry.get('date'), entry.get('dataset')) != (symbol, day, dataset) or not raw.is_file() or entry.get('sha256') != sha(raw):
                    raise ValueError('Cached source failed verification')
                cost = Decimal(str(entry['estimatedCostUsd']))
                if not cost.is_finite() or cost < 0:
                    raise ValueError('Invalid cached source cost')
                cached_cost += cost
        for manifest in (base / 'XNAS.BASIC/ohlcv-1m').glob('*.manifest.json'):
            entry = json.loads(manifest.read_text(encoding='utf-8'))
            target = (root / entry.get('normalizedFile', '')).resolve()
            if not target.is_relative_to((root / 'data/prices').resolve()) or not target.is_file() or sha(target) != entry.get('checksums', {}).get('normalized'):
                raise ValueError('Cached OHLCV source failed verification')
            cost = Decimal(str(entry['estimatedCostUsd']))
            if not cost.is_finite() or cost < 0:
                raise ValueError('Invalid cached source cost')
            cached_cost += cost
    start = datetime.combine(session, time.min, tzinfo=NY)
    end = datetime.combine(session + timedelta(days=1), time.min, tzinfo=NY)
    jobs = []
    quoted = {}
    for symbol in symbols:
        fields = {'domain': 'prices', 'symbols': [symbol], 'start': start.isoformat(), 'end': end.isoformat(),
                  'dataset': 'XNAS.BASIC', 'schema': 'ohlcv-1m', 'windowBasis': 'calendar_days'}
        fingerprint = digest(fields)
        job = {'id': 'prices-' + fingerprint[:20], 'fingerprint': fingerprint, **fields}
        report = downloader(root, job, float(ceiling), False, client=client)
        if report['status'] == 'already_downloaded':
            continue
        if report['status'] != 'quote_only':
            return {'status': 'pending_preflight', 'date': day, 'symbol': symbol, 'details': report}
        quoted[symbol] = Decimal(str(report['estimatedCostUsd']))
        jobs.append(job)
    if not jobs:
        return {'status': 'already_covered', 'date': day, 'symbols': symbols, 'cachedCostUsd': str(cached_cost)}
    total = cached_cost + sum(quoted.values(), Decimal(0))
    if total > ceiling:
        return {'status': 'pending_budget', 'date': day, 'estimatedCostUsd': str(total), 'maximumCostUsd': str(ceiling),
                'cachedCostUsd': str(cached_cost), 'quotes': {k: str(v) for k, v in quoted.items()}}
    remaining = ceiling - cached_cost
    completed = []
    for job in jobs:
        result = downloader(root, job, float(remaining), True, client=client)
        if result['status'] != 'downloaded' or result.get('remainingSegments', 0):
            return {'status': 'pending_download', 'date': day, 'symbols': completed, 'details': result}
        remaining -= Decimal(str(result['estimatedCostUsd']))
        completed.append(job['symbols'][0])
    return {'status': 'downloaded', 'date': day, 'symbols': completed, 'estimatedCostUsd': str(ceiling - remaining),
            'maximumCostUsd': str(ceiling), 'quotes': {k: str(v) for k, v in quoted.items()}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--date', required=True)
    parser.add_argument('--symbols', required=True, help='Comma-separated traded symbols')
    parser.add_argument('--max-cost-usd', type=Decimal, default=DEFAULT_SESSION_LIMIT)
    args = parser.parse_args()
    print(json.dumps(session_prices(ROOT, args.date, args.symbols.upper().split(','), args.max_cost_usd), indent=2))


if __name__ == '__main__':
    main()
