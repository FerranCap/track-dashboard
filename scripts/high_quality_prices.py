"""Download and combine explicitly scoped Databento trades for a chart."""
import argparse
import hashlib
import json
import os
import re
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
NY = ZoneInfo('America/New_York')
VENUES = {
    'XNAS.BASIC': ['XNAS', 'XBOS', 'XPSX', 'FINN', 'FINC'],
    'ARCX.PILLAR': ['ARCX'], 'XNYS.PILLAR': ['XNYS'],
    'EDGX.PITCH': ['EDGX'],
}
DATASET = 'DIRECT.BASIC3'
LIMITATIONS = [
    'Direct-feed reconstruction, not an official SIP series.',
    'Trade conditions, corrections and cancellations may not be represented in normalized trades.',
    'Event timestamps differ in meaning across feeds; timestamp ties use deterministic source order.',
    'Other exchanges and FINRA/NYSE TRF are not included; completeness is not independently verified.',
    'Zero-quantity trades are excluded; their semantics and corrections require source-level verification.',
    'Requested windows use provider timestamps; event-time coverage at session boundaries is not independently verified.',
]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')


def window(day):
    d = date.fromisoformat(day)
    return (datetime.combine(d, time.min, NY).astimezone(timezone.utc),
            datetime.combine(d + timedelta(days=1), time.min, NY).astimezone(timezone.utc))


def aggregate(records):
    bars = {}
    for event_ns, recv_ns, rank, seq, ordinal, price, size in sorted(records):
        if price <= 0 or size <= 0:
            raise ValueError('Invalid trade price or quantity')
        minute = event_ns // 60_000_000_000 * 60
        if minute not in bars:
            bars[minute] = {'ts_event': minute, 'open': price, 'high': price, 'low': price, 'close': price, 'volume': size}
        else:
            b = bars[minute]
            b['high'] = max(b['high'], price)
            b['low'] = min(b['low'], price)
            b['close'] = price
            b['volume'] += size
    return list(bars.values())


