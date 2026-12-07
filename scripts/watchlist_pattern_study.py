"""Compare a local screenshot series with historical minute charts."""

import json
import math
import statistics
import sys
import os
import hashlib
import tempfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from bisect import bisect_right
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from build_session_volume import ALGORITHM as VOLUME_ALGORITHM, correction_hash, encoded

ROOT = Path(__file__).resolve().parents[1]
NY = ZoneInfo('America/New_York')
PREVIOUS_ALGORITHM_SHA256 = '61ccb408bea481545fc98ac9857c481d99dca8af9b6027206c7163c9909ea4ee'
VOLUME_FILTER_PREDECESSOR_SHA256 = '9430fdcd0e304f29421272b97d8cdb6404cd1cc32a36d9de738bf2de861b98e1'
# Change this version when matching or result semantics change.
ALGORITHM_VERSION = b'pattern-study-v3-volume-initial-price-full-history'
COMPATIBLE_SOURCE_SHA256 = (
    'b5afe06b0214ed87d81f57d03257586c573911535e0abf982ad6151bfaa94e3f',
    'cfd0a5e8977476343b083697597cc6d4b4a806ea0d91d4d2f063150c79e50824',
)


def minute(clock):
    hour, part = map(int, clock.split(':'))
    if not 0 <= hour < 24 or not 0 <= part < 60:
        raise ValueError('Invalid screenshot time')
    return hour * 60 + part


def percentile(values, fraction):
    values = sorted(values)
    position = (len(values) - 1) * fraction
    lo = int(position)
    hi = min(lo + 1, len(values) - 1)
    return values[lo] + (values[hi] - values[lo]) * (position - lo)


class StudyPaused(Exception):
    pass


class StudyStale(ValueError):
    pass


