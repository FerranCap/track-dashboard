"""Launch Track Dashboard in a dedicated local desktop window."""

import ctypes
from ctypes import wintypes
import http.server
import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import tempfile
import re
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from urllib.request import Request, urlopen
from urllib.parse import urlencode
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, unquote, urlsplit

from chart_corrections import get_state, review_chart, save_correction, save_correction_batch, reset_chart
from build_price_studies import build_ticker, cached_study, status as price_study_status
from build_query_data import refresh_ticker_metrics
from watchlist_pattern_study import study_key

ROOT = Path(__file__).resolve().parent.parent
PORT = 8765
PROFILE = ROOT / '.cache' / 'desktop-profile'
NATIVE_PROFILE = ROOT / '.cache' / 'native-profile'
WATCHLIST_FILE = ROOT / '.cache' / 'watchlist' / 'entries.json'
ALPACA_CREDENTIALS = ROOT / '.cache' / 'alpaca' / 'credentials.bin'
WATCHLIST_LOCK = threading.Lock()
CAPTURE_PROGRESS = {}
CAPTURE_PROGRESS_LOCK = threading.Lock()
PATTERN_PROGRESS = {}
PATTERN_PROGRESS_LOCK = threading.Lock()
ACTIVE_STUDY_KEYS = set()
ACTIVE_CAPTURES = set()
VERIFIED_STUDIES = {}
STUDY_GENERATION = 0
REQUEST_CONDITION = threading.Condition()
ACTIVE_REQUESTS = 0
DRAINING = False
TICKER_PATTERN = r'[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?'


class DataBlob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def protect_alpaca_credentials(key, secret):
    raw = json.dumps({'key': key, 'secret': secret}).encode('utf-8')
    buffer = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
    source = DataBlob(len(raw), buffer)
    encrypted = DataBlob()
    if not ctypes.windll.crypt32.CryptProtectData(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(encrypted)):
        raise OSError('Could not protect credentials')
    try:
        return ctypes.string_at(encrypted.data, encrypted.size)
    finally:
        ctypes.windll.kernel32.LocalFree(encrypted.data)


def read_alpaca_credentials():
    raw = ALPACA_CREDENTIALS.read_bytes()
    buffer = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
    source = DataBlob(len(raw), buffer)
    decrypted = DataBlob()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(decrypted)):
        raise OSError('Could not read credentials')
    try:
        return json.loads(ctypes.string_at(decrypted.data, decrypted.size).decode('utf-8'))
    finally:
        ctypes.windll.kernel32.LocalFree(decrypted.data)


def fetch_alpaca_session(ticker):
    if not re.fullmatch(TICKER_PATTERN, ticker):
        raise ValueError('Invalid ticker')
    credentials = read_alpaca_credentials()
    now = datetime.now(ZoneInfo('America/New_York'))
    start = now.replace(hour=4, minute=0, second=0, microsecond=0)
    if now < start:
        return {'date': now.date().isoformat(), 'bars': [], 'updatedAt': now.isoformat()}
    params = {'symbols': ticker, 'timeframe': '1Min', 'start': start.astimezone(timezone.utc).isoformat(),
              'end': now.astimezone(timezone.utc).isoformat(), 'feed': 'iex', 'limit': 10000, 'adjustment': 'raw'}
    bars = []
    for _ in range(10):
        request = Request('https://data.alpaca.markets/v2/stocks/bars?' + urlencode(params),
                          headers={'APCA-API-KEY-ID': credentials['key'], 'APCA-API-SECRET-KEY': credentials['secret']})
        with urlopen(request, timeout=15) as response:
            data = json.load(response)
        for bar in data.get('bars', {}).get(ticker, []):
            timestamp = datetime.fromisoformat(bar['t'].replace('Z', '+00:00')).astimezone(ZoneInfo('America/New_York'))
            if timestamp.date() == now.date():
                bars.append({'time': timestamp.strftime('%H:%M'), 'open': bar['o'], 'high': bar['h'],
                             'low': bar['l'], 'close': bar['c'], 'volume': bar['v']})
        token = data.get('next_page_token')
        if not token:
            break
        params['page_token'] = token
    else:
        raise ValueError('Too many pages')
    return {'date': now.date().isoformat(), 'bars': bars, 'updatedAt': datetime.now(ZoneInfo('America/New_York')).isoformat()}


