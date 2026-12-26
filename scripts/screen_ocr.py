"""Reconcile local OCR passes using original screen coordinates."""

import math
import re
from collections import Counter
from statistics import median

# Prefer words actually read in another pass over damaged versions.
LABELS = set('''Healthcare Technology Industrials Communication Services Energy Consumer Cyclical
Defensive Utilities Real Estate Financial Basic Materials Biotechnology Software Specialty Retail
Medical Devices Application Infrastructure Hardware Computer Education Training Internet Consulting
Construction Engineering Logistics Freight Integrated Business Equipment Inc Ltd Corp USA China
International Holdings Group Corporation Limited Furnishings, Fixtures Renewable'''.split())


def center(word):
    return word['y'] + word['height'] / 2


def right(word):
    return word['x'] + word['width']


def rows(passes):
    words = [(index, word) for index, batch in enumerate(passes)
             for line in batch['lines'] for word in line['words'] if word['text'].strip()]
    if not words:
        return
    tolerance = max(2, median(w['height'] for _, w in words) * .68)
    row = None
    for index, word in sorted(words, key=lambda pair: center(pair[1])):
        if row is None or center(word) - top > tolerance:
            if row:
                yield row
            row = [(batch.get('mode', 'normal'), []) for batch in passes]
            top = center(word)
        row[index][1].append(word)
    yield row


def overlay(row):
    visible = []
    for mode, reading in row:
        reading.sort(key=lambda word: word['x'])
        if mode in ('percent', 'digits'):
            continue
        for word in reading:
            overlaps = [other for other in visible if min(right(other), right(word)) - max(other['x'], word['x'])
                        > .2 * min(word['width'], other['width'])]
            if not overlaps:
                if mode == 'labels' and word['text'] not in LABELS:
                    continue
                visible.append(word.copy())
            elif (mode in ('normal', 'labels') and word['text'] in LABELS
                  and all(other['text'] not in LABELS and other['x'] >= word['x'] - 3
                          and right(other) <= right(word) + 3 for other in overlaps)):
                for other in overlaps:
                    visible.remove(other)
                visible.append(word.copy())
    return sorted(visible, key=lambda word: word['x'])


def columns(row):
    words = [w for mode, reading in row if mode != 'percent' for w in reading]
    ticker = next((w for w in words if w['text'].lower() == 'ticker'), None)
    if not ticker:
        return {}
    following = [w['x'] for w in words if w['x'] > right(ticker)
                 and w['text'].lower() in {'company', 'sector', 'industry', 'country', 'price'}]
    if not following:
        return {}
    unit = ticker['height']
    bounds = {'ticker': (ticker['x'] - unit / 2, min(following))}
    price = next((w for w in words if w['text'].lower() == 'price' and w['x'] >= min(following)), None)
    for field in ('sector', 'industry', 'country', 'market'):
        heading = next((w for w in words if w['text'].lower().rstrip('.…') == field), None)
        if heading:
            bounds[field] = heading['x'] - unit / 2
    cap = next((w for w in words if w['text'].lower().rstrip('.…') in ('cap', 'market cap')
                or re.fullmatch(r'market[.…]+', w['text'], re.I)), None)
    if cap:
        bounds['capEnd'] = right(cap) + unit / 2
    change = next((w for w in words if re.fullmatch(r'chan(?:g[e*]?|\*)?[.\u2026]*\s*%?', w['text'], re.I)
                   and w['x'] >= min(following)), None)
    if not change:
        return bounds
    start = change['x'] - unit / 2
    if price and right(price) < change['x']:
        bounds['price'] = (price['x'] - unit * .6, start)
    volume = next((w for w in words if w['text'].lower() in ('volume', 'volurne') and w['x'] > right(change)), None)
    if volume:
        # Right-aligned volume digits may start before their heading.
        signs = [right(w) for w in words if w['text'].endswith('%')
                 and change['x'] - 2 <= w['x'] < volume['x']]
        clipped = change['text'].endswith(('.', '…'))
        end = min(volume['x'], max(signs) + unit if signs else right(change) + (1.1 if clipped else 3.8) * unit)
        bounds['change'] = (start, end)
        bounds['volume'] = (end, right(volume) + unit)
        bounds['percent'] = bool(signs) or clipped
    return bounds


