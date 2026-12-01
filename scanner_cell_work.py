# Replace the original scanner block with this code.
# Required external definitions: SEC_USER_AGENT, schedule, previous_session,
# THREADS, INTRADAY_INTERVAL, PORCENTAJE_MINIMO, MIN_VOLUME, COLUMNS,
# ARCHIVO_REGISTRO, PROGRESS, PROGRESS_COLUMNS, CACHE, current_tickers,
# MAX_PASSES, RETRY_DELAY, BATCH_SIZE, BATCH_DELAY, MAX_DAYS_PER_RUN,
# dates, atomic_csv, read_csv, and imports for logging, time, requests,
# numpy as np, pandas as pd, and yfinance as yf.

class RateLimitMonitor(logging.Handler):
    def __init__(self):
        super().__init__()
        self.blocked = False

    def emit(self, record):
        message = record.getMessage().lower()
        if any(term in message for term in ('ratelimit', 'rate limit', 'too many requests', '429')):
            self.blocked = True


monitor = RateLimitMonitor()
logger = logging.getLogger('yfinance')
SCHEMA_VERSION = 6
DEEP_SCAN = False  # Set True to retry ticker/session pairs in deep_pending.csv.
PRICE_FIELDS = ['Previous', 'Open', 'High', 'Low', 'Close', 'Volume']
EXTRA_FIELDS = ['Spike_Session']
_cik_cache = {}
_sec_facts_cache = {}
_sec_failed_tickers = set()
PERFORMANCE = {'daily_download_seconds': 0.0, 'intraday_download_seconds': 0.0,
               'analysis_seconds': 0.0, 'sec_seconds': 0.0}
SEC_CACHE = CACHE / 'sec_companyfacts'
SEC_CACHE.mkdir(exist_ok=True)
REQUEST_COUNTS = {'daily': 0, 'intraday': 0, 'sec_companyfacts': 0}
DEEP_PENDING_PATH = CACHE / 'deep_pending.csv'
DEEP_PENDING_COLUMNS = [
    'Fecha', 'Ticker', 'Attempts', 'First_Seen_UTC',
    'Last_Attempt_UTC', 'Last_Reason',
]
PAIR_ISSUES = {}


def log_event(message):
    stamp = pd.Timestamp.now(tz='America/New_York').strftime('%Y-%m-%d %H:%M:%S ET')
    print(f'[{stamp}] {message}', flush=True)


def read_deep_pending():
    if not DEEP_PENDING_PATH.exists():
        return pd.DataFrame(columns=DEEP_PENDING_COLUMNS)
    queue = pd.read_csv(DEEP_PENDING_PATH, dtype={'Fecha': str, 'Ticker': str})
    for column in DEEP_PENDING_COLUMNS:
        if column not in queue.columns:
            queue[column] = np.nan
    queue['Fecha'] = queue['Fecha'].astype(str)
    queue['Ticker'] = queue['Ticker'].astype(str).str.upper()
    queue['Attempts'] = pd.to_numeric(queue['Attempts'], errors='coerce').fillna(0).astype(int)
    return queue[DEEP_PENDING_COLUMNS].drop_duplicates(['Fecha', 'Ticker'], keep='last')


def save_deep_pending(queue):
    queue = queue[DEEP_PENDING_COLUMNS].drop_duplicates(
        ['Fecha', 'Ticker'], keep='last'
    ).sort_values(['Fecha', 'Ticker'])
    atomic_csv(queue, DEEP_PENDING_PATH)
    return queue


