'use strict';

const SPIKE_PAGE_SIZE = 50;
let spikePage = 0;
let spikeSelectedId = null;
let spikeLoadRequest = null;
let spikeLoadError = null;
let spikeLoadGeneration = 0;
let spikeEventsById = new Map();
let spikeChartGeneration = 0;

async function compareSpikeCharts() {
  const generation = ++spikeChartGeneration;
  const ticker = $('spike-chart-ticker').value.trim().toUpperCase();
  const date = $('spike-chart-date').value;
  const start = $('spike-chart-start').value;
  const end = $('spike-chart-end').value;
  const status = $('spike-chart-status');
  const host = $('spike-chart-results');
  host.replaceChildren();
  if (!ticker || !date) { status.textContent = 'Introduce un ticker y una fecha.'; return; }
  if (start && end && start >= end) { status.textContent = 'La hora final debe ser posterior a la inicial.'; return; }
  status.textContent = 'Cargando gráficos…';
  try {
    const index = await fetchPriceFile('data/prices/index.json');
    if (generation !== spikeChartGeneration) return;
    const sources = index.tickers?.[ticker]?.[date]?.sources || [];
    if (!sources.length) { status.textContent = `No hay gráficos guardados para ${ticker} el ${date}.`; return; }
    const results = await Promise.all(sources.map(async source => {
      try {
        const data = await fetchPriceFile(source.file);
        if (data.symbol !== ticker || data.date !== date || data.dataset !== source.dataset || data.provider !== source.provider || data.interval !== '1m' || !Array.isArray(data.bars)) throw new Error('Invalid source');
        let previous = -Infinity;
        const bars = data.bars.map(bar => {
          const item = {time: bar.time, volume: bar.volume, ...Object.fromEntries(['open', 'high', 'low', 'close'].map(key => [key, Number(bar[key])]))};
          if (!Number.isInteger(item.time) || item.time % 60 || item.time <= previous || !Number.isSafeInteger(item.volume) || item.volume < 0 || !['open', 'high', 'low', 'close'].every(key => Number.isFinite(item[key]) && item[key] > 0) || item.low > Math.min(item.open, item.close) || item.high < Math.max(item.open, item.close)) throw new Error('Invalid bar');
          previous = item.time;
          return item;
        }).filter(bar => {
          const clock = tradePriceClock.format(new Date(bar.time * 1000));
          return (!start || clock >= start) && (!end || clock < end);
        });
        return {source, bars};
      } catch (error) { return {source, error}; }
    }));
    if (generation !== spikeChartGeneration) return;
    const bars = results.flatMap(result => result.bars || []);
    if (!bars.length) { status.textContent = results.some(result => result.error) ? 'No se pudieron cargar las fuentes o no hay velas en ese intervalo.' : 'No hay velas en ese intervalo.'; return; }
    const window = {start: Math.min(...bars.map(bar => bar.time)), end: Math.max(...bars.map(bar => bar.time)) + 60, intervals: []};
    const scale = {minimum: Math.min(...bars.map(bar => bar.low)), maximum: Math.max(...bars.map(bar => bar.high)), maxVolume: Math.max(1, ...bars.map(bar => bar.volume))};
    status.textContent = `${ticker} · ${date} · ${results.length} ${results.length === 1 ? 'fuente' : 'fuentes'} · horas de Nueva York`;
    host.innerHTML = results.map(({source, bars: series, error}) => {
      const title = `${ticker} · ${source.label} · ${date}`;
      const chart = error ? '<p class="mini-caption">No se pudo cargar esta fuente.</p>' : !series.length ? '<p class="mini-caption">Sin velas en este intervalo.</p>' : priceChartSvg(series, window, [], title, [], 0, scale);
      return `<article class="spike-chart-card"><h3>${esc(source.label)} · ${esc(source.dataset)}</h3><p class="mini-caption">${series ? `${integerFormat.format(series.length)} velas · Volumen ${integerFormat.format(series.reduce((sum, bar) => sum + bar.volume, 0))}` : 'Fuente no disponible'}${source.dataset === 'DIRECT.BASIC3' ? ' · Cobertura no verificada' : ''}</p>${chart}</article>`;
    }).join('');
  } catch (error) {
    if (generation === spikeChartGeneration) status.textContent = 'No se pudo cargar el índice de precios.';
    console.error('Spike chart comparison:', error);
  }
}

