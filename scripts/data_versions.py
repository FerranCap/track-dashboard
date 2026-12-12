"""Track observed source revisions and verified local rebuilds."""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = Path('data/versions.json')
DESKTOP_STUDIES = frozenset({'movement', 'reversion', 'statistics', 'volume', 'volume_weighted_movement'})
SOURCES = {
    'trade_exports': ('data/trades/*.csv', 'data/*.csv'),
    'trades': ('data/trades.json', 'data/trades/*.csv', 'data/*.csv', 'scripts/build_data.py'),
    'spikes': ('data/spikes/events.csv',),
    'profiles': ('data/reference/ticker-profiles.csv', 'data/symbol-countries.json'),
    'capital': ('data/sec/capital-history.json',),
    'news': ('data/news/articles.json', 'data/news/research.json'),
    'contexts': ('data/sec/trade-capital.json', 'data/news/trade-context.json'),
    'risk': ('data/session-risk.json',),
    'journal': ('data/journal.json',),
    'prices': ('data/prices/index.json',),
    'price_presence': (),
    'corrections': ('data/prices/chart-corrections.json',),
}
STUDIES = {
    'trades_data': {'sources': ('trade_exports', 'profiles'),
                    'code': ('scripts/build_data.py',), 'outputs': ('data/trades.json',),
                    'command': (sys.executable, 'scripts/build_data.py'), 'audit': 'trades'},
    'charts': {'sources': ('trades', 'prices'), 'code': ('scripts/build_price_charts.py',),
               'outputs': ('data/prices/index.json',), 'command': None,
               'reason': 'La comprobación disponible solo valida la estructura; falta verificar los gráficos frente a sus fuentes.'},
    'capital_context': {'sources': ('trades', 'profiles', 'capital'),
                        'code': ('scripts/build_sec_capital.py', 'scripts/query_freshness.py'),
                        'outputs': ('data/sec/trade-capital.json', 'data/sec/capital-version.json'),
                        'command': (sys.executable, 'scripts/build_sec_capital.py'), 'audit': 'capital'},
    'news_context': {'sources': ('trades', 'profiles', 'news'),
                     'code': ('scripts/build_news.py', 'scripts/query_freshness.py'),
                     'outputs': ('data/news/trade-context.json', 'data/news/context-version.json'),
                     'command': (sys.executable, 'scripts/build_news.py'), 'audit': 'news'},
    'completeness': {'sources': ('trades', 'profiles', 'capital', 'news', 'contexts', 'price_presence'),
                     'code': ('scripts/build_data_completeness.py',),
                     'outputs': ('data/reference/data-completeness.json',),
                     'command': (sys.executable, 'scripts/build_data_completeness.py'), 'audit': 'completeness'},
    'reversion': {'sources': ('prices', 'corrections', 'spikes'),
                  'code': ('scripts/build_reversion_study.js', 'reversion-study.js', 'spike-review-calendar.js'),
                  'outputs': ('data/studies/precalculated/reversion/*.json',),
                  'command': ('node', 'scripts/build_reversion_study.js')},
    'movement': {'sources': ('trades', 'spikes', 'prices', 'corrections'),
                 'code': ('scripts/build_price_studies.py',),
                 'outputs': ('data/studies/precalculated/movement/*.json',),
                 'command': (sys.executable, 'scripts/build_price_studies.py')},
    'volume_weighted_movement': {'sources': ('trades', 'spikes', 'prices', 'corrections'),
                                 'code': ('scripts/build_volume_weighted_movement.py',
                                          'scripts/build_price_studies.py'),
                                 'outputs': ('data/studies/precalculated/volume_weighted_movement/*.json',),
                                 'command': (sys.executable, 'scripts/build_volume_weighted_movement.py', '--all')},
    'statistics': {'sources': ('spikes', 'prices', 'corrections'),
                   'code': ('scripts/build_market_statistics.py',),
                   'outputs': ('data/studies/statistics/sessions.json', 'data/studies/statistics/summaries.json'),
                   'command': (sys.executable, 'scripts/build_market_statistics.py')},
    'volume': {'sources': ('trades', 'spikes', 'prices', 'corrections'),
               'code': ('scripts/build_session_volume.py', 'scripts/build_volume_and_manifest.py',
                        'scripts/build_query_data.py'),
               'outputs': ('data/generated/metrics/*.json',),
               'command': (sys.executable, 'scripts/build_volume_and_manifest.py')},
    'query': {'sources': ('trades', 'spikes', 'profiles', 'capital', 'news', 'contexts', 'risk', 'prices', 'corrections'),
              'code': ('scripts/build_query_data.py', 'scripts/build_news.py', 'scripts/build_sec_capital.py',
                       'scripts/build_session_volume.py', 'scripts/build_market_statistics.py',
                       'scripts/build_price_studies.py', 'scripts/build_reversion_study.js',
                       'reversion-study.js', 'spike-review-calendar.js'),
              'outputs': ('data/generated/**/*.json',),
              'command': None, 'reason': 'La reconstrucción de consultas se realiza mediante su proceso conjunto.'},
}

