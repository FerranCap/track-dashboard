'use strict';

const SPIKE_PAGE_SIZE = 50;
let spikePage = 0;
let spikeSelectedId = null;
let spikeLoadRequest = null;
let spikeLoadError = null;
let spikeLoadGeneration = 0;
let spikeEventsById = new Map();
let spikeChartGeneration = 0;

let spikeReviewIndex = null;
let spikeReviewState = null;
let spikeReviewModel = null;
let spikeReviewMonth = null;
let spikePriceIndex = null;

function renderSpikeReviewCalendar() {
  if (!spikeReviewModel || !spikeReviewMonth) return;
  const {dates, versions, versionColors, latestVersion} = spikeReviewModel;
  const [year, month] = spikeReviewMonth.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7;
  const selectedDate = $('spike-chart-date').value;
  const months = Object.keys(dates).map(date => date.slice(0, 7)).concat(spikeReviewMonth).sort();
  const [firstYear, firstMonth] = months[0].split('-').map(Number);
  const [lastYear, lastMonth] = months[months.length - 1].split('-').map(Number);
  const options = [];
  for (let value = firstYear * 12 + firstMonth - 1; value <= lastYear * 12 + lastMonth - 1; value++) {
    const optionYear = Math.floor(value / 12), optionMonth = String(value % 12 + 1).padStart(2, '0');
    const optionValue = `${optionYear}-${optionMonth}`;
    options.push(`<option value="${optionValue}"${optionValue === spikeReviewMonth ? ' selected' : ''}>${optionMonth}/${optionYear}</option>`);
  }
  $('spike-review-month').innerHTML = options.join('');
  $('spike-review-legend').innerHTML = versions.map(version => `<span><i class="spike-review-swatch" style="--swatch:${versionColors[version]}"></i>${esc(version)}${version === latestVersion ? ' (última)' : ''}</span>`).join('') + '<span><i class="spike-review-swatch" style="--swatch:#7a8798"></i>Fuente cambiada · revisión pendiente</span>';
  let html = '<span></span>'.repeat(offset);
  for (let day = 1; day <= days; day++) {
    const date = `${spikeReviewMonth}-${String(day).padStart(2, '0')}`;
    const sessions = dates[date] || [];
    const charts = sessions.flatMap(session => session.charts);
    const shades = [...new Set(charts.map(chart => chart.color))];
    const descriptions = [...new Set(charts.map(chart => chart.stale ? `${chart.version}, fuente cambiada` : chart.version))];
    const colors = SpikeReviewCalendar.colorStops(charts);
    const background = shades.length ? ` style="background:linear-gradient(to right,${colors})"` : '';
    const title = sessions.length ? `${date}: ${sessions.length} sesiones · ${descriptions.join(', ')}` : `${date}: sin gráficos guardados`;
    html += `<button type="button" data-review-date="${date}" aria-label="${esc(title)}" title="${esc(title)}" aria-pressed="${date === selectedDate}"${background}${sessions.length ? '' : ' disabled'}>${day}</button>`;
  }
  $('spike-review-days').innerHTML = html;
  $('spike-review-status').textContent = '';
  const sessions = dates[selectedDate] || [];
  const selector = $('spike-review-session');
  const currentTicker = $('spike-chart-ticker').value.trim().toUpperCase();
  const traded = SpikeReviewCalendar.tradedTickers(dataset?.trades, selectedDate, tradePriceDate);
  const legend = sessions.length && traded ? '<div class="spike-trade-legend"><span class="spike-trade-dot has-trades"></span> Con trade <span class="spike-trade-dot no-trades"></span> Sin trade</div>' : '';
  const sessionMarkup = legend + sessions.map(session => {
    const labels = [...new Set(session.charts.map(chart => chart.stale ? `${chart.version} pendiente` : chart.version))].join(', ');
    const tradeStatus = traded ? (traded.has(session.ticker) ? 'Con trade' : 'Sin trade') : 'Trades no disponibles';
    const dot = traded ? `<span class="spike-trade-dot ${traded.has(session.ticker) ? 'has-trades' : 'no-trades'}" aria-hidden="true"></span>` : '';
    return `<button type="button" class="secondary" data-review-ticker="${esc(session.ticker)}" aria-pressed="${session.ticker === currentTicker}" aria-label="${esc(session.ticker)} · ${esc(labels)} · ${tradeStatus}" title="${tradeStatus}">${dot}${esc(session.ticker)} · ${esc(labels)}</button>`;
  }).join('');
  const normalized = value => value.replace(/aria-pressed="(?:true|false)"/g, 'aria-pressed="false"');
  if (normalized(selector.innerHTML) !== normalized(sessionMarkup)) selector.innerHTML = sessionMarkup;
  else selector.querySelectorAll('[data-review-ticker]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.reviewTicker === currentTicker));
  });
}

