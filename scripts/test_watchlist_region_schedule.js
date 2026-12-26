'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'watchlist.js'), 'utf8');
const context = {};
for (const name of ['watchlistRegionScheduleTimes', 'watchlistNextRegionTime']) {
  const match = source.match(new RegExp(`function ${name}\\([^]*?\\n}`));
  assert.ok(match, `${name} must exist`);
  vm.runInNewContext(match[0], context);
}
const schedule = (count, immediate) => Array.from(context.watchlistRegionScheduleTimes(count, 1000, immediate));
assert.deepEqual(schedule(0, true), []);
assert.deepEqual(schedule(2, true), [1000, 6000]);
assert.deepEqual(schedule(2, false), [6000, 11000]);
assert.deepEqual(schedule(3, true).map(value => Math.round(value)), [1000, 4333, 7667]);
assert.equal(context.watchlistNextRegionTime(1000, 1200), 11000);
assert.equal(context.watchlistNextRegionTime(1000, 22000), 31000);
