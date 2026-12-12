"""Build deterministic, independently verifiable website query artifacts."""
import argparse
import csv
import hashlib
import json
import math
import re
import subprocess
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from query_freshness import marker, sync_source_marker, version_path
from build_storage_sizes import build as build_storage_sizes
from build_price_studies import build as build_price_studies
from build_volume_weighted_movement import build as build_volume_weighted_movement
from build_market_statistics import build as build_market_statistics
from build_session_volume import build as build_session_volume, ALGORITHM as METRICS_ALGORITHM

ROOT = Path(__file__).resolve().parents[1]
NY = ZoneInfo('America/New_York')
CORE_INPUTS = ['data/trades.json', 'data/news/trade-context.json', 'data/sec/trade-capital.json',
               'data/session-risk.json', 'data/prices/index.json']
SPIKE_INPUT = 'data/spikes/events.csv'
INPUTS = [*CORE_INPUTS, SPIKE_INPUT]
SPIKE_FIELDS = {
    'Previous_Close': 'previousClose', 'Open': 'open', 'High': 'high', 'Low': 'low', 'Close': 'close',
    'Volume': 'volume', 'Spike_Percentage': 'spikePercentage', 'Gap_Percentage': 'gapPercentage',
    'Close_Percentage': 'closePercentage', 'Shares_Outstanding': 'sharesOutstanding',
    'Market_Cap': 'marketCapSourceUsd', 'Public_Float': 'publicFloatUsd'
}


def read(root, name):
    return json.loads((root / name).read_text(encoding='utf-8'))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def spike_index(root, trades, news):
    path = root / SPIKE_INPUT
    if not path.is_file():
        return {'schemaVersion': 1, 'sourceHash': None, 'tradeGeneratedAt': None, 'events': [],
                'byDate': {}, 'byTicker': {}, 'days': [], 'tickers': [],
                'counts': {'events': 0, 'tickers': 0, 'days': 0, 'tradedEvents': 0}}
    trade_ids = defaultdict(list)
    news_by_trade = {row['tradeId']: row for row in news.get('trades', [])}
    generated_at = None
    for trade in trades['trades']:
        trade_ids[(trade['date'], trade['symbol'])].append(trade['id'])
    generated_at = trades.get('generatedAt')
    events, seen = [], set()
    with path.open(newline='', encoding='utf-8-sig') as source:
        reader = csv.DictReader(source)
        required = {'Date', 'Ticker', 'Spike_Session', *SPIKE_FIELDS}
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            raise ValueError('Spike source has missing or invalid headers')
        for line_number, row in enumerate(reader, 2):
            day = (row.get('Date') or '').strip()
            ticker = (row.get('Ticker') or '').strip().upper()
            try:
                parsed_day = datetime.strptime(day, '%Y-%m-%d')
                if parsed_day.strftime('%Y-%m-%d') != day:
                    raise ValueError
            except ValueError as exc:
                raise ValueError(f'Invalid spike date on source line {line_number}') from exc
            if not re.fullmatch(r'[A-Za-z0-9._-]+', ticker) or ticker in ('.', '..'):
                raise ValueError(f'Invalid spike ticker on source line {line_number}')
            event_id = f'{day}:{ticker}'
            if event_id in seen:
                raise ValueError(f'Duplicate spike event {event_id}')
            seen.add(event_id)
            session = (row.get('Spike_Session') or '').strip()
            if session not in {'Premarket', 'Regular', 'After-hours', 'Indeterminate'}:
                raise ValueError(f'Invalid spike session for {event_id}')
            event = {'id': event_id, 'date': day, 'ticker': ticker, 'session': session}
            for source_field, target_field in SPIKE_FIELDS.items():
                raw = (row.get(source_field) or '').strip()
                if not raw:
                    event[target_field] = None
                    continue
                try:
                    value = float(raw)
                except ValueError as exc:
                    raise ValueError(f'Invalid {source_field} for {event_id}') from exc
                if not math.isfinite(value):
                    raise ValueError(f'Non-finite {source_field} for {event_id}')
                event[target_field] = value
            event['tradeIds'] = sorted(trade_ids.get((day, ticker), []))
            related_reviews = [news_by_trade[trade_id] for trade_id in event['tradeIds'] if trade_id in news_by_trade]
            article_ids = sorted({link['articleId'] for review in related_reviews for link in review.get('articles', [])})
            reviewed = sum(review.get('reviewStatus') not in (None, '', 'not_reviewed') and bool(review.get('reviewedOn'))
                           for review in related_reviews)
            event['profileAvailable'] = ticker in trades.get('tickerProfiles', {})
            event['dayContext'] = {'tradeCount': len(event['tradeIds']), 'reviewedTrades': reviewed,
                                   'newsArticleIds': article_ids,
                                   'newsStatus': 'not_reviewed' if not event['tradeIds'] or reviewed < len(event['tradeIds'])
                                   else 'reviewed_for_related_trades'}
            events.append(event)
    events.sort(key=lambda item: (item['date'], item['ticker']))
    by_date, by_ticker = defaultdict(list), defaultdict(list)
    for event in events:
        by_date[event['date']].append(event['id'])
        by_ticker[event['ticker']].append(event['id'])
    days, tickers = sorted(by_date), sorted(by_ticker)
    return {'schemaVersion': 1, 'sourceHash': digest(path.read_bytes()), 'tradeGeneratedAt': generated_at,
            'events': events, 'byDate': dict(by_date), 'byTicker': dict(by_ticker), 'days': days, 'tickers': tickers,
            'counts': {'events': len(events), 'tickers': len(tickers), 'days': len(days),
                       'tradedEvents': sum(bool(event['tradeIds']) for event in events)}}


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')


