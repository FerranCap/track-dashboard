"""Preflight and update traded-session charts under a cumulative cost ceiling."""
import argparse
import contextlib
import io
import json
import os
import re
from datetime import date
from decimal import Decimal
from pathlib import Path

from high_quality_prices import DATASET, ROOT, VENUES, main as update_chart, sha

DEFAULT_SESSION_LIMIT = Decimal('0.70')


def session_prices(root, day, symbols, ceiling=DEFAULT_SESSION_LIMIT, client=None, chart_update=update_chart):
    ceiling = Decimal(str(ceiling))
    if not ceiling.is_finite() or ceiling < 0:
        raise ValueError('Invalid session price budget')
    symbols = sorted(set(symbols))
    if date.fromisoformat(day).isoformat() != day or any(not re.fullmatch(r'[A-Z]+', symbol) for symbol in symbols):
        raise ValueError('Session date or ticker needs review')
    if not symbols:
        return {'status': 'no_trades', 'date': day}
    if client is None and not os.environ.get('DATABENTO_API_KEY'):
        return {'status': 'pending_credentials', 'date': day, 'symbols': symbols}
    if client is None:
        try:
            import databento as db
            client = db.Historical(os.environ['DATABENTO_API_KEY'])
        except ImportError:
            return {'status': 'pending_sdk', 'date': day, 'symbols': symbols}
    cached_cost = Decimal(0)
    pending = []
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
        combined = base / DATASET / 'ohlcv-1m/combined.manifest.json'
        if combined.exists():
            metadata = json.loads(combined.read_text(encoding='utf-8'))
            target = (root / metadata['normalizedFile']).resolve()
            if not target.is_relative_to((root / 'data/prices').resolve()) or not target.is_file() or sha(target) != metadata['checksums']['normalized']:
                raise ValueError('Existing combined chart failed verification')
        else:
            pending.append(symbol)
    if not pending:
        return {'status': 'already_covered', 'date': day, 'symbols': symbols, 'cachedCostUsd': str(cached_cost)}
    quoted = {}
    for symbol in pending:
        with contextlib.redirect_stdout(io.StringIO()):
            report = chart_update(['--ticker', symbol, '--date', day, '--max-cost-usd', str(ceiling)], root=root, client=client)
        if any('error' in quote for quote in report['quotes'].values()):
            return {'status': 'pending_preflight', 'date': day, 'symbol': symbol, 'quotes': report['quotes']}
        quoted[symbol] = Decimal(report['totalUsd'])
    total = cached_cost + sum(quoted.values(), Decimal(0))
    if total > ceiling:
        return {'status': 'pending_budget', 'date': day, 'estimatedCostUsd': str(total), 'maximumCostUsd': str(ceiling),
                'cachedCostUsd': str(cached_cost), 'quotes': {k: str(v) for k, v in quoted.items()}}
    remaining = ceiling - cached_cost
    completed = []
    for symbol in pending:
        with contextlib.redirect_stdout(io.StringIO()):
            result = chart_update(['--ticker', symbol, '--date', day, '--max-cost-usd', str(remaining), '--execute-download'], root=root, client=client)
        remaining -= Decimal(result['totalUsd'])
        completed.append(symbol)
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