def fetch_alpaca_context(ticker):
    if not re.fullmatch(TICKER_PATTERN, ticker):
        raise ValueError('Invalid ticker')
    credentials = read_alpaca_credentials()
    now = datetime.now(ZoneInfo('America/New_York'))
    start = now - timedelta(days=7)
    params = {'symbols': ticker, 'timeframe': '15Min', 'start': start.astimezone(timezone.utc).isoformat(),
              'end': now.astimezone(timezone.utc).isoformat(), 'feed': 'iex', 'limit': 1000, 'adjustment': 'raw'}
    headers = {'APCA-API-KEY-ID': credentials['key'], 'APCA-API-SECRET-KEY': credentials['secret']}
    request = Request('https://data.alpaca.markets/v2/stocks/bars?' + urlencode(params), headers=headers)
    with urlopen(request, timeout=15) as response:
        data = json.load(response)
    bars = []
    for bar in data.get('bars', {}).get(ticker, []):
        timestamp = datetime.fromisoformat(bar['t'].replace('Z', '+00:00')).astimezone(ZoneInfo('America/New_York'))
        bars.append({'time': timestamp.isoformat(), 'open': bar['o'], 'high': bar['h'],
                     'low': bar['l'], 'close': bar['c'], 'volume': bar['v'], 'timestamp': timestamp.timestamp()})
    latest = {'price': bars[-1]['close'], 'time': bars[-1]['time'], 'timestamp': bars[-1]['timestamp'], 'source': '15-minute bar'} if bars else None
    if bars:
        try:
            trade_request = Request(f'https://data.alpaca.markets/v2/stocks/{ticker}/trades/latest?feed=iex', headers=headers)
            with urlopen(trade_request, timeout=10) as response:
                trade = json.load(response).get('trade') or {}
            if trade.get('p') is not None and trade.get('t'):
                trade_time = datetime.fromisoformat(trade['t'].replace('Z', '+00:00')).astimezone(ZoneInfo('America/New_York'))
                latest = {'price': trade['p'], 'time': trade_time.isoformat(), 'timestamp': trade_time.timestamp(), 'source': 'latest trade'}
        except (HTTPError, OSError, ValueError, KeyError, TypeError, URLError):
            pass
    periods = []
    day = start.date()
    while day <= now.date():
        if day.weekday() < 5:
            boundaries = [('PM', 4, 0, 9, 30), ('M', 9, 30, 16, 0), ('AM', 16, 0, 20, 0)]
            for label, start_hour, start_minute, end_hour, end_minute in boundaries:
                period_start = datetime(day.year, day.month, day.day, start_hour, start_minute, tzinfo=ZoneInfo('America/New_York'))
                period_end = datetime(day.year, day.month, day.day, end_hour, end_minute, tzinfo=ZoneInfo('America/New_York'))
                periods.append({'date': day.isoformat(), 'label': label,
                                'start': period_start.timestamp(), 'end': period_end.timestamp()})
        day += timedelta(days=1)
    return {'ticker': ticker, 'bars': bars, 'latest': latest, 'periods': periods,
            'chartStart': start.timestamp(), 'chartEnd': now.timestamp(), 'updatedAt': now.isoformat(), 'feed': 'IEX'}


def alpaca_error_message(exc):
    if isinstance(exc, HTTPError):
        detail = str(exc.reason or '').strip()
        return f'Alpaca returned HTTP {exc.code}' + (f': {detail[:180]}' if detail else '')
    if isinstance(exc, URLError):
        detail = str(exc.reason).strip()
        return f'Connection error: {detail[:180]}' if detail else 'Connection error while contacting Alpaca'
    if isinstance(exc, OSError):
        detail = str(exc).strip()
        return f'Network or local credential error: {detail[:180]}' if detail else 'Network or local credential error'
    if isinstance(exc, ValueError):
        detail = str(exc).strip()
        return f'Invalid Alpaca response: {detail[:180]}' if detail else 'Invalid Alpaca response'
    return f'Unexpected Alpaca response ({type(exc).__name__})'


def invalidate_pattern_studies():
    global STUDY_GENERATION
    with PATTERN_PROGRESS_LOCK:
        STUDY_GENERATION += 1
        VERIFIED_STUDIES.clear()


