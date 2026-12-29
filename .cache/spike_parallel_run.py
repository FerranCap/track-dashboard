import concurrent.futures
import csv
import json
import threading
from pathlib import Path
import sys

root = Path.cwd()
sys.path.insert(0, str(root / 'scripts'))
sys.path.insert(0, str(root / '.cache/python-deps'))
from update_pipeline import read_json
from update_spike_prices import spike_job
from update_prices import price_download

rows = list(csv.DictReader((root / '.cache/spikes-historical-batch.csv').open(encoding='utf-8')))
traded = {(t['date'], t['symbol']) for t in read_json(root / 'data/trades.json')['trades']}
completed = set()
for path in (root / 'data/prices/tickers').rglob('*.manifest.json'):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        if value.get('validatedOHLCV') and value.get('dataset') == 'XNAS.BASIC':
            for symbol in value.get('symbols', []):
                completed.add((value.get('start', '')[:10], symbol))
    except (OSError, ValueError):
        continue
work = [row for row in sorted(rows, key=lambda x: (x['Date'], x['Ticker']), reverse=True)
        if (row['Date'], row['Ticker']) not in traded | completed
        and (row['Date'], row['Ticker']) != ('2025-01-28', 'PPCB')]
lock = threading.Lock()
reserved = 0.272255480291
log = (root / '.cache/spike-historical-results.jsonl').open('a', encoding='utf-8')

def run(row):
    global reserved
    day, symbol = row['Date'], row['Ticker']
    result = {'date': day, 'ticker': symbol}
    try:
        job = spike_job(root, day, symbol, 'XNAS.BASIC')
        quote = price_download(root, job, 3.0, execute=False)
        result['status'] = quote['status']
        if quote['status'] == 'quote_only' and quote['recordCount']:
            cost = quote['estimatedCostUsd']
            with lock:
                if reserved + cost > 3.0:
                    result['status'] = 'cost_budget_exceeded'
                    return result
                reserved += cost
            outcome = price_download(root, job, cost, execute=True)
            result['status'] = outcome['status']
            result['reservedCostUsd'] = cost
    except Exception as exc:
        result['status'] = 'error'
        result['error'] = str(exc)
    finally:
        with lock:
            result['reservedBatchCostUsd'] = reserved
            log.write(json.dumps(result) + '\n')
            log.flush()
            print(json.dumps(result), flush=True)
    return result

print(json.dumps({'pendingJobs': len(work), 'startingReservedCostUsd': reserved}), flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    list(pool.map(run, work))
log.close()