def write_checkpoint(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = dict(payload)
    payload.pop('checksum', None)
    payload['checksum'] = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, suffix='.tmp', delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(payload, stream, separators=(',', ':'), ensure_ascii=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def study_key(symbol, config):
    encoded = json.dumps({'symbol': symbol, 'config': config}, sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(encoded).hexdigest()


def run(symbol, config, root=ROOT, progress=None, checkpoint=None, cancelled=None, restart=False, stage=None, ticker_filter=None):
    folder = root / '.cache/watchlist/captures' / symbol
    files = sorted(folder.glob('*.png'), reverse=True)
    if not files:
        raise ValueError('No hay captura guardada para este ticker.')
    image = files[0]
    metadata = image.with_suffix('.json')
    if not metadata.exists() or json.loads(metadata.read_text(encoding='utf-8')).get('ticker') != symbol:
        raise ValueError('El ticker de la captura no está verificado o no coincide.')
    path = image.with_suffix('.bars.json')
    if not path.exists():
        raise ValueError('La captura todavía no tiene velas interpretadas.')
    source = json.loads(path.read_text(encoding='utf-8'))
    observed = source.get('bars', [])
    if not observed:
        raise ValueError('La captura no contiene velas utilizables.')
    end = minute(observed[-1]['time'])
    start = minute(observed[0]['time']) if config['whole'] else end - config['minutes'] + 1
    if start < minute(observed[0]['time']):
        raise ValueError('La captura no contiene tantos minutos visibles.')
    values = {minute(bar['time']): float(bar['close']) for bar in observed}
    if start < 0 or any(i not in values or not math.isfinite(values[i]) or values[i] <= 0 for i in range(start, end + 1)):
        raise ValueError('Hay minutos sin vela en el tramo seleccionado; elige otro tramo o captura.')
    length = end - start + 1
    if length < 2 or length > 600:
        raise ValueError('El tramo debe tener entre 2 y 600 minutos.')
    offsets = sorted(set(round(i * (length - 1) / min(19, length - 1)) for i in range(min(20, length))))
    reference = values[start]
    query = [(values[start + i] / reference - 1) * 100 for i in offsets]
    horizon_limit = max(0, 19 * 60 + 59 - end)
    index = json.loads((root / 'data/prices/index.json').read_text(encoding='utf-8'))['tickers']
    if ticker_filter is not None:
        index = {ticker: sessions for ticker, sessions in index.items() if ticker in ticker_filter}
    corrections_file = root / 'data/prices/chart-corrections.json'
    corrections = json.loads(corrections_file.read_text(encoding='utf-8')).get('corrections', []) if corrections_file.exists() else []
    overrides = {}
    for item in corrections:
        overrides.setdefault((item['symbol'], item['date'], item['source']), []).append(item)
    matches = []
    skipped_stale = 0
    skipped_volume = 0
    missing_volume = 0
    minimum_dollars = config.get('minimumDollarMillions', 5) * 1_000_000
    eligible = 0
    total_sessions = sum(len(sessions) for ticker, sessions in index.items() if not config['sameTicker'] or ticker == symbol)
    processed = 0
    digest = None
    snapshots = {}
    initial_components = None
    saved = None
    volume_cache = {}
    if checkpoint:
        if checkpoint.exists() and not restart:
            try:
                saved = json.loads(checkpoint.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                raise StudyStale('No se puede leer el avance guardado; reinicia el estudio.')
            if not isinstance(saved, dict) or saved.get('version') != 1 or saved.get('symbol') != symbol or saved.get('config') != config:
                raise StudyStale('El estudio guardado no coincide con esta configuración.')
            contents = {key: value for key, value in saved.items() if key != 'checksum'}
            checksum = hashlib.sha256(json.dumps(contents, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
            if saved.get('checksum') != checksum:
                raise StudyStale('El avance guardado no supera la comprobación de integridad; reinicia el estudio.')
        if not saved or restart:
            write_checkpoint(checkpoint, {'version': 1, 'symbol': symbol, 'config': config, 'state': 'preparing',
                                          'processed': 0, 'total': total_sessions})
        fingerprint = hashlib.sha256()
        previous_fingerprint = hashlib.sha256()
        predecessor_fingerprint = hashlib.sha256()
        compatible_fingerprints = [hashlib.sha256() for _ in COMPATIBLE_SOURCE_SHA256]
        def components():
            return (ALGORITHM_VERSION, path.read_bytes(), image.read_bytes(), metadata.read_bytes(),
                    (root / 'data/prices/index.json').read_bytes(),
                    corrections_file.read_bytes() if corrections_file.exists() else b'')
        initial_components = [hashlib.sha256(component).digest() for component in components()]
        for component_index, component_hash in enumerate(initial_components):
            fingerprint.update(component_hash)
            previous_fingerprint.update(bytes.fromhex(PREVIOUS_ALGORITHM_SHA256) if component_index == 0 else component_hash)
            predecessor_fingerprint.update(bytes.fromhex(VOLUME_FILTER_PREDECESSOR_SHA256) if component_index == 0 else component_hash)
            for legacy, source_hash in zip(compatible_fingerprints, COMPATIBLE_SOURCE_SHA256):
                legacy.update(bytes.fromhex(source_hash) if component_index == 0 else component_hash)
        encoded_config = json.dumps(config, sort_keys=True, separators=(',', ':')).encode()
        fingerprint.update(encoded_config)
        previous_fingerprint.update(encoded_config)
        predecessor_fingerprint.update(encoded_config)
        for legacy in compatible_fingerprints:
            legacy.update(encoded_config)
        verified = 0
        if stage:
            stage('prepare', 0, total_sessions)
        for ticker, sessions in index.items():
            if config['sameTicker'] and ticker != symbol:
                continue
            for date, entry in sessions.items():
                if cancelled and cancelled():
                    raise StudyPaused()
                verified += 1
                if stage and verified % 20 == 0:
                    stage('prepare', verified - 1, total_sessions)
                sources = entry.get('sources', [])
                selected = [s for s in sources if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in sources if s.get('dataset') == 'XNAS.BASIC']
                if len(selected) != 1:
                    continue
                chart_file = (root / selected[0]['file']).resolve()
                if not chart_file.is_relative_to((root / 'data/prices/tickers').resolve()):
                    continue
                try:
                    checksum = hashlib.sha256(chart_file.read_bytes()).hexdigest()
                except OSError:
                    checksum = None
                snapshots[(ticker, date)] = checksum
                encoded_source = json.dumps([ticker, date, selected[0]['id'], checksum], separators=(',', ':')).encode()
                fingerprint.update(encoded_source)
                previous_fingerprint.update(encoded_source)
                predecessor_fingerprint.update(encoded_source)
                for legacy in compatible_fingerprints:
                    legacy.update(encoded_source)
        if stage:
            stage('prepare', total_sessions, total_sessions)
        digest = fingerprint.hexdigest()
        previous_digest = previous_fingerprint.hexdigest()
        predecessor_digest = predecessor_fingerprint.hexdigest() if not minimum_dollars else None
        compatible_digests = (digest, previous_digest, predecessor_digest, *(legacy.hexdigest() for legacy in compatible_fingerprints))
        if saved and saved.get('fingerprint') and saved['fingerprint'] not in compatible_digests:
            raise StudyStale('La captura o los datos históricos han cambiado; reinicia el estudio para usar las fuentes actuales.')
        if saved and saved.get('fingerprint') in compatible_digests:
            if saved.get('state') == 'complete':
                result = saved['result']
                if saved['fingerprint'] != digest:
                    result = dict(result, observed=[{'minute': m, 'price': values[m]} for m in sorted(values)
                                                    if m <= end and math.isfinite(values[m]) and values[m] > 0],
                                  currentPrice=values[end])
                    write_checkpoint(checkpoint, {'version': 1, 'symbol': symbol, 'config': config, 'state': 'complete',
                                                  'fingerprint': digest, 'processed': total_sessions, 'total': total_sessions, 'result': result})
                return result
            processed = saved.get('processed', 0)
            if type(processed) is not int or not 0 <= processed <= total_sessions or saved.get('total') != total_sessions:
                raise StudyStale('El avance guardado no es válido; reinicia el estudio.')
            matches = saved.get('matches', [])
            eligible = saved.get('eligible', 0)
            skipped_stale = saved.get('skippedStale', 0)
            skipped_volume = saved.get('skippedVolume', 0)
            missing_volume = saved.get('missingVolume', 0)
            if not isinstance(matches, list) or type(eligible) is not int or type(skipped_stale) is not int or eligible < len(matches) or skipped_stale < 0:
                raise StudyStale('El avance guardado no es válido; reinicia el estudio.')

    def save_progress(state='paused'):
        if checkpoint:
            write_checkpoint(checkpoint, {'version': 1, 'symbol': symbol, 'config': config, 'state': state,
                                          'fingerprint': digest, 'processed': processed, 'total': total_sessions,
                                          'eligible': eligible, 'skippedStale': skipped_stale, 'skippedVolume': skipped_volume,
                                          'missingVolume': missing_volume, 'matches': matches})

    if progress:
        progress(processed, total_sessions)
    position = 0
    for ticker, sessions in index.items():
        if config['sameTicker'] and ticker != symbol:
            continue
        if minimum_dollars and ticker not in volume_cache:
            try:
                cached = json.loads((root / 'data/generated/metrics' / f'{ticker}.json').read_text(encoding='utf-8'))
                checksum = cached.pop('contentSha256', None)
                if (checksum != hashlib.sha256(encoded(cached)).hexdigest() or cached.get('symbol') != ticker
                        or cached.get('algorithm') != VOLUME_ALGORITHM):
                    cached = {}
            except (OSError, ValueError, TypeError):
                cached = {}
            volume_cache[ticker] = cached.get('sessions', {})
        for date, entry in sessions.items():
            if position < processed:
                position += 1
                continue
            if cancelled and cancelled():
                save_progress()
                raise StudyPaused()
            if checkpoint and position % 25 == 0:
                save_progress('running')
            position += 1
            processed = position
            if progress and processed % 20 == 0:
                progress(processed - 1, total_sessions)
            candidates = entry.get('sources', [])
            selected = [s for s in candidates if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in candidates if s.get('dataset') == 'XNAS.BASIC']
            if len(selected) != 1:
                continue
            selected = selected[0]
            file = (root / selected['file']).resolve()
            if not file.is_relative_to((root / 'data/prices/tickers').resolve()):
                continue
            try:
                if minimum_dollars:
                    cached = volume_cache[ticker].get(date, {})
                    inputs = cached.get('inputs', {})
                    chart_hash = snapshots.get((ticker, date)) if checkpoint else hashlib.sha256(file.read_bytes()).hexdigest()
                    changes = overrides.get((ticker, date, selected['id']), [])
                    if (inputs.get('source') == selected and chart_hash is not None
                            and inputs.get('chartSha256') == chart_hash
                            and inputs.get('correctionsSha256') == correction_hash(changes)):
                        if cached.get('status') == 'estimated':
                            cached_dollars = float(cached['usd'])
                            if math.isfinite(cached_dollars) and cached_dollars < minimum_dollars:
                                skipped_volume += 1
                                continue
                content = file.read_bytes()
                if checkpoint and hashlib.sha256(content).hexdigest() != snapshots.get((ticker, date)):
                    raise StudyStale('Un gráfico histórico ha cambiado durante el estudio; reinícialo.')
                chart = json.loads(content)
                if chart.get('symbol') != ticker or chart.get('date') != date or chart.get('dataset') != selected['dataset']:
                    continue
                raw = {b['time']: b for b in chart['bars']}
                changes = overrides.get((ticker, date, selected['id']), [])
                if any(c['time'] not in raw or c.get('original') != {k: str(raw[c['time']][k]) for k in ('open', 'high', 'low', 'close')} for c in changes):
                    skipped_stale += 1
                    continue
                if any(not all(math.isfinite(float(c[key])) and float(c[key]) > 0 for key in ('high', 'low'))
                       or float(c['high']) < float(c['low']) for c in changes):
                    skipped_stale += 1
                    continue
                changes = {c['time']: c for c in changes}
                by_minute = {}
                dollar_volume = 0
                volume_valid = bool(chart['bars'])
                for bar in chart['bars']:
                    ts = datetime.fromtimestamp(bar['time'], NY)
                    if ts.date().isoformat() != date:
                        raise ValueError('Invalid timestamp')
                    close = float(bar['close'])
                    correction = changes.get(bar['time'])
                    if correction:
                        close = max(float(correction['low']), min(float(correction['high']), close))
                    if not math.isfinite(close) or close <= 0:
                        volume_valid = False
                        continue
                    volume = bar.get('volume')
                    if type(volume) is not int or volume < 0:
                        volume_valid = False
                    else:
                        dollar_volume += close * volume
                    m = ts.hour * 60 + ts.minute
                    if m in by_minute:
                        raise ValueError('Duplicate minute')
                    by_minute[m] = close
                if minimum_dollars:
                    if not volume_valid or not math.isfinite(dollar_volume):
                        missing_volume += 1
                        continue
                    if dollar_volume < minimum_dollars:
                        skipped_volume += 1
                        continue
                best = None
                ordered = sorted(by_minute)
                runs = {}
                count, previous = 0, None
                for current_minute in ordered:
                    count = count + 1 if previous is not None and current_minute == previous + 1 else 1
                    runs[current_minute] = count
                    previous = current_minute
                for finish in ordered:
                    begin = finish - length + 1
                    if config['timeWindow'] and abs(finish - end) > config['timeWindow']:
                        continue
                    margin = config.get('priceMarginPercent', 25)
                    base = by_minute.get(begin)
                    if margin and (base is None or abs(base / reference - 1) > margin / 100 + 1e-12):
                        continue
                    last_future = min(19 * 60 + 59, finish + horizon_limit)
                    next_index = bisect_right(ordered, finish)
                    if runs.get(finish, 0) < length or next_index == len(ordered) or ordered[next_index] > last_future:
                        continue
                    base = by_minute[begin]
                    error = sum(((by_minute[begin + offset] / base - 1) * 100 - q) ** 2 for offset, q in zip(offsets, query)) / len(offsets)
                    if best is None or error < best[0]:
                        best = (error, begin, finish)
                if best:
                    error, begin, finish = best
                    base, current = by_minute[begin], by_minute[finish]
                    last_future = ordered[bisect_right(ordered, min(19 * 60 + 59, finish + horizon_limit)) - 1]
                    future = [100 * (by_minute[m] / current - 1) if m in by_minute else None
                              for m in range(finish + 1, last_future + 1)]
                    available = [value for value in future if value is not None]
                    matches.append({'symbol': ticker, 'date': date, 'source': selected['dataset'], 'endMinute': finish,
                                    'distance': math.sqrt(error), 'change': available[-1], 'high': max(available), 'low': min(available),
                                    'pattern': [100 * (by_minute[begin + o] / base - 1) for o in offsets],
                                    'history': [100 * (by_minute[m] / base - 1) for m in range(begin, finish + 1)],
                                    'future': [0] + future})
                    eligible += 1
                    matches.sort(key=lambda item: item['distance'])
                    del matches[config['limit']:]
            except StudyStale:
                raise
            except (OSError, ValueError, KeyError, TypeError, OverflowError):
                continue
    if checkpoint:
        if [hashlib.sha256(component).digest() for component in components()] != initial_components:
            raise StudyStale('Las fuentes han cambiado durante el estudio; reinícialo.')
        verified = 0
        if stage:
            stage('verify', 0, total_sessions)
        for ticker, sessions in index.items():
            if config['sameTicker'] and ticker != symbol:
                continue
            for date, entry in sessions.items():
                if cancelled and cancelled():
                    save_progress()
                    raise StudyPaused()
                verified += 1
                if stage and verified % 20 == 0:
                    stage('verify', verified - 1, total_sessions)
                if (ticker, date) not in snapshots:
                    continue
                sources = entry.get('sources', [])
                selected = [s for s in sources if s.get('dataset') == 'DIRECT.BASIC3'] or [s for s in sources if s.get('dataset') == 'XNAS.BASIC']
                file = (root / selected[0]['file']).resolve()
                try:
                    actual = hashlib.sha256(file.read_bytes()).hexdigest()
                except OSError:
                    actual = None
                if actual != snapshots[(ticker, date)]:
                    raise StudyStale('Un gráfico histórico ha cambiado durante el estudio; reinícialo.')
        if stage:
            stage('verify', total_sessions, total_sessions)
    matches.sort(key=lambda item: item['distance'])
    if progress and not stage:
        progress(total_sessions, total_sessions)
    total = eligible
    matches = matches[:config['limit']]
    horizon = max((len(match['future']) - 1 for match in matches), default=0)
    changes = [m['change'] for m in matches]
    result = {'query': query, 'offsets': offsets, 'length': length, 'horizon': horizon, 'matches': matches,
            'observed': [{'minute': m, 'price': values[m]} for m in sorted(values)
                         if m <= end and math.isfinite(values[m]) and values[m] > 0],
            'currentPrice': values[end],
            'eligibleSessions': total, 'tickers': len({m['symbol'] for m in matches}), 'staleSkipped': skipped_stale,
            'volumeSkipped': skipped_volume, 'volumeMissing': missing_volume,
            'summary': None if not changes else {'median': statistics.median(changes), 'p25': percentile(changes, .25), 'p75': percentile(changes, .75),
                                                   'positive': sum(v > 0 for v in changes)}}
    if checkpoint:
        write_checkpoint(checkpoint, {'version': 1, 'symbol': symbol, 'config': config, 'state': 'complete',
                                      'fingerprint': digest, 'processed': total_sessions, 'total': total_sessions, 'result': result})
    return result


def _run_partition(args):
    symbol, config, root, tickers, checkpoint, cancel_file, restart = args
    return run(symbol, config, root=Path(root), ticker_filter=set(tickers),
               checkpoint=Path(checkpoint), restart=restart,
               cancelled=lambda: cancel_file is not None and Path(cancel_file).exists())


def run_parallel(symbol, config, root=ROOT, checkpoint=None, cancel_file=None, restart=False, stage=None, workers=None):
    index = json.loads((root / 'data/prices/index.json').read_text(encoding='utf-8'))['tickers']
    tickers = [ticker for ticker in index if not config['sameTicker'] or ticker == symbol]
    if not tickers:
        return run(symbol, config, root=root, checkpoint=checkpoint, restart=restart)
    workers = max(1, min(workers or (os.cpu_count() or 1), len(tickers), 16))
    # Contiguous groups preserve the original order when distances are equal.
    groups = []
    target = max(1, math.ceil(sum(len(index[t]) for t in tickers) / (workers * 4)))
    group, size = [], 0
    for ticker in tickers:
        group.append(ticker)
        size += len(index[ticker])
        if size >= target:
            groups.append(group)
            group, size = [], 0
    if group:
        groups.append(group)
    total = sum(len(index[t]) for t in tickers)
    directory = checkpoint.parent / (checkpoint.stem + '-parts')
    directory.mkdir(parents=True, exist_ok=True)
    tasks = []
    for group in groups:
        name = hashlib.sha256(json.dumps(group, separators=(',', ':')).encode()).hexdigest()
        tasks.append((symbol, config, str(root), group, str(directory / (name + '.json')), str(cancel_file) if cancel_file else None, restart))
    previous_result = None
    if checkpoint and checkpoint.exists():
        try:
            previous = json.loads(checkpoint.read_text(encoding='utf-8'))
            contents = {key: value for key, value in previous.items() if key != 'checksum'}
            checksum = hashlib.sha256(json.dumps(contents, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
            if (previous.get('checksum') == checksum and previous.get('symbol') == symbol
                    and previous.get('config') == config and isinstance(previous.get('result'), dict)):
                previous_result = previous['result']
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    def save_running(processed):
        if checkpoint:
            payload = {'version': 1, 'symbol': symbol, 'config': config, 'state': 'running', 'processed': processed, 'total': total}
            if previous_result is not None:
                payload['result'] = previous_result
            write_checkpoint(checkpoint, payload)
    save_running(0)
    results = [None] * len(tasks)
    processed = 0
    if stage:
        stage('scan', 0, total)
    with ProcessPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(_run_partition, task): i for i, task in enumerate(tasks)}
        for future in as_completed(futures):
            i = futures[future]
            results[i] = future.result()
            processed += sum(len(index[t]) for t in groups[i])
            if stage:
                stage('scan', processed, total)
            save_running(processed)
        verified = 0
        if stage:
            stage('verify', 0, total)
        verification_tasks = [task[:-1] + (False,) for task in tasks]
        futures = {pool.submit(_run_partition, task): i for i, task in enumerate(verification_tasks)}
        for future in as_completed(futures):
            i = futures[future]
            if future.result() != results[i]:
                raise StudyStale('Las fuentes han cambiado durante el estudio; reinícialo.')
            verified += sum(len(index[t]) for t in groups[i])
            if stage:
                stage('verify', verified, total)
    if cancel_file and Path(cancel_file).exists():
        raise StudyPaused()
    matches = sorted((match for result in results for match in result['matches']), key=lambda match: match['distance'])[:config['limit']]
    changes = [match['change'] for match in matches]
    result = dict(results[0], matches=matches, horizon=max((len(match['future']) - 1 for match in matches), default=0),
                  eligibleSessions=sum(item['eligibleSessions'] for item in results), tickers=len({m['symbol'] for m in matches}),
                  staleSkipped=sum(item['staleSkipped'] for item in results), volumeSkipped=sum(item['volumeSkipped'] for item in results),
                  volumeMissing=sum(item['volumeMissing'] for item in results),
                  summary=None if not changes else {'median': statistics.median(changes), 'p25': percentile(changes, .25),
                                                     'p75': percentile(changes, .75), 'positive': sum(v > 0 for v in changes)})
    if checkpoint:
        write_checkpoint(checkpoint, {'version': 1, 'symbol': symbol, 'config': config, 'state': 'complete',
                                      'processed': total, 'total': total, 'result': result})
    return result


if __name__ == '__main__':
    try:
        request = json.load(sys.stdin)
        progress_path = Path(request['progressFile']) if request.get('progressFile') else None
        def report(current, total, phase='scan'):
            if progress_path is None:
                return
            temporary = progress_path.with_suffix('.tmp')
            try:
                temporary.write_text(json.dumps({'current': current, 'total': total, 'phase': phase}), encoding='utf-8')
                os.replace(temporary, progress_path)
            except OSError:
                pass
        checkpoint = ROOT / '.cache/watchlist/studies' / (study_key(request['ticker'], request['config']) + '.json')
        cancel_path = Path(request['cancelFile']) if request.get('cancelFile') else None
        print(json.dumps(run_parallel(request['ticker'], request['config'], checkpoint=checkpoint, cancel_file=cancel_path,
                                      restart=request.get('restart') is True,
                                      stage=lambda phase, current, total: report(current, total, phase))))
    except StudyPaused:
        print(json.dumps({'paused': True}))
    except StudyStale as error:
        print(json.dumps({'error': str(error), 'stale': True}))
        sys.exit(1)
    except (ValueError, KeyError, OSError, TypeError) as error:
        print(json.dumps({'error': str(error)}))
        sys.exit(1)
