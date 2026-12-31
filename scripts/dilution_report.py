"""Store a verified ticker report from UTF-8 JSON on stdin."""
from datetime import date, datetime, timedelta
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo


def quick_template(ticker):
    """Start from an empty report and a New York publication window."""
    now = datetime.now(ZoneInfo('America/New_York'))
    return {
        'newsFrom': (now.date() - timedelta(days=29)).isoformat(),
        'report': {
            'ticker': ticker, 'issuer': '', 'asOf': now.date().isoformat(), 'time': now.strftime('%H:%M'),
            'summary': '', 'cash': {'months': None, 'note': ''}, 'outstandingM': None,
            'incorporation': {'jurisdiction': None, 'date': None, 'note': ''},
            'ownership': {key: {'percent': None, 'date': None, 'note': ''}
                          for key in ('insiders', 'institutional')},
            'levels': [{'name': '', 'price': '', 'sharesM': None, 'estimated': False,
                        'state': 'unknown', 'issue': '', 'condition': '',
                        'tooltips': {'name': '', 'price': '', 'shares': '', 'issue': '', 'condition': ''}}],
            'newsReviewed': False, 'news': [{'date': '', 'text': '', 'help': ''}],
            'sources': [{'label': '', 'url': ''}],
        },
    }


def report_path(root, ticker):
    if not isinstance(ticker, str) or not re.fullmatch(r'[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?', ticker):
        raise ValueError('Ticker no válido')
    return root / '.cache' / 'watchlist' / 'dilution' / f'report-{ticker}.json'


def validate(report, ticker):
    def require_fields(item, fields):
        if not isinstance(item, dict) or any(not isinstance(item.get(k), str) or not item[k].strip() for k in fields):
            raise ValueError('Faltan campos de texto en el informe')

    require_fields(report, ['ticker', 'issuer', 'summary', 'asOf'])
    if report['ticker'] != ticker:
        raise ValueError('El ticker del informe no coincide')
    if date.fromisoformat(report['asOf']).isoformat() != report['asOf']:
        raise ValueError('Fecha no válida')
    if not isinstance(report.get('sources'), list) or not report['sources']:
        raise ValueError('Se requieren fuentes')
    if any(key in report for key in ('levels', 'cash', 'newsReviewed')):
        def check_amount(item, key, positive=False):
            value = item[key] if key in item else False
            if value is not None and (type(value) not in (int, float) or not math.isfinite(value)
                                      or value < 0 or (positive and value == 0)):
                raise ValueError(f'Cantidad no válida en {key}')

        require_fields(report, ['time'])
        if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', report['time']):
            raise ValueError('Hora de corte no válida')
        require_fields(report.get('cash'), ['note'])
        check_amount(report['cash'], 'months')
        check_amount(report, 'outstandingM', positive=True)
        if not isinstance(report.get('levels'), list):
            raise ValueError('Faltan niveles')
        for item in report['levels']:
            require_fields(item, ['name', 'price', 'issue', 'condition', 'state'])
            if 'tooltips' in item and (not isinstance(item['tooltips'], dict) or
                    any(key not in ('name', 'price', 'shares', 'issue', 'condition') or not isinstance(value, str)
                        for key, value in item['tooltips'].items())):
                raise ValueError('Revisa las explicaciones de los niveles')
            check_amount(item, 'sharesM')
            if item['state'] not in ('available', 'conditional', 'blocked', 'unknown') or type(item.get('estimated')) is not bool:
                raise ValueError('Revisa el estado y la estimación del nivel')
        if type(report.get('newsReviewed')) is not bool or not isinstance(report.get('news'), list) or len(report['news']) > 5:
            raise ValueError('Revisa las noticias')
        cutoff = date.fromisoformat(report['asOf'])
        for item in report['news']:
            require_fields(item, ['date', 'text'])
            if 'help' in item and not isinstance(item['help'], str):
                raise ValueError('Revisa la explicación de la noticia')
            published = date.fromisoformat(item['date'])
            if published.isoformat() != item['date'] or not 0 <= (cutoff - published).days < 30:
                raise ValueError('Noticia fuera de los últimos 30 días')
    if 'incorporation' in report:
        item = report['incorporation']
        if not isinstance(item, dict) or not isinstance(item.get('note'), str):
            raise ValueError('Revisa la jurisdicción de constitución')
        jurisdiction, observed = item.get('jurisdiction'), item.get('date')
        if jurisdiction is None:
            if observed is not None:
                raise ValueError('Fecha de constitución sin jurisdicción')
        else:
            if not isinstance(jurisdiction, str) or not jurisdiction.strip():
                raise ValueError('Jurisdicción de constitución no válida')
            if not isinstance(observed, str) or date.fromisoformat(observed).isoformat() != observed or observed > report['asOf']:
                raise ValueError('Fecha de constitución no válida')
            references = [int(n) for n in re.findall(r'\[(\d+)\]', item['note'])]
            if not references or any(n < 1 or n > len(report['sources']) for n in references):
                raise ValueError('Se requiere una fuente de constitución válida')
    if 'ownership' in report:
        ownership = report['ownership']
        if not isinstance(ownership, dict) or set(ownership) != {'insiders', 'institutional'}:
            raise ValueError('Revisa los datos de propiedad')
        for item in ownership.values():
            if not isinstance(item, dict) or not isinstance(item.get('note'), str):
                raise ValueError('Revisa la evidencia de propiedad')
            value, observed = item.get('percent'), item.get('date')
            if value is None:
                if observed is not None:
                    raise ValueError('Fecha de propiedad sin porcentaje')
                continue
            if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 100:
                raise ValueError('Porcentaje de propiedad no válido')
            if not isinstance(observed, str) or date.fromisoformat(observed).isoformat() != observed or observed > report['asOf']:
                raise ValueError('Fecha de propiedad no válida')
            references = [int(n) for n in re.findall(r'\[(\d+)\]', item['note'])]
            if not references or any(n < 1 or n > len(report['sources']) for n in references):
                raise ValueError('Se requiere una fuente de propiedad válida')
    if 'session' in report:
        session = report['session']
        require_fields(session, ['time', 'probability', 'signal'])
        for field in ('time', 'closeTime'):
            if field in session and not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', str(session[field])):
                raise ValueError('Hora de corte o cierre no válida')
        if session['probability'] not in ('low', 'medium', 'high', 'unknown', 'closed'):
            raise ValueError('Probabilidad no válida')
        if not isinstance(session.get('instruments'), list):
            raise ValueError('Revisa los instrumentos')
        for item in session['instruments']:
            require_fields(item, ['name', 'capacity', 'condition', 'state'])
            if item['state'] not in ('available', 'conditional', 'blocked', 'unknown'):
                raise ValueError('Estado de emisión no válido')
        for price in [session.get('price'), *(item.get('level') for item in session['instruments'])]:
            if price is not None and (type(price) not in (int, float) or not math.isfinite(price) or price <= 0):
                raise ValueError('Precio no válido')
    for source in report['sources']:
        require_fields(source, ['url', 'label'])
        url = urlsplit(source['url'])
        if url.scheme != 'https' or not url.hostname:
            raise ValueError('Las fuentes deben tener una URL HTTPS')
    if 'overview' in report:
        overview = report['overview']
        require_fields(overview, ['headline', 'trigger'])
        metrics = overview.get('metrics')
        if not isinstance(metrics, list) or not 1 <= len(metrics) <= 4:
            raise ValueError('Se requieren de uno a cuatro indicadores')
        for metric in metrics:
            require_fields(metric, ['label', 'value', 'note'])
        scenarios = overview.get('scenarios', [])
        if not isinstance(scenarios, list) or len(scenarios) > 4:
            raise ValueError('Revisa los escenarios')
        if scenarios:
            require_fields(overview, ['assumption'])
        for scenario in scenarios:
            require_fields(scenario, ['label'])
            loss = scenario.get('lossPct')
            if type(loss) not in (int, float) or not 0 <= loss <= 100:
                raise ValueError('Porcentaje de dilución no válido')
    return report


