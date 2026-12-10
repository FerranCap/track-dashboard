"""Audit derived data against current sources without writing or downloading."""
import argparse
import contextlib
import hashlib
import io
import json
import tempfile
from pathlib import Path

import build_data
import build_data_completeness
import build_news
import build_price_charts
import build_query_data
import build_sec_capital

ROOT = Path(__file__).resolve().parents[1]


def load(root, name):
    return json.loads((root / name).read_text(encoding='utf-8-sig'))


def version(value):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False,
                         separators=(',', ':'), allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def file_version(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def compare(name, expected, actual, inputs):
    return {'stage': name, 'status': 'current' if expected == actual else 'stale',
            'inputVersion': version(inputs), 'expectedVersion': version(expected),
            'actualVersion': version(actual)}


def audit_trades(root):
    original_data, original_output = build_data.DATA, build_data.OUT
    try:
        with tempfile.TemporaryDirectory() as temporary, contextlib.redirect_stdout(io.StringIO()):
            build_data.DATA = root / 'data'
            build_data.OUT = Path(temporary) / 'trades.json'
            expected = build_data.build()
    finally:
        build_data.DATA, build_data.OUT = original_data, original_output
    actual = load(root, 'data/trades.json')
    expected.pop('generatedAt', None)
    actual.pop('generatedAt', None)
    data = root / 'data'
    sources = sorted([*data.glob('*.csv'), *(data / 'trades').glob('*.csv')])
    inputs = {'sources': {str(path.relative_to(root)): file_version(path) for path in sources},
              'profiles': file_version(data / 'reference/ticker-profiles.csv'),
              'countries': file_version(data / 'symbol-countries.json'),
              'builder': file_version(root / 'scripts/build_data.py')}
    result = compare('trades', expected, actual, inputs)
    if expected.get('inconsistentIds'):
        result['status'] = 'error'
        result['detail'] = f"Conflicting trade IDs: {expected['inconsistentIds']}"
    return result


def audit_capital(root):
    dataset = load(root, 'data/trades.json')
    history = load(root, 'data/sec/capital-history.json')
    expected = build_sec_capital.build_context(history, dataset)
    return compare('capital', expected, load(root, 'data/sec/trade-capital.json'),
                   [dataset, history, file_version(root / 'scripts/build_sec_capital.py')])


def audit_news(root):
    dataset = load(root, 'data/trades.json')
    articles = load(root, 'data/news/articles.json')['articles']
    reviews = load(root, 'data/news/research.json')['reviews']
    symbols = ({review['symbol'] for review in reviews}
               | {issuer['symbol'] for article in articles for issuer in build_news.article_issuers(article)})
    expected = build_news.build_context(dataset, articles, reviews, symbols, 48)
    return compare('news', expected, load(root, 'data/news/trade-context.json'),
                   [dataset, articles, reviews, 48, file_version(root / 'scripts/build_news.py')])


def audit_completeness(root):
    dataset = load(root, 'data/trades.json')
    capital = load(root, 'data/sec/trade-capital.json')
    news = load(root, 'data/news/trade-context.json')
    prices = build_data_completeness.price_inventory(root)
    expected = build_data_completeness.build_inventory(dataset, capital, news, prices)
    inputs = [dataset, capital, news, {key: sorted(value) for key, value in prices.items()},
              file_version(root / 'scripts/build_data_completeness.py')]
    return compare('completeness', expected, load(root, 'data/reference/data-completeness.json'), inputs)


def audit_charts(root):
    count = build_price_charts.check(root)
    return {'stage': 'charts', 'status': 'structural_only', 'filesChecked': count,
            'indexVersion': file_version(root / 'data/prices/index.json'),
            'detail': 'Index and chart structure checked; this does not prove all source feeds are covered or current.'}


def audit_query(root):
    with contextlib.redirect_stdout(io.StringIO()):
        result = build_query_data.build(root=root, check=True)
    return {'stage': 'query_and_studies', 'status': 'current', 'filesChecked': result['files'],
            'manifestVersion': file_version(root / 'data/generated/manifest.json'),
            'detail': 'Query, session metrics, movement, reversion and spike statistics checks passed.'}


STAGES = (audit_trades, audit_capital, audit_news, audit_charts, audit_completeness, audit_query)


def audit(root=ROOT, stages=STAGES):
    results = []
    for stage in stages:
        try:
            results.append(stage(root))
        except Exception as error:
            name = 'query_and_studies' if stage is audit_query else stage.__name__.removeprefix('audit_')
            results.append({'stage': name, 'status': 'error',
                            'detail': f'{type(error).__name__}: {error}'})
    dependencies = {'capital': ('trades',), 'news': ('trades',),
                    'charts': ('trades',), 'completeness': ('trades', 'capital', 'news'),
                    'query_and_studies': ('trades', 'capital', 'news', 'completeness')}
    states = {item['stage']: item['status'] for item in results}
    for item in results:
        invalid = [name for name in dependencies.get(item['stage'], ())
                   if states.get(name) in ('stale', 'error', 'blocked')]
        if invalid:
            item['upstreamIssues'] = invalid
            if item['status'] == 'current':
                item['status'] = 'blocked'
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--quick', action='store_true', help='Check trades, capital and news only.')
    args = parser.parse_args()
    results = audit(stages=STAGES[:3] if args.quick else STAGES)
    print(json.dumps({'schemaVersion': 1, 'stages': results}, ensure_ascii=False, indent=2))
    return int(any(item['status'] in ('stale', 'error', 'blocked') for item in results))


if __name__ == '__main__':
    raise SystemExit(main())
