"""Persist reviewed chart overrides without changing provider data."""

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from enum import Enum
import hashlib
import json
from pathlib import Path
import threading

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / 'data/prices/chart-corrections.json'
LOCK = threading.Lock()


class CorrectionVersion(str, Enum):
    V0_0 = 'V0.0'
    V0_1 = 'V0.1'


LATEST_VERSION = CorrectionVersion.V0_1


def read_state():
    if not STORE.exists():
        return {'schemaVersion': 1, 'corrections': [], 'reviews': []}
    data = json.loads(STORE.read_text(encoding='utf-8'))
    if data.get('schemaVersion') != 1 or not isinstance(data.get('corrections'), list) or not isinstance(data.get('reviews', []), list):
        raise ValueError('Invalid corrections file')
    data.setdefault('reviews', [])
    return data


def read_corrections():
    return read_state()['corrections']


def chart_source(payload, index=None):
    symbol, date, source_id = (payload.get(key) for key in ('symbol', 'date', 'source'))
    if not all(isinstance(item, str) for item in (symbol, date, source_id)):
        raise ValueError('Invalid chart identity')
    if index is None:
        index = json.loads((ROOT / 'data/prices/index.json').read_text(encoding='utf-8'))
    sources = index.get('tickers', {}).get(symbol, {}).get(date, {}).get('sources', [])
    source = next((entry for entry in sources if entry['id'] == source_id), None)
    if source is None:
        raise ValueError('Unknown price source')
    chart_path = (ROOT / source['file']).resolve()
    if not chart_path.is_relative_to((ROOT / 'data/prices/tickers').resolve()):
        raise ValueError('Invalid source path')
    content = chart_path.read_bytes()
    chart = json.loads(content)
    if chart.get('symbol') != symbol or chart.get('date') != date or chart.get('dataset') != source['dataset']:
        raise ValueError('Price source does not match')
    return chart, hashlib.sha256(content).hexdigest()


def chart_key(item):
    return (item['symbol'], item['date'], item['source'])


def write_state(state):
    STORE.parent.mkdir(parents=True, exist_ok=True)
    temporary = STORE.with_suffix('.tmp')
    temporary.write_text(json.dumps(state, indent=2) + '\n', encoding='utf-8')
    temporary.replace(STORE)


def record_review(state, payload, fingerprint):
    identity = chart_key(payload)
    state['reviews'] = [item for item in state['reviews'] if chart_key(item) != identity]
    state['reviews'].append(dict(zip(('symbol', 'date', 'source'), identity), version=LATEST_VERSION.value,
                                 sourceSha256=fingerprint, reviewedAt=datetime.now(timezone.utc).isoformat()))
    state['reviews'].sort(key=chart_key)


def get_state():
    with LOCK:
        state = read_state()
    reviews = []
    index = json.loads((ROOT / 'data/prices/index.json').read_text(encoding='utf-8')) if state['reviews'] else None
    for item in state['reviews']:
        try:
            _, fingerprint = chart_source(item, index)
            valid = fingerprint == item.get('sourceSha256')
        except (OSError, ValueError, KeyError, TypeError):
            valid = False
        reviews.append({**item, 'sourceCurrent': valid})
    return {'corrections': state['corrections'], 'reviews': reviews, 'latestVersion': LATEST_VERSION.value,
            'initialVersion': CorrectionVersion.V0_0.value, 'versions': [version.value for version in CorrectionVersion]}


def stale_corrections(state, payload, chart):
    bars = {bar['time']: bar for bar in chart['bars']}
    for item in state['corrections']:
        if chart_key(item) != chart_key(payload):
            continue
        bar = bars.get(item['time'])
        if bar is None or item.get('original') != {key: str(bar[key]) for key in ('open', 'high', 'low', 'close')}:
            return True
    return False


def review_chart(payload):
    with LOCK:
        chart, fingerprint = chart_source(payload)
        state = read_state()
        if stale_corrections(state, payload, chart):
            raise ValueError('Previous corrections need review before updating the version')
        record_review(state, payload, fingerprint)
        write_state(state)


def save_correction(payload):
    timestamp = payload.get('time')
    if type(timestamp) is not int:
        raise ValueError('Invalid candle identity')
    with LOCK:
        chart, fingerprint = chart_source(payload)
        bar = next((item for item in chart['bars'] if item['time'] == timestamp), None)
        if bar is None:
            raise ValueError('Candle not found')
        key = lambda item: (*chart_key(item), item['time'])
        identity = (*chart_key(payload), timestamp)
        state = read_state()
        records = [item for item in state['corrections'] if key(item) != identity]
        if payload.get('restore') is not True:
            try:
                high, low = (Decimal(str(payload[field])) for field in ('high', 'low'))
                original = {field: str(bar[field]) for field in ('open', 'high', 'low', 'close')}
                if payload.get('original') != original:
                    raise ValueError('The source candle changed; reload before saving')
                if not high.is_finite() or not low.is_finite() or low <= 0 or high < low:
                    raise ValueError('Invalid candle high or low')
            except (InvalidOperation, KeyError) as exc:
                raise ValueError('Invalid candle prices') from exc
            records.append(dict(symbol=payload['symbol'], date=payload['date'], source=payload['source'], time=timestamp,
                                original=original, high=str(high), low=str(low)))
        state['corrections'] = sorted(records, key=key)
        if not stale_corrections(state, payload, chart):
            record_review(state, payload, fingerprint)
        write_state(state)
        return state['corrections']
