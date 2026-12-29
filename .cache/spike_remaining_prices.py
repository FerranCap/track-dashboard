import concurrent.futures
import json
import sys
import threading
from pathlib import Path

root = Path.cwd()
sys.path.insert(0, str(root / 'scripts'))
sys.path.insert(0, str(root / '.cache/python-deps'))
from update_pipeline import read_json
from update_spike_prices import spike_job
from update_prices import price_download

targets = {('2026-12-18', 'OMSW'), ('2026-12-18', 'BGLC'),
           ('2026-12-17', 'WIMI'), ('2026-12-15', 'PPCB'),
           ('2026-12-14', 'ESYN'), ('2026-12-14', 'YAAS'),
           ('2026-12-14', 'BYSI'), ('2026-12-14', 'MSAI')}
jobs = [job for job in read_json(root / 'data/updates/queue.json')['jobs']
        if job['domain'] == 'prices' and
        any((job['start'][:10], symbol) in targets for symbol in job['symbols'])]
jobs.extend(spike_job(root, day, ticker, 'XNAS.BASIC')
            for day, ticker in [('2025-03-05', 'USBC'), ('2025-03-03', 'TGEN')])
lock = threading.Lock()
reserved = 0.272436350586
log = (root / '.cache/spike-remaining-results.jsonl').open('w', encoding='utf-8')

def run(job):
    global reserved
    result = {'date': job['start'][:10], 'ticker': job['symbols'][0]}
    try:
        quote = price_download(root, job, 3.0, execute=False)
        result['status'] = quote['status']
        if quote['status'] == 'quote_only' and quote['recordCount']:
            cost = quote['estimatedCostUsd']
            with lock:
                if reserved + cost > 3.0:
                    result['status'] = 'cost_budget_exceeded'
                    return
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

with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
    list(pool.map(run, jobs))
log.close()
