"""Build reusable estimated dollar volume from local minute charts."""

import argparse
import csv
from datetime import datetime
from decimal import Decimal, InvalidOperation
import hashlib
import json
import os
from pathlib import Path
import tempfile
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path('data/generated/metrics')
LEGACY_OUTPUT = Path('data/session-volume')
NY = ZoneInfo('America/New_York')
ALGORITHM = 'corrected-minute-close-times-volume-v2'


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()


def correction_hash(changes):
    return hashlib.sha256(encoded(changes)).hexdigest()


def selected_source(entry):
    sources = entry.get('sources', [])
    selected = [s for s in sources if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in sources if s.get('dataset') == 'XNAS.BASIC']
    return selected[0] if len(selected) == 1 else None


def calculate(chart, ticker, date, source, changes):
    try:
        if chart.get('symbol') != ticker or chart.get('date') != date or chart.get('dataset') != source['dataset'] or chart.get('interval') != '1m':
            raise ValueError('Chart identity mismatch')
        bars = chart['bars']
        if not bars:
            raise ValueError('No bars')
        raw = {bar['time']: bar for bar in bars}
        if len(raw) != len(bars):
            raise ValueError('Duplicate timestamp')
        for change in changes:
            bar = raw.get(change['time'])
            if not bar or change.get('original') != {key: str(bar[key]) for key in ('open', 'high', 'low', 'close')}:
                raise ValueError('Stale correction')
            low, high = Decimal(str(change['low'])), Decimal(str(change['high']))
            if not low.is_finite() or not high.is_finite() or low <= 0 or high < low:
                raise ValueError('Invalid correction')
        overrides = {change['time']: change for change in changes}
        total = Decimal(0)
        minutes = set()
        for bar in bars:
            local = datetime.fromtimestamp(bar['time'], NY)
            minute = local.hour * 60 + local.minute
            if local.date().isoformat() != date or minute in minutes:
                raise ValueError('Invalid session timestamp')
            minutes.add(minute)
            close = Decimal(str(bar['close']))
            volume = bar['volume']
            if not close.is_finite() or close <= 0 or type(volume) is not int or volume < 0:
                raise ValueError('Invalid price or volume')
            change = overrides.get(bar['time'])
            if change:
                close = max(Decimal(str(change['low'])), min(Decimal(str(change['high'])), close))
            total += close * volume
        return {'status': 'estimated', 'usd': str(total), 'bars': len(bars)}
    except (ValueError, KeyError, TypeError, InvalidOperation, OverflowError, OSError):
        return {'status': 'pending', 'usd': None}


def build(root=ROOT, check=False, symbol=None):
    index = json.loads((root / 'data/prices/index.json').read_text(encoding='utf-8'))['tickers']
    sessions_by_ticker = {ticker: dict(sessions) for ticker, sessions in index.items()}
    trades_file = root / 'data/trades.json'
    if trades_file.exists():
        for trade in json.loads(trades_file.read_text(encoding='utf-8')).get('trades', []):
            ticker, date = trade.get('symbol'), trade.get('date')
            if ticker and date:
                sessions_by_ticker.setdefault(ticker, {}).setdefault(date, {})
    spikes_file = root / 'data/spikes/events.csv'
    if spikes_file.exists():
        with spikes_file.open(encoding='utf-8-sig', newline='') as stream:
            for event in csv.DictReader(stream):
                ticker, date = event.get('Ticker'), event.get('Date')
                if ticker and date:
                    sessions_by_ticker.setdefault(ticker, {}).setdefault(date, {})
    correction_file = root / 'data/prices/chart-corrections.json'
    corrections = json.loads(correction_file.read_text(encoding='utf-8')).get('corrections', []) if correction_file.exists() else []
    by_session = {}
    for item in corrections:
        by_session.setdefault((item['symbol'], item['date'], item['source']), []).append(item)
    output = root / OUTPUT
    symbols = [symbol] if symbol else sorted(sessions_by_ticker)
    changed = 0
    for ticker in symbols:
        if not ticker or not ticker.isascii() or not all(c.isalnum() or c in '.-_' for c in ticker) or ticker in ('.', '..'):
            raise ValueError('Invalid ticker')
        target = output / f'{ticker}.json'
        try:
            previous_path = target if target.is_file() else root / LEGACY_OUTPUT / f'{ticker}.json'
            old = json.loads(previous_path.read_text(encoding='utf-8'))
            checksum = old.pop('contentSha256', None)
            if checksum != hashlib.sha256(encoded(old)).hexdigest() or old.get('algorithm') != ALGORITHM:
                old = {}
        except (OSError, ValueError, TypeError):
            old = {}
        sessions = {}
        for date, entry in sorted(sessions_by_ticker.get(ticker, {}).items()):
            source = selected_source(entry)
            changes = by_session.get((ticker, date, source['id']), []) if source else []
            signature = {'source': source, 'correctionsSha256': correction_hash(changes), 'chartSha256': None}
            content = None
            if source:
                path = (root / source['file']).resolve()
                if path.is_relative_to((root / 'data/prices/tickers').resolve()):
                    try:
                        content = path.read_bytes()
                        signature['chartSha256'] = hashlib.sha256(content).hexdigest()
                    except OSError:
                        pass
            previous = old.get('sessions', {}).get(date, {})
            if previous.get('inputs') == signature:
                sessions[date] = previous
                continue
            result = {'status': 'pending', 'usd': None}
            if content is not None:
                try:
                    result = calculate(json.loads(content), ticker, date, source, changes)
                except (ValueError, UnicodeError):
                    pass
            sessions[date] = {'inputs': signature, **result}
        data = {'schemaVersion': 1, 'algorithm': ALGORITHM, 'symbol': ticker, 'sessions': sessions}
        data['contentSha256'] = hashlib.sha256(encoded(data)).hexdigest()
        content = encoded(data) + b'\n'
        if not target.is_file() or target.read_bytes() != content:
            changed += 1
            if check:
                raise ValueError(f'Session volume stale or missing: {ticker}')
            output.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=output, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(content)
            try:
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
    if symbol is None and output.is_dir():
        for path in output.glob('*.json'):
            if path.stem not in sessions_by_ticker:
                changed += 1
                if check:
                    raise ValueError(f'Obsolete session volume: {path.stem}')
                path.unlink()
    return {'tickers': len(symbols), 'changed': changed}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--ticker')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build(check=args.check, symbol=args.ticker)))