function setSpikeReviewState(state) {
  if (!spikeReviewIndex || !Array.isArray(state.reviews) || !Array.isArray(state.versions) || !state.initialVersion) return;
  spikeReviewState = state;
  spikeReviewModel = SpikeReviewCalendar.build(spikeReviewIndex, state);
  renderSpikeReviewCalendar();
}

async function loadSpikeReviewCalendar() {
  try {
    const priceIndexRequest = fetchPriceFile('data/prices/index.json').then(index => {
      spikePriceIndex = index?.schemaVersion === 1 && index.tickers ? index : null;
      renderSpikeCompleteness();
      return index;
    });
    const [index, response] = await Promise.all([priceIndexRequest, fetch('/api/chart-corrections', {cache: 'no-store'})]);
    if (!response.ok) throw new Error('Review state unavailable');
    const state = await response.json();
    spikeReviewIndex = index;
    spikeReviewMonth = $('spike-chart-date').value.slice(0, 7) || new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit'}).format(new Date());
    setSpikeReviewState(state);
    if (!spikeReviewModel) throw new Error('Review state invalid');
  } catch (error) {
    $('spike-review-status').textContent = 'No se pudo cargar el calendario de versiones. Abre o reinicia la aplicación local.';
    console.error('Spike review calendar:', error);
  }
}

function initializeSpikeReviewCalendar() {
  $('spike-review-month').addEventListener('change', event => {
    spikeReviewMonth = event.target.value;
    renderSpikeReviewCalendar();
  });
  for (const [id, delta] of [['spike-review-prev', -1], ['spike-review-next', 1]]) {
    $(id).onclick = () => {
      if (!spikeReviewMonth) return;
      const [year, month] = spikeReviewMonth.split('-').map(Number);
      spikeReviewMonth = new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 7);
      renderSpikeReviewCalendar();
    };
  }
  $('spike-review-days').onclick = event => {
    const button = event.target.closest('[data-review-date]');
    if (!button) return;
    $('spike-chart-date').value = button.dataset.reviewDate;
    $('spike-chart-ticker').value = '';
    spikeChartGeneration++;
    $('spike-chart-results').replaceChildren();
    $('spike-chart-tools').hidden = true;
    $('spike-chart-status').textContent = 'Selecciona un ticker para abrir la sesión.';
    renderSpikeReviewCalendar();
    $('spike-review-session').querySelector('button')?.focus();
  };
  $('spike-review-session').onclick = event => {
    const button = event.target.closest('[data-review-ticker]');
    if (!button) return;
    if ($('spike-chart-ticker').value.trim().toUpperCase() === button.dataset.reviewTicker) {
      $('spike-chart-ticker').value = '';
      spikeChartGeneration++;
      $('spike-chart-results').spikeResizeObserver?.disconnect();
      $('spike-chart-results').replaceChildren();
      $('spike-chart-tools').hidden = true;
      $('spike-chart-tools').inert = false;
      $('spike-chart-tools').removeAttribute('aria-busy');
      $('spike-chart-status').textContent = 'Selecciona un ticker para abrir la sesión.';
      renderSpikeReviewCalendar();
      return;
    }
    $('spike-chart-ticker').value = button.dataset.reviewTicker;
    renderSpikeReviewCalendar();
    compareSpikeCharts();
  };
  $('spike-chart-date').addEventListener('change', event => {
    if (event.target.value) spikeReviewMonth = event.target.value.slice(0, 7);
    spikeChartGeneration++;
    $('spike-chart-results').replaceChildren();
    $('spike-chart-tools').hidden = true;
    $('spike-chart-status').textContent = 'Selecciona un ticker para abrir la sesión.';
    renderSpikeReviewCalendar();
    if (event.target.value && $('spike-chart-ticker').value.trim()) compareSpikeCharts();
  });
  $('spike-chart-ticker').addEventListener('change', () => {
    renderSpikeReviewCalendar();
    compareSpikeCharts();
  });
  document.addEventListener('keydown', event => {
    if ($('view-spikes').hidden || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const target = event.target;
    if (target instanceof Element && (target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])') || target.isContentEditable)) return;
    const sessions = spikeReviewModel?.dates[$('spike-chart-date').value] || [];
    const current = $('spike-chart-ticker').value.trim().toUpperCase();
    const ticker = SpikeReviewCalendar.adjacentTicker(sessions, current, event.key === 'ArrowRight' ? 1 : -1);
    if (!ticker) return;
    event.preventDefault();
    $('spike-chart-ticker').value = ticker;
    renderSpikeReviewCalendar();
    compareSpikeCharts();
  });
  loadSpikeReviewCalendar();
}


