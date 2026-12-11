"""Build incremental per-ticker minute studies from local reviewed inputs."""

import argparse
import csv
from datetime import datetime
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import re
import os
import tempfile
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
NY = ZoneInfo('America/New_York')
OUTPUT = Path('data/studies/precalculated/movement')
VOLUME_PROFILE_OUTPUT = Path('data/studies/precalculated/volume_profile')
# Change this version when the calculation or its input semantics change.
ALGORITHM_VERSION = 'movement-study-v11-absolute-price-200-bin-profile-zero-origin'
VOLUME_PROFILE_BINS = 200


def encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def safe_symbol(symbol):
    if not isinstance(symbol, str) or not re.fullmatch(r'[A-Z0-9][A-Z0-9._-]{0,23}', symbol):
        raise ValueError('Invalid ticker')
    return symbol


def valid_price(value):
    try:
        result = Decimal(str(value))
        return result if result.is_finite() and result > 0 else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def load_inputs(root):
    index = read_json(root / 'data/prices/index.json')
    trades = read_json(root / 'data/trades.json')['trades']
    dates_by_symbol = {}
    for trade in trades:
        if trade.get('symbol'):
            dates_by_symbol.setdefault(trade['symbol'], set()).add(datetime.fromisoformat(trade['opened'].replace('Z', '+00:00')).astimezone(NY).date().isoformat())
    source = root / 'data/spikes/events.csv'
    if source.is_file():
        with source.open(encoding='utf-8-sig', newline='') as stream:
            for row in csv.DictReader(stream):
                if row.get('Ticker'):
                    dates_by_symbol.setdefault(row['Ticker'], set()).add(row['Date'])
    correction_path = root / 'data/prices/chart-corrections.json'
    corrections = read_json(correction_path).get('corrections', []) if correction_path.exists() else []
    return index, dates_by_symbol, corrections


def prepare(root, symbol, inputs=None):
    symbol = safe_symbol(symbol)
    index, dates_by_symbol, all_corrections = inputs if inputs is not None else load_inputs(root)
    dates = dates_by_symbol.get(symbol, set())
    corrections = sorted((item for item in all_corrections if item.get('symbol') == symbol), key=lambda item: (item['date'], item['source'], item['time']))
    sessions = []
    for date in sorted(dates):
        candidates = index.get('tickers', {}).get(symbol, {}).get(date, {}).get('sources', [])
        detailed = [item for item in candidates if item.get('dataset') == 'DIRECT.BASIC3']
        selected = detailed or [item for item in candidates if item.get('dataset') == 'XNAS.BASIC']
        if len(selected) > 1:
            raise ValueError(f'Ambiguous price sources for {symbol} {date}')
        item = {'date': date, 'source': selected[0] if selected else None}
        if selected:
            chart_path = (root / selected[0]['file']).resolve()
            if not chart_path.is_relative_to((root / 'data/prices/tickers').resolve()):
                raise ValueError('Invalid price chart path')
            item['sha256'] = hashlib.sha256(chart_path.read_bytes()).hexdigest() if chart_path.is_file() else None
        sessions.append(item)
    signature = hashlib.sha256(encoded({'algorithm': ALGORITHM_VERSION,
                                         'symbol': symbol, 'sessions': sessions, 'corrections': corrections})).hexdigest()
    return sessions, corrections, signature