def refine_text(row, bounds, visible):
    for word in visible:
        x = word['x']
        text = word['text']
        if bounds.get('industry', math.inf) <= x < bounds.get('country', 0):
            # A touching r and n can form a single OCR glyph.
            matches = [label for label in LABELS if label.replace('rn', 'm') == text and label != text]
            if len(matches) == 1:
                word.update(text=matches[0], alternative=text)
        if bounds['ticker'][1] <= x < bounds.get('sector', 0) and text in ('Al', 'AI'):
            word['alternative'] = 'AI' if text == 'Al' else 'Al'
        if bounds.get('market', math.inf) <= x < bounds.get('capEnd', 0) and re.fullmatch(r'\d+\.\d{2}8', text):
            candidate = text[:-1] + 'B'
            if any(w['text'] == candidate and abs(w['x'] - x) <= 3
                   for mode, reading in row if mode == 'normal' for w in reading):
                word.update(text=candidate, alternative=text)


def ticker_anchor(bounds, body):
    # Logos sit left of the repeated ticker baseline.
    left, end = bounds['ticker']
    starts = Counter()
    for row in body:
        if columns(row):
            break
        starts.update({round(w['x']) for mode, reading in row if mode == 'normal'
                       for w in reading if left <= w['x'] < end and right(w) <= end
                       and re.fullmatch('[A-Z]{2,6}', w['text'])})
    if starts:
        x, count = starts.most_common(1)[0]
        if count >= 3:
            bounds['anchor'] = x
            bounds['logoLeft'] = left
            bounds['ticker'] = (max(left, x - 4), end)


def parse_cell(field, words, bounds):
    if field == 'ticker':
        words = [w for w in words if re.fullmatch(r'[A-Z](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?', w['text'])]
        if len(words) == 2 and len(words[0]['text']) == 1 and len(words[1]['text']) >= 2:
            if words[1]['x'] - right(words[0]) > words[0]['height'] * .45:
                words = words[1:]
        if len(words) == 1:
            if 'anchor' in bounds and abs(words[0]['x'] - bounds['anchor']) > words[0]['height'] * .55:
                return None
            return words[0]['text'], words[0]
        return None
    if not words:
        return None
    if any(b['x'] - right(a) > max(a['height'], b['height'])
           for a, b in zip(words, words[1:])):
        return None
    raw = ''.join(w['text'].strip() for w in words).replace('−', '-')
    estimated = False
    if field == 'volume':
        if not re.fullmatch(r'(?:\d{1,3}(?:[.,]\d{3}){1,4}|\d{1,15})', raw):
            return None
        value = int(re.sub('[.,]', '', raw))
        raw = f'{value:,}'
    else:
        raw = raw.replace(',', '.')
        if field == 'price':
            raw = raw.removeprefix('$')
            if not re.fullmatch(r'\d+(?:\.\d+)?', raw):
                return None
        elif not re.fullmatch(r'[+-]?\d+(?:\.\d+)?%', raw):
            match = re.fullmatch(r'([+-]?\d+\.\d{2})(?:96|0/0)?', raw)
            if not bounds.get('percent') or not match:
                return None
            raw = match[1] + '%'
            estimated = True
        value = float(raw.rstrip('%'))
        if not math.isfinite(value):
            return None
    box = dict(words[0], text=raw, width=right(words[-1]) - words[0]['x'], estimated=estimated)
    return value, box


