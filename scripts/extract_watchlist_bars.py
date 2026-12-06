"""Extract provisional DAS chart bars from manually calibrated screenshots."""

import argparse
import json
import struct
import subprocess
import tempfile
import re
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def calibrate(image, width, height, rgb):
    result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                             '-File', str(ROOT / 'scripts/read_watchlist_axes.ps1'), str(image.resolve())],
                            capture_output=True, check=True, timeout=30, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    words = json.loads(result.stdout.decode('utf-8-sig'))
    lines = []
    for y in range(10, height - 20):
        samples = [rgb(x, y) for x in range(100, width - 100, 10)]
        if samples and sum(g > 15 and g > r * 2 for r, g, b in samples) / len(samples) > .85:
            if not lines or y - lines[-1] > 1:
                lines.append(y)
    if len(lines) < 4:
        raise ValueError('Chart panel boundaries are not clear')
    price_top, price_bottom, volume_top, volume_bottom = lines[0], lines[-3], lines[-2], lines[-1]
    if not (price_top < price_bottom < volume_top < volume_bottom):
        raise ValueError('Chart panel boundaries are ambiguous')
    prices = [w for w in words if w['axis'] == 'right' and price_top < w['y'] < price_bottom]
    anchors = [w for w in prices if re.fullmatch(r'\d+\.\d+', w['text'])]
    if not anchors:
        raise ValueError('Price axis decimal point was not read')
    anchor = anchors[0]
    prefix, fraction = anchor['text'].split('.')
    candidates = [(anchor['y'] + anchor['h'] / 2, float(anchor['text']))]
    for item in prices:
        text = item['text']
        if re.fullmatch(r'\d+\.\d+', text):
            candidates.append((item['y'] + item['h'] / 2, float(text)))
        elif text.isdigit() and len(text) == len(fraction) and abs(item['x'] - anchor['x']) < 20:
            # Compare the leading characters directly when OCR omits them.
            x0, ya, yb = round(anchor['x']), round(anchor['y']), round(item['y'])
            if x0 < 0 or yb < 0 or yb + 8 >= height:
                continue
            same = sum((rgb(x, ya + y)[1] > 15) == (rgb(x, yb + y)[1] > 15)
                       for x in range(x0, x0 + 8) for y in range(8))
            if same >= 60:
                candidates.append((item['y'] + item['h'] / 2, float(prefix + '.' + text)))
    candidates = list(set(candidates))
    pairs = [(abs((p1 - p0) / (y1 - y0)), y0, p0, y1, p1)
             for y0, p0 in candidates for y1, p1 in candidates if y1 > y0 + 50 and p1 < p0]
    if len(pairs) != 1:
        raise ValueError('Price axis requires two unambiguous labels')
    _, y0, p0, y1, p1 = pairs[0]
    slope = (p1 - p0) / (y1 - y0)
    time_labels = []
    for word in words:
        match = re.fullmatch(r'(\d{2})[:.](\d{2})', word['text'])
        if word['axis'] == 'bottom' and match and int(match[1]) < 24 and int(match[2]) < 60:
            time_labels.append((int(match[1]) * 60 + int(match[2]), word['x'] + word['w'] / 2))
    rates = [(x1 - x0) / (t1 - t0) for t0, x0 in time_labels for t1, x1 in time_labels
             if t1 > t0 + 10 and x1 > x0]
    if len(rates) < 3:
        raise ValueError('Time axis is not clear')
    spacing = statistics.median(rates)
    if spacing < 3 or max(abs(rate - spacing) for rate in rates) > .1:
        raise ValueError('Time axis spacing is ambiguous')
    first_minute, tick_x = min(time_labels)
    first_x = tick_x + spacing / 2
    minutes = min(1440 - first_minute, int((width - 53 - first_x) / spacing))
    volumes = []
    for word in words:
        match = re.fullmatch(r'(\d+(?:\.\d+)?)([MK])', word['text'].upper())
        if word['axis'] == 'right' and volume_top < word['y'] < volume_bottom and match:
            value = float(match[1]) * (1000000 if match[2] == 'M' else 1000)
            volumes.append((word['y'] + word['h'] / 2, value))
    slopes = [(v0 - v1) / (y1 - y0) for y0, v0 in volumes for y1, v1 in volumes if y1 > y0 + 20 and v0 > v1]
    if len(slopes) < 2:
        raise ValueError('Volume axis is not clear')
    volume_slope = statistics.median(slopes)
    if max(abs(x - volume_slope) for x in slopes) > volume_slope * .2:
        raise ValueError('Volume axis is ambiguous')
    return {'width': width, 'height': height, 'firstX': first_x, 'pixelsPerMinute': spacing,
            'bodyRadius': max(1, int(spacing / 3)), 'minutes': minutes, 'firstMinute': first_minute,
            'priceTopY': price_top + 1, 'priceBottomY': price_bottom - 1,
            'priceTop': p0 + slope * (price_top + 1 - y0), 'priceBottom': p0 + slope * (price_bottom - 1 - y0),
            'volumeTopY': volume_top + 1, 'volumeBottomY': volume_bottom,
            'volumeTop': volume_slope * (volume_bottom - volume_top - 1)}


