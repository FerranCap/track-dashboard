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
  let batchReports = null;
  let copied;
  let next;
  const context = vm.createContext({
    innerWidth: 800, innerHeight: 600,
    navigator: {clipboard: {async writeText(text) { copied = text; }}},
    URL, document: {getElementById: element, createElement: element},
    setTimeout(callback) { next = callback; },
    async fetch(url) {
      if (batchReports) {
        const symbol = new URL(url, 'http://localhost').searchParams.get('ticker');
        if (symbol === 'ERR') return {ok: false};
        return {ok: true, json: async () => ({report: batchReports[symbol] ?? null})};
      }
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
  const tickerPrompt = copied;
  await context.copyDilutionPrompt(element('span'));
  assert.equal(tickerPrompt, copied + '\n\nTicker solicitado: ' + ticker);
  assert.equal(typeof view.querySelector('[data-refresh]').onclick, 'function');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(article.textContent, /Sin informe/);
  saved = report;
  await next();
  const cutoff = report.asOf.split('-').reverse().join('/');
  assert.ok(article.children.find(node => node.className === 'dilution-cash')?.ariaDescription?.startsWith(report.issuer + ' · Corte ' + cutoff), article.textContent);
  assert.ok(!article.children.some(node => /Emisión potencial al corte|Selección de publicaciones/.test(node.textContent)));
  assert.ok(article.children.some(node => node.textContent === 'Noticias · 30 días hasta ' + cutoff));
  assert.ok(copied.includes('DD/MM/AAAA'));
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
  checkHelp(article.children.find(node => node.className === 'dilution-cash'));
  assert.match(copied, /30 días/);
  assert.match(copied, /120 segundos/);
  assert.match(copied, /No consultes ni reutilices informes anteriores/);
  assert.match(copied, /--template/);
  assert.match(copied, /incorporation/);
  assert.match(copied, /ownership\.institutional/);
  assert.match(copied, /exclusivamente filings de la SEC/);
  assert.match(copied, /Máximo 3 noticias/);
  assert.match(copied, /Solo para noticias puedes usar otras fuentes/);
  assert.match(copied, /Sin «por confirmar»/);
  assert.match(copied, /100 × sharesM \/ outstandingM/);
  assert.match(copied, /Omite instrumentos totalmente ejercidos/);
  assert.match(copied, /EFFECT y número de registro/);
  assert.match(copied, /tope compartido/);
  assert.doesNotMatch(copied, /90 días|probability/);
  const summary = find('dilution-summary');
  const incorporation = summary.children[0];
  const ownership = summary.children[1];
  assert.equal(incorporation.children[0].textContent, 'Constitución');
  assert.equal(incorporation.children[1].textContent, report.incorporation?.jurisdiction || 'Pendiente');
  assert.ok(article.children.indexOf(summary) < article.children.indexOf(find('dilution-cash')));
  assert.equal(ownership.children.length, 2);
  const cash = find('dilution-cash');
  assert.equal(cash.children.length, 1);
  const levels = report.levels ?? report.session?.instruments ?? [];
  const rows = find('dilution-instruments')?.children.slice(1) || [];
  assert.equal(rows.length, levels.length);
  rows.forEach(({children}, index) => {
    const item = levels[index];
    assert.equal(children[0].children[1].textContent, item.name);
    for (const index of [0, 1, 2, 3, 4]) checkHelp(children[index]);
    if (item.tooltips?.issue) assert.equal(children[3].ariaDescription, context.formatDilutionDates(item.tooltips.issue));
    assert.equal(children[4].className, 'dilution-condition state-' + item.state);
    assert.equal(children[4].children[0].textContent, 'Condiciones de activación');
    assert.equal(children[4].children[1].textContent, item.condition);
    if (report.levels) {
      assert.equal(children[1].children[1].textContent, item.price);
      assert.equal(children[3].children[1].textContent, context.formatDilutionDates(item.issue));
      assert.match(children[2].children[1].textContent, item.sharesM == null ? /^—$/ : / M$/);
    } else assert.equal(children[2].children[1].textContent, item.capacity);
  });
  const sections = article.children.filter(node => node.tag === 'details');
  assert.equal(sections.length, 0);
  if (report.levels) {
    assert.ok(cash.ariaDescription.includes(context.formatDilutionDates(report.summary)));
    for (const [index, node] of article.children.filter(node => node.className === 'dilution-news').entries()) {
      checkHelp(node);
      if (report.news[index].help) assert.equal(node.ariaDescription, context.formatDilutionDates(report.news[index].help));
    }
    assert.deepEqual(article.children.filter(node => node.className === 'dilution-news')
      .map(node => node.children[1].textContent), report.news.slice(0, 3).map(item => item.text));
  }
  assert.match(panel.innerHTML, /<\/article>\s*<div class="dilution-footer">\s*<nav class="dilution-sources"><\/nav>\s*<div class="dilution-actions"/);
  const sources = view.querySelector('.dilution-sources');
  assert.deepEqual(sources.children.filter(node => node.tag === 'a').map(link => link.href),
    report.sources.map(source => source.url));
  await next();
  assert.ok(article.children.includes(cash));
  if (!symbol) {
    const level = {name: 'Warrant', price: '$2', sharesM: 2.5, estimated: true, issue: '2026-01-03',
      resale: 'Pending', state: 'conditional', condition: 'Approval'};
    saved = {...report, incorporation: {jurisdiction: 'Estados Unidos · Delaware', date: '2026-01-01', note: '10-K [1]'}, ownership: {insiders: {percent: 0, date: '2026-01-01', note: 'Clase común [1]'}, institutional: {percent: null, date: null, note: 'Sin datos'}}, time: '10:00', cash: {months: 0, note: 'Example'}, outstandingM: 10,
      levels: [level, {...level, sharesM: null, state: 'unknown'}, {...level, state: 'available'},
        {...level, state: 'blocked'}], newsReviewed: false, news: []};
    await next();
    assert.equal(find('dilution-summary').children[0].children[1].textContent, 'Estados Unidos · Delaware');
    assert.match(find('dilution-summary').children[0].ariaDescription, /01\/01\/2026/);
    assert.equal(find('dilution-summary').children[1].children[0].children[1].textContent, '0 %');
    assert.match(find('dilution-summary').children[1].children[0].ariaDescription, /01\/01\/2026/);
    assert.equal(find('dilution-summary').children[1].children[1].children[1].textContent, 'Pendiente');
    assert.match(find('dilution-cash').children[0].textContent, /0 meses/);
    const entries = find('dilution-instruments').children;
    assert.deepEqual(entries.slice(1).map(row => row.children[4].className),
      ['conditional', 'unknown', 'available', 'blocked'].map(state => 'dilution-condition state-' + state));
    assert.equal(entries[1].children[3].children[1].textContent, '03/01/2026');
    assert.equal(entries[1].children[2].children[1].textContent, '≈ 2,5 M');
    assert.match(entries[1].children[2].children[2].textContent, /25 % sobre acciones en circulación/);
    assert.equal(entries[1].children[4].children[1].textContent, level.condition);
    assert.equal(entries[2].children[2].children.length, 2);
    assert.equal(entries[2].children[2].children[1].textContent, '—');
    assert.ok(!article.children.some(node => node.textContent.includes('Sin noticias relevantes')));
    saved = {...saved, newsReviewed: true};
    await next();
    assert.ok(article.children.some(node => node.textContent.includes('Sin noticias relevantes')));
    saved = {...saved, news: [{date: report.asOf, text: 'Example news'}]};
    await next();
    assert.equal(find('dilution-news').children[1].textContent, 'Example news');
    assert.equal(find('dilution-news').children[0].textContent, '02/01/2026');
  }
  saved = {...report, sources: [{label: 'Invalid', url: 'http://example.org'}]};
  await next();
  assert.match(article.textContent, /HTTPS/);
  assert.equal(article.children.length, 0);
  assert.equal(sources.children.length, 0);
  if (!symbol) {
    batchReports = {ABC: {ticker: 'ABC', asOf: context.dilutionDate()}, OLD: {ticker: 'OLD', asOf: '2000-01-01'}};
    const batchStatus = element('span');
    await context.copyPendingFundamentals(batchStatus, ['ABC', 'OLD', 'XYZ', 'XYZ'], true);
    assert.match(copied, /Tickers pendientes: OLD, XYZ\./);
    assert.match(copied, /cada ticker por separado/);
    assert.match(batchStatus.textContent, /2 tickers sin informe de hoy/);
    const previous = copied;
    await context.copyPendingFundamentals(batchStatus, ['ABC'], true);
    assert.match(batchStatus.textContent, /Todos los tickers/);
    assert.equal(copied, previous);
    await context.copyPendingFundamentals(batchStatus, ['ERR'], true);
    assert.match(batchStatus.textContent, /No se pudo comprobar/);
    assert.equal(copied, previous);
    await context.copyPendingFundamentals(batchStatus, [], true);
    assert.match(batchStatus.textContent, /vac\u00eda/);
  }
  console.log(ticker, report.asOf, sections.length, 'sections,', report.sources.length, 'sources OK');
}

check().catch(error => { console.error(error); process.exitCode = 1; });