# These artifacts are built and verified together by the query builder.
for _name in ('query_trades', 'query_spikes', 'query_news', 'query_similarity',
              'query_ticker_summary', 'query_tickers', 'query_sessions', 'query_news_tickers'):
    STUDIES[_name] = {**STUDIES['query'], 'record_key': 'query',
                      'reason': 'Forma parte de la reconstrucción conjunta de consultas.'}


def files(root, patterns):
    found = set()
    for pattern in patterns:
        if '*' in pattern:
            found.update(path for path in root.glob(pattern) if path.is_file() and not path.is_symlink())
        else:
            found.add(root / pattern)
    return sorted(found)


def fingerprint(root, paths):
    digest = hashlib.sha256()
    for path in sorted(set(paths)):
        relative = path.relative_to(root).as_posix().encode('utf-8')
        digest.update(len(relative).to_bytes(4, 'big'))
        digest.update(relative)
        if not path.is_file() or path.is_symlink():
            digest.update(b'\x00')
            continue
        digest.update(b'\x01')
        content = hashlib.sha256()
        if relative == b'data/trades.json':
            data = json.loads(path.read_text(encoding='utf-8-sig'))
            data.pop('generatedAt', None)
            content.update(json.dumps(data, sort_keys=True, ensure_ascii=False,
                                      separators=(',', ':'), allow_nan=False).encode('utf-8'))
        else:
            with path.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    content.update(block)
        digest.update(content.digest())
    return digest.hexdigest()


def source_paths(root, name):
    paths = files(root, SOURCES[name])
    if name == 'prices' and (root / 'data/prices/index.json').is_file():
        index = json.loads((root / 'data/prices/index.json').read_text(encoding='utf-8'))
        base = (root / 'data/prices/tickers').resolve()
        for sessions in index.get('tickers', {}).values():
            for session in sessions.values():
                for source in session.get('sources', []):
                    path = (root / source['file']).resolve()
                    if not path.is_relative_to(base):
                        raise ValueError('Chart path escapes data/prices/tickers')
                    paths.append(path)
    return paths


def read_state(root):
    path = root / STATE
    if not path.exists():
        return {'schemaVersion': 1, 'sources': {}, 'studies': {}}
    state = json.loads(path.read_text(encoding='utf-8'))
    if state.get('schemaVersion') != 1:
        raise ValueError('Unsupported version registry')
    return state


