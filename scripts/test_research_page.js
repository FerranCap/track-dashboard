'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const index = JSON.parse(read('data/research/sessions.json'));
assert.equal(index.symbol, 'NVDA');
assert.equal(index.timezone, 'America/New_York');
assert.equal(index.interval, '1m');
assert.ok(index.sessions.length > 0);
assert.equal(new Set(index.sessions.map(session => session.date)).size, index.sessions.length);

for (const session of index.sessions) {
  assert.match(session.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(session.file, /^nvda-\d{4}-\d{2}-\d{2}-1m\.json$/);
  assert.ok(session.version);
  assert.equal(Object.hasOwn(session, 'secondsFile'), false);
  const data = JSON.parse(read(`data/research/${session.file}`));
  assert.equal(data.symbol, 'NVDA');
  assert.equal(data.date, session.date);
  assert.equal(data.interval, '1m');
  assert.ok(data.bars.length > 0);
}

assert.equal(fs.readdirSync(path.join(root, 'data/research')).some(file => file.endsWith('-1s.json')), false);

const html = read('research.html');
const activeHtml = html.replace(/<!--[\s\S]*?-->/g, '');
assert.deepEqual([...activeHtml.matchAll(/<script[^>]+src="([^"?]+)/g)].map(match => match[1]), []);
assert.deepEqual([...activeHtml.matchAll(/<link[^>]+href="([^"?]+)/g)].map(match => match[1]), []);
const dashboard = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
assert.doesNotMatch(dashboard, /href="research.html"|location\.replace\('research.html'\)/);
assert.doesNotMatch(dashboard, /src="research.js|id="view-nvidia"/);
assert.doesNotMatch(read('workspace.js'), /initializeResearch/);

console.log('Research page remains disabled; NVDA research archive contains minute bars only.');
