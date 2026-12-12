"""Build minute movement studies weighted by traded USD volume."""

import argparse
from datetime import datetime
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import tempfile
from zoneinfo import ZoneInfo

from build_price_studies import encoded, load_inputs, read_json, safe_symbol, valid_price

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path('data/studies/precalculated/volume_weighted_movement')
NY = ZoneInfo('America/New_York')
ALGORITHM = 'linear-mean-quadratic-median-session-rank-v5'
MIN_WEIGHT_COVERAGE = Decimal('0.25')


def build_ticker(root, symbol, check=False):
    symbol = safe_symbol(symbol)
    index, dates_by_symbol, all_corrections = load_inputs(root)
    dates = dates_by_symbol.get(symbol, set())
    corrections = sorted((item for item in all_corrections if item.get('symbol') == symbol),
                         key=lambda item: (item['date'], item['source'], item['time']))
    sources = []
    for date in sorted(dates):
        candidates = index.get('tickers', {}).get(symbol, {}).get(date, {}).get('sources', [])
        detailed = [item for item in candidates if item.get('dataset') == 'DIRECT.BASIC3']
        selected = detailed or [item for item in candidates if item.get('dataset') == 'XNAS.BASIC']
        if len(selected) > 1:
            raise ValueError(f'Ambiguous price sources for {symbol} {date}')
        source = selected[0] if selected else None
        digest = None
        if source:
            chart_path = (root / source['file']).resolve()
            if not chart_path.is_relative_to((root / 'data/prices/tickers').resolve()):
                raise ValueError('Invalid price chart path')
            if chart_path.is_file():
                digest = hashlib.sha256(chart_path.read_bytes()).hexdigest()
        sources.append({'date': date, 'source': source, 'sha256': digest})
    fingerprint = hashlib.sha256(encoded({'algorithm': ALGORITHM, 'symbol': symbol,
                                           'sessions': sources, 'corrections': corrections})).hexdigest()
    session_observations = []
    missing = []
    stale = []
    included = 0
    for session in sources:
        date, source = session['date'], session['source']
        if not source or not session['sha256']:
            missing.append(date)
            continue
        chart = read_json(root / source['file'])
        if chart.get('symbol') != symbol or chart.get('date') != date or chart.get('dataset') != source['dataset'] or chart.get('interval') != '1m':
            raise ValueError(f'Invalid price chart for {symbol} {date}')
        overrides = {entry['time']: entry for entry in corrections
                     if entry['date'] == date and entry['source'] == source['id']}
        bars = sorted(chart['bars'], key=lambda bar: bar['time'])
        if not bars:
            missing.append(date)
            continue
        reference = None
        seen = set()
        session_values = {}
        session_usd_volume = Decimal(0)
        seen_minutes = set()
        for bar in bars:
            timestamp = bar['time']
            seen.add(timestamp)
            close = valid_price(bar.get('close'))
            opening = valid_price(bar.get('open'))
            high, low = valid_price(bar.get('high')), valid_price(bar.get('low'))
            override = overrides.get(timestamp)
            if override:
                original = {key: str(bar[key]) for key in ('open', 'high', 'low', 'close')}
                corrected_high, corrected_low = valid_price(override.get('high')), valid_price(override.get('low'))
                if override.get('original') != original or corrected_high is None or corrected_low is None or corrected_high > corrected_low:
                    stale.append(f'{date}:{timestamp}')
                else:
                    high, low = corrected_high, corrected_low
                    if opening is not None:
                        opening = max(low, min(high, opening))
                    if close is not None:
                        close = max(low, min(high, close))
            if timestamp == bars[0]['time']:
                reference = opening
            local = datetime.fromtimestamp(timestamp, NY)
            if local.date().isoformat() != date:
                raise ValueError('Chart timestamp does not match session date')
            if reference is None:
                continue
            minute = local.hour * 60 + local.minute
            if minute in seen_minutes:
                raise ValueError('Duplicate local minute in chart')
            seen_minutes.add(minute)
            if close is not None:
                session_values[minute] = (close / reference - 1) * 100
            try:
                volume = Decimal(str(bar.get('volume')))
            except (InvalidOperation, ValueError, TypeError):
                continue
            if close is None or volume < 0 or not volume.is_finite():
                continue
            usd_weight = close * volume
            if usd_weight <= 0:
                continue
            session_usd_volume += usd_weight
        stale.extend(f'{date}:{timestamp}' for timestamp in overrides if timestamp not in seen)
        if reference is None:
            missing.append(date)
        elif session_values:
            included += 1
            session_observations.append({'date': date, 'usdVolume': session_usd_volume,
                                         'values': session_values})
        else:
            missing.append(date)

    ranked_sessions = sorted(session_observations, key=lambda session: (session['usdVolume'], session['date']))
    session_weights = {}
    for start in range(len(ranked_sessions)):
        session = ranked_sessions[start]
        end = start + 1
        while end < len(ranked_sessions) and ranked_sessions[end]['usdVolume'] == session['usdVolume']:
            end += 1
        rank_twice = start + end - 1
        mean_weight = Decimal(1) if len(ranked_sessions) < 2 else Decimal(rank_twice) / Decimal(2 * (len(ranked_sessions) - 1))
        median_weight = mean_weight * mean_weight
        for tied in ranked_sessions[start:end]:
            session_weights[tied['date']] = {'mean': mean_weight, 'median': median_weight}

    observations = {}
    for session in session_observations:
        weights = session_weights[session['date']]
        known = sorted(session['values'])
        for index, minute in enumerate(known):
            value = session['values'][minute]
            observations.setdefault(minute, []).append((value, weights['mean'], weights['median'], session['date'], False))
            if index + 1 == len(known):
                continue
            following = known[index + 1]
            for missing_minute in range(minute + 1, following):
                fraction = Decimal(missing_minute - minute) / Decimal(following - minute)
                interpolated = value + (session['values'][following] - value) * fraction
                observations.setdefault(missing_minute, []).append((interpolated, weights['mean'], weights['median'], session['date'], True))

    minutes = []
    total_mean_weight = sum((weights['mean'] for weights in session_weights.values()), Decimal(0))
    total_median_weight = sum((weights['median'] for weights in session_weights.values()), Decimal(0))
    for minute, values in sorted(observations.items()):
        mean_rows = sorted((item for item in values if item[1] > 0), key=lambda item: (item[0], item[3]))
        median_rows = sorted((item for item in values if item[2] > 0), key=lambda item: (item[0], item[3]))
        mean_weight_total = sum((weight for _, weight, _, _, _ in mean_rows), Decimal(0))
        median_weight_total = sum((weight for _, _, weight, _, _ in median_rows), Decimal(0))
        mean_coverage = mean_weight_total / total_mean_weight if total_mean_weight else Decimal(0)
        median_coverage = median_weight_total / total_median_weight if total_median_weight else Decimal(0)
        mean_valid = len(mean_rows) >= 2 and mean_coverage >= MIN_WEIGHT_COVERAGE
        median_valid = len(median_rows) >= 2 and median_coverage >= MIN_WEIGHT_COVERAGE
        if not mean_valid and not median_valid:
            continue
        weighted_mean = None
        if mean_valid:
            weighted_mean = sum((value * weight for value, weight, _, _, _ in mean_rows), Decimal(0)) / mean_weight_total
        weighted_median = None
        if median_valid:
            halfway = median_weight_total / 2
            cumulative = Decimal(0)
            weighted_median = median_rows[-1][0]
            for value, _, weight, _, _ in median_rows:
                cumulative += weight
                if cumulative >= halfway:
                    weighted_median = value
                    break
        minutes.append({'minute': minute,
                        'weightedMean': str(weighted_mean) if weighted_mean is not None else None,
                        'weightedMedian': str(weighted_median) if weighted_median is not None else None,
                        'countMean': len(mean_rows) if mean_valid else 0,
                        'countMedian': len(median_rows) if median_valid else 0,
                        'interpolatedMean': sum(1 for _, _, _, _, estimated in mean_rows if estimated) if mean_valid else 0,
                        'interpolatedMedian': sum(1 for _, _, _, _, estimated in median_rows if estimated) if median_valid else 0,
                        'observedSessions': len(values),
                        'meanRankWeightCoverage': str(mean_coverage),
                        'medianRankWeightCoverage': str(median_coverage)})
    session_rank_details = [{'date': session['date'], 'usdVolume': str(session['usdVolume']),
                             'meanWeight': str(session_weights[session['date']]['mean']),
                             'medianWeight': str(session_weights[session['date']]['median'])}
                            for session in sorted(session_observations, key=lambda item: item['date'])]
    payload = {'schemaVersion': 1, 'symbol': symbol, 'algorithm': ALGORITHM,
               'fingerprint': fingerprint, 'unit': 'percent',
               'weight': {'mean': 'linear_session_total_usd_volume_rank',
                          'median': 'squared_session_total_usd_volume_rank'},
               'minimumRankWeightCoverage': str(MIN_WEIGHT_COVERAGE),
               'reference': 'first_available_bar_open', 'sessions': len(sources),
               'includedSessions': included, 'missingCharts': sorted(set(missing)),
               'missingSessions': sorted(set(missing)),
               'staleCorrections': sorted(set(stale)), 'sessionWeights': session_rank_details,
               'minutes': minutes}
    payload['contentSha256'] = hashlib.sha256(encoded(payload)).hexdigest()
    path = root / OUTPUT / f'{symbol}.json'
    serialized = encoded(payload) + b'\n'
    if check:
        if not path.is_file() or path.read_bytes() != serialized:
            raise ValueError(f'Weighted movement study stale or missing: {symbol}')
        return {'symbol': symbol, 'changed': False, 'includedSessions': included,
                'minutes': len(minutes), 'path': path.as_posix()}
    if path.is_file() and path.read_bytes() == serialized:
        return {'symbol': symbol, 'changed': False, 'includedSessions': included,
                'minutes': len(minutes), 'path': path.as_posix()}
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(serialized)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return {'symbol': symbol, 'changed': True, 'sessions': len(sources), 'includedSessions': included,
            'minutes': len(minutes), 'missingSessions': len(payload['missingSessions']),
            'staleCorrections': len(payload['staleCorrections']), 'path': path.as_posix()}


def build(root=ROOT, symbol=None, all_tickers=False, check=False):
    if symbol:
        symbols = [safe_symbol(symbol)]
    elif all_tickers:
        index, _, _ = load_inputs(root)
        symbols = sorted(index.get('tickers', {}))
    else:
        raise ValueError('Specify --ticker SYMBOL or --all.')
    results = [build_ticker(root, ticker, check=check) for ticker in symbols]
    return {'tickers': len(results), 'changed': sum(item.get('changed', True) for item in results),
            'results': results}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--ticker')
    parser.add_argument('--all', action='store_true')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build(symbol=args.ticker, all_tickers=args.all, check=args.check), ensure_ascii=False))