def main(argv=None, root=ROOT, client=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ticker', required=True)
    parser.add_argument('--date', required=True)
    parser.add_argument('--max-cost-usd', required=True, type=Decimal)
    parser.add_argument('--execute-download', action='store_true')
    args = parser.parse_args(argv)
    symbol = args.ticker.upper()
    if not re.fullmatch(r'[A-Z]+', symbol):
        raise ValueError('Symbol requires reviewed per-venue mapping; only plain alphabetic symbols are supported')
    if not args.max_cost_usd.is_finite() or args.max_cost_usd < 0:
        raise ValueError('Invalid budget')
    start, end = window(args.date)
    import databento as db
    import pandas as pd
    client = client or db.Historical(os.environ['DATABENTO_API_KEY'])
    folder = root / 'data/prices/tickers' / symbol / args.date / 'databento'
    pubs = client.metadata.list_publishers()
    allowed = {dataset: {p['publisher_id'] for p in pubs if p['dataset'] == dataset and p['venue'] in venues}
               for dataset, venues in VENUES.items()}
    for dataset, venues in VENUES.items():
        present = {p['venue'] for p in pubs if p['dataset'] == dataset and p['publisher_id'] in allowed[dataset]}
        if present != set(venues):
            raise ValueError(f'Publisher metadata missing expected venues for {dataset}: {sorted(set(venues) - present)}')
    quotes, cached = {}, {}
    for dataset in VENUES:
        base = folder / dataset / 'trades'
        meta = base / 'download.json'
        raw = base / 'trades.dbn.zst'
        if meta.exists() and raw.exists():
            old = json.loads(meta.read_text(encoding='utf-8'))
            if old['sha256'] != sha(raw) or old['symbol'] != symbol or old['date'] != args.date:
                raise ValueError('Cached source does not match manifest')
            cached[dataset] = old
            continue
        if meta.exists() or raw.exists():
            raise ValueError(f'Incomplete cached source: {dataset}')
        query = dict(dataset=dataset, symbols=[symbol], schema='trades', start=start.isoformat(),
                     end=end.isoformat(), stype_in='raw_symbol')
        try:
            coverage = client.metadata.get_dataset_range(dataset=dataset)
            coverage = coverage.get('schema', {}).get('trades', coverage)
            from update_pipeline import stamp
            if stamp(coverage['start']) > start or stamp(coverage['end']) < end:
                raise ValueError('Requested session is outside complete dataset availability')
            cost = Decimal(str(client.metadata.get_cost(**query)))
            count = int(client.metadata.get_record_count(**query))
            if not cost.is_finite() or cost < 0 or count < 0:
                raise ValueError('Invalid quote')
            quotes[dataset] = {'cost': str(cost), 'records': count}
        except Exception as exc:
            quotes[dataset] = {'error': str(exc)}
    total = sum((Decimal(q['cost']) for q in quotes.values() if 'cost' in q), Decimal(0))
    report = {'ticker': symbol, 'date': args.date, 'cached': list(cached), 'quotes': quotes, 'totalUsd': str(total)}
    print(json.dumps(report, indent=2))
    if not args.execute_download:
        return report
    if any('error' in q for q in quotes.values()):
        raise ValueError('A source preflight failed; no downloads started')
    if total > args.max_cost_usd:
        raise ValueError('Combined preflight exceeds budget; no downloads started')
    for dataset, quote in quotes.items():
        base = folder / dataset / 'trades'
        base.mkdir(parents=True, exist_ok=True)
        raw = base / 'trades.dbn.zst'
        query = dict(dataset=dataset, symbols=[symbol], schema='trades', start=start.isoformat(),
                     end=end.isoformat(), stype_in='raw_symbol')
        client.timeseries.get_range(**query, path=raw)
        store = db.DBNStore.from_file(raw)
        frame = store.to_df(price_type='fixed', map_symbols=True)
        if len(frame) != quote['records']:
            raise ValueError(f'Record count mismatch for {dataset}; retain raw file for review')
        meta = {'dataset': dataset, 'symbol': symbol, 'date': args.date, 'start': start.isoformat(),
                'end': end.isoformat(), 'schema': 'trades', 'sha256': sha(raw),
                'recordCount': len(frame), 'estimatedCostUsd': quote['cost'],
                'downloadedAt': datetime.now(timezone.utc).isoformat()}
        write(base / 'download.json', meta)
        cached[dataset] = meta
    records, source_report = [], {}
    for rank, dataset in enumerate(VENUES):
        raw = folder / dataset / 'trades' / 'trades.dbn.zst'
        df = db.DBNStore.from_file(raw).to_df(price_type='fixed', map_symbols=True).reset_index()
        if len(df) != cached[dataset]['recordCount']:
            raise ValueError('Cached record count mismatch')
        selected = 0
        zero_quantity = 0
        unknown = set()
        for ordinal, row in enumerate(df.to_dict('records')):
            publisher = int(row['publisher_id'])
            if publisher not in allowed[dataset]:
                unknown.add(publisher)
                continue
            if row.get('symbol') != symbol:
                raise ValueError(f'Symbol mismatch in {dataset}')
            if int(row['size']) == 0:
                zero_quantity += 1
                continue
            event = pd.Timestamp(row['ts_event'])
            recv = pd.Timestamp(row['ts_recv'])
            if event < pd.Timestamp(start) or event >= pd.Timestamp(end):
                continue
            records.append((event.value, recv.value, rank, int(row['sequence']), ordinal, int(row['price']), int(row['size'])))
            selected += 1
        source_report[dataset] = {'records': len(df), 'selected': selected, 'zeroQuantityExcluded': zero_quantity, 'allowedPublishers': sorted(allowed[dataset]),
                                  'excludedPublishers': sorted(unknown), 'sha256': cached[dataset]['sha256']}
        if unknown:
            raise ValueError(f'Unexpected publishers in {dataset}: {sorted(unknown)}; review before combining')
    if not records:
        raise ValueError('No usable trades')
    bars = aggregate(records)
    output = folder / DATASET / 'ohlcv-1m'
    output.mkdir(parents=True, exist_ok=True)
    parquet = output / 'combined.parquet'
    frame = pd.DataFrame(bars)
    frame['ts_event'] = pd.to_datetime(frame['ts_event'], unit='s', utc=True)
    frame['symbol'] = symbol
    frame.to_parquet(parquet, index=False)
    manifest = {'provider': 'databento', 'dataset': DATASET, 'schema': 'ohlcv-1m',
                'type': 'validated_price_download', 'validatedOHLCV': True, 'normalizedFile': parquet.relative_to(root).as_posix(),
                'checksums': {'normalized': sha(parquet)}, 'rowCount': len(frame),
                'normalizedBytes': parquet.stat().st_size,
                'symbols': [symbol], 'start': start.isoformat(), 'end': end.isoformat(),
                'sources': source_report, 'limitations': LIMITATIONS, 'coverage': 'unverified',
                'method': 'ts_event; ties ts_recv, dataset order, sequence, source record order; fixed point 1e-9'}
    write(output / 'combined.manifest.json', manifest)
    print(json.dumps({'bars': len(bars), 'selectedTrades': len(records), 'sources': source_report, 'limitations': LIMITATIONS}, indent=2))
    return report


if __name__ == '__main__':
    main()