async function compareSpikeCharts() {
  const generation = ++spikeChartGeneration;
  const ticker = $('spike-chart-ticker').value.trim().toUpperCase();
  const date = $('spike-chart-date').value;
  const status = $('spike-chart-status');
  const host = $('spike-chart-results');
  const tools = $('spike-chart-tools');
  host.spikeResizeObserver?.disconnect();
  const hasChart = !tools.hidden;
  tools.inert = true;
  tools.setAttribute('aria-busy', 'true');
  const clearChart = message => {
    tools.hidden = true;
    tools.inert = false;
    tools.removeAttribute('aria-busy');
    host.replaceChildren();
    status.textContent = message;
  };
  if (!ticker || !date) { clearChart('Introduce un ticker y una fecha.'); return; }
  if (!hasChart) status.textContent = 'Cargando gráficos…';
  try {
    const index = await fetchPriceFile('data/prices/index.json');
    const sources = SpikeReviewCalendar.selectSources(index.tickers?.[ticker]?.[date]?.sources);
    if (generation !== spikeChartGeneration) return;
    if (!sources.length) { clearChart(`No hay gráficos guardados para ${ticker} el ${date}.`); return; }
    const results = await Promise.all(sources.map(async source => {
      try {
        const data = await fetchPriceFile(source.file);
        if (data.symbol !== ticker || data.date !== date || data.dataset !== source.dataset || data.provider !== source.provider || data.interval !== '1m' || !Array.isArray(data.bars)) throw new Error('Invalid source');
        let previous = -Infinity;
        const bars = data.bars.map(bar => {
          const original = Object.fromEntries(['open', 'high', 'low', 'close'].map(key => [key, String(bar[key])]));
          const item = {time: bar.time, volume: bar.volume, original, ...Object.fromEntries(Object.entries(original).map(([key, value]) => [key, Number(value)]))};
          if (!Number.isInteger(item.time) || item.time % 60 || item.time <= previous || !Number.isSafeInteger(item.volume) || item.volume < 0 || !['open', 'high', 'low', 'close'].every(key => Number.isFinite(item[key]) && item[key] > 0) || item.low > Math.min(item.open, item.close) || item.high < Math.max(item.open, item.close)) throw new Error('Invalid bar');
          previous = item.time;
          return item;
        });
        return {source, bars};
      } catch (error) { return {source, error}; }
    }));
    const allBars = results.flatMap(result => result.bars || []);
    if (generation !== spikeChartGeneration) return;
    if (!allBars.length) { clearChart('No hay velas disponibles en ese intervalo.'); return; }
    let corrections = [], reviews = [];
    let latestVersion = null, initialVersion = null, reviewVersions = [];
    let editable = false;
    try {
      const response = await fetch('/api/chart-corrections', {cache: 'no-store'});
      if (!response.ok) throw new Error('Corrections unavailable');
      const state = await response.json();
      ({corrections, reviews, latestVersion, initialVersion} = state);
      reviewVersions = state.versions || [];
      setSpikeReviewState(state);
      if (!Array.isArray(corrections) || !Array.isArray(reviews) || !latestVersion || !initialVersion) throw new Error('Invalid corrections');
      editable = true;
    } catch { $('spike-correction-status').textContent = 'Abre la aplicación local para guardar correcciones.'; }
    if (generation !== spikeChartGeneration) return;
    const first = Math.min(...allBars.map(bar => bar.time));
    const last = Math.max(...allBars.map(bar => bar.time)) + 60;
    const lower = $('spike-range-start'), upper = $('spike-range-end');
    lower.value = 0; upper.value = 1000;
    const select = $('spike-correction-source');
    select.innerHTML = results.filter(item => item.bars?.length).map(item => `<option value="${esc(item.source.id)}">${esc(item.source.label)} · ${esc(item.source.dataset)}</option>`).join('');
    const updateReviewLabel = () => { $('spike-correction-review').innerHTML = chartReviewMarkup({reviews, versions:reviewVersions, initialVersion}, ticker, date, select.value); };
    updateReviewLabel();
    $('spike-correction-time').value = '';
    $('spike-correction-editor').hidden = true;
    $('spike-correction-load').disabled = !editable;
    if (editable) $('spike-correction-status').textContent = 'Selecciona la fuente y el minuto que quieres corregir.';
    tools.hidden = false;
    tools.inert = false;
    tools.removeAttribute('aria-busy');
    status.textContent = '';
    const matching = (record, source, bar) => record.symbol === ticker && record.date === date && record.source === source.id && record.time === bar.time;
    const validOriginal = (record, bar) => ['open', 'high', 'low', 'close'].every(key => record.original?.[key] === bar.original[key]);
    let selected = null;
    let preview = null;
    let batchPreview = new Map();
    let batchSource = null;
    function draw() {
      let low = Number(lower.value), high = Number(upper.value);
      if (low >= high) { if (document.activeElement === lower) low = high - 1; else high = low + 1; lower.value = low; upper.value = high; }
      const viewStart = first + (last - first) * low / 1000;
      const viewEnd = first + (last - first) * high / 1000;
      $('spike-chart-range-label').textContent = `${tradePriceClock.format(new Date(viewStart * 1000))} – ${tradePriceClock.format(new Date(viewEnd * 1000))} · Nueva York`;
      const plotted = results.map(result => ({...result, visible: (result.bars || []).filter(bar => bar.time >= viewStart && bar.time < viewEnd).map(bar => {
        const correction = corrections.find(item => matching(item, result.source, bar) && validOriginal(item, bar));
        const change = selected && preview && selected.source.id === result.source.id && selected.bar.time === bar.time ? preview : batchSource === result.source.id && batchPreview.has(bar.time) ? batchPreview.get(bar.time) : correction;
        return change ? SpikeReviewCalendar.correctedBar(bar, change) : bar;
      })}));
      const visible = plotted.flatMap(result => result.visible);
      if (!visible.length) { host.innerHTML = '<p class="mini-caption">Sin velas en este intervalo.</p>'; return; }
      const window = {start: viewStart, end: viewEnd, intervals: []};
      const scale = {minimum: Math.min(...visible.map(bar => bar.low)), maximum: Math.max(...visible.map(bar => bar.high)), maxVolume: Math.max(1, ...visible.map(bar => bar.volume))};
      host.innerHTML = plotted.map(({source, visible: series, error}) => {
        const title = `${ticker} · ${source.label} · ${date}`;
        const chart = error ? '<p class="mini-caption">No se pudo cargar esta fuente.</p>' : !series.length ? '<p class="mini-caption">Sin velas en este intervalo.</p>' : priceChartSvg(series, window, [], title, [], 0, scale, Math.max(1, Math.min(12, Math.max(5, Math.floor(host.clientWidth / 90)), Math.floor((viewEnd - viewStart) / 60))), {width: host.clientWidth - 20, height: globalThis.innerWidth <= 900 ? Math.max(260, Math.min(globalThis.innerHeight * .38, 400)) : Math.max(300, Math.min(globalThis.innerHeight * .42, 440))}, null, [...corrections.filter(item => item.symbol === ticker && item.date === date && item.source === source.id && item.method === 'volatility_median' && results.find(result => result.source.id === source.id)?.bars?.some(bar => bar.time === item.time && validOriginal(item, bar))).map(item => ({time:item.time, preview:false})), ...(batchSource === source.id ? [...batchPreview.values()].filter(item => item.method === 'volatility_median').map(item => ({time:item.time, preview:true})) : [])]);
        const saved = corrections.filter(item => item.symbol === ticker && item.date === date && item.source === source.id);
        const sourceBars = results.find(item => item.source.id === source.id)?.bars || [];
        const pending = saved.filter(item => { const bar = sourceBars.find(value => value.time === item.time); return bar && !validOriginal(item, bar); }).length;
        const count = saved.length;
        const review = reviews.find(item => item.symbol === ticker && item.date === date && item.source === source.id);
        const version = editable ? (review?.version || initialVersion) : 'no disponible';
        const versionDetail = review && !review.sourceCurrent ? ' · fuente modificada, revisión pendiente' : '';
        return `<article class="spike-chart-card" data-source="${esc(source.id)}"><h3>${esc(ticker)} | ${esc(source.label)} · ${esc(source.dataset)}</h3><p class="mini-caption">${integerFormat.format(series.length)} velas visibles · Versión ${esc(version)}${versionDetail} · ${count} correcciones guardadas${pending ? ` · ${pending} pendientes de revisión` : ''}${source.dataset === 'DIRECT.BASIC3' ? ' · Cobertura no verificada' : ''}</p>${chart}</article>`;
      }).join('');
    }
    lower.oninput = upper.oninput = draw;
    function clearBatch(message = '') {
      batchPreview.clear(); batchSource = null;
      $('spike-batch-save').hidden = $('spike-batch-cancel').hidden = true;
      if (message) $('spike-batch-status').textContent = message;
    }
    $('spike-review-reset').disabled = !editable;
    $('spike-review-reset').onclick = async () => {
      if (!await confirmChartReset()) return;
      try {
        const response = await fetch('/api/chart-corrections', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'reset',symbol:ticker,date,source:select.value})});
        const state = await response.json();
        if (!response.ok) throw new Error(state.error || 'No se pudo restablecer');
        ({corrections, reviews, latestVersion, initialVersion} = state);
        reviewVersions = state.versions || []; updateReviewLabel(); setSpikeReviewState(state); resetChartCorrections();
        clearBatch(); selected = preview = null; $('spike-correction-editor').hidden = true;
        for (const study of document.querySelectorAll('#view-watchlist .watchlist-study-panel')) if (study.dataset.ticker === ticker) study.dispatchEvent(new Event('price-study-updated'));
        for (const panel of document.querySelectorAll('#view-watchlist .calendar-ticker-price')) {
          panel.priceRequest = null;
          if (panel.isConnected && panel.closest('.watchlist-session-chart')?.hidden === false && panel.refreshWatchlistPrice) panel.refreshWatchlistPrice();
        }
        $('spike-correction-status').textContent = 'Revisi\u00f3n restablecida a V0.0.' + (state.studyStatus === 'stale' ? ' Estudio desactualizado; actual\u00edzalo en Watchlist.' : '');
        draw();
      } catch (error) { $('spike-correction-status').textContent = `No se pudo restablecer: ${error.message}`; }
    };
    $('spike-batch-preview').disabled = !editable;
    clearBatch();
    $('spike-batch-preview').onclick = () => {
      const input = $('spike-batch-percent'), percent = Number(input.value);
      if (!input.reportValidity() || !Number.isFinite(percent) || percent < 0 || percent > 10000) return;
      const result = results.find(item => item.source.id === select.value);
      if (!result?.bars?.length) return;
      selected = preview = null; $('spike-correction-editor').hidden = true;
      batchSource = result.source.id;
      const existing = new Set(corrections.filter(item => item.symbol === ticker && item.date === date && item.source === batchSource).map(item => item.time));
      let pending = 0;
      result.bars.forEach((bar, index) => {
        if (existing.has(bar.time) || batchPreview.has(bar.time)) return;
        const suggestion = suggestVolatilityCorrection(result.bars, index, existing, percent);
        if (suggestion?.pending) pending++;
        else if (suggestion) batchPreview.set(bar.time, {...suggestion, method:"volatility_median"});
      });
      $('spike-batch-status').textContent = `${batchPreview.size} velas propuestas en el intervalo cargado de la fuente seleccionada. Sin referencia suficiente: ${pending}. Revisa la vista previa; las correcciones anteriores se conservan.`;
      $('spike-batch-save').hidden = $('spike-batch-cancel').hidden = batchPreview.size === 0;
      draw();
    };
    $('spike-batch-cancel').onclick = () => { clearBatch('Propuestas descartadas.'); selected = preview = null; $('spike-correction-editor').hidden = true; draw(); };
    $('spike-batch-percent').oninput = () => {};
    $('spike-batch-save').onclick = async () => {
      if (!batchPreview.size || !batchSource) return;
      const result = results.find(item => item.source.id === batchSource);
      const changes = [...batchPreview.values()].map(item => { const previous = corrections.find(record => record.symbol === ticker && record.date === date && record.source === batchSource && record.time === item.time); return {...item, original:result.bars.find(bar => bar.time === item.time).original, ...(previous ? {expected:{high:previous.high, low:previous.low, original:previous.original}} : {})}; });
      $('spike-batch-save').disabled = true;
      try {
        const response = await fetch('/api/chart-corrections', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'batch',symbol:ticker,date,source:batchSource,changes})});
        const state = await response.json();
        if (!response.ok) throw new Error(state.error || 'No se pudo guardar');
        ({corrections, reviews, latestVersion, initialVersion} = state);
        reviewVersions = state.versions || []; updateReviewLabel();
        setSpikeReviewState(state); resetChartCorrections();
        for (const study of document.querySelectorAll('#view-watchlist .watchlist-study-panel')) if (study.dataset.ticker === ticker) study.dispatchEvent(new Event('price-study-updated'));
        for (const panel of document.querySelectorAll('#view-watchlist .calendar-ticker-price')) {
          panel.priceRequest = null;
          if (panel.isConnected && panel.closest('.watchlist-session-chart')?.hidden === false && panel.refreshWatchlistPrice) panel.refreshWatchlistPrice();
        }
        clearBatch(`${changes.length} correcciones guardadas localmente.` + (state.studyStatus === 'stale' ? ' Estudio desactualizado; actualízalo en Watchlist.' : ''));
        draw();
      } catch (error) { $('spike-batch-status').textContent = `No se guardó: ${error.message}`; }
      finally { $('spike-batch-save').disabled = false; }
    };
    $('spike-correction-load').onclick = () => {
      const result = results.find(item => item.source.id === select.value);
      const bar = result?.bars?.find(item => tradePriceClock.format(new Date(item.time * 1000)) === $('spike-correction-time').value);
      if (!bar) { $('spike-correction-editor').hidden = true; selected = preview = null; $('spike-correction-status').textContent = 'No hay una vela para ese minuto y fuente en el intervalo cargado.'; draw(); return; }
      selected = {source: result.source, bar};
      const existing = corrections.find(item => matching(item, selected.source, bar));
      const usable = existing && validOriginal(existing, bar);
      const proposed = batchSource === result.source.id ? batchPreview.get(bar.time) : null;
      preview = {high: proposed?.high ?? (usable ? existing.high : bar.original.high), low: proposed?.low ?? (usable ? existing.low : bar.original.low)};
      $('spike-correction-original').textContent = `Original: apertura ${bar.original.open} · máximo ${bar.original.high} · mínimo ${bar.original.low} · cierre ${bar.original.close}${existing && !usable ? ' · La fuente cambió; corrección pendiente de revisar.' : ''}`;
      $('spike-correction-status').textContent = usable ? 'Corrección guardada; puedes modificarla o restaurarla.' : 'Ajusta los extremos y guarda para conservar el cambio.';
      $('spike-correction-editor').hidden = false;
      $('spike-correction-high-value').value = preview.high;
      $('spike-correction-low-value').value = preview.low;
      $('spike-correction-high-value').setCustomValidity('');
      $('spike-correction-low-value').setCustomValidity('');
      function refreshEditor() {
        if (batchSource === selected.source.id && batchPreview.has(bar.time)) batchPreview.set(bar.time, {...batchPreview.get(bar.time), time:bar.time, ...preview});
        const high = Number(preview.high), low = Number(preview.low);
        const upperLimit = Math.max(bar.high, high);
        const lowerLimit = Math.min(bar.low, low);
        $('spike-correction-high').value = upperLimit === low ? 1000 : 1000 * (high - low) / (upperLimit - low);
        $('spike-correction-low').value = high === lowerLimit ? 0 : 1000 * (low - lowerLimit) / (high - lowerLimit);
        const adjusted = SpikeReviewCalendar.correctedBar(bar, preview);
        $('spike-correction-adjusted').textContent = `Ajustada: apertura ${adjusted.open} · máximo ${preview.high} · mínimo ${preview.low} · cierre ${adjusted.close}`;
        draw();
      }
      for (const field of ['high', 'low']) {
        const slider = $(`spike-correction-${field}`), input = $(`spike-correction-${field}-value`);
        slider.oninput = () => {
          const high = Number(preview.high), low = Number(preview.low);
          const value = field === 'high' ? low + (Math.max(bar.high, high) - low) * Number(slider.value) / 1000 : Math.min(bar.low, low) + (high - Math.min(bar.low, low)) * Number(slider.value) / 1000;
          input.value = String(Number(value.toPrecision(10)));
          input.setCustomValidity('');
          preview[field] = input.value;
          batchSource = selected.source.id; batchPreview.set(bar.time, {...batchPreview.get(bar.time), time:bar.time, ...preview}); $('spike-batch-save').hidden = $('spike-batch-cancel').hidden = false;
          refreshEditor();
        };
        input.oninput = () => {
          const value = Number(input.value);
          const valid = input.value !== '' && Number.isFinite(value) && value > 0 && (field === 'high' ? value >= Number(preview.low) : value <= Number(preview.high));
          input.setCustomValidity(valid ? '' : 'El máximo debe ser mayor o igual que el mínimo, y ambos deben ser positivos.');
          if (valid) { preview[field] = input.value; batchSource = selected.source.id; batchPreview.set(bar.time, {...batchPreview.get(bar.time), time:bar.time, ...preview}); $('spike-batch-save').hidden = $('spike-batch-cancel').hidden = false; refreshEditor(); }
        };
      }
      refreshEditor();
    };
    select.onchange = () => { updateReviewLabel(); if (batchPreview.size) clearBatch('Propuestas descartadas al cambiar de selección.'); selected = preview = null; $('spike-correction-editor').hidden = true; draw(); };
    $('spike-correction-time').onchange = () => { selected = preview = null; $('spike-correction-editor').hidden = true; draw(); };
    if (host.spikeWheelHandler) host.removeEventListener('wheel', host.spikeWheelHandler);
    host.spikeWheelHandler = event => {
      const svg = event.target.closest('.trade-candle-svg');
      if (!svg || !event.deltaY) return;
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const point = svg.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const x = point.matrixTransform(matrix.inverse()).x;
      const left = Number(svg.dataset.plotLeft), right = Number(svg.dataset.plotRight);
      if (!Number.isFinite(x) || !Number.isFinite(left) || !Number.isFinite(right) || right <= left || x < left || x > right) return;
      const range = SpikeReviewCalendar.zoomRange(Number(lower.value), Number(upper.value), (x - left) / (right - left), event.deltaY, 120000 / (last - first));
      if (!range) return;
      event.preventDefault();
      lower.value = Math.round(range[0]);
      upper.value = Math.round(range[1]);
      draw();
    };
    host.addEventListener('wheel', host.spikeWheelHandler, {passive: false});
    let drag = null, suppressClick = false;
    host.onpointerdown = event => {
      if (event.button !== 0 || event.pointerType !== 'mouse') return;
      const svg = event.target.closest('.trade-candle-svg');
      const matrix = svg?.getScreenCTM();
      if (!matrix) return;
      const left = Number(svg.dataset.plotLeft), right = Number(svg.dataset.plotRight);
      const point = svg.createSVGPoint();
      point.x = event.clientX; point.y = event.clientY;
      const x = point.matrixTransform(matrix.inverse()).x;
      if (!Number.isFinite(x) || !Number.isFinite(left) || !Number.isFinite(right) || right <= left || x < left || x > right) return;
      event.preventDefault();
      drag = {id:event.pointerId, x:event.clientX, width:(right - left) * Math.hypot(matrix.a, matrix.b), start:Number(lower.value), end:Number(upper.value), moved:false};
      suppressClick = false;
    };
    host.onpointermove = event => {
      if (!drag || drag.id !== event.pointerId) return;
      const distance = event.clientX - drag.x;
      if (Math.abs(distance) < 4 && !drag.moved) return;
      if (!drag.moved) host.setPointerCapture(event.pointerId);
      drag.moved = true;
      const range = SpikeReviewCalendar.panRange(drag.start, drag.end, distance, drag.width);
      if (!range) return;
      lower.value = Math.round(range[0]); upper.value = Math.round(range[1]);
      draw();
    };
    host.onpointerup = host.onpointercancel = event => {
      if (!drag || drag.id !== event.pointerId) return;
      suppressClick = drag.moved;
      drag = null;
      if (host.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId);
    };
    host.onclick = event => {
      if (suppressClick) { suppressClick = false; return; }
      const svg = event.target.closest('.trade-candle-svg');
      const card = svg?.closest('.spike-chart-card');
      if (!svg || !card || !editable) return;
      const point = svg.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const x = point.matrixTransform(matrix.inverse()).x;
      const timestamp = SpikeReviewCalendar.minuteAtPosition(x, Number(svg.dataset.plotLeft), Number(svg.dataset.plotRight), Number(svg.dataset.timeStart), Number(svg.dataset.timeEnd));
      if (timestamp === null) return;
      if (batchPreview.size && batchSource !== card.dataset.source) clearBatch('Propuestas descartadas al cambiar de fuente.');
      select.value = card.dataset.source;
      updateReviewLabel();
      $('spike-correction-time').value = tradePriceClock.format(new Date(timestamp * 1000));
      $('spike-correction-load').click();
    };
    let chartWidth = host.clientWidth, viewportHeight = globalThis.innerHeight;
    host.spikeResizeObserver = new ResizeObserver(() => {
      if (host.clientWidth !== chartWidth || globalThis.innerHeight !== viewportHeight) {
        chartWidth = host.clientWidth;
        viewportHeight = globalThis.innerHeight;
        if (host.clientWidth) draw();
      }
    });
    host.spikeResizeObserver.observe(host);
    draw();
  } catch (error) {
    if (generation === spikeChartGeneration) clearChart('No se pudo cargar el índice de precios.');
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
  const untradedEvents = events.filter(event => !event.tradeIds.length);
  const chartEvents = spikePriceIndex ? untradedEvents.filter(event =>
    spikePriceIndex.tickers?.[event.ticker]?.[event.date]?.sources?.some(source => source.dataset === 'XNAS.BASIC' && source.file)
  ) : [];
  const chartEventIds = new Set(chartEvents.map(event => event.id));
  rows.push({
    label: 'Gráfico XNAS.BASIC · spike sin trade',
    knownIds: chartEvents.map(event => event.id),
    missing: spikePriceIndex ? untradedEvents.filter(event => !chartEventIds.has(event.id)).map(event => event.id) : [],
    denominator: untradedEvents.length,
    pending: !spikePriceIndex,
    description: 'Gráfico de un minuto disponible para spikes sin trade. Las sesiones con trades se excluyen porque usan el flujo de precios de trades. La presencia del gráfico no implica cobertura completa del mercado.'
  });
  $('spike-completeness-count').textContent = `${integerFormat.format(total)} eventos · ${integerFormat.format(index.counts.tickers)} tickers`;
  const html = `<p class="mini-caption">Los campos Market Cap y Public Float son observaciones del CSV, no verificaciones independientes. Las fichas y noticias se muestran como cobertura separada, no como campos del evento.</p><div class="data-completeness-grid">${rows.map(row => {
    row.present = row.knownIds.length;
    const denominator = row.denominator ?? total;
    const percentage = !row.pending && denominator ? format.format(row.present / denominator * 100) : '—';
    const text = row.pending ? 'Índice de precios no disponible' : `${integerFormat.format(row.present)} / ${integerFormat.format(denominator)} · ${percentage} %`;
    const missingPreview = row.missing.slice(0, 100).join(', ');
    const remaining = row.missing.length - Math.min(row.missing.length, 100);
    const isComplete = !row.pending && denominator > 0 && row.present === denominator;
    const progress = row.pending
      ? '<span class="muted">Esperando al índice de precios.</span>'
      : `<progress max="${denominator || 1}" value="${row.present}" aria-label="${esc(`${row.label}: ${text}`)}">${esc(percentage)} %</progress>`;
    const coverageText = row.denominator !== undefined
      ? `Con gráfico: ${row.present} de ${denominator} eventos sin trade. Sin gráfico: ${row.missing.length}.`
      : `Con dato: ${row.present} eventos. Sin dato: ${row.missing.length} eventos.`;
    const missingLabel = row.denominator !== undefined ? 'Spikes sin gráfico' : 'Eventos sin dato';
    const detailCounts = row.pending
      ? '<p>La disponibilidad del gráfico no se pudo calcular.</p>'
      : `<p>${coverageText}</p><details><summary>${missingLabel} · ${row.missing.length}</summary><p>${row.missing.length ? `${missingPreview}${remaining ? ` … y ${remaining} más` : ''}` : 'Ninguno.'}</p></details>`;
    return `<details class="data-completeness-item${isComplete ? ' complete' : ''}"><summary><span class="data-completeness-label"><span>${esc(row.label)}</span><strong>${esc(text)}</strong></span>${progress}</summary><div class="data-completeness-detail"><p>${esc(row.description)}</p>${detailCounts}${row.denominator === 0 ? '<p>No hay spikes sin trade en este universo.</p>' : ''}</div></details>`;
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
    <td><button class="secondary spike-row-correct" type="button" data-spike-correct="${esc(event.id)}" aria-label="Corregir gráfico de ${esc(event.ticker)} ${esc(event.date)}" aria-expanded="false" title="Corregir gráfico"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 9h8v5a4 4 0 0 1-8 0V9Zm0 2H5m14 0h-3M5 16h3m8 0h3M9 5l1 2m5-2-1 2M9 9a3 3 0 0 1 6 0m-3 0v9"/></g></svg></button></td>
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
  initializeSpikeReviewCalendar();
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
    const correct = event.target.closest('[data-spike-correct]');
    if (correct) {
      const row = correct.closest('tr');
      const existing = row.nextElementSibling;
      if (existing?.classList.contains('spike-inline-chart')) {
        existing.querySelector('.calendar-ticker-price')?.priceResizeObserver?.disconnect();
        existing.remove(); correct.setAttribute('aria-expanded', 'false');
        return;
      }
      const selected = spikeEventsById.get(correct.dataset.spikeCorrect);
      if (!selected) return;
      const detail = document.createElement('tr');
      detail.className = 'spike-inline-chart';
      const cell = document.createElement('td');
      cell.colSpan = 9;
      cell.innerHTML = calendarPriceMarkup(`watchlist-spike-${selected.id}`);
      detail.append(cell); row.after(detail);
      correct.setAttribute('aria-expanded', 'true');
      const panel = cell.querySelector('.calendar-ticker-price');
      renderWatchlistPriceChart(panel, [], selected).then(() => {
        if (panel.isConnected && panel.querySelector('.trade-price-correct').getAttribute('aria-pressed') === 'false') panel.querySelector('.trade-price-correct').click();
      });
      return;
    }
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
