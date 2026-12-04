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
from urllib.parse import parse_qs, unquote, urlsplit

from chart_corrections import get_state, review_chart, save_correction, save_correction_batch, reset_chart
from build_price_studies import build_ticker, status as price_study_status

ROOT = Path(__file__).resolve().parent.parent
PORT = 8765
PROFILE = ROOT / '.cache' / 'desktop-profile'
NATIVE_PROFILE = ROOT / '.cache' / 'native-profile'


class DashboardHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        request = urlsplit(self.path)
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
        if self.path not in ('/api/chart-corrections', '/api/price-study'):
            self.send_error(404)
            return
        if self.headers.get('Origin') != f'http://127.0.0.1:{PORT}' or self.headers.get('Content-Type') != 'application/json':
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 1048576:
                raise ValueError('Invalid request size')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError('Invalid request')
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
        except (ValueError, OSError, KeyError, TypeError) as exc:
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
