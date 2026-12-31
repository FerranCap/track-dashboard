const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../watchlist.js'), 'utf8');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
for (const id of ['watchlist-add-captured', 'watchlist-clear-pending', 'watchlist-clear-discarded', 'watchlist-clear-detections-dialog', 'watchlist-clear-detections-title', 'watchlist-clear-detections-description', 'watchlist-clear-detections-cancel', 'watchlist-clear-detections-confirm']) {
  assert.ok(html.includes(`id="${id}"`), `Missing element: ${id}`);
}
const block = source.slice(source.indexOf("  const detectionKey = 'track-watchlist-detections-v1';"), source.indexOf('  function addRegion(region, result = null) {'));
function makeNode() {
  return {children: [], textContent: '', hidden: false, append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, setAttribute() {}, addEventListener(type, fn) { this['on' + type] = fn; }, showModal() { this.open = true; }, close() { this.open = false; }};
}
const nodes = new Map();
const storage = new Map();
const context = {document: {getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id); }, createElement: makeNode},
  localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
  entries: [], regions: [], regionsStatus: makeNode(), storageReadable: true, maxTickers: 20, captureFilters: {valid: true}, captureFilterStatus: makeNode(),
  detectedTickerSound: {play: async () => {}}, watchlistCapturePassesFilters: ticker => ticker !== 'FILTER',
  save() {}, render() {}, window: {trackFlushWatchlist: async () => true}};
vm.createContext(context);
vm.runInContext(block + '\nthis.propose = addDetectedTickers; this.draw = renderDetections; this.discard = discardWatchlistEntry; this.getEntries = () => entries;', context);
const item = {detectedTickers: ['ABC', 'ABC', 'FILTER'], prices: {}, changes: {}};
const pending = nodes.get('watchlist-detected-pending');
const discarded = nodes.get('watchlist-discarded-list');
(async () => {
  context.propose(item);
  assert.equal(context.entries.length, 0);
  assert.equal(pending.children.length, 1);
  pending.children[0].children[2].onclick();
  assert.equal(pending.children.length, 0);
  assert.equal(discarded.children[0].children[0].textContent, 'ABC');
  assert.equal(nodes.get('watchlist-discarded-count').textContent, '1 (ABC)');
  context.propose(item);
  assert.equal(pending.children.length, 0);
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')), {pending: [], discarded: ['ABC'], savedEntries: {}});
  assert.equal(discarded.children[0].children[1].textContent, 'Reactivar');
  await discarded.children[0].children[1].onclick();
  assert.equal(nodes.get('watchlist-detected-status').textContent, '');
  assert.equal(context.entries[0].ticker, 'ABC');
  assert.equal(nodes.get('watchlist-discarded-count').textContent, '0');
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')), {pending: [], discarded: [], savedEntries: {}});
  context.propose(item);
  assert.equal(pending.children.length, 0);
  context.propose({detectedTickers: ['XYZ'], prices: {}, changes: {}});
  await pending.children[0].children[1].onclick();
  assert.equal(context.entries[1].ticker, 'XYZ');
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')), {pending: [], discarded: [], savedEntries: {}});
  const original = {ticker: 'SAVE', news: 'Keep this', invalid: false};
  context.entries.push(original);
  await context.discard(original);
  assert.equal(context.getEntries().some(entry => entry.ticker === 'SAVE'), false);
  assert.equal(JSON.parse(storage.get('track-watchlist-detections-v1')).savedEntries.SAVE.news, 'Keep this');
  const saved = discarded.children.find(row => row.children[0]?.textContent === 'SAVE');
  await saved.children[1].onclick();
  assert.equal(context.getEntries().find(entry => entry.ticker === 'SAVE').news, 'Keep this');
  assert.equal(JSON.parse(storage.get('track-watchlist-detections-v1')).savedEntries.SAVE, undefined);
  context.propose({detectedTickers: ['PENDING'], prices: {}, changes: {}});
  await context.discard({ticker: 'REMOVED', news: 'Saved'});
  nodes.get('watchlist-clear-pending').onclick();
  nodes.get('watchlist-clear-detections-cancel').onclick();
  assert.equal(pending.children.length, 1);
  nodes.get('watchlist-clear-pending').onclick();
  nodes.get('watchlist-clear-detections-confirm').onclick();
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')).pending, []);
  assert.equal(JSON.parse(storage.get('track-watchlist-detections-v1')).savedEntries.REMOVED.news, 'Saved');
  nodes.get('watchlist-clear-discarded').onclick();
  nodes.get('watchlist-clear-detections-confirm').onclick();
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')).discarded, []);
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')).savedEntries, {});
  context.propose({detectedTickers: ['REMOVED'], prices: {}, changes: {}});
  assert.equal(pending.children[0].children[0].textContent, 'REMOVED');
  context.regions.push({lastCapture: new Date(), detectedTickers: ['FILTER', 'ABC', 'REMOVED', 'NEW', 'NEW'], captureError: false});
  context.regions.push({lastCapture: new Date(), detectedTickers: ['STALE'], captureError: true});
  nodes.get('watchlist-add-captured').onclick();
  assert.deepEqual(JSON.parse(storage.get('track-watchlist-detections-v1')).pending, ['REMOVED', 'FILTER', 'NEW']);
  console.log('Detection approval and discarded list: OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
