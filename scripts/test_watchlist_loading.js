'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync('watchlist.js', 'utf8').split('async function initializeWatchlist()')[0];
const context = vm.createContext({});
vm.runInContext(source, context);
const classes = new Set();
const attributes = new Map();
const button = {
  classList: { add: value => classes.add(value), remove: value => classes.delete(value), toggle: (value, enabled) => enabled ? classes.add(value) : classes.delete(value) },
  style: { setProperty: () => {}, removeProperty: () => {} },
  setAttribute: (key, value) => attributes.set(key, value),
  removeAttribute: key => attributes.delete(key)
};
context.button = button;
vm.runInContext('globalThis.finishFirst = beginWatchlistLoading(button); globalThis.finishSecond = beginWatchlistLoading(button);', context);
assert(classes.has('watchlist-button-loading'));
assert.strictEqual(attributes.get('aria-busy'), 'true');
context.finishFirst.progress(.4);
assert(!classes.has('watchlist-button-determinate'), 'Overlapping tasks must not display a misleading percentage');
context.finishFirst();
assert(classes.has('watchlist-button-loading'), 'Overlapping work must keep the indicator visible');
context.finishSecond.progress(.5);
assert(classes.has('watchlist-button-determinate'));
context.finishSecond();
assert(!classes.has('watchlist-button-loading'));
assert(!attributes.has('aria-busy'));
console.log('Overlapping watchlist loading states: OK');
