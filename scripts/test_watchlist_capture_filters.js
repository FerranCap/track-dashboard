'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'watchlist.js'), 'utf8');
const match = source.match(/function watchlistCapturePassesFilters\([^]*?\n}/);
assert.ok(match);
const context = {};
vm.runInNewContext(match[0], context);
const passes = context.watchlistCapturePassesFilters;
const limits = { valid: true, priceMin: 1, priceMax: 10, changeMin: 0, changeMax: 100 };
assert.equal(passes('ABC', { ABC: 1 }, { ABC: 0 }, limits), true);
assert.equal(passes('ABC', { ABC: 10 }, { ABC: 100 }, limits), true);
assert.equal(passes('ABC', { ABC: 0.99 }, { ABC: 10 }, limits), false);
assert.equal(passes('ABC', {}, { ABC: 10 }, limits), false);
assert.equal(passes('ABC', { ABC: 5 }, {}, limits), false);
assert.equal(passes('ABC', {}, {}, { valid: true, priceMin: null, priceMax: null, changeMin: null, changeMax: null }), true);
assert.equal(passes('ABC', { ABC: 5 }, { ABC: 10 }, { ...limits, valid: false }), false);
