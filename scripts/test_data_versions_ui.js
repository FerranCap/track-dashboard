'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function element(tagName = '') {
  return {tagName, children: [], dataset: {}, hidden: false, disabled: false,
    style: {setProperty() {}}, classList: {add() {}, remove() {}},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll() { return []; }, addEventListener() {}};
}
const ids = Object.fromEntries(['data-version-panel', 'data-version-status', 'data-version-studies',
  'data-version-sources', 'data-version-refresh'].map(name => [name, element()]));
const payload = {phase: 'idle', error: null, data: {
  sources: {spikes: {version: 'V0.2', missing: []}},
  studies: {reversion: {status: 'pending', version: 'V0.1', dependencies: ['spikes'],
    sourceVersions: {spikes: 'V0.1'}, available: true},
  movement: {status: 'pending', version: null, dependencies: ['spikes'],
    sourceVersions: {}, available: false, reason: 'Blocked'}}
}};
const context = vm.createContext({console, location: {hostname: '127.0.0.1', port: '8765', hash: '#data-home'},
  document: {getElementById: name => ids[name] || null, createElement: element,
    querySelector: () => null, querySelectorAll: () => []},
  fetch: async () => ({ok: true, json: async () => payload}), setTimeout, clearTimeout});
vm.runInContext(fs.readFileSync('data-architecture.js', 'utf8'), context);
setImmediate(() => {
  const cards = ids['data-version-studies'].children;
  assert.equal(cards.length, 2);
  const reversion = cards.find(card => card.children[0].textContent === 'Reversión a la media');
  assert.match(reversion.children[1].textContent, /V0\.1.*Pendiente/);
  assert.match(reversion.children[3].textContent, /Spikes V0\.2/);
  assert.equal(reversion.children[4].disabled, false);
  const movement = cards.find(card => card.children[0].textContent === 'Movimiento');
  assert.equal(movement.children[4].disabled, true);
  const rows = new Map();
  const document = {getElementById: name => ids[name] || null, createElement: element,
    querySelector(selector) {
      if (!rows.has(selector)) {
        const row = element();
        const weight = element(); weight.className = 'storage-map-weight';
        row.children.push(weight);
        row.querySelector = name => row.children.find(item => `.${item.className}` === name) || null;
        row.insertBefore = (item, reference) => row.children.splice(row.children.indexOf(reference), 0, item);
        rows.set(selector, row);
      }
      return rows.get(selector);
    }, querySelectorAll: () => []};
  const pending = vm.createContext({console, location: {hostname: '127.0.0.1', port: '8765', hash: '#data-home'}, document,
    fetch: async url => ({ok: true, json: async () => url === 'data/versions.json'
      ? {sources: {spikes: {revision: 1}}, studies: {}} : {phase: 'running', data: null, error: null,
        progress: {stage: 'study', sources: {spikes: 'done'}, studies: {reversion: 'running', movement: 'done'}}}}),
    setTimeout() {}, clearTimeout});
  vm.runInContext(fs.readFileSync('data-architecture.js', 'utf8'), pending);
  setImmediate(() => {
    const row = rows.get('[data-storage-row="files.spikeEvents"]');
    assert.match(row.children[0].textContent, /V0\.1.*Sin comprobar/);
    assert.equal(row.children[1].className, 'storage-map-weight');
    const cards = ids['data-version-studies'].children;
    assert.equal(cards.length, 18);
    assert.equal(cards.find(card => card.children[0].textContent === 'Operaciones consolidadas').children[3].tagName, 'small');
    assert.equal(cards.find(card => card.children[0].textContent === 'Movimiento').children[3].tagName, 'button');
    assert.equal(cards.find(card => card.children[0].textContent === 'Movimiento').children[3].textContent, 'Comprobado');
    assert.equal(cards.find(card => card.children[0].textContent === 'Reversión a la media').children[3].textContent, 'Comprobando…');
    console.log('Recorded tree versions remain visible during verification: OK');
  });
  console.log('Data version controls: OK');
});
