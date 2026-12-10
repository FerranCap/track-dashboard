import csv, json, sys
from collections import defaultdict
from datetime import datetime, time, timedelta
from pathlib import Path
sys.path.insert(0, 'scripts')
from update_pipeline import ROOT, NY, digest
from update_prices import price_download
import databento as db
client = db.Historical(__import__('os').environ['DATABENTO_API_KEY'])
with (ROOT/'data/spikes/events.csv').open(encoding='utf-8-sig', newline='') as f: events=list(csv.DictReader(f))
trades=json.loads((ROOT/'data/trades.json').read_text(encoding='utf-8'))['trades']
traded={(t['symbol'],t['date']) for t in trades}
index=json.loads((ROOT/'data/prices/index.json').read_text(encoding='utf-8'))['tickers']
groups=defaultdict(set)
for e in events:
 d,s=e['Date'],e['Ticker']
 if (s,d) in traded: continue
 if any(x.get('dataset')=='XNAS.BASIC' for x in index.get(s,{}).get(d,{}).get('sources',[])): continue
 groups[d].add(s)
print('missing sessions',sum(map(len,groups.values())),'days',len(groups),flush=True)
spent=0.2506737113; downloaded=[]; skipped=[]
for day,symbols in sorted(groups.items()):
 start=datetime.combine(datetime.strptime(day,'%Y-%m-%d').date(),time.min,tzinfo=NY); end=start+timedelta(days=1)
 fields={'domain':'prices','symbols':sorted(symbols),'start':start.isoformat(),'end':end.isoformat(),'dataset':'XNAS.BASIC','schema':'ohlcv-1m','windowBasis':'calendar_days','spikeDate':day}
 fp=digest(fields); job={'id':'prices-'+fp[:20],'fingerprint':fp,**fields}
 for symbol in sorted(symbols):
  job['symbols']=[symbol]; job['id']='prices-'+digest({**fields,'symbols':[symbol]})[:20]; job['fingerprint']=digest({**fields,'symbols':[symbol]})
  try: quote=price_download(ROOT,job,3.0-spent,False,client)
  except Exception as exc: skipped.append((day,symbol,str(exc)[:100])); continue
  cost=float(quote.get('estimatedCostUsd',0) or 0)
  if quote.get('status')!='quote_only' or spent+cost>3:
   skipped.append((day,symbol,quote.get('status'),cost)); continue
  result=price_download(ROOT,job,3.0-spent,True,client)
  if result.get('status')=='downloaded': spent+=cost; downloaded.append((day,symbol,cost))
  else: skipped.append((day,symbol,result.get('status'),cost))
  print(day,symbol,result.get('status'),'cost',cost,'total',spent,flush=True)
print(json.dumps({'spent':spent,'downloaded':downloaded,'skipped':skipped},indent=2),flush=True)
if downloaded:
 from build_price_charts import build
 build(ROOT)