def remove_watchlist_cache(ticker):
    """Remove only local captures and pattern checkpoints owned by a ticker."""
    if not re.fullmatch(TICKER_PATTERN, ticker):
        raise ValueError('Invalid ticker')
    cache_path = WATCHLIST_FILE.parent
    cache = cache_path.resolve()
    if cache_path.is_symlink() or not cache.is_relative_to(ROOT.resolve()):
        raise ValueError('Invalid watchlist cache path')
    captures = cache / 'captures'
    if captures.is_symlink():
        raise ValueError('Invalid capture path')
    target = captures / ticker
    if target.is_symlink() or not target.resolve().is_relative_to(captures.resolve()):
        raise ValueError('Invalid capture path')
    if target.exists():
        shutil.rmtree(target)
    studies = cache / 'studies'
    if studies.is_symlink():
        raise ValueError('Invalid study path')
    keys = set()
    if studies.is_dir():
        for path in studies.glob('*.json'):
            if path.is_symlink() or not re.fullmatch(r'[a-f0-9]{64}\.json', path.name):
                continue
            try:
                state = json.loads(path.read_text(encoding='utf-8'))
                if state.get('symbol') == ticker:
                    keys.add(path.stem)
            except (OSError, ValueError, TypeError, AttributeError):
                continue
        for folder in studies.glob('*-parts'):
            if folder.is_symlink() or not re.fullmatch(r'[a-f0-9]{64}-parts', folder.name) or not folder.is_dir():
                continue
            parts = list(folder.glob('*.json'))
            try:
                if parts and all(not part.is_symlink() and json.loads(part.read_text(encoding='utf-8')).get('symbol') == ticker for part in parts):
                    keys.add(folder.name[:-6])
            except (OSError, ValueError, TypeError, AttributeError):
                continue
        for key in keys:
            file = studies / (key + '.json')
            folder = studies / (key + '-parts')
            if file.is_symlink() or folder.is_symlink():
                raise ValueError('Invalid study path')
            if file.exists():
                try:
                    if json.loads(file.read_text(encoding='utf-8')).get('symbol') != ticker:
                        continue
                except (OSError, ValueError, TypeError, AttributeError):
                    continue
            if not file.resolve().is_relative_to(studies.resolve()) or not folder.resolve().is_relative_to(studies.resolve()):
                raise ValueError('Invalid study path')
            file.unlink(missing_ok=True)
            if folder.exists():
                shutil.rmtree(folder)
    invalidate_pattern_studies()
    with CAPTURE_PROGRESS_LOCK:
        CAPTURE_PROGRESS.pop(ticker, None)


def set_capture_progress(ticker, phase, value):
    with CAPTURE_PROGRESS_LOCK:
        CAPTURE_PROGRESS[ticker] = {'phase': phase, 'value': value}


def pause_pattern_jobs():
    with PATTERN_PROGRESS_LOCK:
        for job in PATTERN_PROGRESS.values():
            try:
                job['cancel'].write_text('pause', encoding='utf-8')
            except OSError:
                pass


def capture_ticker_status(image, expected):
    metadata = image.with_suffix('.json')
    if metadata.exists():
        try:
            data = json.loads(metadata.read_text(encoding='utf-8'))
            if data.get('version') == 1:
                detected = data.get('ticker')
                return {'tickerStatus': 'match' if detected == expected else 'mismatch' if detected else 'unverified', 'detectedTicker': detected}
        except (OSError, ValueError, TypeError):
            pass
    detected = None
    try:
        result = subprocess.run(
            ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
             '-File', str(ROOT / 'scripts' / 'read_chart_ticker.ps1'), str(image)],
            capture_output=True, timeout=30, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        if result.returncode == 0:
            text = json.loads(result.stdout.decode('utf-8-sig'))
            if isinstance(text, str):
                candidates = set(re.findall(r'(?<![A-Z0-9.])([A-Z][A-Z0-9.]{0,14})\s*[-–—]+\s*[1-9Il][0-9]*\s*MINUTE\b', text.upper()))
                if len(candidates) == 1:
                    detected = candidates.pop()
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    if detected:
        try:
            metadata.write_text(json.dumps({'version': 1, 'ticker': detected}), encoding='utf-8')
        except OSError:
            pass
    return {'tickerStatus': 'match' if detected == expected else 'mismatch' if detected else 'unverified', 'detectedTicker': detected}


def capture_bars(image, ticker_state):
    if ticker_state.get('tickerStatus') != 'match':
        return {'barsStatus': 'pending'}
    output = image.with_suffix('.bars.json')
    if output.exists():
        return {'barsStatus': 'ready'}
    try:
        worker = subprocess.run([sys.executable, str(ROOT / 'scripts/extract_watchlist_bars.py'), '--automatic', str(image)],
                                capture_output=True, check=True, timeout=90,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        result = json.loads(worker.stdout.decode('utf-8'))
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=image.parent, delete=False) as file:
            name = file.name
            json.dump(result, file, ensure_ascii=False)
        try:
            os.replace(name, output)
        finally:
            if os.path.exists(name):
                os.unlink(name)
        return {'barsStatus': 'ready'}
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return {'barsStatus': 'pending'}


class DashboardHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def handle_one_request(self):
        global ACTIVE_REQUESTS
        with REQUEST_CONDITION:
            ACTIVE_REQUESTS += 1
        try:
            super().handle_one_request()
        finally:
            with REQUEST_CONDITION:
                ACTIVE_REQUESTS -= 1
                REQUEST_CONDITION.notify_all()

    def do_GET(self):
        if DRAINING:
            self.send_json(503, {'error': 'Application is closing'})
            return
        request = urlsplit(self.path)
        if request.path == '/api/watchlist-pattern-checkpoint':
            ticker = parse_qs(request.query).get('ticker', [''])[0]
            if not re.fullmatch(TICKER_PATTERN, ticker):
                self.send_json(400, {'error': 'Invalid ticker'})
                return
            directory = WATCHLIST_FILE.parent / 'studies'
            candidates = []
            for path in directory.glob('*.json') if directory.exists() else []:
                try:
                    state = json.loads(path.read_text(encoding='utf-8'))
                    if state.get('symbol') == ticker and state.get('version') == 1:
                        candidates.append((path.stat().st_mtime_ns, state))
                except (OSError, ValueError, TypeError):
                    continue
            state = max(candidates, key=lambda item: item[0])[1] if candidates else None
            checkpoint = None if state is None else {key: state.get(key) for key in ('config', 'state', 'processed', 'total')}
            if state:
                contents = {key: value for key, value in state.items() if key != 'checksum'}
                checksum = hashlib.sha256(json.dumps(contents, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()
                if checksum == state.get('checksum') and isinstance(state.get('result'), dict):
                    checkpoint['result'] = state['result']
                    with PATTERN_PROGRESS_LOCK:
                        key = study_key(ticker, state['config'])
                        checkpoint['verifiedThisRun'] = state.get('state') == 'complete' and VERIFIED_STUDIES.get(key) == checksum
                        checkpoint['active'] = key in ACTIVE_STUDY_KEYS
            self.send_json(200, {'checkpoint': checkpoint})
            return
        if request.path == '/api/watchlist-pattern-progress':
            job = parse_qs(request.query).get('job', [''])[0]
            if not re.fullmatch(r'[a-f0-9]{32}', job):
                self.send_json(400, {'error': 'Invalid job'})
                return
            with PATTERN_PROGRESS_LOCK:
                item = PATTERN_PROGRESS.get(job)
                path = item['progress'] if item else None
                try:
                    state = json.loads(path.read_text(encoding='utf-8')) if path and path.exists() else {'current': 0, 'total': None}
                except (OSError, ValueError):
                    state = {'current': 0, 'total': None}
            self.send_json(200, state)
            return
        if request.path == '/api/watchlist-capture-progress':
            ticker = parse_qs(request.query).get('ticker', [''])[0]
            if not re.fullmatch(TICKER_PATTERN, ticker):
                self.send_json(400, {'error': 'Invalid ticker'})
                return
            with CAPTURE_PROGRESS_LOCK:
                state = CAPTURE_PROGRESS.get(ticker, {'phase': 'idle', 'value': 0}).copy()
            self.send_json(200, state)
            return
        if request.path == '/api/alpaca-session':
            if self.headers.get('Host') != f'127.0.0.1:{PORT}' or self.headers.get('X-Track-Local') != '1':
                self.send_error(403)
                return
            ticker = parse_qs(request.query).get('ticker', [''])[0]
            try:
                self.send_json(200, fetch_alpaca_session(ticker))
            except FileNotFoundError:
                self.send_json(400, {'error': 'Alpaca credentials missing'})
            except HTTPError as exc:
                self.send_json(502, {'error': alpaca_error_message(exc)})
            except (OSError, ValueError, KeyError, TypeError, URLError) as exc:
                self.send_json(502, {'error': alpaca_error_message(exc)})
            return
        if request.path == '/api/alpaca-context':
            if self.headers.get('Host') != f'127.0.0.1:{PORT}' or self.headers.get('X-Track-Local') != '1':
                self.send_error(403)
                return
            ticker = parse_qs(request.query).get('ticker', [''])[0]
            try:
                self.send_json(200, fetch_alpaca_context(ticker))
            except FileNotFoundError:
                self.send_json(400, {'error': 'Alpaca credentials missing'})
            except HTTPError as exc:
                self.send_json(502, {'error': alpaca_error_message(exc)})
            except (OSError, ValueError, KeyError, TypeError, URLError) as exc:
                self.send_json(502, {'error': alpaca_error_message(exc)})
            return
        if request.path == '/api/alpaca-credentials':
            if self.headers.get('Host') != f'127.0.0.1:{PORT}' or self.headers.get('X-Track-Local') != '1':
                self.send_error(403)
                return
            try:
                credentials = read_alpaca_credentials() if ALPACA_CREDENTIALS.is_file() else None
                self.send_json(200, {'credentials': credentials})
            except (OSError, ValueError):
                self.send_json(500, {'error': 'Could not read credentials'})
            return
        if request.path == '/api/watchlist':
            try:
                with WATCHLIST_LOCK:
                    entries = json.loads(WATCHLIST_FILE.read_text(encoding='utf-8')) if WATCHLIST_FILE.exists() else None
                if entries is not None and not isinstance(entries, list):
                    raise ValueError('Invalid watchlist file')
                self.send_json(200, {'entries': entries})
            except (OSError, ValueError) as exc:
                self.send_json(500, {'error': str(exc)})
            return
        if request.path == '/api/watchlist-capture':
            try:
                ticker = parse_qs(request.query).get('ticker', [''])[0]
                if not re.fullmatch(TICKER_PATTERN, ticker):
                    raise ValueError('Invalid ticker')
                with WATCHLIST_LOCK:
                    folder = WATCHLIST_FILE.parent / 'captures' / ticker
                    images = sorted(folder.glob('*.png'), reverse=True) if folder.exists() else []
                    if parse_qs(request.query).get('status') == ['1']:
                        state = {'available': bool(images)}
                        if images:
                            state.update(capture_ticker_status(images[0], ticker))
                            state.update(capture_bars(images[0], state))
                        self.send_json(200, state)
                        return
                    if parse_qs(request.query).get('bars') == ['1']:
                        state = capture_ticker_status(images[0], ticker) if images else {}
                        if not images or capture_bars(images[0], state)['barsStatus'] != 'ready':
                            self.send_json(200, {'barsStatus': 'pending'})
                        else:
                            self.send_json(200, json.loads(images[0].with_suffix('.bars.json').read_text(encoding='utf-8')))
                        return
                    if not images:
                        self.send_json(200, {'available': False})
                        return
                    image = images[0].read_bytes()
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.send_header('Content-Length', str(len(image)))
                    self.end_headers()
                    self.wfile.write(image)
            except (OSError, ValueError) as exc:
                self.send_json(400, {'error': str(exc)})
            return
        if request.path == '/api/desktop-health':
            self.send_json(200, {'service': 'track-dashboard'})
            return

        if request.path == '/api/reversion-study':
            try:
                symbol = parse_qs(request.query).get('ticker', [''])[0]
                if not re.fullmatch(r'[A-Z0-9][A-Z0-9._-]{0,23}', symbol):
                    raise ValueError('Invalid ticker')
                result = subprocess.run(['node', str(ROOT / 'scripts/build_reversion_study.js'), '--status', '--ticker', symbol], cwd=ROOT, capture_output=True, text=True, check=True, timeout=60)
                self.send_json(200, json.loads(result.stdout))
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                self.send_json(500, {'error': str(exc)})
            return
        if request.path == '/api/price-study':
            try:
                symbol = parse_qs(request.query).get('ticker', [''])[0]
                self.send_json(200, cached_study(ROOT, symbol) if parse_qs(request.query).get('cached') == ['1'] else price_study_status(ROOT, symbol))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                self.send_json(400, {'error': str(exc)})
            return
        if self.path == '/api/chart-corrections':
            try:
                self.send_json(200, get_state())
            except (OSError, ValueError) as exc:
                self.send_json(500, {'error': str(exc)})
            return
        parts = Path(unquote(urlsplit(self.path).path).replace('\\', '/')).parts
        if any(part.startswith('.') for part in parts if part not in ('/', '')):
            self.send_error(404)
            return
        super().do_GET()

    def send_json(self, status, value):
        body = json.dumps(value).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        global DRAINING
        if DRAINING:
            self.send_json(503, {'error': 'Application is closing'})
            return
        if self.path not in ('/api/alpaca-credentials', '/api/chart-corrections', '/api/price-study', '/api/reversion-study', '/api/watchlist', '/api/watchlist-capture', '/api/watchlist-pattern', '/api/desktop-drain'):
            self.send_error(404)
            return
        if self.headers.get('Origin') != f'http://127.0.0.1:{PORT}' or self.headers.get('Content-Type') != 'application/json':
            self.send_error(403)
            return
        capture_ticker = None
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 1048576:
                raise ValueError('Invalid request size')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError('Invalid request')

            if self.path == '/api/alpaca-credentials':
                key, secret = payload.get('key'), payload.get('secret')
                if not all(isinstance(value, str) and 1 <= len(value) <= 256 and value.isascii() and not any(c.isspace() for c in value) for value in (key, secret)):
                    raise ValueError('Invalid credentials')
                encrypted = protect_alpaca_credentials(key, secret)
                ALPACA_CREDENTIALS.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=ALPACA_CREDENTIALS.parent, delete=False) as file:
                    name = file.name
                    file.write(encrypted)
                try:
                    os.replace(name, ALPACA_CREDENTIALS)
                finally:
                    if os.path.exists(name):
                        os.unlink(name)
                self.send_json(200, {'configured': True})
                return
            if self.path == '/api/desktop-drain':
                with REQUEST_CONDITION:
                    if DRAINING:
                        self.send_json(503, {'error': 'Application is closing'})
                        return
                    DRAINING = True
                    pause_pattern_jobs()
                    while ACTIVE_REQUESTS > 1:
                        REQUEST_CONDITION.wait()
                self.send_json(200, {'drained': True})
                return
            if self.path == '/api/watchlist-pattern':
                ticker = payload.get('ticker')
                config = payload.get('config')
                if not isinstance(ticker, str) or not re.fullmatch(TICKER_PATTERN, ticker) or not isinstance(config, dict):
                    raise ValueError('Invalid study request')
                if type(config.get('whole')) is not bool or type(config.get('sameTicker')) is not bool:
                    raise ValueError('Invalid study options')
                for key, lower, upper in (('minutes', 2, 600), ('limit', 1, 100), ('timeWindow', 0, 720)):
                    if type(config.get(key)) is not int or not lower <= config[key] <= upper:
                        raise ValueError('Invalid study setting')
                minimum = config.setdefault('minimumDollarMillions', 5)
                if type(minimum) not in (int, float) or not 0 <= minimum <= 1_000_000:
                    raise ValueError('Invalid minimum dollar volume')
                margin = config.setdefault('priceMarginPercent', 25)
                if margin is not None and (type(margin) not in (int, float) or not 0 <= margin <= 10000):
                    raise ValueError('Invalid price margin')
                job = payload.get('job')
                if not isinstance(job, str) or not re.fullmatch(r'[a-f0-9]{32}', job):
                    raise ValueError('Invalid job')
                restart = payload.get('restart', False)
                if type(restart) is not bool:
                    raise ValueError('Invalid restart setting')
                key = study_key(ticker, config)
                with tempfile.TemporaryDirectory(prefix='watchlist-study-') as directory:
                    progress_path = Path(directory) / 'progress.json'
                    cancel_path = Path(directory) / 'cancel'
                    with WATCHLIST_LOCK, REQUEST_CONDITION:
                        entries = json.loads(WATCHLIST_FILE.read_text(encoding='utf-8')) if WATCHLIST_FILE.exists() else []
                        if not any(entry.get('ticker', '').upper() == ticker for entry in entries):
                            raise ValueError('Ticker not in watchlist')
                        with PATTERN_PROGRESS_LOCK:
                            if job in PATTERN_PROGRESS or key in ACTIVE_STUDY_KEYS:
                                raise ValueError('Este estudio ya se está ejecutando.')
                            ACTIVE_STUDY_KEYS.add(key)
                            generation = STUDY_GENERATION
                            PATTERN_PROGRESS[job] = {'progress': progress_path, 'cancel': cancel_path, 'ticker': ticker}
                            if DRAINING:
                                try:
                                    cancel_path.write_text('pause', encoding='utf-8')
                                except OSError:
                                    pass
                    try:
                        worker = subprocess.run([sys.executable, str(ROOT / 'scripts/watchlist_pattern_study.py')],
                                                input=json.dumps({'ticker': ticker, 'config': config, 'progressFile': str(progress_path),
                                                                  'cancelFile': str(cancel_path), 'restart': restart}).encode('utf-8'),
                                                capture_output=True, timeout=1800,
                                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                    finally:
                        with PATTERN_PROGRESS_LOCK:
                            PATTERN_PROGRESS.pop(job, None)
                            ACTIVE_STUDY_KEYS.discard(key)
                try:
                    result = json.loads(worker.stdout.decode('utf-8'))
                except (ValueError, UnicodeDecodeError):
                    raise ValueError('No se pudo completar el estudio.')
                if not worker.returncode and not result.get('paused'):
                    try:
                        state = json.loads((WATCHLIST_FILE.parent / 'studies' / (key + '.json')).read_text(encoding='utf-8'))
                        with PATTERN_PROGRESS_LOCK:
                            if generation == STUDY_GENERATION and state.get('state') == 'complete':
                                VERIFIED_STUDIES[key] = state.get('checksum')
                    except (OSError, ValueError, TypeError):
                        pass
                self.send_json(400 if worker.returncode else 200, result)
                return
            if self.path == '/api/watchlist-capture':
                ticker = payload.get('ticker')
                if not isinstance(ticker, str) or not re.fullmatch(TICKER_PATTERN, ticker):
                    raise ValueError('Invalid ticker')
                invalidate_pattern_studies()
                with WATCHLIST_LOCK:
                    entries = json.loads(WATCHLIST_FILE.read_text(encoding='utf-8'))
                    if not any(entry.get('ticker', '').upper() == ticker for entry in entries):
                        raise ValueError('Ticker not in watchlist')
                    folder = WATCHLIST_FILE.parent / 'captures' / ticker
                    folder.mkdir(parents=True, exist_ok=True)
                    if payload.get('action') == 'delete':
                        images = sorted(folder.glob('*.png'), reverse=True)
                        if images:
                            images[0].unlink()
                            images[0].with_suffix('.json').unlink(missing_ok=True)
                            images[0].with_suffix('.bars.json').unlink(missing_ok=True)
                        state = {'available': len(images) > 1}
                        if len(images) > 1:
                            state.update(capture_ticker_status(images[1], ticker))
                            state.update(capture_bars(images[1], state))
                        self.send_json(200, state)
                        return
                    if ticker in ACTIVE_CAPTURES:
                        raise ValueError('Capture already in progress')
                    ACTIVE_CAPTURES.add(ticker)
                    capture_ticker = ticker
                    name = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.png'
                    target = folder / name
                set_capture_progress(ticker, 'capture', 10)
                result = subprocess.run(
                    ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                     '-File', str(ROOT / 'scripts' / 'capture_primary_screen.ps1'), str(target)],
                    capture_output=True, timeout=20, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                )
                if result.returncode or not target.exists():
                    raise ValueError('Screen capture failed')
                state = {'saved': True, 'filename': name}
                set_capture_progress(ticker, 'ticker', 30)
                state.update(capture_ticker_status(target, ticker))
                set_capture_progress(ticker, 'chart', 55)
                state.update(capture_bars(target, state))
                set_capture_progress(ticker, 'done' if state['barsStatus'] == 'ready' else 'pending', 100)
                self.send_json(200, state)
                return
            if self.path == '/api/watchlist':
                if payload.get('action') == 'remove':
                    ticker = payload.get('ticker')
                    if not isinstance(ticker, str) or not re.fullmatch(TICKER_PATTERN, ticker):
                        raise ValueError('Invalid ticker')
                    with WATCHLIST_LOCK:
                        current = json.loads(WATCHLIST_FILE.read_text(encoding='utf-8')) if WATCHLIST_FILE.exists() else []
                        if not any(entry.get('ticker', '').upper() == ticker for entry in current):
                            raise ValueError('Ticker not in watchlist')
                        with PATTERN_PROGRESS_LOCK:
                            busy = any(job.get('ticker') == ticker for job in PATTERN_PROGRESS.values())
                        if busy or ticker in ACTIVE_CAPTURES:
                            raise ValueError('Espera a que termine la captura o el estudio de este ticker.')
                        remove_watchlist_cache(ticker)
                        remaining = [entry for entry in current if entry.get('ticker', '').upper() != ticker]
                        temporary = None
                        try:
                            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=WATCHLIST_FILE.parent, delete=False) as file:
                                temporary = file.name
                                json.dump(remaining, file, ensure_ascii=False, indent=2)
                            os.replace(temporary, WATCHLIST_FILE)
                        finally:
                            if temporary and os.path.exists(temporary):
                                os.unlink(temporary)
                    self.send_json(200, {'saved': True})
                    return
                entries = payload.get('entries')
                if not isinstance(entries, list) or len(entries) > 20 or any(
                    not isinstance(entry, dict) or not isinstance(entry.get('ticker'), str)
                    or not entry['ticker'].strip() for entry in entries
                ):
                    raise ValueError('Invalid watchlist entries')
                with WATCHLIST_LOCK:
                    WATCHLIST_FILE.parent.mkdir(parents=True, exist_ok=True)
                    temporary = None
                    try:
                        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=WATCHLIST_FILE.parent, delete=False) as file:
                            temporary = file.name
                            json.dump(entries, file, ensure_ascii=False, indent=2)
                        os.replace(temporary, WATCHLIST_FILE)
                    finally:
                        if temporary and os.path.exists(temporary):
                            os.unlink(temporary)
                self.send_json(200, {'saved': True})
                return
            if self.path == '/api/price-study':
                symbol = payload.get('ticker')
                build_ticker(ROOT, symbol)
                self.send_json(200, price_study_status(ROOT, symbol))
                return
            invalidate_pattern_studies()
            if payload.get('action') == 'reset':
                reset_chart(payload)
            elif payload.get('action') == 'batch':
                save_correction_batch(payload)
            elif payload.get('action') == 'review':
                review_chart(payload)
            else:
                save_correction(payload)
            state = get_state()
            try:
                build_ticker(ROOT, payload.get('symbol'))
                state['studyStatus'] = 'current'
            except (ValueError, OSError, KeyError, TypeError):
                state['studyStatus'] = 'stale'
            if isinstance(payload.get('symbol'), str) and re.fullmatch(r'[A-Z0-9][A-Z0-9._-]{0,23}', payload['symbol']):
                try:
                    subprocess.run(['node', str(ROOT / 'scripts/build_reversion_study.js'), '--ticker', payload['symbol']], cwd=ROOT, capture_output=True, check=True, timeout=60)
                    state['reversionStatus'] = 'current'
                except (OSError, subprocess.SubprocessError):
                    state['reversionStatus'] = 'stale'
            try:
                refresh_ticker_metrics(ROOT, payload.get('symbol'))
                state['volumeStatus'] = 'current'
            except (ValueError, OSError, KeyError, TypeError):
                state['volumeStatus'] = 'stale'
            self.send_json(200, state)
        except (ValueError, OSError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
            if capture_ticker:
                set_capture_progress(capture_ticker, 'error', 100)
            self.send_json(400, {'error': str(exc)})
        finally:
            if capture_ticker:
                with WATCHLIST_LOCK:
                    ACTIVE_CAPTURES.discard(capture_ticker)

    def do_HEAD(self):
        if DRAINING:
            self.send_error(503)
            return
        parts = Path(unquote(urlsplit(self.path).path).replace('\\', '/')).parts
        if any(part.startswith('.') for part in parts if part not in ('/', '')):
            self.send_error(404)
            return
        super().do_HEAD()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, format, *args):
        pass


