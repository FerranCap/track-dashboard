const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const symbol = process.argv[2];
const ticker = symbol || 'ABC';
assert.match(ticker, /^[A-Z0-9][A-Z0-9.-]{0,23}$/);
const report = symbol
  ? JSON.parse(fs.readFileSync(path.join(root, '.cache/watchlist/dilution', 'report-' + ticker + '.json'), 'utf8'))
  : {ticker, issuer: 'Example', asOf: '2026-01-02', summary: 'Summary',
    sections: [{title: 'ATM', body: 'Details [1]'}],
    sources: [{label: 'Example', url: 'https://example.org/report'}]};

function element(tag) {
  const nodes = new Map();
  return {
    tag, children: [], style: {}, isConnected: true, classList: {add() {}},
    getBoundingClientRect() { return {left: 0, top: 50, bottom: 80, width: 120}; },
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element(selector));
      return nodes.get(selector);
    },
    replaceChildren() { this.children = []; this.textContent = ''; },
    append(...items) { this.children.push(...items); }
  };
}

async function check() {
  const view = element('div');
  const panel = {firstElementChild: view, classList: {remove() {}}};
  const article = view.querySelector('article');
  const tip = view.querySelector('.dilution-tip');
  Object.assign(tip, {
    offsetWidth: 360, offsetHeight: 140,
    matches() { return this.open; },
    showPopover() { this.open = true; },
    hidePopover() { this.open = false; }
  });
  let saved = null;
  let copied;
  let next;
  const context = vm.createContext({
    innerWidth: 800, innerHeight: 600,
    navigator: {clipboard: {async writeText(text) { copied = text; }}},
    URL, document: {getElementById: element, createElement: element},
    setTimeout(callback) { next = callback; },
    async fetch(url) {
      assert.equal(url, '/api/dilution?ticker=' + ticker);
      return {ok: true, json: async () => ({report: saved})};
    }
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'dilution.js'), 'utf8'), context);
  context.showDilution(panel, ticker, true);
  assert.doesNotMatch(panel.innerHTML, /Importar informe|<form/);
  await view.querySelector('[data-copy-ticker]').onclick();
  assert.equal(copied, ticker);
  await view.querySelector('[data-copy]').onclick();
  assert.ok(copied.endsWith('Ticker solicitado: ' + ticker));
  assert.equal(typeof view.querySelector('[data-refresh]').onclick, 'function');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(article.textContent, /Sin informe/);
  saved = report;
  await next();
  assert.ok(article.children[0]?.textContent.startsWith(report.issuer + ' · Corte ' + report.asOf), article.textContent);
  const find = name => article.children.find(node => node.className === name);
  assert.equal(find('dilution-session'), undefined);
  assert.ok(!article.children.some(node => node.textContent.includes('Alcanzar un nivel de ejercicio')));
  function checkHelp(node) {
    node.onmouseenter({type: 'mouseenter', clientX: 790});
    assert.ok(tip.open && tip.textContent.length > 10);
    assert.equal(tip.style.left, '432px');
    node.onmouseleave();
    assert.equal(tip.open, false);
    node.onfocus({type: 'focus'});
    assert.equal(tip.open, true);
    view.onkeydown({key: 'Escape'});
    assert.equal(tip.open, false);
  }
  checkHelp(article.children[0]);
  assert.equal(context.dilutionSessionLabel(report, '2026-12-27'), 'Sin sesión regular');
  const sample = {asOf: '2026-12-28', session: {probability: 'medium'}};
  assert.equal(context.dilutionSessionLabel(sample, sample.asOf, '15:59'), 'Media');
  assert.equal(context.dilutionSessionLabel(sample, sample.asOf, '16:00'), 'Sesión cerrada');
  sample.session.closeTime = '13:00';
  assert.equal(context.dilutionSessionLabel(sample, sample.asOf, '13:00'), 'Sesión cerrada');
  assert.equal(context.dilutionSessionLabel({...report, asOf: '2026-12-27'}, '2026-12-28'), 'Sin evaluación de hoy');
  if (symbol) assert.ok(report.session, 'Missing session');
  if (report.session?.instruments.length) {
    const rows = find('dilution-instruments').children.slice(1);
    assert.deepEqual(rows.map(row => row.children[0].textContent), report.session.instruments.map(item => item.name));
    assert.equal(find('dilution-price'), undefined);
    rows.forEach((row, index) => {
      row.children.forEach(checkHelp);
      const cell = row.children[1];
      assert.equal(cell.children.length, 1);
      const level = report.session.instruments[index].level;
      assert.equal(cell.children[0].textContent, level?.toLocaleString('es-ES', {maximumSignificantDigits: 17}) ?? '—');
    });
  }
  const sections = article.children.filter(node => node.tag === 'details');
  assert.equal(sections.length, 1);
  assert.equal(sections[0].children[0].textContent, 'Resumen general');
  assert.equal(sections[0].children.at(-1).textContent, report.summary);
  const sources = find('dilution-sources');
  if (symbol) assert.ok(report.overview, 'Missing visual overview');
  if (report.overview) {
    const overview = report.overview;
    assert.equal(sections[0].children[1].textContent, overview.headline);
    const cards = find('dilution-grid').children;
    cards.forEach(checkHelp);
    checkHelp(find('dilution-trigger'));
    assert.equal(cards.length, overview.metrics.length);
    assert.deepEqual(cards.map(card => card.children[1].textContent), overview.metrics.map(m => m.value));
    assert.equal(find('dilution-cash'), undefined);
    assert.doesNotMatch(copied, /cashPlan|En balances incluye/);
    const bars = article.children.filter(node => node.className === 'dilution-scenario');
    bars.forEach(checkHelp);
    assert.deepEqual(bars.map(row => row.children[1].children[0].style.width),
      (overview.scenarios || []).map(s => s.lossPct + '%'));
  }
  assert.deepEqual(sources.children.filter(node => node.tag === 'a').map(link => link.href),
    report.sources.map(source => source.url));
  await next();
  assert.ok(article.children.includes(sections[0]));
  saved = {...report, sources: [{label: 'Invalid', url: 'http://example.org'}]};
  await next();
  assert.match(article.textContent, /HTTPS/);
  assert.equal(article.children.length, 0);
  console.log(ticker, report.asOf, sections.length, 'sections,', report.sources.length, 'sources OK');
}

check().catch(error => { console.error(error); process.exitCode = 1; });