def fetch_cik_map():
    global _cik_cache
    if _cik_cache:
        return _cik_cache

    try:
        response = requests.get(
            'https://www.sec.gov/files/company_tickers.json',
            headers={'User-Agent': SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate'},
            timeout=20,
        )
        response.raise_for_status()
        _cik_cache = {
            str(item['ticker']).upper().replace('.', '-'): str(item['cik_str']).zfill(10)
            for item in response.json().values()
        }
    except (requests.RequestException, ValueError, KeyError) as exc:
        print(f'SEC CIK lookup failed: {exc}', flush=True)

    return _cik_cache


def fetch_sec_financials(ticker):
    ticker = str(ticker).upper()
    if ticker in _sec_facts_cache:
        return _sec_facts_cache[ticker]

    cache_path = SEC_CACHE / f'{ticker}.json'
    if cache_path.exists():
        try:
            facts = json.loads(cache_path.read_text(encoding='utf-8'))
            _sec_facts_cache[ticker] = facts
            return facts
        except (OSError, ValueError):
            cache_path.unlink(missing_ok=True)

    cik_map = fetch_cik_map()
    if not cik_map:
        _sec_failed_tickers.add(ticker)
        return None

    cik = cik_map.get(ticker)
    if cik is None:
        # Not all Yahoo tickers have an SEC companyfacts record.
        _sec_failed_tickers.discard(ticker)
        _sec_facts_cache[ticker] = {}
        return {}

    try:
        REQUEST_COUNTS['sec_companyfacts'] += 1
        if REQUEST_COUNTS['sec_companyfacts'] == 1 or REQUEST_COUNTS['sec_companyfacts'] % 25 == 0:
            log_event(f'SEC request {REQUEST_COUNTS["sec_companyfacts"]}: {ticker}.')
        sec_started = time.perf_counter()
        response = requests.get(
            f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json',
            headers={'User-Agent': SEC_USER_AGENT, 'Accept-Encoding': 'gzip, deflate'},
            timeout=20,
        )
        if response.status_code == 404:
            _sec_failed_tickers.discard(ticker)
            _sec_facts_cache[ticker] = {}
            return {}
        response.raise_for_status()
        PERFORMANCE['sec_seconds'] += time.perf_counter() - sec_started
        facts = response.json()
        if not isinstance(facts, dict) or 'facts' not in facts:
            raise ValueError('Invalid SEC companyfacts response')
        _sec_facts_cache[ticker] = facts
        temp = cache_path.with_suffix('.json.tmp')
        temp.write_text(json.dumps(facts), encoding='utf-8')
        temp.replace(cache_path)
        _sec_failed_tickers.discard(ticker)
        return facts
    except (requests.RequestException, ValueError) as exc:
        _sec_failed_tickers.add(ticker)
        print(f'SEC request failed for {ticker}: {exc}', flush=True)
        return None


def get_sec_metric_on_date(ticker, date_str, metric_names, required_unit='shares'):
    """Return the latest SEC observation publicly filed by the target date."""
    facts = fetch_sec_financials(ticker)
    if not facts or 'facts' not in facts:
        return np.nan

    target_dt = pd.Timestamp(date_str).normalize()
    candidates = []

    for taxonomy_name, taxonomy in facts['facts'].items():
        for priority, metric_name in enumerate(metric_names):
            metric = taxonomy.get(metric_name)
            if metric is None:
                continue
            for observation in metric.get('units', {}).get(required_unit, []):
                filed = observation.get('filed')
                end = observation.get('end')
                value = observation.get('val')
                if not filed or not end or value is None:
                    continue
                try:
                    filed_dt = pd.Timestamp(filed).normalize()
                    end_dt = pd.Timestamp(end).normalize()
                    number = float(value)
                except (TypeError, ValueError):
                    continue
                if filed_dt <= target_dt and end_dt <= target_dt and np.isfinite(number) and number >= 0:
                    candidates.append((end_dt, filed_dt, -priority, number))

    if not candidates:
        return np.nan
    return max(candidates)[-1]


def valid_pairs(pairs):
    pairs = pairs.copy()
    for field in ['Ticker'] + PRICE_FIELDS + EXTRA_FIELDS:
        if field not in pairs.columns:
            pairs[field] = np.nan
    for field in PRICE_FIELDS:
        pairs[field] = pd.to_numeric(pairs[field], errors='coerce')
    valid = (
        np.isfinite(pairs[PRICE_FIELDS]).all(axis=1)
        & (pairs[['Previous', 'Open', 'High', 'Low', 'Close']] > 0).all(axis=1)
        & (pairs['Volume'] >= 0)
    )
    return pairs.loc[valid, ['Ticker'] + PRICE_FIELDS + EXTRA_FIELDS].copy()


def ticker_frame(raw, ticker):
    if raw is None or raw.empty:
        return pd.DataFrame()
    if isinstance(raw.columns, pd.MultiIndex):
        if ticker in raw.columns.get_level_values(0):
            return raw[ticker].copy()
        if ticker in raw.columns.get_level_values(1):
            return raw.xs(ticker, axis=1, level=1).copy()
        return pd.DataFrame()
    return raw.copy()


def summarize_ticker(daily, intraday, previous, target):
    return summarize_ticker_with_reason(daily, intraday, previous, target)[0]


def summarize_ticker_with_reason(daily, intraday, previous, target):
    def reject(reason):
        return None, reason

    if daily.empty:
        return reject('no_daily_data')
    if intraday.empty:
        return reject('no_intraday_data')

    index = pd.DatetimeIndex(pd.to_datetime(daily.index))
    daily.index = index.tz_localize(None).normalize()
    previous_dt = pd.Timestamp(previous).normalize()
    target_dt = pd.Timestamp(target).normalize()
    if previous_dt not in daily.index:
        return reject('missing_previous_session_daily_bar')
    if target_dt not in daily.index:
        return reject('missing_target_session_daily_bar')

    previous_close = float(daily.loc[previous_dt, 'Close'])
    day = daily.loc[target_dt]
    day_values = pd.to_numeric(day[['Open', 'High', 'Low', 'Close', 'Volume']], errors='coerce')
    if not np.isfinite(previous_close) or previous_close <= 0 or not np.isfinite(day_values).all():
        return reject('invalid_previous_close_or_daily_values')
    if (day_values[['Open', 'High', 'Low', 'Close']] <= 0).any() or day_values['Volume'] < 0:
        return reject('nonpositive_daily_price_or_negative_volume')

    intraday_index = pd.DatetimeIndex(intraday.index)
    if intraday_index.tz is None:
        return reject('intraday_index_has_no_timezone')
    intraday.index = intraday_index.tz_convert('America/New_York')
    intraday = intraday.loc[intraday.index.normalize() == target_dt.tz_localize('America/New_York')].copy()
    intraday = intraday.loc[~intraday.index.duplicated(keep='last')].sort_index()
    if intraday.empty:
        return reject('no_intraday_bars_on_target_date')

    market_day = schedule.loc[target_dt]
    opening = pd.Timestamp(market_day['market_open']).tz_convert('America/New_York')
    closing = pd.Timestamp(market_day['market_close']).tz_convert('America/New_York')
    start = target_dt.tz_localize('America/New_York') + pd.Timedelta(hours=4)
    end = target_dt.tz_localize('America/New_York') + pd.Timedelta(hours=20)
    intraday = intraday.loc[(intraday.index >= start) & (intraday.index < end)].copy()
    if intraday.empty:
        return reject('no_intraday_bars_in_extended_session_window')

    try:
        interval = pd.Timedelta(INTRADAY_INTERVAL)
    except (TypeError, ValueError):
        raise ValueError(f'Unsupported INTRADAY_INTERVAL: {INTRADAY_INTERVAL}')
    if interval <= pd.Timedelta(0):
        raise ValueError('INTRADAY_INTERVAL must be positive')

    for field in ('High', 'Low', 'Volume'):
        intraday[field] = pd.to_numeric(intraday[field], errors='coerce')
    if (
        not np.isfinite(intraday[['High', 'Low', 'Volume']]).all().all()
        or (intraday[['High', 'Low']] <= 0).any().any()
        or (intraday['Volume'] < 0).any()
    ):
        return reject('invalid_intraday_prices_or_volume')

    bar_end = intraday.index + interval
    if not ((intraday.index < closing) & (bar_end > opening)).any():
        return reject('no_intraday_bar_overlaps_regular_session')

    daily_high = float(day_values['High'])
    intraday_high = float(intraday['High'].max())
    high = max(daily_high, intraday_high)
    low = min(float(day_values['Low']), float(intraday['Low'].min()))
    sessions = set()

    if np.isclose(daily_high, high, rtol=1e-8, atol=1e-8):
        sessions.add('Regular')
    for stamp in intraday.index[np.isclose(intraday['High'], high, rtol=1e-8, atol=1e-8)]:
        finish = stamp + interval
        if finish <= opening:
            sessions.add('Premarket')
        elif stamp >= closing:
            sessions.add('After-hours')
        elif stamp >= opening and finish <= closing:
            sessions.add('Regular')
        else:
            sessions.add('Indeterminate')

    spike_session = next(iter(sessions)) if len(sessions) == 1 else 'Indeterminate'
    # Volume is an estimated extended-hours total when full intraday coverage is available.
    total_volume = max(float(day_values['Volume']), float(intraday['Volume'].sum()))
    return {
        'Previous': previous_close,
        'Open': float(day_values['Open']),
        'High': high,
        'Low': low,
        'Close': float(day_values['Close']),
        'Volume': total_volume,
        'Spike_Session': spike_session,
    }, None


def download_ohlcv(tickers, targets):
    monitor.blocked = False
    rows = {target: [] for target in targets}
    issues = {}
    if not tickers or not targets:
        return {
            target: valid_pairs(pd.DataFrame())
            for target in targets
        }, False, issues

    try:
        end = (pd.Timestamp(max(targets)) + pd.Timedelta(days=1)).strftime('%Y-%m-%d')
        start = min(targets)
        previous = min(previous_session[target] for target in targets)
        options = dict(auto_adjust=False, progress=False, threads=THREADS,
                       timeout=30, group_by='ticker')
        REQUEST_COUNTS['daily'] += 1
        started = time.perf_counter()
        daily = yf.download(tickers, start=previous, end=end, interval='1d', **options)
        PERFORMANCE['daily_download_seconds'] += time.perf_counter() - started
        if monitor.blocked:
            return {}, True, issues
        REQUEST_COUNTS['intraday'] += 1
        started = time.perf_counter()
        intraday = yf.download(tickers, start=start, end=end, interval=INTRADAY_INTERVAL,
                               prepost=True, ignore_tz=False, **options)
        PERFORMANCE['intraday_download_seconds'] += time.perf_counter() - started
        if monitor.blocked:
            return {}, True, issues

        started = time.perf_counter()
        for ticker in tickers:
            daily_frame = ticker_frame(daily, ticker)
            intraday_frame = ticker_frame(intraday, ticker)
            for target in targets:
                try:
                    result, reason = summarize_ticker_with_reason(
                        daily_frame.copy(),
                        intraday_frame.copy(),
                        previous_session[target],
                        target,
                    )
                    if result is not None:
                        rows[target].append({'Ticker': ticker, **result})
                    else:
                        issues[(target, str(ticker).upper())] = reason
                except Exception as exc:
                    reason = f'analysis_exception:{type(exc).__name__}'
                    issues[(target, str(ticker).upper())] = reason
                    log_event(f'{target} {ticker}: {reason}: {exc}')

        PERFORMANCE['analysis_seconds'] += time.perf_counter() - started
        return {
            target: valid_pairs(pd.DataFrame(records, columns=['Ticker'] + PRICE_FIELDS + EXTRA_FIELDS))
            for target, records in rows.items()
        }, False, issues
    except Exception as exc:
        print(f'Download error: {exc}', flush=True)
        blocked = monitor.blocked or any(term in str(exc).lower()
                                         for term in ('rate limit', 'too many requests', '429'))
        if not blocked:
            reason = f'batch_download_exception:{type(exc).__name__}'
            issues = {
                (target, str(ticker).upper()): reason
                for target in targets
                for ticker in tickers
            }
        return {}, blocked, issues


def winner_rows(pairs):
    if pairs.empty:
        return pairs
    changes = (pairs['High'] / pairs['Previous'] - 1) * 100
    return pairs.loc[(changes >= PORCENTAJE_MINIMO) & (pairs['Volume'] >= MIN_VOLUME)]


def save_alerts(target, pairs):
    global history
    for i, row in winner_rows(pairs).iterrows():
        ticker = str(row['Ticker']).upper()
        previous = float(row['Previous'])
        close_price = float(row['Close'])
        shares = get_sec_metric_on_date(
            ticker, target, ['CommonStockSharesOutstanding'], 'shares'
        )
        # EntityPublicFloat is a USD market value, not freely tradable share count.
        public_float_usd = get_sec_metric_on_date(ticker, target, ['EntityPublicFloat'], 'USD')
        market_cap = shares * close_price if np.isfinite(shares) else np.nan
        spike_pct = (float(row['High']) / previous - 1) * 100
        record = pd.DataFrame([{
            'Date': target,
            'Ticker': ticker,
            'Previous_Close': previous,
            'Open': float(row['Open']),
            'High': float(row['High']),
            'Low': float(row['Low']),
            'Close': close_price,
            'Gap_Percentage': round((float(row['Open']) / previous - 1) * 100, 4),
            'Spike_Percentage': round(spike_pct, 4),
            'Close_Percentage': round((close_price / previous - 1) * 100, 4),
            'Volume': float(row['Volume']),
            'Spike_Session': row['Spike_Session'],
            'Shares_Outstanding': shares,
            'Market_Cap': market_cap,
            'Public_Float': public_float_usd,
        }], columns=COLUMNS)

        key = (history['Date'].astype(str) == str(target)) & (history['Ticker'] == ticker)
        existing = history.loc[key, COLUMNS].reset_index(drop=True)
        if len(existing) == 1:
            try:
                pd.testing.assert_frame_equal(existing, record, check_dtype=False)
                continue
            except AssertionError:
                pass
        history = pd.concat([history.loc[~key], record], ignore_index=True)
        history = history.sort_values(['Date', 'Spike_Percentage'], ascending=[False, False])
        atomic_csv(history, ARCHIVO_REGISTRO)
        print(f'Matched {target} | {ticker} | Spike: +{spike_pct:.2f}% | '
              f'Volume: {row["Volume"]:,.0f} | Market cap: {market_cap:,.0f} | '
              f'Public float (USD): {public_float_usd:,.0f}', flush=True)


def save_progress(target, tickers, pairs, deep_keys):
    global progress
    expected = set(tickers)
    price_pending = expected - set(pairs['Ticker'].astype(str).str.upper())
    winners = set(winner_rows(pairs)['Ticker'].astype(str).str.upper())
    sec_pending = winners.intersection(_sec_failed_tickers)
    deep_for_date = {ticker for date, ticker in deep_keys if date == target}
    deep_waiting = price_pending.intersection(deep_for_date)
    pending = sorted(price_pending | sec_pending)

    if not pending:
        status = 'COMPLETE'
    elif price_pending and price_pending.issubset(deep_waiting) and not sec_pending:
        status = 'DEEP_PENDING'
    else:
        status = 'PARTIAL'

    row = pd.DataFrame([{
        'Fecha': target,
        'Status': status,
        'Eligible': len(expected),
        'Valid': len(expected) - len(price_pending),
        'Pending': len(pending),
        'Updated_UTC': pd.Timestamp.now(tz='UTC').isoformat(),
        'Schema_Version': SCHEMA_VERSION,
    }])
    progress = pd.concat([progress.loc[progress['Fecha'] != target], row], ignore_index=True)
    atomic_csv(progress.sort_values('Fecha', ascending=False), PROGRESS)
    atomic_csv(pd.DataFrame({'Ticker': pending}), CACHE / f'{target}_pending.csv')
    return price_pending, sec_pending


def update_deep_queue(queue, states, deep_mode):
    now = pd.Timestamp.now(tz='UTC').isoformat()
    by_key = {
        (str(row['Fecha']), str(row['Ticker']).upper()): row
        for row in queue.to_dict('records')
    }

    for target, state in states.items():
        resolved = set(state['pairs']['Ticker'].astype(str).str.upper())
        for ticker in resolved:
            by_key.pop((target, ticker), None)

        for ticker in set(state['price_pending']):
            key = (target, ticker)
            reason = PAIR_ISSUES.get(
                key,
                'no_valid_data_after_max_passes',
            )
            if key in by_key:
                if deep_mode:
                    by_key[key]['Attempts'] = int(by_key[key].get('Attempts', 0)) + 1
                    by_key[key]['Last_Attempt_UTC'] = now
                by_key[key]['Last_Reason'] = reason
            else:
                by_key[key] = {
                    'Fecha': target,
                    'Ticker': ticker,
                    'Attempts': 1,
                    'First_Seen_UTC': now,
                    'Last_Attempt_UTC': now,
                    'Last_Reason': reason,
                }

    return save_deep_pending(
        pd.DataFrame(list(by_key.values()), columns=DEEP_PENDING_COLUMNS)
    )


def add_issues_to_deep_queue(queue, issue_map):
    now = pd.Timestamp.now(tz='UTC').isoformat()
    by_key = {
        (str(row['Fecha']), str(row['Ticker']).upper()): row
        for row in queue.to_dict('records')
    }

    for (target, ticker), reason in issue_map.items():
        key = (str(target), str(ticker).upper())
        if key in by_key:
            by_key[key]['Last_Reason'] = reason
        else:
            by_key[key] = {
                'Fecha': key[0],
                'Ticker': key[1],
                'Attempts': 1,
                'First_Seen_UTC': now,
                'Last_Attempt_UTC': now,
                'Last_Reason': reason,
            }

    return save_deep_pending(
        pd.DataFrame(list(by_key.values()), columns=DEEP_PENDING_COLUMNS)
    )


def prune_resolved_from_deep_queue(queue, states):
    resolved_keys = set()
    for target, state in states.items():
        for ticker in set(state['pairs']['Ticker'].astype(str).str.upper()):
            resolved_keys.add((target, ticker))

    if queue.empty:
        return queue

    keep = [
        (str(row['Fecha']), str(row['Ticker']).upper()) not in resolved_keys
        for _, row in queue.iterrows()
    ]
    return save_deep_pending(queue.loc[keep].copy())


def scan_block(targets):
    global deep_pending
    if not targets:
        log_event('No sessions selected for this run.')
        return True

    deep_keys = set(zip(
        deep_pending['Fecha'].astype(str),
        deep_pending['Ticker'].astype(str).str.upper(),
    ))
    states = {}
    log_event(
        f'Starting {"DEEP" if DEEP_SCAN else "NORMAL"} scan: '
        f'{len(targets)} sessions, {len(deep_keys)} deep-pending pairs.'
    )

    for target in targets:
        snapshot = CACHE / f'{target}_universe.csv'
        if not snapshot.exists():
            atomic_csv(pd.DataFrame({'Ticker': current_tickers}), snapshot)
        tickers = pd.read_csv(snapshot, dtype=str)['Ticker'].dropna().str.upper().unique().tolist()
        path = CACHE / f'{target}_prices.csv'
        raw = (pd.read_csv(path, dtype={'Ticker': str}) if path.exists()
               else pd.DataFrame(columns=['Ticker'] + PRICE_FIELDS + EXTRA_FIELDS))
        pairs = valid_pairs(raw.loc[raw['Ticker'].isin(tickers)].drop_duplicates('Ticker', keep='last'))
        save_alerts(target, pairs)

        all_price_pending, sec_pending = save_progress(target, tickers, pairs, deep_keys)
        queued = all_price_pending.intersection(
            ticker for date, ticker in deep_keys if date == target
        )
        active_price_pending = all_price_pending if DEEP_SCAN else all_price_pending - queued
        states[target] = {
            'tickers': tickers,
            'path': path,
            'pairs': pairs,
            'price_pending': active_price_pending,
            'all_price_pending': all_price_pending,
            'sec_pending': sec_pending,
        }
        log_event(
            f'{target}: cached={len(pairs)}/{len(tickers)}, '
            f'price_pending={len(all_price_pending)}, deep_queued={len(queued)}, '
            f'active_now={len(active_price_pending)}, sec_pending={len(sec_pending)}.'
        )

    for attempt in range(MAX_PASSES):
        if not any(
            state['price_pending'] or state['sec_pending']
            for state in states.values()
        ):
            break

        log_event(f'Pass {attempt + 1}/{MAX_PASSES} starting.')
        if attempt:
            wait_seconds = RETRY_DELAY * (2 ** (attempt - 1))
            log_event(f'Waiting {wait_seconds}s before retry.')
            time.sleep(wait_seconds)

        for target, state in states.items():
            if state['sec_pending']:
                retry_rows = state['pairs'].loc[
                    state['pairs']['Ticker'].isin(state['sec_pending'])
                ]
                save_alerts(target, retry_rows)
                state['all_price_pending'], state['sec_pending'] = save_progress(
                    target, state['tickers'], state['pairs'], deep_keys
                )

        missing_prices = sorted(set().union(
            *(state['price_pending'] for state in states.values())
        ))
        batches = (len(missing_prices) + BATCH_SIZE - 1) // BATCH_SIZE
        log_event(
            f'Pass {attempt + 1}: requesting {len(missing_prices)} tickers '
            f'across {batches} batches.'
        )

        for offset in range(0, len(missing_prices), BATCH_SIZE):
            batch = missing_prices[offset:offset + BATCH_SIZE]
            active = [target for target, state in states.items()
                      if state['price_pending'].intersection(batch)]
            if not active:
                continue

            batch_number = offset // BATCH_SIZE + 1
            log_event(
                f'Batch {batch_number}/{batches}: requesting {len(batch)} '
                f'tickers for {len(active)} sessions.'
            )
            batch_started = time.perf_counter()
            results, blocked, batch_issues = download_ohlcv(batch, active)
            log_event(
                f'Batch {batch_number}/{batches} returned in '
                f'{time.perf_counter() - batch_started:.1f}s.'
            )

            for target in active:
                state = states[target]
                new = results.get(target, pd.DataFrame())
                returned_valid = len(new)
                if not new.empty:
                    new = new.loc[new['Ticker'].isin(state['price_pending'])]
                    if not new.empty:
                        state['pairs'] = pd.concat(
                            [state['pairs'], new], ignore_index=True
                        ).drop_duplicates('Ticker', keep='last')
                        atomic_csv(state['pairs'], state['path'])
                        save_alerts(target, new)

                accepted = len(new)
                target_issues = {
                    ticker: reason
                    for (issue_date, ticker), reason in batch_issues.items()
                    if issue_date == target and ticker in state['price_pending']
                }
                PAIR_ISSUES.update({
                    (target, ticker): reason
                    for ticker, reason in target_issues.items()
                })
                if target_issues and not DEEP_SCAN:
                    deep_pending = add_issues_to_deep_queue(
                        deep_pending,
                        {
                            (target, ticker): reason
                            for ticker, reason in target_issues.items()
                        },
                    )
                    deep_keys = set(zip(
                        deep_pending['Fecha'].astype(str),
                        deep_pending['Ticker'].astype(str).str.upper(),
                    ))
                reason_counts = {}
                for reason in target_issues.values():
                    reason_counts[reason] = reason_counts.get(reason, 0) + 1
                reason_summary = ', '.join(
                    f'{reason}={count}'
                    for reason, count in sorted(
                        reason_counts.items(),
                        key=lambda item: (-item[1], item[0]),
                    )[:4]
                ) or 'no per-ticker rejection recorded'
                log_event(
                    f'{target}: batch returned {returned_valid} valid rows; '
                    f'accepted {accepted}; unresolved in batch '
                    f'{len(target_issues)} ({reason_summary}).'
                )

                state['all_price_pending'], state['sec_pending'] = save_progress(
                    target, state['tickers'], state['pairs'], deep_keys
                )
                queued = state['all_price_pending'].intersection(
                    ticker for date, ticker in deep_keys if date == target
                )
                state['price_pending'] = (
                    state['all_price_pending'] if DEEP_SCAN
                    else state['all_price_pending'] - queued
                )
                log_event(
                    f'{target}: cached={len(state["pairs"])}/'
                    f'{len(state["tickers"])}, '
                    f'price_pending={len(state["all_price_pending"])}, '
                    f'deep_queued={len(queued)}, '
                    f'sec_pending={len(state["sec_pending"])}.'
                )

            if blocked:
                log_event(
                    'Yahoo rate limit detected; saving progress as PARTIAL '
                    'without classifying the unattempted pairs as deep.'
                )
                deep_pending = prune_resolved_from_deep_queue(
                    deep_pending,
                    states,
                )
                refreshed_keys = set(zip(
                    deep_pending['Fecha'].astype(str),
                    deep_pending['Ticker'].astype(str).str.upper(),
                ))
                for target, state in states.items():
                    save_progress(
                        target, state['tickers'], state['pairs'], refreshed_keys
                    )
                return False

            time.sleep(BATCH_DELAY)

    deep_pending = update_deep_queue(deep_pending, states, DEEP_SCAN)
    deep_keys = set(zip(
        deep_pending['Fecha'].astype(str),
        deep_pending['Ticker'].astype(str).str.upper(),
    ))
    for target, state in states.items():
        state['all_price_pending'], state['sec_pending'] = save_progress(
            target, state['tickers'], state['pairs'], deep_keys
        )

    log_event(
        f'Scan finished. Deep queue contains {len(deep_pending)} '
        f'date/ticker pairs.'
    )
    if not deep_pending.empty:
        reason_counts = (
            deep_pending['Last_Reason']
            .fillna('unknown_reason')
            .value_counts()
            .head(8)
        )
        log_event(
            'Deep queue reason counts: '
            + ', '.join(
                f'{reason}={count}'
                for reason, count in reason_counts.items()
            )
        )
    return not any(
        state['all_price_pending'] or state['sec_pending']
        for state in states.values()
    )


progress = read_csv(PROGRESS, PROGRESS_COLUMNS).drop_duplicates('Fecha', keep='last')
history = read_csv(ARCHIVO_REGISTRO, COLUMNS)
deep_pending = read_deep_pending()
progress['Schema_Version'] = pd.to_numeric(progress['Schema_Version'], errors='coerce')
progress['Fecha'] = progress['Fecha'].astype(str)

complete = set(progress.loc[
    (progress['Status'] == 'COMPLETE') & (progress['Schema_Version'] == SCHEMA_VERSION), 'Fecha'
])
partial = set(progress.loc[
    (progress['Status'] == 'PARTIAL')
    | ((progress['Schema_Version'] != SCHEMA_VERSION) & (progress['Status'] != 'DEEP_PENDING')),
    'Fecha'
])
deep_days = set(deep_pending['Fecha'].astype(str)).intersection(dates)

new_days = [
    day for day in dates
    if day not in complete and day not in partial and day not in deep_days
]
retry_days = [day for day in dates if day in partial]
if DEEP_SCAN:
    retry_days = [day for day in dates if day in partial or day in deep_days]
retry_budget = (min(len(retry_days), max(1, MAX_DAYS_PER_RUN // 3)) if new_days
                else min(len(retry_days), MAX_DAYS_PER_RUN))
if MAX_DAYS_PER_RUN == 1 and new_days:
    retry_budget = 0

retry_order = progress.loc[progress['Fecha'].isin(retry_days)].sort_values(
    'Updated_UTC', na_position='first'
)['Fecha'].tolist()
for day in sorted(set(retry_days) - set(retry_order)):
    retry_order.append(day)
selected = sorted(
    new_days[:MAX_DAYS_PER_RUN - retry_budget] + retry_order[:retry_budget], reverse=True
)

log_event(
    f'Run mode={"DEEP" if DEEP_SCAN else "NORMAL"}; selected_sessions={len(selected)}; '
    f'new_sessions={len(new_days)}; partial_sessions={len(partial)}; '
    f'deep_sessions={len(deep_days)}; deep_pairs={len(deep_pending)}; '
    f'deep_queue_ignored={0 if DEEP_SCAN else len(deep_pending)}.'
)
if not selected:
    log_event('Nothing to scan. Deep pending pairs remain saved for deep mode.')

logger.addHandler(monitor)
try:
    scan_block(selected)
finally:
    logger.removeHandler(monitor)

print('Performance seconds: ' + ', '.join(
    f'{key}={value:.1f}' for key, value in PERFORMANCE.items()
))
print('Request counts: ' + ', '.join(
    f'{key}={value}' for key, value in REQUEST_COUNTS.items()
))
print(f'\nTotal alerts: {len(history)} | '
      f'Complete days: {(progress.Status == "COMPLETE").sum()} | '
      f'Partial days: {(progress.Status == "PARTIAL").sum()} | '
      f'Deep pending pairs: {len(deep_pending)}')
display(progress.sort_values('Fecha', ascending=False).head(20))
print(f'Matching spike and volume alerts: {len(history)}')
display(history.head(20))