def metrics_dependency(data):
    inputs = {date: row['inputs'] for date, row in data['sessions'].items()}
    return digest(encode([METRICS_ALGORITHM, data['symbol'], inputs]))


def refresh_ticker_metrics(root, symbol):
    build_session_volume(root=root, symbol=symbol)
    manifest_path = root / 'data/generated/manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    name = f'metrics/{symbol}.json'
    raw = (root / 'data/generated' / name).read_bytes()
    manifest['files'][name] = digest(raw)
    manifest['dependencies'][name] = metrics_dependency(json.loads(raw))
    temp = manifest_path.with_name(manifest_path.name + '.tmp')
    temp.write_bytes(encode(manifest))
    temp.replace(manifest_path)


def instant(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.utcoffset() is None:
        raise ValueError('Trade and filing timestamps require an offset')
    return parsed


def available(filing, opened):
    if filing.get('acceptedAt'):
        return instant(filing['acceptedAt']) < opened
    return bool(filing.get('filedOn') and filing['filedOn'] < opened.astimezone(NY).date().isoformat())


def stats(trades, unit='USD'):
    valid = [t for t in trades if isinstance(t.get('pnl'), (int, float)) and not isinstance(t['pnl'], bool) and math.isfinite(t['pnl'])]
    values = [t['pnl'] for t in valid]
    wins = [t['pnl'] for t in valid if t.get('_classificationPnl', t['pnl']) > 0.000001]
    losses = [t['pnl'] for t in valid if t.get('_classificationPnl', t['pnl']) < -0.000001]
    gross_loss = abs(sum(losses))
    return {'unit': unit, 'trades': len(trades), 'pnl': sum(values), 'wins': len(wins), 'losses': len(losses),
            'scratch': len(values) - len(wins) - len(losses), 'grossWin': sum(wins),
            'grossLoss': gross_loss, 'meanPnl': sum(values) / len(values) if values else None,
            'winRate': len(wins) / len(values) if values else None,
            'bestPnl': max(values) if values else None, 'worstPnl': min(values) if values else None,
            'profitFactor': sum(wins) / gross_loss if gross_loss else None,
            'profitFactorUnbounded': bool(wins and not gross_loss)}


def artifacts(root, cached_manifest=None):
    data, news, capital, risk, prices = [read(root, name) for name in CORE_INPUTS]
    cached_manifest = cached_manifest or {}
    dependencies = {}
    algorithm = digest(Path(__file__).read_bytes())

    def cached(name, inputs):
        signature = digest(encode([algorithm, inputs]))
        dependencies[name] = signature
        previous = cached_manifest.get('dependencies', {}).get(name)
        expected_hash = cached_manifest.get('files', {}).get(name)
        path = root / 'data/generated' / name
        if previous != signature or not expected_hash or not path.is_file():
            return None
        raw = path.read_bytes()
        return json.loads(raw) if digest(raw) == expected_hash else None
    trades = data['trades']; profiles = data['tickerProfiles']
    if len({t['id'] for t in trades}) != len(trades):
        raise ValueError('Duplicate trade IDs')
    by_symbol, by_day, trade_rows = defaultdict(list), defaultdict(list), {}
    risk = sorted(risk, key=lambda x: x['effectiveDate'])
    for t in trades:
        opened = instant(t['opened']).astimezone(NY); day = opened.date().isoformat()
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', t['date']):
            raise ValueError('Invalid session date for generated path')
        day_risk = next((x['risk'] for x in reversed(risk) if x['effectiveDate'] <= day), None)
        if not isinstance(day_risk, (int, float)) or isinstance(day_risk, bool) or day_risk <= 0:
            day_risk = None
        trade_rows[t['id']] = {'symbol': t['symbol'], 'opened': t['opened'], 'entryDateNY': day,
                               'entryMinuteNY': opened.hour * 60 + opened.minute,
                               'weekdayNY': opened.weekday(), 'pnlUsd': t.get('pnl'), 'riskUsd': day_risk,
                               'pnlR': t['pnl'] / day_risk if day_risk is not None and isinstance(t.get('pnl'), (int, float)) and not isinstance(t['pnl'], bool) else None}
        by_symbol[t['symbol']].append(t['id']); by_day[t['date']].append(t['id'])
    by_id = {t['id']: t for t in trades}
    ticker_signatures = {symbol: digest(encode([{'trade': by_id[trade_id], 'derived': trade_rows[trade_id]}
                                                for trade_id in ids])) for symbol, ids in by_symbol.items()}
    news_by_symbol = defaultdict(list)
    for row in news['trades']:
        trade = by_id.get(row['tradeId'])
        if not trade or row['symbol'] != trade['symbol'] or row['entryAt'] != trade['opened']:
            raise ValueError('News context does not match trade identity')
        news_by_symbol[row['symbol']].append(row)
    articles = {a['id']: a for a in news['articles']}
    reviews = defaultdict(list)
    for review in news.get('reviews', []): reviews[review['symbol']].append(review)
    capital_by_trade = {c['tradeId']: c for c in capital['trades']}
    generated = {}
    generated['trade-index.json'] = {'schemaVersion': 1, 'sourceGeneratedAt': data.get('generatedAt'),
                                     'riskHistory': risk, 'byTicker': dict(by_symbol), 'byDate': dict(by_day),
                                     'tickerSignatures': ticker_signatures, 'trades': trade_rows}
    # The compact index supports matching; publication details remain per ticker.
    compact_reviews = [{'symbol': r['symbol'], 'unresolvedCandidates': r.get('unresolvedCandidates', [])} for r in news.get('reviews', []) if r.get('unresolvedCandidates')]
    article_index_fields = ('id', 'eventId', 'symbol', 'issuerCik', 'additionalIssuers', 'headline',
                            'publishedAt', 'publicationDate', 'timePrecision', 'publisher', 'kind', 'url', 'verificationStatus')
    compact_articles = [{key: article[key] for key in article_index_fields if key in article} for article in news['articles']]
    generated['news-index.json'] = {**{k: news[k] for k in ('schemaVersion', 'windowHours', 'dateFallbackDays', 'scopedSymbols')},
                                    'sourceGeneratedAt': data.get('generatedAt'), 'deferredDetails': True,
                                    'articles': compact_articles, 'trades': news['trades'], 'reviews': compact_reviews,
                                    'byTrade': {row['tradeId']: row['articles'] for row in news['trades']}}
    ticker_summary = {}; similarity = []
    for symbol, ids in sorted(by_symbol.items()):
        if not re.fullmatch(r'[A-Za-z0-9._-]+', symbol) or symbol in ('.', '..'):
            raise ValueError(f'Unsafe ticker for generated path: {symbol!r}')
        subset = [by_id[i] for i in ids]; profile = profiles.get(symbol, {}); issuer = capital['issuers'].get(symbol)
        matched = news_by_symbol[symbol]; linked_ids = {link['articleId'] for row in matched for link in row['articles']}
        ticker_articles = [a for a in news['articles'] if a['id'] in linked_ids]
        ticker_reviews = reviews[symbol]
        ticker_summary[symbol] = {'tradeCount': len(ids), 'articleCount': len(linked_ids),
                                  'reviewedTrades': sum(row.get('reviewStatus') not in (None, '', 'not_reviewed') and bool(row.get('reviewedOn')) for row in matched)}
        days = sorted({trade_rows[i]['entryDateNY'] for i in ids})
        news_name = f'news/tickers/{symbol}.json'
        news_inputs = {'articles': ticker_articles, 'trades': matched, 'reviews': ticker_reviews}
        generated[news_name] = cached(news_name, news_inputs) or {'schemaVersion': 1, 'symbol': symbol, **news_inputs}
        ticker_name = f'tickers/{symbol}.json'
        ticker_inputs = {'tradeSignature': ticker_signatures[symbol], 'profile': profile, 'capital': issuer,
                         'contexts': [capital_by_trade.get(trade_id) for trade_id in ids], 'news': news_inputs,
                         'priceSessions': prices.get('tickers', {}).get(symbol, {})}
        previous = cached(ticker_name, ticker_inputs)
        if previous is not None:
            generated[ticker_name] = previous
            similarity.extend(previous['similarityRecords'])
            continue
        ticker_similarity = []
        for t in subset:
            opened = instant(t['opened']); day = opened.astimezone(NY).date().isoformat(); float_item = None
            same = issuer and str(issuer.get('cik', '')).lstrip('0') == str(profile.get('cik', '')).lstrip('0') and profile.get('cik')
            if same:
                possible = []
                for item in issuer.get('observations', []):
                    filing = issuer.get('filings', {}).get(item.get('filingId'))
                    if item.get('metric') != 'floatShares' or not isinstance(item.get('value'), (int, float)) or item['value'] <= 0 or item['asOf'] > day or item.get('shareBasisDate', item['asOf']) > day or not filing or not available(filing, opened): continue
                    if issuer.get('quotedShareClass') and item.get('shareClass') != issuer['quotedShareClass']: continue
                    if any(e.get('affectsShareBasis') and item.get('shareBasisDate', item['asOf']) < e['asOf'] <= day and available(issuer['filings'].get(e['filingId'], {}), opened) for e in issuer.get('events', [])): continue
                    possible.append(item)
                if possible: float_item = max(possible, key=lambda x: (x['asOf'], issuer['filings'][x['filingId']]['filedOn']))
            context = capital_by_trade.get(t['id']); estimate = context.get('marketCapEstimate') if context and context.get('entryAt') == t['opened'] and context.get('symbol') == symbol else None
            if estimate and estimate.get('price') != t.get('entryPrice'): estimate = None
            if not same: estimate = None
            ticker_similarity.append({'tradeId': t['id'], 'symbol': symbol, 'opened': t['opened'], 'float': float_item,
                                      'marketCap': estimate if estimate and estimate.get('scope') == 'issuer_common_equity' else None})
        similarity.extend(ticker_similarity)
        r_trades = [{**trade, '_classificationPnl': trade['pnl'], 'pnl': trade_rows[trade['id']]['pnlR']} for trade in subset if trade_rows[trade['id']]['pnlR'] is not None]
        generated[ticker_name] = {'schemaVersion': 1, 'tradeSignature': ticker_signatures[symbol], 'symbol': symbol, 'profile': profile,
            'tradeIds': ids, 'sessions': days, 'statistics': stats(subset),
            'statisticsR': stats(r_trades, 'R'), 'tradesWithoutRisk': len(subset) - len(r_trades),
            'capital': issuer, 'news': {'articles': ticker_articles, 'trades': matched, 'reviews': ticker_reviews},
            'priceSessions': prices.get('tickers', {}).get(symbol, {}), 'similarityRecords': ticker_similarity}
    generated['ticker-summary.json'] = {'schemaVersion': 1, 'tickers': ticker_summary}
    trade_order = {trade['id']: position for position, trade in enumerate(trades)}
    similarity.sort(key=lambda item: trade_order[item['tradeId']])
    generated['similarity-index.json'] = {'schemaVersion': 1, 'sourceGeneratedAt': data.get('generatedAt'), 'records': similarity}
    spikes = spike_index(root, data, news)
    generated['spike-index.json'] = cached('spike-index.json', [spikes]) or spikes
    for day, ids in sorted(by_day.items()):
        subset = [by_id[i] for i in ids]; symbols = sorted({t['symbol'] for t in subset})
        name = f'sessions/{day}.json'
        generated[name] = cached(name, subset) or {'schemaVersion': 1, 'date': day, 'tradeIds': ids, 'statistics': stats(subset),
            'tickers': {symbol: {'tradeIds': [t['id'] for t in subset if t['symbol'] == symbol], 'statistics': stats([t for t in subset if t['symbol'] == symbol])} for symbol in symbols}}
    metric_payloads = {}
    for path in sorted((root / 'data/generated/metrics').glob('*.json')):
        name = f'metrics/{path.name}'
        raw = path.read_bytes()
        value = json.loads(raw)
        dependencies[name] = metrics_dependency(value)
        metric_payloads[name] = raw
    payloads = {name: encode(value) for name, value in generated.items()}
    payloads.update(metric_payloads)
    manifest = {'schemaVersion': 1, 'inputs': {name: digest((root / name).read_bytes()) for name in INPUTS if (root / name).is_file()}, 'dependencies': dependencies,
                'files': {name: digest(value) for name, value in sorted(payloads.items())}}
    payloads['manifest.json'] = encode(manifest)
    return payloads


def build(root=ROOT, check=False):
    target = root / 'data/generated'
    build_session_volume(root=root, check=check)
    for name in ('data/news/trade-context.json', 'data/sec/trade-capital.json'):
        source = root / name
        if check:
            version = version_path(source)
            if not version.is_file() or version.read_bytes() != marker(source.read_bytes()):
                raise ValueError(f'Source version marker is stale: {name}')
        else:
            sync_source_marker(source)
    old_manifest = read(root, 'data/generated/manifest.json') if (target / 'manifest.json').is_file() else {'files': {}}
    expected = artifacts(root, None if check else old_manifest)
    changed = []
    for name, contents in expected.items():
        path = target / name
        if not path.is_file() or path.read_bytes() != contents:
            changed.append(name)
            if not check:
                path.parent.mkdir(parents=True, exist_ok=True)
                temp = path.with_name(path.name + '.tmp'); temp.write_bytes(contents); temp.replace(path)
    stale = set(old_manifest.get('files', {})) - set(expected)
    for name in sorted(stale):
        path = (target / name).resolve()
        if not path.is_relative_to(target.resolve()): raise ValueError('Invalid generated path')
        if path.is_file():
            changed.append(name)
            if not check: path.unlink()
    if check and changed: raise ValueError(f'Generated artifacts stale: {len(changed)} file(s)')
    if (root / 'scripts/build_reversion_study.js').is_file():
        subprocess.run(['node', str(root / 'scripts/build_reversion_study.js'), *(['--check'] if check else [])], cwd=root, check=True)
    build_price_studies(root=root, check=check)
    build_volume_weighted_movement(root=root, all_tickers=True, check=check)
    build_market_statistics(root=root, check=check)
    if not check:
        build_storage_sizes(root)
    return {'files': len(expected), 'changed': len(changed)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--check', action='store_true'); args = parser.parse_args()
    print(json.dumps(build(check=args.check)))