def read_pixels(path):
    with tempfile.TemporaryDirectory() as directory:
        bmp = Path(directory) / 'capture.bmp'
        subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                        '-File', str(ROOT / 'scripts/watchlist_capture_pixels.ps1'), str(path.resolve()), str(bmp)],
                       check=True, capture_output=True, timeout=30, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        data = bmp.read_bytes()
    offset = struct.unpack_from('<I', data, 10)[0]
    width, height, planes, depth, compression = struct.unpack_from('<iiHHI', data, 18)
    if width <= 0 or height == 0 or planes != 1 or depth not in (24, 32) or compression != 0:
        raise ValueError('Unsupported image format')
    top_down = height < 0
    height = abs(height)
    stride = ((width * depth + 31) // 32) * 4
    def rgb(x, y):
        row = y if top_down else height - 1 - y
        index = offset + row * stride + x * (depth // 8)
        b, g, r = data[index:index + 3]
        return r, g, b
    def pixel(x, y):
        r, g, b = rgb(x, y)
        if g >= 200 and r <= 40 and b <= 40:
            return 1
        if r >= 200 and g <= 40 and b <= 40:
            return -1
        return 0
    return width, height, pixel, rgb


def extract(pixel, calibration):
    c = calibration
    bars = []
    for minute in range(c['minutes']):
        center = round(c['firstX'] + minute * c['pixelsPerMinute'])
        radius = max(1, int(c['bodyRadius']))
        columns = range(center - radius, center + radius + 1)
        rows = []
        for y in range(c['priceTopY'], c['priceBottomY'] + 1):
            colors = [pixel(x, y) for x in columns]
            positive, negative = colors.count(1), colors.count(-1)
            if positive or negative:
                rows.append((y, positive, negative))
        if not rows:
            continue
        body = [row for row in rows if max(row[1:]) >= 2]
        if not body:
            continue
        green = sum(row[1] for row in body)
        red = sum(row[2] for row in body)
        if green == red:
            continue
        color = 1 if green > red else -1
        relevant = [row for row in rows if row[color == -1 and 2 or 1]]
        body_rows = [row for row in body if row[color == -1 and 2 or 1] >= 2]
        if not relevant or not body_rows:
            continue
        price = lambda y: c['priceTop'] + (y - c['priceTopY']) * (c['priceBottom'] - c['priceTop']) / (c['priceBottomY'] - c['priceTopY'])
        top, bottom = price(body_rows[0][0]), price(body_rows[-1][0])
        volume_rows = [y for y in range(c['volumeTopY'], c['volumeBottomY']) if any(pixel(x, y) == color for x in columns)]
        volume = None if not volume_rows else round((c['volumeBottomY'] - min(volume_rows)) * c['volumeTop'] / (c['volumeBottomY'] - c['volumeTopY']))
        clock = c['firstMinute'] + minute
        bars.append({'time': f'{clock // 60:02d}:{clock % 60:02d}',
                     'open': f'{(bottom if color == 1 else top):.6f}',
                     'high': f'{price(relevant[0][0]):.6f}', 'low': f'{price(relevant[-1][0]):.6f}',
                     'close': f'{(top if color == 1 else bottom):.6f}', 'volume': volume})
    return bars


def extract_automatic(image):
    width, height, pixel, rgb = read_pixels(image)
    calibration = calibrate(image, width, height, rgb)
    bars = extract(pixel, calibration)
    if not bars:
        raise ValueError('No unambiguous candles found')
    return {'schemaVersion': 1, 'symbol': image.parent.name, 'date': None,
            'provider': 'screenshot', 'dataset': 'DAS.ESTIMATED', 'interval': '1m',
            'timezone': 'America/New_York', 'priceBasis': 'unknown', 'estimated': True,
            'sourceImage': image.name, 'calibration': calibration, 'bars': bars,
            'limitations': ['Prices and volume are estimates derived from pixels.',
                            'Lines and overlapping candles can distort values.',
                            'Time has no session date; volume can be unavailable.',
                            'Only visible bars are included; the last bar may be incomplete.']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image', type=Path)
    parser.add_argument('calibration', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    image = args.image.resolve()
    if not image.is_relative_to((ROOT / '.cache/watchlist/captures').resolve()):
        parser.error('Image must be in the local watchlist cache')
    output = args.output.resolve()
    if not output.is_relative_to((ROOT / '.cache/watchlist').resolve()):
        parser.error('Output must be in the local watchlist cache')
    calibration = json.loads(args.calibration.read_text(encoding='utf-8'))
    width, height, pixel, _ = read_pixels(image)
    if calibration['width'] != width or calibration['height'] != height:
        raise ValueError('Image dimensions do not match calibration')
    result = {'schemaVersion': 1, 'symbol': image.parent.name, 'date': None,
              'provider': 'screenshot', 'dataset': 'DAS.ESTIMATED', 'interval': '1m',
              'timezone': 'America/New_York', 'priceBasis': 'unknown',
              'estimated': True, 'sourceImage': image.name, 'calibration': calibration,
              'limitations': ['Manual calibration; pixel-derived values are approximate.',
                              'Lines and overlapping candles can distort values.',
                              'Time has no session date; volume can be unavailable.'],
              'bars': extract(pixel, calibration)}
    output.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(f"Extracted {len(result['bars'])} provisional bars")


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--automatic':
        print(json.dumps(extract_automatic(Path(sys.argv[2]))))
    else:
        main()
