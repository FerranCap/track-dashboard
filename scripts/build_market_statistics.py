"""Build local, reproducible spike-session statistics from corrected minute charts."""
import argparse
import csv
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
import hashlib
import json
from pathlib import Path
from statistics import mean, median
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path('data/studies/statistics')
NY = ZoneInfo('America/New_York')
VERSION = 'spike-statistics-v3-first-open'


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True) + '\n').encode()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def metrics(chart, date, symbol, source, changes, previous):
    if chart.get('symbol') != symbol or chart.get('date') != date or chart.get('dataset') != source['dataset'] or chart.get('interval') != '1m':
        raise ValueError('Chart identity mismatch')
    bars = chart['bars']
    raw = {bar['time']: bar for bar in bars}
    if len(raw) != len(bars):
        raise ValueError('Duplicate timestamps')
    overrides = {}
    for change in changes:
        bar = raw.get(change['time'])
        if not bar or change.get('original') != {k: str(bar[k]) for k in ('open', 'high', 'low', 'close')}:
            raise ValueError('Stale correction')
        low, high = Decimal(str(change['low'])), Decimal(str(change['high']))
        if not low.is_finite() or not high.is_finite() or low <= 0 or high < low:
            raise ValueError('Invalid correction')
        overrides[change['time']] = (low, high)
    minutes = {}
    for bar in bars:
        local = datetime.fromtimestamp(bar['time'], NY)
        minute = local.hour * 60 + local.minute
        if local.date().isoformat() != date or minute in minutes:
            raise ValueError('Invalid session timestamp')
        values = {k: Decimal(str(bar[k])) for k in ('open', 'high', 'low', 'close')}
        if (any(not v.is_finite() or v <= 0 for v in values.values()) or values['high'] < values['low']
                or not values['low'] <= values['open'] <= values['high']
                or not values['low'] <= values['close'] <= values['high']):
            raise ValueError('Invalid price')
        if bar['time'] in overrides:
            low, high = overrides[bar['time']]
            values['low'], values['high'] = low, high
            values['open'] = max(low, min(high, values['open']))
            values['close'] = max(low, min(high, values['close']))
        minutes[minute] = values
    pm = [bar['high'] for minute, bar in minutes.items() if 240 <= minute < 570]
    regular = [(minute, bar) for minute, bar in minutes.items() if 570 <= minute < 960]
    def pct(a, b):
        return float((a / b - 1) * 100) if a is not None and b is not None and b > 0 else None
    pm_high = max(pm) if pm else None
    opening = minutes.get(570, {}).get('open')
    closing = minutes.get(959, {}).get('close')
    high = max((bar['high'] for _, bar in regular), default=None)
    result = {'premarketExtension': pct(pm_high, previous), 'closeChange': pct(closing, previous),
              'closeFromPremarketHigh': pct(closing, pm_high), 'highFromOpen': pct(high, opening),
              'closeFromHigh': pct(closing, high), 'breakPremarketHigh': (high > pm_high) if high is not None and pm_high is not None else None,
              'abovePreviousClose': closing > previous if closing is not None and previous is not None else None,
              'regularHighMinute': min((minute for minute, bar in regular if bar['high'] == high), default=None)}
    for n in (5, 15, 30, 60):
        result[f'after{n}'] = pct(minutes.get(570 + n - 1, {}).get('close'), opening)
    return result


def summary(rows):
    keys = ('premarketExtension', 'closeChange', 'closeFromPremarketHigh', 'highFromOpen', 'closeFromHigh', 'after5', 'after15', 'after30', 'after60')
    out = {'sessions': len(rows)}
    for key in keys:
        vals = [r['metrics'][key] for r in rows if r.get('metrics') and r['metrics'].get(key) is not None]
        out[key] = {'count': len(vals), 'median': median(vals) if vals else None, 'mean': mean(vals) if vals else None}
    for key in ('breakPremarketHigh', 'abovePreviousClose'):
        vals = [r['metrics'][key] for r in rows if r.get('metrics') and r['metrics'].get(key) is not None]
        out[key] = {'count': len(vals), 'percent': 100 * sum(vals) / len(vals) if vals else None}
    return out