def read_cell(field, bounds, row, visible):
    left, end = bounds[field]

    def inside(word):
        return left <= word['x'] + word['width'] / 2 < end

    valid, confirmations, isolated = [], [], []
    for mode, reading in row:
        if mode in ('labels', 'ratio'):
            continue
        if mode == 'digits':
            if field == 'volume' and reading:
                first, last = reading[0], reading[-1]
                margin = first['height'] * .35
                if ('inkLeft' in first and 'inkRight' in last
                        and abs(first['inkLeft'] - first['x']) <= margin
                        and abs(last['inkRight'] - right(last)) <= margin):
                    item = parse_cell(field, reading, bounds)
                    if item and item[0] >= 1000:
                        isolated.append(item)
            continue
        if mode == 'percent' and field != 'change':
            continue
        if mode == 'wide' and field in ('price', 'ticker'):
            continue
        item = parse_cell(field, [w for w in reading if inside(w)], bounds)
        if item:
            (confirmations if mode == 'percent' else valid).append(item)
    if isolated:
        votes = Counter(value for value, _ in isolated)
        winner, count = votes.most_common(1)[0]
        if count >= 2 and (not valid or any(v == winner for v, _ in valid)):
            valid = [item for item in isolated if item[0] == winner]
    if not valid:
        return None
    if len({value for value, _ in valid}) > 1:
        for word in visible:
            if inside(word):
                word['uncertain'] = True
        return None
    value, box = min(valid, key=lambda pair: pair[1].get('estimated', False))
    confirmed = {v for v, w in confirmations if not w['estimated']}
    if box.get('estimated') and confirmed == {value}:
        box['estimated'] = False
    visible[:] = [w for w in visible if not inside(w) or (field == 'ticker' and right(w) < box['x'])]
    visible.append(box)
    return value, box


def read_table(passes):
    result = dict(tickers=[], prices={}, changes={}, changeEstimates={}, volumes={}, lines=[], warnings=[])
    bounds = {}
    seen = set()
    labels = {'price': 'precio', 'change': 'cambio', 'volume': 'volumen'}
    grouped = list(rows(passes))
    for index, row in enumerate(grouped):
        visible = overlay(row)
        if not visible:
            continue
        result['lines'].append({'words': visible})
        headers = columns(row)
        if headers:
            bounds = headers
            names = {w['text'].lower() for w in visible}
            if 'price' in names and 'volume' in names and 'change' not in bounds:
                result['warnings'].append('No se pudo delimitar la columna de cambio entre Price y Volume')
            if 'price' in bounds:
                for word in visible:
                    if word['text'] == 'PIE' and 0 < bounds['price'][0] - right(word) < 2 * word['height']:
                        word['text'] = 'P/E'
            ticker_anchor(bounds, grouped[index + 1:])
            continue
        if not bounds:
            continue
        cells = {field: read_cell(field, bounds, row, visible)
                 for field in ('ticker', *labels) if field in bounds}
        visible.sort(key=lambda word: word['x'])
        ticker = cells['ticker'][0] if cells['ticker'] else None
        if not ticker and not any(cells.values()) and not any(w.get('uncertain') for w in visible):
            continue
        if not ticker or ticker in seen:
            for word in visible:
                word['uncertain'] = True
            result['warnings'].append(f"Fila {index + 1} sin identificar o repetida")
            if ticker in result['tickers']:
                result['tickers'].remove(ticker)
                for key in ('prices', 'changes', 'changeEstimates', 'volumes'):
                    result[key].pop(ticker, None)
            continue
        seen.add(ticker)
        refine_text(row, bounds, visible)
        if 'logoLeft' in bounds:
            visible[:] = [w for w in visible if not (bounds['logoLeft'] <= w['x'] < bounds['ticker'][0]
                          and right(w) < bounds['anchor'] and len(w['text']) == 1)]
        result['tickers'].append(ticker)
        missing = []
        for field, label in labels.items():
            if field not in cells:
                continue
            if not cells[field]:
                missing.append(label)
                continue
            value, box = cells[field]
            result['changeEstimates' if box['estimated'] else field + 's'][ticker] = value
        if missing:
            result['warnings'].append(f"{ticker} ({', '.join(missing)})")
    result['text'] = '\n'.join(' '.join(('≈' if word.get('estimated') else '') + word['text']
                                       for word in line['words']) for line in result['lines'])
    return result