def calculate(root, symbol, sessions, corrections, signature):
    per_minute = {}
    missing_chart = []
    stale = []
    included = 0
    movements = []
    volume_bars = []
    for item in sessions:
        date, source = item['date'], item['source']
        if not source or not item.get('sha256'):
            missing_chart.append(date)
            continue
        chart = read_json(root / source['file'])
        if chart.get('symbol') != symbol or chart.get('date') != date or chart.get('dataset') != source['dataset'] or chart.get('interval') != '1m':
            raise ValueError(f'Invalid price chart for {symbol} {date}')
        overrides = {entry['time']: entry for entry in corrections if entry['date'] == date and entry['source'] == source['id']}
        seen = set()
        session_values = {}
        midpoint_values = {}
        reference = None
        for bar in sorted(chart['bars'], key=lambda item: item['time']):
            seen.add(bar['time'])
            close = valid_price(bar['close'])
            opening = valid_price(bar.get('open'))
            high, low = valid_price(bar.get('high')), valid_price(bar.get('low'))
            override = overrides.get(bar['time'])
            if override:
                original = {key: str(bar[key]) for key in ('open', 'high', 'low', 'close')}
                corrected_high, corrected_low = valid_price(override.get('high')), valid_price(override.get('low'))
                if override.get('original') != original or corrected_high is None or corrected_low is None or corrected_high < corrected_low:
                    stale.append(f"{date}:{bar['time']}")
                else:
                    high, low = corrected_high, corrected_low
                    if opening is not None:
                        opening = max(low, min(high, opening))
                    if close is not None:
                        close = max(low, min(high, close))
            if reference is None and len(seen) == 1:
                reference = opening
            if close is None:
                continue
            local = datetime.fromtimestamp(bar['time'], NY)
            if local.date().isoformat() != date:
                raise ValueError('Chart timestamp does not match session date')
            minute = local.hour * 60 + local.minute
            if minute in session_values:
                raise ValueError('Duplicate local minute in chart')
            session_values[minute] = close
            if high is not None and low is not None and high >= low:
                midpoint_values[minute] = (high + low) / 2
                try:
                    volume = Decimal(str(bar.get('volume')))
                except (InvalidOperation, ValueError, TypeError):
                    volume = None
                if volume is not None and volume.is_finite() and volume >= 0:
                    volume_bars.append((low, high, volume))
        known = sorted(session_values)
        if not known or reference is None:
            missing_chart.append(date)
            continue
        movements.append({'date': date, 'dataset': source['dataset'], 'points': [[minute, str((value / reference - 1) * 100)] for minute, value in sorted(midpoint_values.items())]})
        session_values = {minute: (close / reference - 1) * 100 for minute, close in session_values.items()}
        for index, minute in enumerate(known):
            per_minute.setdefault(minute, []).append((session_values[minute], False))
            if index + 1 == len(known):
                continue
            following = known[index + 1]
            for missing in range(minute + 1, following):
                fraction = Decimal(missing - minute) / Decimal(following - minute)
                interpolated = session_values[minute] + (session_values[following] - session_values[minute]) * fraction
                per_minute.setdefault(missing, []).append((interpolated, True))
        stale.extend(f'{date}:{time}' for time in overrides if time not in seen)
        included += 1
    rows = []
    for minute, observations in sorted(per_minute.items()):
        values = sorted(value for value, _ in observations)
        estimated = sum(interpolated for _, interpolated in observations)
        middle = len(values) // 2
        median = values[middle] if len(values) % 2 else (values[middle - 1] + values[middle]) / 2
        rows.append({'minute': minute, 'mean': str(sum(values) / len(values)), 'median': str(median), 'count': len(values), 'interpolated': estimated})
    profile = []
    if volume_bars:
        price_low = Decimal(0)
        price_high = max(high for _, high, _ in volume_bars)
        span = price_high - price_low
        width = span / VOLUME_PROFILE_BINS if span > 0 else Decimal(0)
        volumes = [Decimal(0) for _ in range(VOLUME_PROFILE_BINS)]
        for low, high, volume in volume_bars:
            if high <= low or width <= 0:
                level = min(VOLUME_PROFILE_BINS - 1, max(0, int((low - price_low) / width) if width else 0))
                volumes[level] += volume
                continue
            first_level = max(0, min(VOLUME_PROFILE_BINS - 1, int((low - price_low) / width)))
            last_level = max(0, min(VOLUME_PROFILE_BINS - 1, int((high - price_low) / width)))
            for level in range(first_level, last_level + 1):
                bin_low = price_low + width * level
                bin_high = price_high if level == VOLUME_PROFILE_BINS - 1 else bin_low + width
                overlap = max(Decimal(0), min(high, bin_high) - max(low, bin_low))
                if overlap > 0:
                    volumes[level] += volume * overlap / (high - low)
        profile = [{'low': str(price_low + width * level),
                    'high': str(price_high if level == VOLUME_PROFILE_BINS - 1 else price_low + width * (level + 1)),
                    'price': str((price_low + price_high) / 2 if width == 0 else price_low + width * (Decimal(level) + Decimal('0.5'))),
                    'volume': str(volumes[level])} for level in range(VOLUME_PROFILE_BINS)]
    return {'schemaVersion': 1, 'symbol': symbol, 'fingerprint': signature, 'unit': 'percent',
            'reference': 'first_corrected_chart_open', 'sessions': len(sessions), 'includedSessions': included,
            'missingCharts': missing_chart, 'staleCorrections': stale, 'minutes': rows, 'movements': movements,
            'volumeProfile': {'binCount': VOLUME_PROFILE_BINS, 'method': 'cumulative_volume_allocated_by_price_overlap',
                              'priceLow': '0',
                              'priceHigh': str(max((high for _, high, _ in volume_bars), default=0)), 'levels': profile}}


