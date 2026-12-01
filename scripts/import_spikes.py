"""Merge a spike CSV into the canonical event register without dropping history."""
import argparse
import csv
import json
import math
import os
import re
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / 'data' / 'spikes' / 'events.csv'
FIELDS = ['Date', 'Ticker', 'Previous_Close', 'Open', 'High', 'Low', 'Close', 'Volume',
          'Spike_Percentage', 'Gap_Percentage', 'Close_Percentage', 'Spike_Session',
          'Shares_Outstanding', 'Market_Cap', 'Public_Float']
NUMERIC_FIELDS = set(FIELDS[2:11] + FIELDS[12:])
SESSIONS = {'Premarket', 'Regular', 'After-hours', 'Indeterminate'}


def load_rows(path):
    rows = {}
    with path.open(newline='', encoding='utf-8-sig') as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != FIELDS:
            raise ValueError(f'Expected the spike register columns in order: {", ".join(FIELDS)}')
        for line, raw in enumerate(reader, 2):
            row = {field: (raw.get(field) or '').strip() for field in FIELDS}
            day, ticker = row['Date'], row['Ticker'].upper()
            try:
                if datetime.strptime(day, '%Y-%m-%d').strftime('%Y-%m-%d') != day:
                    raise ValueError
            except ValueError as exc:
                raise ValueError(f'Invalid date on line {line}') from exc
            if not re.fullmatch(r'[A-Z0-9._-]+', ticker) or ticker in ('.', '..'):
                raise ValueError(f'Invalid ticker on line {line}')
            row['Ticker'] = ticker
            if row['Spike_Session'] not in SESSIONS:
                raise ValueError(f'Invalid spike session on line {line}')
            for field in NUMERIC_FIELDS:
                value = row[field]
                if not value:
                    continue
                try:
                    number = float(value)
                except ValueError as exc:
                    raise ValueError(f'Invalid {field} on line {line}') from exc
                if not math.isfinite(number):
                    raise ValueError(f'Non-finite {field} on line {line}')
            key = (day, ticker)
            if key in rows:
                raise ValueError(f'Duplicate spike event {day}:{ticker}')
            rows[key] = row
    return rows


def compare_values(left, right, field):
    if field in NUMERIC_FIELDS:
        if not left or not right:
            return left == right
        return float(left) == float(right)
    return left == right


def merge(existing, incoming):
    combined = dict(existing)
    added, corrections, unchanged = [], [], 0
    for key, row in incoming.items():
        previous = existing.get(key)
        if previous is None:
            combined[key] = row
            added.append(key)
            continue
        changed = [field for field in FIELDS if not compare_values(previous[field], row[field], field)]
        if changed:
            corrections.append({'date': key[0], 'ticker': key[1], 'fields': changed,
                                'before': {field: previous[field] for field in changed},
                                'after': {field: row[field] for field in changed}})
            combined[key] = row
        else:
            unchanged += 1
    return combined, added, corrections, unchanged


def write_rows(path, rows):
    ordered = sorted(rows.values(), key=lambda row: (row['Date'], float(row['Spike_Percentage'] or 0), row['Ticker']), reverse=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix='events-', suffix='.csv', dir=path.parent)
    try:
        with os.fdopen(handle, 'w', newline='', encoding='utf-8') as output:
            writer = csv.DictWriter(output, fieldnames=FIELDS)
            writer.writeheader()
            writer.writerows(ordered)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Candidate spike CSV to merge')
    parser.add_argument('--accept-corrections', action='store_true',
                        help='Apply and report changed values for existing ticker/date events')
    args = parser.parse_args()
    incoming = load_rows(args.source)
    existing = load_rows(TARGET)
    merged, added, corrections, unchanged = merge(existing, incoming)
    report = {'sourceRows': len(incoming), 'existingRows': len(existing), 'added': len(added),
              'unchanged': unchanged, 'corrections': corrections, 'removed': 0}
    if corrections and not args.accept_corrections:
        print(json.dumps({**report, 'applied': False}, ensure_ascii=False, indent=2))
        raise SystemExit('Existing event corrections require --accept-corrections')
    if added or (corrections and args.accept_corrections):
        write_rows(TARGET, merged)
    print(json.dumps({**report, 'applied': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