def find_edge():
    for key in ('PROGRAMFILES(X86)', 'PROGRAMFILES', 'LOCALAPPDATA'):
        base = os.environ.get(key)
        if base:
            candidate = Path(base) / 'Microsoft' / 'Edge' / 'Application' / 'msedge.exe'
            if candidate.is_file():
                return candidate
    raise RuntimeError('Microsoft Edge was not found. Install Edge and try again.')


def apply_window_icon(process_id, stop):
    user32 = ctypes.WinDLL('user32', use_last_error=True)
    user32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
                                  ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.LoadImageW.restype = wintypes.HANDLE
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM,
                                          wintypes.LPARAM, wintypes.UINT, wintypes.UINT,
                                          ctypes.POINTER(ctypes.c_size_t)]
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    icon_path = str(ROOT / 'output' / 'imagegen' / 'track-study-icon.ico')
    icon = user32.LoadImageW(None, icon_path, 1, 64, 64, 0x10)
    if not icon:
        return

    @callback_type
    def set_icon(window, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
        if owner.value == process_id:
            title = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(window, title, len(title))
            if 'Track | Trading Statistics' in title.value:
                result = ctypes.c_size_t()
                for size in (0, 1):
                    user32.SendMessageTimeoutW(window, 0x80, size, icon, 0x2, 200, ctypes.byref(result))
        return True

    try:
        while not stop.wait(1):
            user32.EnumWindows(set_icon, 0)
    finally:
        user32.DestroyIcon.argtypes = [wintypes.HICON]
        user32.DestroyIcon(icon)


def main():
    global DRAINING
    if sys.platform != 'win32':
        raise RuntimeError('This launcher currently supports Windows only.')
    server_only = '--server-only' in sys.argv
    if server_only and '--parent-pid' in sys.argv:
        parent_pid = int(sys.argv[sys.argv.index('--parent-pid') + 1])

        def watch_parent():
            global DRAINING
            kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            handle = kernel32.OpenProcess(0x00100000, False, parent_pid)
            if not handle:
                with REQUEST_CONDITION:
                    DRAINING = True
                    pause_pattern_jobs()
                    while ACTIVE_REQUESTS:
                        REQUEST_CONDITION.wait()
                os._exit(1)
            try:
                kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
            finally:
                kernel32.CloseHandle(handle)
            with REQUEST_CONDITION:
                DRAINING = True
                pause_pattern_jobs()
                while ACTIVE_REQUESTS:
                    REQUEST_CONDITION.wait()
            os._exit(0)

        threading.Thread(target=watch_parent, daemon=True).start()
    edge = None if server_only else find_edge()
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), DashboardHandler)
    except OSError as exc:
        raise RuntimeError(f'Cannot start the local server on port {PORT}. Close another instance or free the port.') from exc
    server.daemon_threads = True
    if server_only and not NATIVE_PROFILE.exists():
        temporary_profile = NATIVE_PROFILE.with_name('native-profile-migrating')
        try:
            if temporary_profile.exists():
                shutil.rmtree(temporary_profile)
            if PROFILE.exists():
                temporary_profile.mkdir(parents=True)
                local_state = PROFILE / 'Local State'
                if local_state.exists():
                    shutil.copy2(local_state, temporary_profile / 'Local State')
                default_profile = PROFILE / 'Default'
                if default_profile.exists():
                    shutil.copytree(default_profile, temporary_profile / 'Default', ignore=shutil.ignore_patterns(
                        'LOCK', 'lockfile', 'Singleton*', 'Cache', 'Code Cache', 'GPUCache', 'Service Worker'))
            else:
                temporary_profile.mkdir(parents=True)
            temporary_profile.rename(NATIVE_PROFILE)
        except OSError:
            server.server_close()
            raise
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        if server_only:
            thread.join()
            return
        process = subprocess.Popen([
            str(edge), f'--user-data-dir={PROFILE}', '--no-first-run',
            '--no-default-browser-check', '--disable-background-mode', '--start-maximized',
            f'--app=http://127.0.0.1:{PORT}/index.html',
        ])
        icon_stop = threading.Event()
        icon_thread = threading.Thread(target=apply_window_icon, args=(process.pid, icon_stop), daemon=True)
        icon_thread.start()
        print('Track Dashboard is running. Close its window to stop the local server.')
        try:
            process.wait()
        finally:
            icon_stop.set()
            icon_thread.join()
            with REQUEST_CONDITION:
                DRAINING = True
                pause_pattern_jobs()
                while ACTIVE_REQUESTS:
                    REQUEST_CONDITION.wait()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError) as exc:
        print(f'Could not start Track Dashboard: {exc}', file=sys.stderr)
        sys.exit(1)
