"""Launch Track Dashboard in a dedicated local desktop window."""

import ctypes
from ctypes import wintypes
import http.server
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import tempfile
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, unquote, urlsplit

from chart_corrections import get_state, review_chart, save_correction, save_correction_batch, reset_chart
from build_price_studies import build_ticker, status as price_study_status

ROOT = Path(__file__).resolve().parent.parent
PORT = 8765
PROFILE = ROOT / '.cache' / 'desktop-profile'
NATIVE_PROFILE = ROOT / '.cache' / 'native-profile'
WATCHLIST_FILE = ROOT / '.cache' / 'watchlist' / 'entries.json'
WATCHLIST_LOCK = threading.Lock()
CAPTURE_PROGRESS = {}
CAPTURE_PROGRESS_LOCK = threading.Lock()
TICKER_PATTERN = r'[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?'


def set_capture_progress(ticker, phase, value):
    with CAPTURE_PROGRESS_LOCK:
        CAPTURE_PROGRESS[ticker] = {'phase': phase, 'value': value}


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

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path == '/api/watchlist-capture-progress':
            ticker = parse_qs(request.query).get('ticker', [''])[0]
            if not re.fullmatch(TICKER_PATTERN, ticker):
                self.send_json(400, {'error': 'Invalid ticker'})
                return
            with CAPTURE_PROGRESS_LOCK:
                state = CAPTURE_PROGRESS.get(ticker, {'phase': 'idle', 'value': 0}).copy()
            self.send_json(200, state)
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
        if request.path == '/api/price-study':
            try:
                symbol = parse_qs(request.query).get('ticker', [''])[0]
                self.send_json(200, price_study_status(ROOT, symbol))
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
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path not in ('/api/chart-corrections', '/api/price-study', '/api/watchlist', '/api/watchlist-capture'):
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
            if self.path == '/api/watchlist-capture':
                ticker = payload.get('ticker')
                if not isinstance(ticker, str) or not re.fullmatch(TICKER_PATTERN, ticker):
                    raise ValueError('Invalid ticker')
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
                    name = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.png'
                    target = folder / name
                capture_ticker = ticker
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
            self.send_json(200, state)
        except (ValueError, OSError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
            if capture_ticker:
                set_capture_progress(capture_ticker, 'error', 100)
            self.send_json(400, {'error': str(exc)})

    def do_HEAD(self):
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
    if sys.platform != 'win32':
        raise RuntimeError('This launcher currently supports Windows only.')
    server_only = '--server-only' in sys.argv
    if server_only and '--parent-pid' in sys.argv:
        parent_pid = int(sys.argv[sys.argv.index('--parent-pid') + 1])

        def watch_parent():
            kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            handle = kernel32.OpenProcess(0x00100000, False, parent_pid)
            if not handle:
                os._exit(1)
            kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
            kernel32.CloseHandle(handle)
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
