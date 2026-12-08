'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {analyzeReversion} = require('../reversion-study.js');
const {applyCorrections, selectSources} = require('../spike-review-calendar.js');
const root = path.resolve(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const args = process.argv.slice(2), tickerIndex = args.indexOf('--ticker');
const check = args.includes('--check'), status = args.includes('--status');
const requested = tickerIndex < 0 ? Object.keys(read(path.join(root, 'data/prices/index.json')).tickers || {}).sort() : [args[tickerIndex + 1]];
if (requested.some(symbol => !/^[A-Z0-9][A-Z0-9._-]{0,23}$/.test(symbol))) throw new Error('Invalid ticker');
const index = read(path.join(root, 'data/prices/index.json'));
const corrections = read(path.join(root, 'data/prices/chart-corrections.json'));
const algorithm = hash(fs.readFileSync(path.join(root, 'reversion-study.js')));
const formatter = new Intl.DateTimeFormat('en-GB', {timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
let stale = false;
for (const symbol of requested) {
  const target = path.join(root, 'data/studies/precalculated/reversion', `${symbol}.json`);
  let previous = null;
  try { previous = read(target); } catch {}
  const sessions = {};
  for (const [date, session] of Object.entries(index.tickers?.[symbol] || {}).sort()) {
    const sources = selectSources(session.sources);
    if (sources.length !== 1) { sessions[date] = {status: 'pending', reason: sources.length ? 'ambiguous_source' : 'missing_source'}; continue; }
    const source = sources[0];
    const filepath = path.resolve(root, source.file);
    if (!filepath.startsWith(path.resolve(root, 'data/prices/tickers') + path.sep)) throw new Error('Invalid chart path');
    if (!fs.existsSync(filepath)) { sessions[date] = {status: 'pending', reason: 'missing_chart', source: source.id}; continue; }
    const bytes = fs.readFileSync(filepath);
    const relevant = corrections.corrections.filter(item => item.symbol === symbol && item.date === date && item.source === source.id);
    const fingerprint = hash(JSON.stringify([algorithm, source, hash(bytes), relevant]));
    const old = previous?.sessions?.[date];
    if (old?.fingerprint === fingerprint) { sessions[date] = old; continue; }
    if (check || status) { stale = true; sessions[date] = {status: 'stale'}; continue; }
    const payload = JSON.parse(bytes.toString('utf8'));
    if (payload.symbol !== symbol || payload.date !== date || payload.dataset !== source.dataset || payload.interval !== '1m') throw new Error(`Invalid chart ${symbol} ${date}`);
    const corrected = applyCorrections(payload, corrections, source.id);
    if (corrected.pending) { sessions[date] = {fingerprint, status: 'pending', reason: 'stale_corrections', source: source.id}; continue; }
    const bars = corrected.payload.bars;
    if (!bars.length) { sessions[date] = {fingerprint, status: 'pending', reason: 'empty_chart', source: source.id}; continue; }
    const complete = formatter.format(new Date(bars.at(-1).time * 1000)) === '19:59';
    sessions[date] = {fingerprint, status: 'current', source: source.id, dataset: source.dataset, result: analyzeReversion(bars, complete)};
  }
  if (!previous || previous.algorithm !== algorithm || JSON.stringify(previous.sessions || {}) !== JSON.stringify(sessions)) stale = true;
  if (!check && !status) {
    const data = JSON.stringify({schemaVersion: 1, symbol, algorithm, sessions});
    fs.mkdirSync(path.dirname(target), {recursive: true});
    if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== data) {
      const temp = `${target}.${process.pid}.tmp`; fs.writeFileSync(temp, data); fs.renameSync(temp, target);
    }
  }
  if (status) { console.log(JSON.stringify({symbol, current: !stale, data: !stale ? previous : null})); break; }
  if (!check) console.log(`${symbol}: built (${Object.keys(sessions).length} sessions)`);
}
if (check && stale) process.exitCode = 1;