def valid_study(data, symbol, signature):
    if not isinstance(data, dict) or data.get('fingerprint') != signature or data.get('symbol') != symbol or data.get('schemaVersion') != 1:
        return False
    recorded = data.get('contentSha256')
    return isinstance(recorded, str) and hashlib.sha256(encoded({key: value for key, value in data.items() if key != 'contentSha256'})).hexdigest() == recorded


def cached_study(root, symbol):
    symbol = safe_symbol(symbol)
    path = root / OUTPUT / f'{symbol}.json'
    try:
        data = read_json(path)
        fingerprint = data.get('fingerprint') if isinstance(data, dict) else None
        if isinstance(fingerprint, str) and valid_study(data, symbol, fingerprint):
            return {'status': 'unverified', 'symbol': symbol, 'study': data}
    except (OSError, ValueError, TypeError):
        pass
    return {'status': 'missing', 'symbol': symbol}


def status(root, symbol):
    sessions, corrections, signature = prepare(root, symbol)
    path = root / OUTPUT / f'{safe_symbol(symbol)}.json'
    if not path.is_file():
        return {'status': 'missing', 'symbol': symbol}
    try:
        data = read_json(path)
    except (OSError, ValueError):
        return {'status': 'stale', 'symbol': symbol}
    if not valid_study(data, symbol, signature):
        return {'status': 'stale', 'symbol': symbol}
    return {'status': 'current', 'symbol': symbol, 'study': data}


def build_ticker(root, symbol, check=False, inputs=None):
    sessions, corrections, signature = prepare(root, symbol, inputs)
    path = root / OUTPUT / f'{safe_symbol(symbol)}.json'
    volume_path = root / VOLUME_PROFILE_OUTPUT / f'{safe_symbol(symbol)}.json'
    def read_current(target):
        try:
            current = read_json(target)
        except (OSError, ValueError):
            return None
        return current if valid_study(current, symbol, signature) else None
    current = read_current(path)
    current_volume = read_current(volume_path)
    if current and current_volume:
        return False
    if check:
        raise ValueError(f'Study stale or missing: {symbol}')
    data = calculate(root, symbol, sessions, corrections, signature)
    volume_payload = {'schemaVersion': 1, 'symbol': symbol, 'fingerprint': signature,
                      'volumeProfile': data.pop('volumeProfile')}
    for target, payload in ((path, data), (volume_path, volume_payload)):
        payload['contentSha256'] = hashlib.sha256(encoded(payload)).hexdigest()
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, suffix='.tmp', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(encoded(payload) + b'\n')
        try:
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
    return True


def build(root=ROOT, symbol=None, check=False):
    inputs = load_inputs(root)
    index = inputs[0]
    symbols = [safe_symbol(symbol)] if symbol else sorted(index.get('tickers', {}))
    return {'tickers': len(symbols), 'changed': sum(build_ticker(root, ticker, check, inputs) for ticker in symbols)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--ticker')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build(symbol=args.ticker, check=args.check)))
