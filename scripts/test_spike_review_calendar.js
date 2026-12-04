'use strict';
const assert = require('node:assert/strict');
const {build} = require('../spike-review-calendar.js');
const index = {tickers: {
  AAA: {'2026-12-01': {sources: [{id: 'one', label: 'One', dataset: 'DIRECT.BASIC3'}, {id: 'two', label: 'Two', dataset: 'DIRECT.BASIC3'}]}},
  BBB: {'2026-12-01': {sources: [{id: 'one', label: 'One', dataset: 'XNAS.BASIC'}]}},
  CCC: {'2026-12-02': {sources: []}},
}};
const state = {versions: ['V0.0', 'V0.1'], initialVersion: 'V0.0', latestVersion: 'V0.1', reviews: [
  {symbol: 'AAA', date: '2026-12-01', source: 'one', version: 'V0.1', sourceCurrent: true},
  {symbol: 'BBB', date: '2026-12-01', source: 'one', version: 'V0.1', sourceCurrent: false},
]};
const model = build(index, state);
assert.equal(model.dates['2026-12-01'].length, 2);
assert.deepEqual(model.dates['2026-12-01'][0].charts.map(chart => chart.version), ['V0.1', 'V0.0']);
assert.notEqual(model.versionColors['V0.0'], model.versionColors['V0.1']);
assert.equal(model.dates['2026-12-01'][1].charts[0].stale, true);
assert.notEqual(model.dates['2026-12-01'][1].charts[0].color, model.versionColors['V0.1']);
assert.equal(model.dates['2026-12-02'], undefined);
console.log('Spike review calendar: OK');
const {minuteAtPosition} = require('../spike-review-calendar.js');
assert.equal(minuteAtPosition(107, 107, 958, 18000, 18600), 18000);
assert.equal(minuteAtPosition(532.5, 107, 958, 18000, 18600), 18300);
assert.equal(minuteAtPosition(958, 107, 958, 18000, 18600), null);
assert.equal(minuteAtPosition(50, 107, 958, 18000, 18600), null);
assert.equal(minuteAtPosition(500, 107, 958, 18000, 18000), null);
const {zoomRange} = require('../spike-review-calendar.js');
assert.deepEqual(zoomRange(0, 1000, 0.5, -1), [100, 900]);
assert.deepEqual(zoomRange(100, 900, 0.25, -1), [140, 780]);
assert.deepEqual(zoomRange(100, 900, 0.25, 1), [0, 1000]);
assert.deepEqual(zoomRange(400, 410, 0.5, -1, 10), [400, 410]);
assert.deepEqual(zoomRange(0, 1000, 0.75, 1), [0, 1000]);
assert.equal(zoomRange(0, 1000, 1.1, -1), null);
const {panRange} = require('../spike-review-calendar.js');
assert.deepEqual(panRange(200, 600, 50, 200), [100, 500]);
assert.deepEqual(panRange(200, 600, -500, 200), [600, 1000]);
assert.deepEqual(panRange(200, 600, 500, 200), [0, 400]);
assert.equal(panRange(0, 1000, 10, 0), null);
const {colorStops} = require('../spike-review-calendar.js');
assert.equal(colorStops([{color: '#aaa'}, {color: '#aaa'}, {color: '#bbb'}, {color: '#aaa'}]), '#aaa 0% 75%,#bbb 75% 100%');
assert.equal(colorStops([]), '');
const {adjacentTicker} = require('../spike-review-calendar.js');
const tickers = [{ticker:'AAA'}, {ticker:'BBB'}, {ticker:'CCC'}];
assert.equal(adjacentTicker(tickers, 'BBB', 1), 'CCC');
assert.equal(adjacentTicker(tickers, 'BBB', -1), 'AAA');
assert.equal(adjacentTicker(tickers, 'AAA', -1), null);
assert.equal(adjacentTicker(tickers, 'CCC', 1), null);
assert.equal(adjacentTicker(tickers, '', 1), 'AAA');
assert.equal(adjacentTicker([], '', 1), null);
const {correctedBar} = require('../spike-review-calendar.js');
const original = {open: 18.51, high: 18.51, low: 13, close: 13, volume: 10};
assert.deepEqual(correctedBar(original, {high: '13.5', low: '13'}), {open: 13.5, high: 13.5, low: 13, close: 13, volume: 10});
assert.deepEqual(correctedBar(original, {high: '14', low: '13.2'}), {open: 14, high: 14, low: 13.2, close: 13.2, volume: 10});
assert.equal(original.open, 18.51);
const {tradedTickers} = require('../spike-review-calendar.js');
const tradeRows = [{symbol:'AAA', session:'2026-12-01'}, {symbol:'BBB', session:'2026-12-02'}, {symbol:'aaa', session:'2026-12-01'}];
assert.deepEqual([...tradedTickers(tradeRows, '2026-12-01', trade => trade.session)], ['AAA']);
assert.equal(tradedTickers(null, '2026-12-01', trade => trade.session), null);

const {selectSources} = require('../spike-review-calendar.js');
const basic = {id: 'basic', dataset: 'XNAS.BASIC'};
const direct = {id: 'direct', dataset: 'DIRECT.BASIC3'};
assert.deepEqual(selectSources([basic, direct]), [direct]);
assert.deepEqual(selectSources([basic]), [basic]);
assert.deepEqual(selectSources([]), []);
const preferredModel = build({tickers: {XYZ: {'2026-12-01': {sources: [basic, direct]}}}}, state);
assert.deepEqual(preferredModel.dates['2026-12-01'][0].charts.map(chart => chart.source), ['direct']);
const {applyCorrections} = require('../spike-review-calendar.js');
const payload = {symbol:'XYZ', date:'2026-12-01', bars:[{time:60, open:'18.51', high:'18.51', low:'13', close:'13', volume:42}]};
const correction = {symbol:'XYZ', date:'2026-12-01', source:'direct', time:60, original:{open:'18.51', high:'18.51', low:'13', close:'13'}, high:'13.5', low:'13'};
const corrected = applyCorrections(payload, {corrections:[correction]}, 'direct');
assert.equal(corrected.applied, 1);
assert.equal(corrected.pending, 0);
assert.equal(corrected.payload.bars[0].open, 13.5);
assert.equal(corrected.payload.bars[0].high, 13.5);
assert.equal(payload.bars[0].open, '18.51');
assert.equal(applyCorrections(payload, {corrections:[{...correction, original:{...correction.original, high:'19'}}]}, 'direct').pending, 1);
assert.equal(applyCorrections(payload, {corrections:[correction]}, 'basic').applied, 0);
assert.equal(applyCorrections(payload, {corrections:[{...correction, time:120}]}, 'direct').pending, 1);
