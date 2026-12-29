import csv
import json
import sys
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / 'scripts'))
sys.path.insert(0, str(root / '.cache/python-deps'))
from update_pipeline import read_json
from update_spike_prices import spike_job
from update_prices import price_download

rows = list(csv.DictReader((root / '.cache/spikes-new-batch.csv').open(encoding='utf-8')))
trades = read_json(root / 'data/trades.json')['trades']
traded = {(t['date'], t['symbol']) for t in trades}
spent = 0.003662467002
for row in sorted(rows, key=lambda x: (x['Date'], x['Ticker']), reverse=True):
    day, symbol = row['Date'], row['Ticker']
    if (day, symbol) in traded:
        continue
    try:
        job = spike_job(root, day, symbol, 'XNAS.BASIC')
        result = price_download(root, job, 3.0 - spent, execute=True)
        if result['status'] == 'downloaded':
            spent += result['estimatedCostUsd']
        print(json.dumps({'date': day, 'ticker': symbol, 'status': result['status'],
                          'estimatedBatchCost': spent}), flush=True)
        if result['status'] == 'cost_budget_exceeded':
            break
    except Exception as exc:
        print(json.dumps({'date': day, 'ticker': symbol, 'error': str(exc),
                          'estimatedBatchCost': spent}), flush=True)
        break