def daily_movement(chart, date, changes, previous):
    """Return corrected close changes, interpolating only inside observed bars."""
    overrides = {change['time']: change for change in changes}
    values = {}
    for bar in chart['bars']:
        local = datetime.fromtimestamp(bar['time'], NY)
        if local.date().isoformat() != date:
            raise ValueError('Invalid session timestamp')
        close = Decimal(str(bar['close']))
        if not close.is_finite() or close <= 0:
            raise ValueError('Invalid price')
        change = overrides.get(bar['time'])
        if change:
            if change.get('original') != {k: str(bar[k]) for k in ('open', 'high', 'low', 'close')}:
                raise ValueError('Stale correction')
            close = max(Decimal(str(change['low'])), min(Decimal(str(change['high'])), close))
        minute = local.hour * 60 + local.minute
        if minute in values:
            raise ValueError('Duplicate minute')
        values[minute] = (close / previous - 1) * 100
    result = {}
    known = sorted(values)
    for index, minute in enumerate(known):
        result[minute] = (values[minute], False)
        if index + 1 < len(known):
            following = known[index + 1]
            for missing in range(minute + 1, following):
                fraction = Decimal(missing - minute) / Decimal(following - minute)
                result[missing] = (values[minute] + (values[following] - values[minute]) * fraction, True)
    return result