const spikeCompletenessFields = [
  ['previousClose', 'Cierre previo'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'], ['close', 'Close'],
  ['volume', 'Volumen'], ['spikePercentage', 'Spike %'], ['gapPercentage', 'Gap %'], ['closePercentage', 'Cambio al cierre %'],
  ['sharesOutstanding', 'Shares Outstanding'], ['marketCapSourceUsd', 'Market Cap · fuente'], ['publicFloatUsd', 'Public Float · USD']
];

function renderSpikeCompleteness() {
  const host = $('spike-completeness');
  const index = querySpikeIndex;
  if (!index) {
    host.innerHTML = `<p class="muted">${esc(spikeLoadError || 'El índice de spikes no está disponible.')}</p>`;
    $('spike-completeness-count').textContent = '';
    return;
  }
  const events = index.events;
  const total = events.length;
  const format = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
  const rows = spikeCompletenessFields.map(([key, label]) => ({
    label, knownIds: events.filter(event => Number.isFinite(event[key])).map(event => event.id),
    missing: events.filter(event => !Number.isFinite(event[key])).map(event => event.id),
    description: 'Cobertura del campo en los eventos importados. Los valores ausentes siguen siendo desconocidos.'
  }));
  rows.push(
    { label: 'Ficha de ticker disponible', knownIds: events.filter(event => event.profileAvailable).map(event => event.id),
      missing: events.filter(event => !event.profileAvailable).map(event => event.id),
      description: 'Eventos cuyo ticker tiene ficha en la base de emisores; no significa que la ficha esté completa.' },
    { label: 'Trade asociado ese día', knownIds: events.filter(event => event.tradeIds.length > 0).map(event => event.id),
      missing: events.filter(event => event.tradeIds.length === 0).map(event => event.id),
      description: 'Eventos que enlazan con al menos un trade de la misma fecha y ticker. La ausencia de trade no es un dato de mercado faltante.' },
    { label: 'Contexto de noticias revisado para trade', knownIds: events.filter(event => event.dayContext?.newsStatus === 'reviewed_for_related_trades').map(event => event.id),
      missing: events.filter(event => event.dayContext?.newsStatus !== 'reviewed_for_related_trades').map(event => event.id),
      description: 'Noticias revisadas para trades asociados a ese día, no una revisión independiente del spike. El CSV no aporta la hora exacta del evento.' }
  );
  $('spike-completeness-count').textContent = `${integerFormat.format(total)} eventos · ${integerFormat.format(index.counts.tickers)} tickers`;
  const html = `<p class="mini-caption">Los campos Market Cap y Public Float son observaciones del CSV, no verificaciones independientes. Las fichas y noticias se muestran como cobertura separada, no como campos del evento.</p><div class="data-completeness-grid">${rows.map(row => {
    row.present = row.knownIds.length;
    const percentage = total ? format.format(row.present / total * 100) : '0';
    const text = `${row.present} / ${total} · ${percentage} %`;
    const missingPreview = row.missing.slice(0, 100).join(', ');
    const remaining = row.missing.length - Math.min(row.missing.length, 100);
    return `<details class="data-completeness-item${total && row.present === total ? ' complete' : ''}"><summary><span class="data-completeness-label"><span>${esc(row.label)}</span><strong>${esc(text)}</strong></span><progress max="${total || 1}" value="${row.present}" aria-label="${esc(`${row.label}: ${text}`)}">${esc(percentage)} %</progress></summary><div class="data-completeness-detail"><p>${esc(row.description)}</p><p>Con dato: ${row.present} eventos. Sin dato: ${row.missing.length} eventos.</p><details><summary>Eventos sin dato · ${row.missing.length}</summary><p>${row.missing.length ? `${missingPreview}${remaining ? ` … y ${remaining} más` : ''}` : 'Ninguno.'}</p></details></div></details>`;
  }).join('')}</div>`;
  if (host.innerHTML !== html) host.innerHTML = html;
}

function resetSpikeIndexLoad() {
  spikeLoadGeneration++;
  spikeLoadRequest = null;
  spikeLoadError = null;
  spikeEventsById = new Map();
}

function loadSpikeIndex() {
  if (spikeLoadRequest || !dataset || typeof fetchSpikeIndex !== 'function') return;
  const generation = spikeLoadGeneration;
  const source = dataset;
  spikeLoadRequest = fetchSpikeIndex(source).then(index => {
    if (generation !== spikeLoadGeneration || dataset !== source) return;
    querySpikeIndex = index;
    if (!index) spikeLoadError = 'El índice no coincide con los datos actuales.';
    else spikeEventsById = new Map(index.events.map(event => [event.id, event]));
  }).catch(() => {
    if (generation === spikeLoadGeneration) spikeLoadError = 'No se pudo cargar el índice de spikes.';
  }).finally(() => {
    if (generation !== spikeLoadGeneration) return;
    spikeLoadRequest = null;
    renderSpikeCompleteness();
    renderSpikeView();
    if (dataset === source && typeof renderDataAudit === 'function') renderDataAudit();
  });
}

function spikeFormatNumber(value, digits = 2) {
  return Number.isFinite(value) ? new Intl.NumberFormat('es-ES', { maximumFractionDigits: digits }).format(value) : '—';
}

function spikeFormatMoney(value) {
  return Number.isFinite(value) ? usdMoney(value) : '—';
}

function spikeCandidates(index) {
  const tickerQuery = $('spike-filter-ticker').value.trim().toUpperCase();
  const dateFrom = $('spike-filter-from').value;
  const dateTo = $('spike-filter-to').value;
  const candidateSets = [];
  if (tickerQuery) {
    const ids = index.tickers.filter(ticker => ticker.includes(tickerQuery))
      .flatMap(ticker => index.byTicker[ticker] || []);
    candidateSets.push(new Set(ids));
  }
  if (dateFrom || dateTo) {
    const ids = index.days.filter(day => (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo))
      .flatMap(day => index.byDate[day] || []);
    candidateSets.push(new Set(ids));
  }
  if (!candidateSets.length) return index.events;
  const smallest = candidateSets.slice().sort((left, right) => left.size - right.size)[0];
  const required = candidateSets.filter(set => set !== smallest);
  return [...smallest].filter(id => required.every(set => set.has(id))).map(id => spikeEventsById.get(id)).filter(Boolean);
}

function spikeFilteredEvents() {
  const index = querySpikeIndex;
  if (!index) return [];
  const session = $('spike-filter-session').value;
  const minimum = $('spike-filter-min').value === '' ? null : Number($('spike-filter-min').value);
  const minimumVolume = $('spike-filter-volume').value === '' ? null : Number($('spike-filter-volume').value);
  const traded = $('spike-filter-traded').value;
  const sort = $('spike-filter-sort').value;
  const rows = spikeCandidates(index).filter(event => {
    if (session && event.session !== session) return false;
    if (Number.isFinite(minimum) && (!Number.isFinite(event.spikePercentage) || event.spikePercentage < minimum)) return false;
    if (Number.isFinite(minimumVolume) && (!Number.isFinite(event.volume) || event.volume < minimumVolume)) return false;
    if (traded === 'yes' && !event.tradeIds.length) return false;
    if (traded === 'no' && event.tradeIds.length) return false;
    return true;
  });
  const comparators = {
    'date-desc': (left, right) => right.date.localeCompare(left.date) || right.spikePercentage - left.spikePercentage,
    'spike-desc': (left, right) => right.spikePercentage - left.spikePercentage || right.date.localeCompare(left.date),
    'volume-desc': (left, right) => (right.volume ?? -Infinity) - (left.volume ?? -Infinity) || right.date.localeCompare(left.date),
    'ticker-asc': (left, right) => left.ticker.localeCompare(right.ticker) || right.date.localeCompare(left.date)
  };
  return rows.sort(comparators[sort] || comparators['date-desc']);
}

function spikeMetric(label, value, detail = '') {
  return `<div class="metric"><div class="metric-label">${esc(label)}</div><div class="metric-value">${esc(value)}</div>${detail ? `<div class="metric-detail">${esc(detail)}</div>` : ''}</div>`;
}

function renderSpikeSummary(rows) {
  const tickers = new Set(rows.map(event => event.ticker)).size;
  const days = new Set(rows.map(event => event.date)).size;
  const traded = rows.filter(event => event.tradeIds.length).length;
  $('spike-summary').innerHTML = [
    spikeMetric('Eventos', integerFormat.format(rows.length)),
    spikeMetric('Tickers', integerFormat.format(tickers)),
    spikeMetric('Fechas', integerFormat.format(days)),
    spikeMetric('Coinciden con trades', integerFormat.format(traded))
  ].join('');
}

function renderSpikeTable(rows) {
  const maxPage = Math.max(0, Math.ceil(rows.length / SPIKE_PAGE_SIZE) - 1);
  spikePage = Math.max(0, Math.min(spikePage, maxPage));
  const current = rows.slice(spikePage * SPIKE_PAGE_SIZE, (spikePage + 1) * SPIKE_PAGE_SIZE);
  $('spike-rows').innerHTML = current.length ? current.map(event => `<tr data-spike-id="${esc(event.id)}" class="spike-row${event.id === spikeSelectedId ? ' selected' : ''}">
    <td>${esc(event.date)}</td><td><button class="spike-ticker-button" type="button" data-spike-select="${esc(event.id)}">${esc(event.ticker)}</button></td>
    <td>${esc(event.session)}</td><td class="number">${esc(spikeFormatNumber(event.spikePercentage))}%</td>
    <td class="number">${esc(spikeFormatNumber(event.gapPercentage))}%</td><td class="number">${esc(spikeFormatNumber(event.closePercentage))}%</td>
    <td class="number">${esc(integerFormat.format(event.volume ?? 0))}</td><td class="number">${esc(spikeFormatMoney(event.marketCapSourceUsd))}</td>
    <td>${event.tradeIds.length ? `<span class="pill">${event.tradeIds.length} ${event.tradeIds.length === 1 ? 'trade' : 'trades'}</span>` : '<span class="muted">Sin trade</span>'}</td>
  </tr>`).join('') : '<tr><td colspan="9">No hay spikes con estos filtros.</td></tr>';
  $('spike-pagination-info').textContent = rows.length
    ? `${spikePage * SPIKE_PAGE_SIZE + 1}–${Math.min((spikePage + 1) * SPIKE_PAGE_SIZE, rows.length)} de ${integerFormat.format(rows.length)}`
    : '0 eventos';
  $('spike-prev').disabled = spikePage === 0;
  $('spike-next').disabled = spikePage >= maxPage;
}

function renderSpikeDetails(event) {
  const panel = $('spike-detail');
  if (!event) {
    panel.hidden = true;
    spikeSelectedId = null;
    return;
  }
  spikeSelectedId = event.id;
  panel.hidden = false;
  $('spike-detail-title').textContent = `${event.ticker} · ${event.date} · ${event.session}`;
  const profile = dataset?.tickerProfiles?.[event.ticker];
  const profileText = profile
    ? `${profile.issuer_name || event.ticker}${profile.incorporation_country ? ` · ${profile.incorporation_country}` : ''}`
    : 'Sin ficha de emisor existente';
  const trades = event.tradeIds.map(id => dataset?.trades?.find(trade => trade.id === id)).filter(Boolean);
  const tradeMarkup = trades.length ? `<ul>${trades.map(trade => `<li>${esc(trade.opened)} · ${trade.side === 'BUY' ? 'Long' : 'Short'} · PnL ${esc(spikeFormatMoney(trade.pnl))} <small>${esc(trade.id)}</small></li>`).join('')}</ul>
    <button class="secondary" type="button" data-spike-open-trades="${esc(event.ticker)}">Ver operaciones de ${esc(event.ticker)}</button>` : '<p>No hay operaciones de este ticker en esta fecha.</p>';
  const news = issuerNewsAvailable ? issuerNewsIndex.get(event.ticker) : null;
  const reviewedCount = event.dayContext?.reviewedTrades || 0;
  const articleIds = new Set(event.dayContext?.newsArticleIds || []);
  const newsItems = news ? [...news.articles.values()].filter(article => articleIds.has(article.id)
    && trades.some(trade => article.linkedTrades.has(trade.id))) : [];
  const newsMarkup = trades.length
    ? `<p>Contexto revisado para las entradas del día: ${reviewedCount} de ${trades.length} trades${reviewedCount < trades.length ? '; queda contexto pendiente' : ''}. No es una revisión independiente de la hora del spike.</p>${newsItems.length ? `<ul>${newsItems.map(article => `<li>${newsSourceLink(article.url, article.headline)} · ${esc(article.publicationDate || article.publishedAt || '')}</li>`).join('')}</ul>` : '<p>No hay publicaciones vinculadas a esos trades.</p>'}`
    : '<p>No hay una revisión de noticias asociada a un trade de este día. El CSV no indica la hora exacta del spike, así que cualquier coincidencia del mismo día necesitaría marcarse con esa limitación.</p>';
  $('spike-detail-content').innerHTML = `<p><strong>Emisor:</strong> ${esc(profileText)}</p>
    <div class="metrics four spike-detail-metrics">${[
      spikeMetric('Cierre previo', spikeFormatMoney(event.previousClose)), spikeMetric('Open', spikeFormatMoney(event.open)),
      spikeMetric('High', spikeFormatMoney(event.high)), spikeMetric('Low', spikeFormatMoney(event.low)),
      spikeMetric('Close', spikeFormatMoney(event.close)), spikeMetric('Volumen', integerFormat.format(event.volume ?? 0)),
      spikeMetric('Acciones en circulación · fuente', spikeFormatNumber(event.sharesOutstanding, 0)),
      spikeMetric('Capitalización · fuente', spikeFormatMoney(event.marketCapSourceUsd)),
      spikeMetric('Public float · USD, fuente', spikeFormatMoney(event.publicFloatUsd)),
      spikeMetric('Spike', `${spikeFormatNumber(event.spikePercentage)}%`),
      spikeMetric('Gap', `${spikeFormatNumber(event.gapPercentage)}%`),
      spikeMetric('Cambio al cierre', `${spikeFormatNumber(event.closePercentage)}%`)
    ].join('')}</div>
    <p class="mini-caption">Las métricas de capitalización y float son las reportadas por el CSV; no son una verificación independiente del capital emitido o del float para esta fecha.</p>
    <section class="spike-context"><h3>Operaciones del día</h3>${tradeMarkup}</section>
    <section class="spike-context"><h3>Noticias del día</h3>${newsMarkup}</section>`;
  $('spike-rows').querySelectorAll('[data-spike-select]').forEach(button => button.closest('tr').classList.toggle('selected', button.dataset.spikeSelect === event.id));
}

function renderSpikeView() {
  const index = querySpikeIndex;
  if (!index) {
    if (!spikeLoadError) loadSpikeIndex();
    $('spike-count').textContent = spikeLoadError ? 'Índice no disponible' : 'Cargando eventos…';
    $('spike-rows').innerHTML = `<tr><td colspan="9">${esc(spikeLoadError || 'Cargando los eventos spike.')}</td></tr>`;
    $('spike-summary').innerHTML = '';
    $('spike-detail').hidden = true;
    return;
  }
  const rows = spikeFilteredEvents();
  $('spike-count').textContent = `${integerFormat.format(rows.length)} de ${integerFormat.format(index.counts.events)} eventos`;
  renderSpikeSummary(rows);
  renderSpikeTable(rows);
  renderSpikeDetails(rows.find(event => event.id === spikeSelectedId));
}

function ensureSpikeCompleteness() {
  if (!querySpikeIndex && !spikeLoadRequest && !spikeLoadError) loadSpikeIndex();
  renderSpikeCompleteness();
}

function initializeSpikes() {
  $('spike-chart-form').addEventListener('submit', event => { event.preventDefault(); compareSpikeCharts(); });
  $('spike-chart-ticker').addEventListener('focus', async () => {
    try {
      const index = await fetchPriceFile('data/prices/index.json');
      $('spike-chart-tickers').innerHTML = Object.keys(index.tickers || {}).sort().map(ticker => `<option value="${esc(ticker)}"></option>`).join('');
    } catch (error) { console.error('Price ticker index:', error); }
  }, {once: true});
  const filterIds = ['spike-filter-ticker', 'spike-filter-from', 'spike-filter-to', 'spike-filter-session',
    'spike-filter-min', 'spike-filter-volume', 'spike-filter-traded', 'spike-filter-sort'];
  for (const id of filterIds) $(id).addEventListener('input', () => { spikePage = 0; renderSpikeView(); });
  for (const id of ['spike-filter-session', 'spike-filter-traded', 'spike-filter-sort']) $(id).addEventListener('change', () => { spikePage = 0; renderSpikeView(); });
  $('spike-prev').addEventListener('click', () => { spikePage--; renderSpikeView(); });
  $('spike-next').addEventListener('click', () => { spikePage++; renderSpikeView(); });
  $('spike-rows').addEventListener('click', event => {
    const button = event.target.closest('[data-spike-select]');
    if (!button) return;
    const selected = spikeEventsById.get(button.dataset.spikeSelect);
    renderSpikeDetails(selected || null);
    $('spike-rows').querySelectorAll('.spike-row').forEach(row => row.classList.toggle('selected', row.dataset.spikeId === selected?.id));
  });
  $('spike-detail-content').addEventListener('click', event => {
    const button = event.target.closest('[data-spike-open-trades]');
    if (!button) return;
    $('search').value = button.dataset.spikeOpenTrades;
    location.hash = '#trades';
    $('search').dispatchEvent(new Event('input'));
  });
  $('spike-detail-close').addEventListener('click', () => renderSpikeDetails(null));
}