def read_report(root, ticker):
    path = report_path(root, ticker)
    if not path.exists():
        return None
    return validate(json.loads(path.read_text(encoding='utf-8')), ticker)


def save_report(root, ticker, report):
    path = report_path(root, ticker)
    validate(report, ticker)
    if 'levels' in report and len(report['news']) > 3:
        raise ValueError('Selecciona las tres noticias más relevantes')
    fields = [report['issuer'], report['summary'], report.get('session'), report.get('overview'),
              report.get('levels'), report.get('cash'), report.get('incorporation'), report.get('ownership'), report.get('news'),
              [source['label'] for source in report['sources']]]
    if re.search(r'\w\?+\w|\ufffd|Ã[\x80-\xbf]', json.dumps(fields, ensure_ascii=False)):
        raise ValueError('Texto dañado. Guarda el archivo en UTF-8 y pásalo por ruta.')
    current = read_report(root, ticker)
    if current and current['asOf'] > report['asOf']:
        raise ValueError('Ya existe un informe más reciente')
    path.parent.mkdir(parents=True, exist_ok=True)
    def write_report(destination, value):
        destination.parent.mkdir(parents=True, exist_ok=True)
        data = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2)
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as file:
            temp = Path(file.name)
        try:
            temp.write_text(data, encoding='utf-8')
            os.replace(temp, destination)
        finally:
            temp.unlink(missing_ok=True)

    history = path.parent / 'history' / ticker
    if current and current['asOf'] != report['asOf']:
        write_report(history / (current['asOf'] + '.json'), current)
    write_report(history / (report['asOf'] + '.json'), report)
    write_report(path, report)
    if read_report(root, ticker) != report:
        raise ValueError('No se pudo verificar el informe')
    return path


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[2] == '--template':
        ticker = sys.argv[1].upper()
        report_path(Path('.'), ticker)
        print(json.dumps(quick_template(ticker)))
        raise SystemExit(0)
    if len(sys.argv) not in (2, 3):
        raise SystemExit('Usage: python scripts/dilution_report.py TICKER [report.json | --template]')
    raw = Path(sys.argv[2]).read_bytes() if len(sys.argv) == 3 else sys.stdin.buffer.read()
    print(save_report(Path(__file__).resolve().parents[1], sys.argv[1].upper(),
                      json.loads(raw.decode('utf-8-sig'))))