def build(root=ROOT, check=False):
    output = root / OUTPUT
    index = read(root / 'data/prices/index.json')['tickers']
    correction_path = root / 'data/prices/chart-corrections.json'
    corrections = read(correction_path).get('corrections', []) if correction_path.is_file() else []
    by_session = defaultdict(list)
    for c in corrections:
        by_session[(c['symbol'], c['date'], c['source'])].append(c)
    event_path = root / 'data/spikes/events.csv'
    events = []
    if event_path.is_file():
        with event_path.open(encoding='utf-8-sig', newline='') as stream:
            events = list(csv.DictReader(stream))
    old_path = output / 'sessions.json'
    old = read(old_path) if old_path.is_file() else {}
    valid_cache = old.get('contentSha256') == hashlib.sha256(encode(old.get('sessions', []))).hexdigest()
    cache = {f"{r['symbol']}:{r['date']}": r for r in old.get('sessions', [])} if valid_cache and old.get('algorithm') == VERSION else {}
    rows = []
    for event in events:
        symbol, date = event['Ticker'], event['Date']
        sources = index.get(symbol, {}).get(date, {}).get('sources', [])
        selected = [s for s in sources if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in sources if s.get('dataset') == 'XNAS.BASIC']
        source = selected[0] if len(selected) == 1 else None
        content = None
        if source:
            path = (root / source['file']).resolve()
            if path.is_relative_to((root / 'data/prices/tickers').resolve()) and path.is_file():
                content = path.read_bytes()
        changes = by_session.get((symbol, date, source['id']), []) if source else []
        previous_raw = event.get('Previous_Close', '')
        signature = hashlib.sha256(encode([VERSION, source, previous_raw, changes, hashlib.sha256(content).hexdigest() if content else None])).hexdigest()
        key = f'{symbol}:{date}'
        prior = cache.get(key, {})
        if prior.get('fingerprint') == signature:
            rows.append(prior)
            continue
        row = {'symbol': symbol, 'date': date, 'fingerprint': signature, 'dataset': source['dataset'] if source else None, 'metrics': None, 'status': 'missing_chart'}
        if content:
            try:
                previous = Decimal(previous_raw)
                if not previous.is_finite() or previous <= 0:
                    raise ValueError('Invalid previous close')
                row['metrics'] = metrics(json.loads(content), date, symbol, source, changes, previous)
                row['status'] = 'available'
            except (ValueError, KeyError, TypeError, ArithmeticError, OverflowError):
                row['status'] = 'invalid_input'
        rows.append(row)
    rows.sort(key=lambda r: (r['date'], r['symbol']))
    weekly, monthly = defaultdict(list), defaultdict(list)
    for row in rows:
        date = datetime.strptime(row['date'], '%Y-%m-%d').date()
        weekly[(date - timedelta(days=date.weekday())).isoformat()].append(row)
        monthly[row['date'][:7]].append(row)
    bands = [('40%+', 40, None), ('20-40%', 20, 40), ('40-80%', 40, 80), ('80-150%', 80, 150), ('150%+', 150, None)]
    grouped = []
    for label, low, high in bands:
        subset = [r for r in rows if r['metrics'] and r['metrics']['premarketExtension'] is not None and r['metrics']['premarketExtension'] >= low and (high is None or r['metrics']['premarketExtension'] < high)]
        grouped.append({'label': label, **summary(subset)})
    recent_dates = sorted({row['date'] for row in rows})[-7:]
    recent = []
    for date in recent_dates:
        date_rows = [row for row in rows if row['date'] == date]
        points = defaultdict(list)
        included = 0
        movements = []
        for row in date_rows:
            symbol = row['symbol']
            sources = index.get(symbol, {}).get(date, {}).get('sources', [])
            selected = [s for s in sources if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in sources if s.get('dataset') == 'XNAS.BASIC']
            try:
                if len(selected) != 1:
                    raise ValueError('Missing or ambiguous source')
                source = selected[0]
                path = (root / source['file']).resolve()
                if not path.is_relative_to((root / 'data/prices/tickers').resolve()):
                    raise ValueError('Invalid chart path')
                chart = read(path)
                changes = by_session.get((symbol, date, source['id']), [])
                metrics(chart, date, symbol, source, changes, Decimal(1))
                first = min(chart['bars'], key=lambda bar: bar['time'])
                reference = Decimal(str(first['open']))
                first_change = next((change for change in changes if change['time'] == first['time']), None)
                if first_change:
                    reference = max(Decimal(str(first_change['low'])), min(Decimal(str(first_change['high'])), reference))
                series = daily_movement(chart, date, changes, reference)
                if not series:
                    continue
                normalized = series
                for minute, value in normalized.items():
                    points[minute].append(value)
                movements.append({'symbol': symbol, 'dataset': source['dataset'],
                                  'points': [[minute, float(value)] for minute, (value, estimated)
                                             in sorted(normalized.items()) if not estimated]})
                included += 1
            except (OSError, ValueError, KeyError, TypeError, ArithmeticError, IndexError, OverflowError):
                continue
        recent.append({'date': date, 'sessions': len(date_rows), 'included': included,
                       'movements': movements,
                       'points': [{'minute': minute, 'mean': float(sum(v for v, _ in vals) / len(vals)),
                                   'median': float(median(v for v, _ in vals)),
                                   'count': len(vals), 'interpolated': sum(estimated for _, estimated in vals)}
                                  for minute, vals in sorted(points.items())]})
    payloads = {
        'sessions.json': {'schemaVersion': 1, 'algorithm': VERSION, 'contentSha256': hashlib.sha256(encode(rows)).hexdigest(), 'sessions': rows},
        'summaries.json': {'schemaVersion': 1, 'algorithm': VERSION, 'coverage': {'sessions': len(rows), 'available': sum(r['status'] == 'available' for r in rows), 'pending': sum(r['status'] != 'available' for r in rows)}, 'recentMovements': recent, 'weekly': [{'period': k, **summary(v)} for k, v in sorted(weekly.items())], 'monthly': [{'period': k, **summary(v)} for k, v in sorted(monthly.items())], 'bands': grouped},
    }
    changed = []
    for name, value in payloads.items():
        path = output / name
        content = encode(value)
        if not path.is_file() or path.read_bytes() != content:
            changed.append(name)
            if not check:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
    if check and changed:
        raise ValueError('Statistics stale: ' + ', '.join(changed))
    return {'sessions': len(rows), 'changed': changed}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build(check=args.check)))
