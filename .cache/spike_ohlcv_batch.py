import csv
import json
import os
import sys
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / 'scripts'), str(root / '.cache/python-deps')]
import databento as db
import update_prices
from update_pipeline import NY, digest, stamp

log_path = root / '.cache/spike-ohlcv-batch.jsonl'
spent = Decimal('0.297821223736')
completed = set()
if log_path.exists():
    for line in log_path.read_text(encoding='utf-8').splitlines():
        record = json.loads(line)
        if record['event'] == 'reserved':
            spent += Decimal(record['cost'])
        if record['event'] == 'result' and record['status'] in ('downloaded', 'already_downloaded', 'no_records_returned_not_assumed_complete'):
            completed.update((record['day'], symbol) for symbol in record['symbols'])

index = json.loads((root / 'data/prices/index.json').read_text(encoding='utf-8'))['tickers']
trades = json.loads((root / 'data/trades.json').read_text(encoding='utf-8'))['trades']
trade_keys = {(t['date'], t['symbol']) for t in trades if t['date'] != '2026-12-04'}
def covered(day, symbol):
    if (day, symbol) in completed or (day, symbol) == ('2026-08-13', 'FGI'):
        return True
    sources = index.get(symbol, {}).get(day, {}).get('sources', [])
    return any(s['dataset'] in ('XNAS.BASIC', 'DIRECT.BASIC3') and s.get('barCount', 0) and (root / s['file']).is_file() for s in sources)

with (root / 'data/spikes/events.csv').open(encoding='utf-8-sig', newline='') as stream:
    spike_keys = {(e['Date'], e['Ticker']) for e in csv.DictReader(stream) if e['Date'] != '2026-12-04'}

manifests = []
for path in [*(root / 'data/prices/manifests').glob('*.json'), *(root / 'data/prices/tickers').rglob('*.manifest.json')]:
    m = json.loads(path.read_text(encoding='utf-8'))
    if m.get('type') == 'validated_price_download' and m.get('validatedOHLCV') and m.get('dataset') == 'XNAS.BASIC' and m.get('schema') == 'ohlcv-1m':
        manifests.append(m)

def cached_windows(base, job):
    windows = [(stamp(job['start']), stamp(job['end']))]
    for m in manifests:
        if not set(job['symbols']) <= set(m.get('symbols', [])):
            continue
        p = (base / m.get('normalizedFile', '')).resolve()
        if not p.is_relative_to((base / 'data/prices').resolve()) or not p.is_file():
            continue
        if p.stat().st_size != m.get('normalizedBytes'):
            raise ValueError('Cached price file size mismatch')
        lower, upper = stamp(m['start']), stamp(m['end'])
        new = []
        for start, end in windows:
            if upper <= start or lower >= end:
                new.append((start, end))
            else:
                if lower > start: new.append((start, lower))
                if upper < end: new.append((upper, end))
        windows = new
    return windows
update_prices.uncovered_price_windows = cached_windows

groups = []
for name, keys in [('trade', trade_keys), ('spike', spike_keys - trade_keys)]:
    by_day = defaultdict(list)
    for day, symbol in keys:
        if not covered(day, symbol): by_day[day].append(symbol)
    for day in sorted(by_day, reverse=True):
        symbols = sorted(set(by_day[day]))
        groups.extend((name, day, symbols[i:i + 20]) for i in range(0, len(symbols), 20))

client = db.Historical(os.environ['DATABENTO_API_KEY'])
def log(row):
    with log_path.open('a', encoding='utf-8') as out:
        out.write(json.dumps(row, default=str) + '\n')
        out.flush()

def process(kind, day, symbols):
    global spent
    session = date.fromisoformat(day)
    start = datetime.combine(session, time.min, tzinfo=NY)
    end = datetime.combine(session + timedelta(days=1), time.min, tzinfo=NY)
    fields = {'domain': 'prices', 'symbols': symbols, 'start': start.isoformat(), 'end': end.isoformat(), 'dataset': 'XNAS.BASIC', 'schema': 'ohlcv-1m', 'windowBasis': 'calendar_days'}
    fingerprint = digest(fields)
    job = {'id': 'prices-' + fingerprint[:20], 'fingerprint': fingerprint, **fields}
    remaining = Decimal('2') - spent
    try:
        quote = update_prices.price_download(root, job, float(remaining), client=client)
        cost = Decimal(str(quote.get('estimatedCostUsd', 0)))
        if quote['status'] == 'quote_only' and quote.get('recordCount', 0):
            log({'event': 'reserved', 'day': day, 'symbols': symbols, 'cost': str(cost)})
            spent += cost
            result = update_prices.price_download(root, job, float(cost), execute=True, client=client)
        else:
            result = quote
        status = result['status']
        log({'event': 'result', 'kind': kind, 'day': day, 'symbols': symbols, 'status': status, 'result': result})
        print(json.dumps({'kind': kind, 'day': day, 'symbols': len(symbols), 'status': status, 'spentReservedUsd': str(spent)}), flush=True)
        if status in ('cost_budget_exceeded', 'record_budget_exceeded') and len(symbols) > 1:
            mid = len(symbols) // 2
            process(kind, day, symbols[:mid]); process(kind, day, symbols[mid:])
    except Exception as exc:
        log({'event': 'error', 'kind': kind, 'day': day, 'symbols': symbols, 'error': str(exc)[:500]})
        print(json.dumps({'day': day, 'symbols': symbols, 'error': str(exc)[:200]}), flush=True)
        if len(symbols) > 1 and spent == Decimal('2') - remaining:
            mid = len(symbols) // 2
            process(kind, day, symbols[:mid]); process(kind, day, symbols[mid:])

print(json.dumps({'groups': len(groups), 'remainingUsd': str(Decimal('2') - spent)}), flush=True)
for group in groups:
    process(*group)