def write_state(root, state):
    path = root / STATE
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        json.dump(state, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def revision(number):
    return f'V0.{number}'


def observe(root=ROOT, progress=None):
    state = read_state(root)
    changed = False
    for name in SOURCES:
        if progress:
            progress('source', name, 'running')
        paths = source_paths(root, name)
        if name == 'price_presence':
            from build_data_completeness import price_inventory
            inventory = {key: sorted(items) for key, items in price_inventory(root).items()}
            value = hashlib.sha256(json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        else:
            value = fingerprint(root, paths)
        missing = [path.relative_to(root).as_posix() for path in paths if not path.is_file()]
        previous = state['sources'].get(name)
        if not previous or previous['sha256'] != value:
            state['sources'][name] = {'revision': (previous['revision'] + 1) if previous else 1,
                                      'sha256': value, 'missing': missing}
            changed = True
        if progress:
            progress('source', name, 'done')
    if changed:
        write_state(root, state)
    return state


def status(root=ROOT, progress=None):
    state = observe(root, progress)
    sources = {key: {'version': revision(item['revision']), 'sha256': item['sha256'],
                     'missing': item.get('missing', [])}
               for key, item in state['sources'].items()}
    studies = {}
    fingerprints = {}
    for name, spec in STUDIES.items():
        if progress:
            progress('study', name, 'running')
        record = state['studies'].get(spec.get('record_key', name))
        current_inputs = {key: state['sources'][key]['sha256'] for key in spec['sources']}
        group = spec.get('record_key', name)
        if group not in fingerprints:
            fingerprints[group] = (fingerprint(root, files(root, spec['code'])),
                                   fingerprint(root, files(root, spec['outputs'])))
        code, outputs = fingerprints[group]
        current = bool(record and not any(state['sources'][key].get('missing') for key in spec['sources'])
                       and record['inputs'] == current_inputs and record['code'] == code
                       and record['outputs'] == outputs)
        studies[name] = {'status': 'current' if current else 'pending',
                         'version': revision(record['revision']) if record else None,
                         'dependencies': list(spec['sources']),
                         'sourceVersions': record.get('sourceVersions', {}) if record else {},
                         'updatedAt': record.get('updatedAt') if record else None,
                         'available': name in DESKTOP_STUDIES and spec['command'] is not None,
                         'reason': spec.get('reason'),
                         'verificationGroup': spec.get('record_key')}
        if progress:
            progress('study', name, 'done')
    return {'checkedAt': datetime.now(timezone.utc).isoformat(), 'sources': sources, 'studies': studies}


def rebuild(name, root=ROOT):
    if name not in STUDIES:
        raise ValueError('Unknown study')
    spec = STUDIES[name]
    if spec['command'] is None:
        raise ValueError('Movement study requires reconciliation of its reference price before rebuilding')
    before = observe(root)
    if any(before['sources'][key].get('missing') for key in spec['sources']):
        raise ValueError('Required source files are missing; the result remains pending')
    input_hashes = {key: before['sources'][key]['sha256'] for key in spec['sources']}
    code = fingerprint(root, files(root, spec['code']))
    if spec.get('audit') or 'trades' in spec['sources']:
        import audit_data_pipeline
        trade_check = audit_data_pipeline.audit_trades(root)
        if name == 'trades_data':
            if trade_check['status'] == 'error':
                raise RuntimeError(trade_check.get('detail', 'Conflicting trade data'))
            required = []
        else:
            required = [audit_data_pipeline.audit_trades]
        if name == 'completeness':
            required.extend((audit_data_pipeline.audit_capital, audit_data_pipeline.audit_news))
        if any(check(root)['status'] != 'current' for check in required):
            raise RuntimeError('An upstream dataset is stale; rebuild it first')
    result = subprocess.run(spec['command'], cwd=root, capture_output=True, text=True, timeout=3600)
    if result.returncode:
        raise RuntimeError(f'Builder failed: {result.stderr[-2000:] or result.stdout[-2000:]}')
    if spec.get('audit'):
        check_result = getattr(audit_data_pipeline, f"audit_{spec['audit']}")(root)
        if check_result['status'] != 'current':
            raise RuntimeError('Verification failed; the result remains pending')
    else:
        check = subprocess.run((*spec['command'], '--check'), cwd=root, capture_output=True, text=True, timeout=3600)
        if check.returncode:
            raise RuntimeError(f'Verification failed: {check.stderr[-2000:] or check.stdout[-2000:]}')
    after = observe(root)
    if (input_hashes != {key: after['sources'][key]['sha256'] for key in spec['sources']}
            or code != fingerprint(root, files(root, spec['code']))):
        raise RuntimeError('Sources or algorithm changed during the rebuild; the result remains pending')
    previous = after['studies'].get(name, {})
    after['studies'][name] = {
        'revision': previous.get('revision', 0) + 1,
        'inputs': input_hashes,
        'sourceVersions': {key: revision(after['sources'][key]['revision']) for key in spec['sources']},
        'code': code, 'outputs': fingerprint(root, files(root, spec['outputs'])),
        'updatedAt': datetime.now(timezone.utc).isoformat(),
    }
    write_state(root, after)
    return after['studies'][name]
