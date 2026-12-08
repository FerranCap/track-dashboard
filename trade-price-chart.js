'use strict';

function chartReviewMarkup(state, symbol, date, source) {
  const review = SpikeReviewCalendar.reviewStatus(state, symbol, date, source);
  if (!review || !review.color) return '<span class="chart-review-status">Revisi\u00f3n no disponible</span>';
  const label = `Revisi\u00f3n ${review.version}${review.stale ? ' \u00b7 fuente cambiada, pendiente de revisar' : ''}`;
  return `<span class="chart-review-status"><i class="spike-review-swatch" style="--swatch:${esc(review.color)}" aria-hidden="true"></i>${esc(label)}</span>`;
}

function suggestVolatilityCorrection(bars, index, excluded, percent) {
  const bar = bars[index];
  const neighbors = bars.slice(Math.max(0, index - 5), index).concat(bars.slice(index + 1, index + 6)).filter(other => Math.abs(other.time - bar.time) <= 300 && !excluded.has(other.time));
  const ranges = neighbors.map(other => other.high - other.low).sort((a, b) => a - b);
  if (ranges.length < 4) return {pending: true};
  const middle = Math.floor(ranges.length / 2);
  const median = ranges.length % 2 ? ranges[middle] : (ranges[middle - 1] + ranges[middle]) / 2;
  if (!(median > 0)) return {pending: true};
  const allowed = median * (1 + percent / 100);
  const bodyHigh = Math.max(bar.open, bar.close), bodyLow = Math.min(bar.open, bar.close);
  const upperWick = bar.high - bodyHigh, lowerWick = bodyLow - bar.low;
  const wick = upperWick + lowerWick;
  if (bar.high - bar.low <= allowed || wick <= 0) return null;
  const factor = Math.min(1, Math.max(0, allowed - (bodyHigh - bodyLow)) / wick);
  return {time:bar.time, high:String(bodyHigh + upperWick * factor), low:String(bodyLow - lowerWick * factor)};
}


const tradePriceCache = new Map();
const tradePriceClock = new Intl.DateTimeFormat('es-ES', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
let tradePriceRequest = 0;
const tradePriceSources = new Map();
let watchlistPriceSource = 'databento:DIRECT.BASIC3';
try { watchlistPriceSource = localStorage.getItem('track-watchlist-price-source') || watchlistPriceSource; } catch {}
if (!['databento:DIRECT.BASIC3', 'databento:XNAS.BASIC'].includes(watchlistPriceSource)) watchlistPriceSource = 'databento:DIRECT.BASIC3';
const tradePriceMargin = 15;
let tradePriceRows = [];

function resetTradePriceData() {
  tradePriceRequest++;
  tradePriceCache.clear();
  resetChartCorrections();
}

function fetchPriceFile(path) {
  if (!tradePriceCache.has(path)) {
    const request = fetch(path).then(response => {
      if (!response.ok) throw new Error(`Price data HTTP ${response.status}`);
      return response.json();
    }).catch(error => { tradePriceCache.delete(path); throw error; });
    tradePriceCache.set(path, request);
  }
  return tradePriceCache.get(path);
}

let chartCorrectionRequest = null;

function resetChartCorrections() {
  chartCorrectionRequest = null;
}

function fetchChartCorrections() {
  if (!chartCorrectionRequest) {
    chartCorrectionRequest = fetch('/api/chart-corrections', {cache: 'no-store'}).then(response => {
      if (!response.ok) throw new Error('Chart corrections unavailable');
      return response.json();
    }).then(state => {
      if (!Array.isArray(state?.corrections)) throw new Error('Invalid chart corrections');
      return state;
    }).catch(error => { chartCorrectionRequest = null; throw error; });
  }
  return chartCorrectionRequest;
}

function chartCorrectionNotice(result) {
  return [result.applied ? `${result.applied} ${result.applied === 1 ? 'correcci\u00f3n aplicada' : 'correcciones aplicadas'}.` : '', result.pending ? `${result.pending} ${result.pending === 1 ? 'correcci\u00f3n pendiente' : 'correcciones pendientes'} de revisi\u00f3n; se muestran sus velas originales.` : ''].filter(Boolean).join(' ');
}

function confirmChartRestore() {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'chart-restore-dialog';
    dialog.setAttribute('aria-labelledby', 'chart-restore-title');
    dialog.innerHTML = '<form method="dialog"><h3 id="chart-restore-title">Restaurar vela original</h3><p>¿Seguro que quieres eliminar la corrección y restaurar la vela original?</p><div class="chart-restore-actions"><button class="secondary" value="cancel" autofocus>Cancelar</button><button class="chart-restore-confirm" value="restore">Restaurar original</button></div></form>';
    dialog.addEventListener('close', () => { const confirmed = dialog.returnValue === 'restore'; dialog.remove(); resolve(confirmed); }, {once: true});
    document.body.append(dialog);
    dialog.showModal();
  });
}

function confirmChartReset() {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'chart-restore-dialog';
    dialog.setAttribute('aria-labelledby', 'chart-reset-title');
    dialog.innerHTML = '<form method="dialog"><h3 id="chart-reset-title">Restablecer revisi\u00f3n</h3><p>Se eliminar\u00e1n todas las correcciones de esta fuente y sesi\u00f3n, incluidos los cambios sin guardar. El gr\u00e1fico volver\u00e1 a V0.0. Esta acci\u00f3n no se puede deshacer.</p><div class="chart-restore-actions"><button class="secondary" value="cancel" autofocus>Cancelar</button><button class="chart-restore-confirm" value="reset">Restablecer</button></div></form>';
    dialog.addEventListener('close', () => { const confirmed = dialog.returnValue === 'reset'; dialog.remove(); resolve(confirmed); }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
  });
}

function tradePriceDate(trade) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(trade.opened));
}

function tradePriceWindow(input) {
  const trades = Array.isArray(input) ? input : [input];
  if (!trades.length) throw new Error('Empty trade interval');
  const intervals = trades.map(trade => {
    const opened = Date.parse(trade.opened) / 1000, closed = Date.parse(trade.closed) / 1000;
    if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed < opened) throw new Error('Invalid trade interval');
    return { opened, closed };
  });
  const opened = Math.min(...intervals.map(item => item.opened));
  const closed = Math.max(...intervals.map(item => item.closed));
  return { start: Math.floor(opened / 60) * 60 - tradePriceMargin * 60, end: Math.floor(closed / 60) * 60 + (tradePriceMargin + 1) * 60, opened, closed, intervals };
}

function tradePriceBars(payload, input, fullSession = false) {
  const trades = Array.isArray(input) ? input : [input];
  if (!trades.length || payload.schemaVersion !== 1 || payload.interval !== '1m' || !Array.isArray(payload.bars) || trades.some(trade => payload.symbol !== trade.symbol || payload.date !== tradePriceDate(trade))) throw new Error('Price series does not match the trades');
  const window = tradePriceWindow(trades);
  let previous = -Infinity;
  const bars = payload.bars.map(bar => {
    const value = { time: bar.time, volume: bar.volume, ...Object.fromEntries(['open', 'high', 'low', 'close'].map(key => [key, Number(bar[key])])) };
    if (!Number.isInteger(value.time) || value.time % 60 || value.time <= previous || !Number.isSafeInteger(value.volume) || value.volume < 0 || !['open', 'high', 'low', 'close'].every(key => Number.isFinite(value[key]) && value[key] > 0) || value.low > Math.min(value.open, value.close) || value.high < Math.max(value.open, value.close)) throw new Error('Invalid chart bar');
    previous = value.time;
    return value;
  });
  if (fullSession && bars.length) {
    window.start = Math.min(window.start, bars[0].time);
    window.end = Math.max(window.end, bars.at(-1).time + 60);
  }
  return { bars: bars.filter(bar => bar.time >= window.start && bar.time < window.end), window };
}

function spikePriceBars(payload, symbol, date) {
  if (payload.schemaVersion !== 1 || payload.interval !== '1m' || payload.symbol !== symbol || payload.date !== date || !Array.isArray(payload.bars)) {
    throw new Error('Price series does not match the spike event');
  }
  let previous = -Infinity;
  const bars = payload.bars.map(bar => {
    const value = { time: bar.time, volume: bar.volume, ...Object.fromEntries(['open', 'high', 'low', 'close'].map(key => [key, Number(bar[key])])) };
    if (!Number.isInteger(value.time) || value.time % 60 || value.time <= previous || !Number.isSafeInteger(value.volume) || value.volume < 0 || !['open', 'high', 'low', 'close'].every(key => Number.isFinite(value[key]) && value[key] > 0) || value.low > Math.min(value.open, value.close) || value.high < Math.max(value.open, value.close)) throw new Error('Invalid chart bar');
    previous = value.time;
    return value;
  });
  if (!bars.length) throw new Error('Spike session has no one-minute bars');
  return { bars, window: { start: bars[0].time, end: bars.at(-1).time + 60, opened: bars[0].time, closed: bars.at(-1).time + 60, intervals: [] } };
}

function tradePriceFills(payload, trade) {
  const entry = payload?.trades?.[trade.id];
  if (!entry || entry.opened !== trade.opened || entry.closed !== trade.closed || entry.symbol !== trade.symbol) return { complete: false, fills: [] };
  const fills = entry.fills.filter(fill => ['entry', 'exit'].includes(fill.role) && ['BUY', 'SELL'].includes(fill.side) && Number.isFinite(Number(fill.price)) && Number(fill.price) > 0 && Number(fill.quantity) > 0 && fill.time >= Date.parse(trade.opened) / 1000 && fill.time <= Date.parse(trade.closed) / 1000);
  return { complete: entry.complete && fills.length === entry.fills.length, fills };
}

function priceChartSvg(bars, window, fills, title, trades = [], compactWidth = 0, sharedScale = null, timeTickCount = 5, dimensions = null, percentBase = null, correctionMarkers = [], reversionImpulses = []) {
  const compact = compactWidth > 0;
  const width = dimensions ? Math.max(300, Math.round(dimensions.width)) : compact ? Math.max(600, Math.round(compactWidth)) : 1000, left = compact ? 60 : dimensions ? 70 : 107, right = width - (compact ? 20 : dimensions ? 20 : 42);
  const x = time => left + (time - window.start) / (window.end - window.start) * (right - left);
  const lanes = [];
  const labels = trades.map(trade => {
    const label = signed(trade.pnl);
    const halfWidth = Math.max(30, label.length * 6.5);
    const center = Math.max(left + halfWidth, Math.min(right - halfWidth, x((Date.parse(trade.opened) + Date.parse(trade.closed)) / 2000)));
    return { trade, label, center, halfWidth };
  }).sort((a, b) => a.center - b.center).map(item => {
    let lane = lanes.findIndex(end => end + 8 <= item.center - item.halfWidth);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = item.center + item.halfWidth;
    return { ...item, lane };
  });
  const laneHeight = compact ? 13 : 26;
  const offset = lanes.length * laneHeight;
  const verticalScale = dimensions ? Math.max(200, dimensions.height) / 500 : 1;
  const height = dimensions ? Math.max(200, dimensions.height) : (compact ? 350 : 500) + offset;
  const top = ((compact ? 14 : 36) + offset) * verticalScale, bottom = ((compact ? 238 : 360) + offset) * verticalScale, volumeTop = ((compact ? 255 : 385) + offset) * verticalScale, volumeBottom = ((compact ? 320 : 450) + offset) * verticalScale;
  const prices = [...bars.flatMap(bar => [bar.low, bar.high]), ...fills.map(fill => Number(fill.price))];
  const minimum = sharedScale?.minimum ?? Math.min(...prices), maximum = sharedScale?.maximum ?? Math.max(...prices);
  const padding = Math.max((maximum - minimum) * .15, maximum * .001, .00001);
  const low = minimum - padding, high = maximum + padding;
  const y = price => bottom - (price - low) / (high - low) * (bottom - top);
  const candleWidth = Math.min(18, (right - left) / ((window.end - window.start) / 60) * .68);
  const price = value => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  const clock = time => tradePriceClock.format(new Date(time * 1000));
  const maxVolume = sharedScale?.maxVolume ?? Math.max(1, ...bars.map(bar => bar.volume));
  const axisValue = value => percentBase ? (value / percentBase - 1) * 100 : value;
  const axisLabel = value => percentBase ? `${axisValue(value).toFixed(0)}%` : price(value);
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:axisValue(low),yMax:axisValue(high),yUnit:percentBase ? "%" : "USD",yDecimals:percentBase ? 0 : undefined,xMin:window.start,xMax:window.end,xSeconds:true,xAxisTop:volumeBottom}) : ''} class="trade-candle-svg" data-plot-left="${left}" data-plot-right="${right}" data-time-start="${window.start}" data-time-end="${window.end}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title><rect x="${left}" y="${top}" width="${right-left}" height="${volumeBottom-top}" fill="#101b2b"/>`;
  for (const item of labels) {
    const color = item.trade.pnl > 0 ? '#36d49b' : item.trade.pnl < 0 ? '#ff8190' : '#a6b9ce';
    svg += `<text class="trade-pnl-label" x="${item.center}" y="${top - 8 - item.lane * laneHeight}" text-anchor="middle" fill="${color}" font-size="21"><title>${esc(`Resultado del trade: ${item.label}`)}</title>${esc(item.label)}</text>`;
  }
  for (const interval of window.intervals) svg += `<rect x="${x(interval.opened)}" y="${top}" width="${Math.max(1,x(interval.closed)-x(interval.opened))}" height="${bottom-top}" fill="#7caaff" opacity=".07"/>`;
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    svg += `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" stroke="#26354a"/><text x="17" y="${y(value)+7}" text-anchor="start" fill="#a6b9ce" font-size="21">${axisLabel(value)}</text>`;
  }
  for (let i = 0; i <= timeTickCount; i++) {
    const time = window.start + (window.end - window.start) * i / timeTickCount;
    svg += `<text x="${x(time)}" y="${((compact ? 340 : 480) + offset) * verticalScale}" text-anchor="${i===0?'start':i===timeTickCount?'end':'middle'}" fill="#a6b9ce" font-size="21">${clock(time)}</text>`;
  }
  for (const bar of bars) {
    const cx = x(bar.time + 30), color = bar.close >= bar.open ? '#36d49b' : '#ff6c81';
    const tip = `${clock(bar.time)} NY · O ${price(bar.open)} · H ${price(bar.high)} · L ${price(bar.low)} · C ${price(bar.close)} · Vol ${bar.volume.toLocaleString('es-ES')}`;
    const volumeHeight = bar.volume / maxVolume * (volumeBottom-volumeTop);
    svg += `<g data-price-time="${bar.time}"><title>${esc(tip)}</title><line x1="${cx}" x2="${cx}" y1="${y(bar.high)}" y2="${y(bar.low)}" stroke="${color}" stroke-width="1.3"/><rect x="${cx-candleWidth/2}" y="${Math.min(y(bar.open),y(bar.close))}" width="${candleWidth}" height="${Math.max(1.3,Math.abs(y(bar.open)-y(bar.close)))}" fill="${color}"/><rect x="${cx-candleWidth/2}" y="${volumeBottom-volumeHeight}" width="${candleWidth}" height="${Math.max(.5,volumeHeight)}" fill="${color}" opacity=".5"/></g>`;
  }
  for (const marker of correctionMarkers) {
    if (marker.time < window.start || marker.time >= window.end) continue;
    const cx = x(marker.time + 30), label = marker.preview ? 'Propuesta del detector' : 'Correcci\u00f3n guardada por el detector';
    svg += `<path class="volatility-correction-marker" d="M ${cx-3} ${top+2} h 6 l -3 6 Z" fill="${marker.preview ? '#f6c66b' : '#6db7ff'}"><title>${esc(`${label} \u00b7 ${clock(marker.time)} NY`)}</title></path>`;
  }
  if (reversionImpulses.length) {
    svg += `<defs><clipPath id="reversion-clip"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"/></clipPath></defs><g class="reversion-overlay" clip-path="url(#reversion-clip)" pointer-events="none">`;
    for (const impulse of reversionImpulses) {
      const color = impulse.direction === 'up' ? '#48f5bb' : '#ff7188';
      svg += `<line x1="${x(impulse.startTime)}" y1="${y(impulse.start)}" x2="${x(impulse.extremeTime)}" y2="${y(impulse.extreme)}" stroke="${color}" stroke-width="2"/>`;
      if (impulse.outcome === 'corrected' || impulse.outcome === 'noise' || impulse.touched) {
        const midpoint = (impulse.start + impulse.extreme) / 2;
        svg += `<line x1="${x(impulse.extremeTime)}" y1="${y(impulse.extreme)}" x2="${x(impulse.endTime)}" y2="${y(midpoint)}" stroke="#ffffff" stroke-width="2.5" stroke-dasharray="7 4"/><line x1="${x(impulse.extremeTime)}" y1="${y(midpoint)}" x2="${x(impulse.endTime)}" y2="${y(midpoint)}" stroke="${color}" stroke-width="1" stroke-dasharray="3 4" opacity=".7"/>`;
      }
    }
    svg += '</g>';
  }
  for (const interval of window.intervals) for (const [time, color] of [[interval.opened, '#f6c66b'], [interval.closed, '#87b8ff']]) svg += `<line x1="${x(time)}" x2="${x(time)}" y1="${top}" y2="${volumeBottom}" stroke="${color}" stroke-dasharray="4 5" opacity=".65"/>`;
  for (const fill of fills) {
    const cx = x(fill.time), cy = y(Number(fill.price)), entry = fill.role === 'entry', color = fill.side === 'BUY' ? '#baff45' : '#ff5252';
    const direction = fill.side === 'BUY' ? 1 : -1;
    const tip = `${entry?'Entrada':'Salida'} · ${fill.side==='BUY'?'Compra':'Venta'} · ${new Date(fill.time*1000).toLocaleTimeString('es-ES',{timeZone:'America/New_York',hourCycle:'h23'})} NY · ${fill.quantity} acciones · $${fill.price}`;
    const markerHalfWidth = compact ? 3 : 6, markerHeight = compact ? 5 : 10;
    svg += `<path class="trade-fill-marker" d="M ${cx} ${cy} l -${markerHalfWidth} ${direction*markerHeight} h ${markerHalfWidth*2} Z" fill="${color}" stroke="#ffffff" stroke-width="${compact ? .75 : 1.5}"><title>${esc(tip)}</title></path>`;
  }
  svg += `<line class="trade-price-crosshair" x1="0" x2="0" y1="${top}" y2="${volumeBottom}" stroke="#b8cce8" stroke-dasharray="3 4" visibility="hidden"/></svg>`;
  return svg;
}

function calendarPriceMarkup(index) {
  const bug = String(index).startsWith('watchlist-') ? '<button class="trade-price-correct secondary" type="button" aria-label="Corregir gráfico" title="Corregir gráfico" aria-pressed="false"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 9h8v5a4 4 0 0 1-8 0V9Zm0 2H5m14 0h-3M5 16h3m8 0h3M9 5l1 2m5-2-1 2M9 9a3 3 0 0 1 6 0m-3 0v9"/></g></svg></button>' : '';
  const controls = `<div class="trade-price-heading"><label>Fuente<select class="trade-price-source" disabled></select></label><button class="trade-price-retry secondary" type="button" aria-label="Recargar precios" title="Recargar precios"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>${bug}</div>`;
  const settings = String(index).startsWith('watchlist-') ? controls : `<details class="calendar-price-settings"><summary aria-label="Configuración del gráfico" title="Configuración del gráfico"><svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v2m0 15v2M2.5 12h2m15 0h2M5.3 5.3l1.4 1.4m10.6 10.6 1.4 1.4m0-13.4-1.4 1.4M6.7 17.3l-1.4 1.4"/><circle cx="12" cy="12" r="7.5"/></g></svg></summary><div class="calendar-price-settings-panel">${controls}</div></details>`;
  return `<section id="calendar-ticker-price-${index}" class="calendar-ticker-price" aria-label="Velas y ejecuciones del ticker"><div class="trade-price-chart" tabindex="0" role="region" aria-label="Velas de un minuto y todas las ejecuciones del ticker"></div><p class="trade-price-status mini-caption" role="status"></p>${settings}${bug ? '<div class="watchlist-correction spike-correction" hidden></div>' : ''}</section>`;
}

async function renderWatchlistPriceChart(panel, trades, spikeEvent = null, sessionEvent = spikeEvent) {
  if (!panel || (!trades.length && !spikeEvent)) return;
  const sessionContainer = panel.closest('.watchlist-session-chart');
  const studyCell = panel.closest('.watchlist-trade-details');
  const sessionIndex = sessionContainer?.dataset?.sessionIndex;
  const sessionButton = sessionIndex != null ? studyCell?.querySelector?.(`.watchlist-session-button[data-session-index="${sessionIndex}"]`) : null;
  const finishLoading = typeof beginWatchlistLoading === 'function'
    ? beginWatchlistLoading(sessionButton, typeof watchlistTickerButton === 'function' ? watchlistTickerButton(panel) : null) : () => {};
  let loadedParts = 0;
  finishLoading.progress?.(0);
  const countPart = promise => Promise.resolve(promise).then(value => {
    loadedParts++;
    finishLoading.progress?.(loadedParts / 5);
    return value;
  });
  const select = panel.querySelector('.trade-price-source');
  const status = panel.querySelector('.trade-price-status');
  const host = panel.querySelector('.trade-price-chart');
  const symbol = spikeEvent?.ticker || trades[0].symbol, date = spikeEvent?.date || tradePriceDate(trades[0]);
  panel.refreshWatchlistPrice = () => renderWatchlistPriceChart(panel, trades, spikeEvent, sessionEvent);
  const token = Symbol('watchlist chart');
  panel.priceRequest = token;
  const current = () => panel.isConnected && panel.priceRequest === token;
  panel.querySelector('.trade-price-retry').onclick = () => { tradePriceCache.clear(); resetChartCorrections(); renderWatchlistPriceChart(panel, trades, spikeEvent, sessionEvent); };
  status.hidden = false;
  status.textContent = 'Cargando datos de precios…';
  host.classList?.add('watchlist-chart-loading');
  host.ondblclick = null;
  host.title = '';
  select.disabled = true;
  try {
    if (typeof requestAnimationFrame === 'function') await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    if (!current()) return;
    const index = await countPart(fetchPriceFile('data/prices/index.json'));
    if (!current()) return;
    if (index.schemaVersion !== 1 || index.interval !== '1m') throw new Error('Invalid price index');
    const session = index.tickers?.[symbol]?.[date];
    const sources = SpikeReviewCalendar.selectSources(session?.sources);
    if (!sources.length) {
      host.replaceChildren();
      select.innerHTML = '<option>Sin fuentes disponibles</option>';
      status.textContent = 'No hay velas de un minuto guardadas para esta sesión.';
      return;
    }
    const preferredSource = panel.priceSourceOverride || watchlistPriceSource;
    let sourceId = preferredSource;
    if (!sources.some(source => source.id === sourceId)) sourceId = sources[0].id;
    select.innerHTML = sources.map(source => `<option value="${esc(source.id)}"${source.id === sourceId ? ' selected' : ''}>${esc(source.label)} · ${esc(source.dataset)}</option>`).join('');
    select.disabled = sources.length === 1;
    select.onchange = () => { panel.priceSourceOverride = select.value; return renderWatchlistPriceChart(panel, trades, spikeEvent, sessionEvent); };
    host.ondblclick = () => {
      if (select.disabled) return;
      select.value = sources[(sources.findIndex(item => item.id === sourceId) + 1) % sources.length].id;
      return select.onchange();
    };
    host.title = sources.length > 1 ? 'Doble clic para cambiar de fuente' : '';
    const source = sources.find(item => item.id === sourceId);
    const [payload, executionPayload, correctionState] = await Promise.all([countPart(fetchPriceFile(source.file)), countPart(spikeEvent ? Promise.resolve(null) : fetchPriceFile(session.executionsFile).catch(() => null)), countPart(fetchChartCorrections())]);
    if (!current()) return;
    if (payload.dataset !== source.dataset || payload.provider !== source.provider) throw new Error('Price source mismatch');
    const corrected = SpikeReviewCalendar.applyCorrections(payload, correctionState, source.id);
    const { bars, window } = spikeEvent ? spikePriceBars(corrected.payload, symbol, date) : tradePriceBars(corrected.payload, trades, true);
    panel.reversionData = {date, sourceId: source.id, bars, pending: corrected.pending};
    if (panel.reversionActive && panel.reversionRefresh) panel.reversionRefresh(date, source.id, corrected.pending);
    const executions = spikeEvent ? [] : trades.map(trade => tradePriceFills(executionPayload, trade));
    if (!bars.length) { host.replaceChildren(); status.textContent = 'Esta fuente no tiene velas en el intervalo de los trades.'; return; }
    const previousClose = Number(sessionEvent?.previousClose);
    const hasPreviousClose = Number.isFinite(previousClose) && previousClose > 0;
    const percentBase = hasPreviousClose ? previousClose : bars[0].open;
    const percentNote = hasPreviousClose ? 'Eje Y: variación sobre el cierre previo del registro de spikes, no verificado como cierre oficial.' : 'Eje Y: variación sobre la apertura de la primera vela disponible; cierre previo no disponible.';
    let range = panel.querySelector('.watchlist-chart-range');
    if (!range) {
      range = document.createElement('div');
      range.className = 'watchlist-chart-range';
      range.innerHTML = '<span class="watchlist-chart-range-fill"></span><span class="watchlist-chart-range-time" hidden></span><input type="range" min="0" max="1000" value="0" aria-label="Inicio del intervalo del gráfico"><input type="range" min="0" max="1000" value="1000" aria-label="Final del intervalo del gráfico">';
      host.after(range);
    }
    const [lower, upper] = range.querySelectorAll('input');
    const fill = range.querySelector('.watchlist-chart-range-fill');
    const timeLabel = range.querySelector('.watchlist-chart-range-time');
    lower.value = '0';
    upper.value = '1000';
    let selectedStart = window.start, selectedEnd = window.end;
    let preview = null;
    let batchPreview = new Map();
    const draw = () => {
      const width = host.clientWidth || panel.clientWidth;
      if (!current() || !width) return;
      panel.priceChartWidth = width;
      const visibleBars = bars.filter(bar => bar.time >= selectedStart && bar.time < selectedEnd).map(bar => preview && selected && bar.time === preview.time ? SpikeReviewCalendar.correctedBar({...bar, ...Object.fromEntries(Object.entries(selected.original).map(([key, value]) => [key, Number(value)]))}, preview) : batchPreview.has(bar.time) ? SpikeReviewCalendar.correctedBar(bar, batchPreview.get(bar.time)) : bar);
      const visibleFills = executions.flatMap(item => item.fills).filter(item => item.time >= selectedStart && item.time < selectedEnd);
      const visibleTrades = trades.filter(trade => Date.parse(trade.opened) / 1000 < selectedEnd && Date.parse(trade.closed) / 1000 >= selectedStart);
      const visibleWindow = { ...window, start: selectedStart, end: selectedEnd, intervals: window.intervals.filter(interval => interval.opened < selectedEnd && interval.closed >= selectedStart).map(interval => ({ opened: Math.max(interval.opened, selectedStart), closed: Math.min(interval.closed, selectedEnd) })) };
      if (!visibleBars.length) { host.innerHTML = '<p class="mini-caption">Sin velas en este intervalo.</p>'; return; }
      const savedMarkers = correctionState.corrections.filter(item => item.symbol === symbol && item.date === date && item.source === source.id && item.method === 'volatility_median' && payload.bars.some(bar => bar.time === item.time && ['open','high','low','close'].every(key => item.original?.[key] === String(bar[key]))));
      const correctionMarkers = [...savedMarkers.map(item => ({time:item.time, preview:false})), ...[...batchPreview.values()].filter(item => item.method === 'volatility_median').map(item => ({time:item.time, preview:true}))];
      host.innerHTML = priceChartSvg(visibleBars, visibleWindow, visibleFills, `${symbol} · ${date} · velas de un minuto`, visibleTrades, width, null, 5, null, percentBase, correctionMarkers, panel.reversionActive && !corrected.pending ? (panel.reversionResult?.impulses || []) : []);
    };
    panel.redrawReversion = draw;
    const updateRange = (event, redraw = true) => {
      let start = Number(lower.value), end = Number(upper.value);
      if (start >= end) {
        if (event?.target === lower) start = end - 1;
        else end = start + 1;
      }
      lower.value = String(start); upper.value = String(end);
      fill.style.left = `${start / 10}%`;
      fill.style.right = `${100 - end / 10}%`;
      selectedStart = window.start + (window.end - window.start) * start / 1000;
      selectedEnd = window.start + (window.end - window.start) * end / 1000;
      if (event?.target === lower || event?.target === upper) {
        const value = event.target === lower ? start : end;
        const time = event.target === lower ? selectedStart : selectedEnd;
        const formatted = tradePriceClock.format(new Date(time * 1000));
        timeLabel.textContent = formatted;
        timeLabel.style.left = `${value / 10}%`;
        timeLabel.hidden = false;
        event.target.setAttribute('aria-valuetext', `${formatted} Nueva York`);
      }
      if (redraw) draw();
    };
    lower.oninput = upper.oninput = event => updateRange(event, false);
    lower.onpointerdown = upper.onpointerdown = event => updateRange(event, false);
    lower.onchange = upper.onchange = event => { updateRange(event); timeLabel.hidden = true; };
    lower.onpointerup = upper.onpointerup = lower.onblur = upper.onblur = () => { timeLabel.hidden = true; };
    const editor = panel.querySelector('.watchlist-correction');
    const bugButton = panel.querySelector('.trade-price-correct');
    bugButton.onclick = () => {
      editor.hidden = !editor.hidden;
      bugButton.setAttribute('aria-pressed', String(!editor.hidden));
      if (editor.hidden) { preview = null; batchPreview.clear(); field('batch-save').hidden = field('batch-cancel').hidden = true; draw(); }
    };
    editor.innerHTML = `${chartReviewMarkup(correctionState, symbol, date, source.id)} <button class="correction-reset chart-review-reset secondary" type="button" title="Restablecer revisi\u00f3n a V0.0" aria-label="Restablecer revisi\u00f3n a V0.0"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4v5h5M4 9a8 8 0 1 1-1 5"/></svg></button><div class="spike-correction-controls"><label>Minuto de Nueva York <input class="correction-time" type="time"></label><button class="correction-load" type="button">Seleccionar vela</button><label>Exceso permitido sobre rango vecino (%) <input class="correction-batch-percent" type="number" min="0" max="10000" step="any" value="200"></label><button class="correction-batch-preview" type="button">Detectar y previsualizar</button><button class="correction-batch-save" type="button" hidden>Aceptar todo</button><button class="correction-batch-cancel secondary" type="button" hidden>Descartar todo</button></div><div class="correction-fields" hidden><p class="correction-original mini-caption"></p><p class="correction-adjusted mini-caption"></p><label>M\u00e1ximo <input class="correction-high" type="range" min="0" max="1000"><input class="correction-high-value" type="number" step="any" min="0"></label><label>M\u00ednimo <input class="correction-low" type="range" min="0" max="1000"><input class="correction-low-value" type="number" step="any" min="0"></label></div><p class="correction-status mini-caption" role="status"></p><p class="correction-batch-status mini-caption" role="status"></p>`;
    const field = name => editor.querySelector(`.correction-${name}`);
    let selected = null;
    field('reset').onclick = async () => {
      if (!await confirmChartReset()) return;
      try {
        const response = await fetch('/api/chart-corrections', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'reset',symbol,date,source:source.id})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo restablecer');
        resetChartCorrections();
        document.querySelectorAll('#view-watchlist .watchlist-study-panel').forEach(study => { if (study.dataset.ticker === symbol) study.dispatchEvent(new Event('price-study-updated')); });
        await renderWatchlistPriceChart(panel, trades, spikeEvent, sessionEvent);
        if (panel.isConnected) panel.querySelector('.correction-status').textContent = 'Revisi\u00f3n restablecida a V0.0.' + (result.studyStatus === 'stale' ? ' Estudio desactualizado; actual\u00edzalo en Watchlist.' : '');
      } catch (error) { field('status').textContent = `No se pudo restablecer: ${error.message}`; }
    };
    field('batch-preview').onclick = () => {
      const input = field('batch-percent'), percent = Number(input.value);
      if (!input.reportValidity() || !Number.isFinite(percent) || percent < 0 || percent > 10000) return;
      preview = null; selected = null; field('fields').hidden = true;
      const existing = new Set(correctionState.corrections.filter(item => item.symbol === symbol && item.date === date && item.source === source.id).map(item => item.time));
      let pending = 0;
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        if (existing.has(bar.time) || batchPreview.has(bar.time)) continue;
        const suggestion = suggestVolatilityCorrection(bars, i, existing, percent);
        if (suggestion?.pending) pending++;
        else if (suggestion) batchPreview.set(bar.time, {...suggestion, method:"volatility_median"});
      }
      field('batch-status').textContent = `${batchPreview.size} velas propuestas en toda la sesi\u00f3n. Vista previa estimada: revisa el gr\u00e1fico antes de guardar. Sin referencia suficiente: ${pending}. Las correcciones anteriores se conservan.`;
      field('batch-save').hidden = field('batch-cancel').hidden = batchPreview.size === 0;
      draw();
    };
    field('batch-cancel').onclick = () => { batchPreview.clear(); preview = selected = null; field('fields').hidden = true; field('batch-save').hidden = field('batch-cancel').hidden = true; field('batch-status').textContent = 'Propuestas descartadas.'; draw(); };
    field('batch-percent').oninput = () => {};
    field('batch-save').onclick = async () => {
      if (!batchPreview.size) return;
      const changes = [...batchPreview.values()].map(item => {
        const originalBar = payload.bars.find(bar => bar.time === item.time);
        const previous = correctionState.corrections.find(record => record.symbol === symbol && record.date === date && record.source === source.id && record.time === item.time);
        return {...item, original:Object.fromEntries(['open','high','low','close'].map(key => [key, String(originalBar[key])])), ...(previous ? {expected:{high:previous.high, low:previous.low, original:previous.original}} : {})};
      });
      field('batch-save').disabled = true;
      try {
        const response = await fetch('/api/chart-corrections', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'batch',symbol,date,source:source.id,changes})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo guardar');
        resetChartCorrections();
        document.querySelectorAll('#view-watchlist .watchlist-study-panel').forEach(study => { if (study.dataset.ticker === symbol) study.dispatchEvent(new Event('price-study-updated')); });
        await renderWatchlistPriceChart(panel, trades, spikeEvent, sessionEvent);
        if (panel.isConnected) panel.querySelector('.correction-batch-status').textContent = `${changes.length} correcciones guardadas localmente.` + (result.studyStatus === 'stale' ? ' Estudio desactualizado; actual\u00edzalo en Watchlist.' : '');
      } catch (error) { field('batch-status').textContent = `No se guard\u00f3: ${error.message}`; field('batch-save').disabled = false; }
    };
    function selectBar(time) {
      const originalBar = payload.bars.find(bar => bar.time === time);
      if (!originalBar) { selected = preview = null; field('fields').hidden = true; field('status').textContent = 'No hay una vela para ese minuto y fuente.'; draw(); return; }
      const original = Object.fromEntries(['open', 'high', 'low', 'close'].map(key => [key, String(originalBar[key])]));
      selected = {time, original};
      const saved = correctionState.corrections.find(item => item.symbol === symbol && item.date === date && item.source === source.id && item.time === time);
      const valid = saved && Object.keys(original).every(key => saved.original?.[key] === original[key]);
      const proposed = batchPreview.get(time);
      preview = {time, high: proposed?.high ?? (valid ? saved.high : original.high), low: proposed?.low ?? (valid ? saved.low : original.low)};
      field('time').value = tradePriceClock.format(new Date(time * 1000));
      field('original').textContent = `Original: apertura ${original.open} · máximo ${original.high} · mínimo ${original.low} · cierre ${original.close}`;
      field('status').textContent = saved && !valid ? 'La fuente cambió; corrección pendiente de revisar.' : 'Ajusta los extremos y guarda para conservar el cambio.';
      field('fields').hidden = false;
      for (const name of ['high', 'low']) { field(`${name}-value`).value = preview[name]; field(`${name}-value`).setCustomValidity(''); }
      refreshEditor();
    }
    function refreshEditor() {
      if (!selected || !preview) return;
      if (batchPreview.has(selected.time)) batchPreview.set(selected.time, {...batchPreview.get(selected.time), ...preview});
      const high = Number(preview.high), low = Number(preview.low), original = selected.original;
      const upperLimit = Math.max(Number(original.high), high), lowerLimit = Math.min(Number(original.low), low);
      field('high').value = upperLimit === low ? 1000 : 1000 * (high - low) / (upperLimit - low);
      field('low').value = high === lowerLimit ? 0 : 1000 * (low - lowerLimit) / (high - lowerLimit);
      const adjusted = SpikeReviewCalendar.correctedBar({open:Number(original.open), high:Number(original.high), low:Number(original.low), close:Number(original.close)}, preview);
      field('adjusted').textContent = `Ajustada: apertura ${adjusted.open} · máximo ${preview.high} · mínimo ${preview.low} · cierre ${adjusted.close}`;
      draw();
    }
    for (const name of ['high', 'low']) {
      const input = field(`${name}-value`), slider = field(name);
      input.oninput = () => {
        const value = Number(input.value), valid = input.value !== '' && Number.isFinite(value) && value > 0 && (name === 'high' ? value >= Number(preview.low) : value <= Number(preview.high));
        input.setCustomValidity(valid ? '' : 'El máximo debe ser mayor o igual que el mínimo, y ambos deben ser positivos.');
        if (valid) { preview[name] = input.value; batchPreview.set(selected.time, {...batchPreview.get(selected.time), ...preview}); field('batch-save').hidden = field('batch-cancel').hidden = false; refreshEditor(); }
      };
      slider.oninput = () => {
        const high = Number(preview.high), low = Number(preview.low), original = selected.original;
        const value = name === 'high' ? low + (Math.max(Number(original.high), high) - low) * Number(slider.value) / 1000 : Math.min(Number(original.low), low) + (high - Math.min(Number(original.low), low)) * Number(slider.value) / 1000;
        input.value = String(Number(value.toPrecision(10))); input.oninput();
      };
    }
    field('load').onclick = () => selectBar(payload.bars.find(bar => tradePriceClock.format(new Date(bar.time * 1000)) === field('time').value)?.time);
    let drag = null, suppressClick = false;
    host.onpointerdown = event => {
      if (event.button !== 0 || event.pointerType !== 'mouse') return;
      const svg = event.target.closest('.trade-candle-svg'), matrix = svg?.getScreenCTM();
      if (!matrix) return;
      const point = svg.createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
      const x = point.matrixTransform(matrix.inverse()).x;
      const left = Number(svg.dataset.plotLeft), right = Number(svg.dataset.plotRight);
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
      const next = SpikeReviewCalendar.panRange(drag.start, drag.end, distance, drag.width);
      if (!next) return;
      lower.value = Math.round(next[0]); upper.value = Math.round(next[1]);
      updateRange();
    };
    host.onpointerup = host.onpointercancel = event => {
      if (!drag || drag.id !== event.pointerId) return;
      suppressClick = drag.moved;
      drag = null;
      if (host.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId);
    };
    host.onclick = event => {
      if (suppressClick) { suppressClick = false; return; }
      if (editor.hidden) return;
      const svg = event.target.closest('.trade-candle-svg'), matrix = svg?.getScreenCTM();
      if (!matrix) return;
      const point = svg.createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
      const x = point.matrixTransform(matrix.inverse()).x;
      const time = SpikeReviewCalendar.minuteAtPosition(x, Number(svg.dataset.plotLeft), Number(svg.dataset.plotRight), Number(svg.dataset.timeStart), Number(svg.dataset.timeEnd));
      if (time !== null) selectBar(time);
    };
    if (host.watchlistWheelHandler) host.removeEventListener('wheel', host.watchlistWheelHandler);
    host.watchlistWheelHandler = event => {
      const svg = event.target.closest('.trade-candle-svg'), matrix = svg?.getScreenCTM();
      if (!matrix || !event.deltaY) return;
      const point = svg.createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
      const x = point.matrixTransform(matrix.inverse()).x, left = Number(svg.dataset.plotLeft), right = Number(svg.dataset.plotRight);
      if (x < left || x > right || right <= left) return;
      const zoom = SpikeReviewCalendar.zoomRange(Number(lower.value), Number(upper.value), (x - left) / (right - left), event.deltaY, 120000 / (window.end - window.start));
      if (!zoom) return;
      event.preventDefault(); lower.value = Math.round(zoom[0]); upper.value = Math.round(zoom[1]); updateRange();
    };
    host.addEventListener('wheel', host.watchlistWheelHandler, {passive:false});
    panel.priceChartWidth = 0;
    panel.priceResizeObserver?.disconnect();
    panel.priceResizeObserver = new ResizeObserver(() => { if (host.clientWidth !== panel.priceChartWidth) draw(); });
    panel.priceResizeObserver.observe(host);
    updateRange();
    const minutes = new Set();
    for (const interval of window.intervals) for (let time = Math.floor(interval.opened / 60) * 60; time <= Math.floor(interval.closed / 60) * 60; time += 60) minutes.add(time);
    const available = bars.filter(bar => minutes.has(bar.time)).length;
    const fallback = sourceId !== preferredSource ? `Fuente elegida no disponible; se usa ${source.label} · ${source.dataset}.` : '';
    const incomplete = available < minutes.size || !executions.every(item => item.complete) ? `Datos incompletos: ${available}/${minutes.size} minutos operados con vela${executions.every(item => item.complete) ? '' : '; faltan ejecuciones'}.` : '';
    status.textContent = [incomplete, chartCorrectionNotice(corrected)].filter(Boolean).join(' ');
    host.title = [percentNote, fallback].filter(Boolean).join(' ');
    finishLoading.progress?.(1);
    if (panel.closest('.spike-inline-chart')) { host.title = [host.title, status.textContent].filter(Boolean).join('\n'); status.hidden = true; }
  } catch (error) {
    if (!current()) return;
    host.replaceChildren();
    status.textContent = 'No se pudieron cargar los precios o las correcciones locales. Pulsa Reintentar.';
    console.error('Watchlist price chart:', error);
  } finally {
    if (current()) host.classList?.remove('watchlist-chart-loading');
    finishLoading();
  }
}

function minutePnlCurve(trades, bars, executionGroups) {
  if (!executionGroups.every(group => group.complete)) return null;
  const entries = trades.map((trade, index) => ({ trade, fills: executionGroups[index].fills.slice().sort((a, b) => a.time - b.time) }));
  if (entries.some(({ trade }) => pnlDisplayUnit === 'r' && !sessionRiskAt(tradePriceDate(trade)))) return null;
  const start = Math.min(...trades.map(trade => Date.parse(trade.opened) / 1000));
  const end = Math.max(...trades.map(trade => Date.parse(trade.closed) / 1000));
  const times = [...new Set([start, end, ...bars.map(bar => bar.time + 60).filter(time => time > start && time < end), ...trades.map(trade => Date.parse(trade.closed) / 1000)])].sort((a, b) => a - b);
  return times.map(time => {
    const bar = bars.filter(item => item.time + 60 <= time).at(-1);
    let total = 0;
    for (const { trade, fills } of entries) {
      const opened = Date.parse(trade.opened) / 1000, closed = Date.parse(trade.closed) / 1000;
      if (time < opened) continue;
      if (time >= closed) { total += trade.pnl; continue; }
      if (!bar || bar.time + 60 < opened) continue;
      let cash = 0, quantity = 0;
      for (const fill of fills) if (fill.time <= time) {
        const signedQuantity = Number(fill.quantity) * (fill.side === 'BUY' ? 1 : -1);
        quantity += signedQuantity;
        cash -= signedQuantity * Number(fill.price);
      }
      const risk = pnlDisplayUnit === 'r' ? sessionRiskAt(tradePriceDate(trade)).risk : 1;
      total += (cash + quantity * bar.close) / risk;
    }
    return [new Date(time * 1000).toISOString(), total];
  });
}

async function renderCalendarTradeChart(rows = tradePriceRows) {
  tradePriceRows = rows;
  const request = ++tradePriceRequest;
  const groups = groupedStatistics(rows, trade => trade.symbol);
  const groupResults = await Promise.all(groups.map(async ([symbol, trades], index) => {
    const panel = document.getElementById(`calendar-ticker-price-${index}`);
    if (!panel) return;
    const settings = panel.closest('.calendar-symbol-card');
    const select = settings.querySelector('.trade-price-source');
    const status = panel.querySelector('.trade-price-status'), host = panel.querySelector('.trade-price-chart');
    const current = () => request === tradePriceRequest && panel.isConnected;
    const retry = settings.querySelector('.trade-price-retry');
    select.onchange = () => { tradePriceSources.set(symbol, select.value); return renderCalendarTradeChart(); };
    retry.onclick = () => { tradePriceCache.clear(); resetChartCorrections(); renderCalendarTradeChart(); };
    status.textContent = 'Cargando datos de precios…';
    host.replaceChildren();
    host.ondblclick = null;
    host.title = '';
    select.replaceChildren(); select.disabled = true;
    try {
      const priceIndex = await fetchPriceFile('data/prices/index.json');
      if (!current()) return;
      if (priceIndex.schemaVersion !== 1 || priceIndex.interval !== '1m') throw new Error('Invalid price index');
      const dates = [...new Set(trades.map(tradePriceDate))];
      const sessions = dates.map(date => priceIndex.tickers?.[symbol]?.[date]);
      const sources = SpikeReviewCalendar.selectSources(sessions[0]?.sources).filter(source => sessions.every(session => SpikeReviewCalendar.selectSources(session?.sources).some(item => item.id === source.id)));
      if (!sources.length) {
        select.innerHTML = '<option>Sin fuentes disponibles</option>';
        status.textContent = `No hay velas de 1 minuto guardadas para todos los trades de ${symbol} de este día.`;
        return;
      }
      let sourceId = tradePriceSources.get(symbol) || 'databento:DIRECT.BASIC3';
      if (!sources.some(source => source.id === sourceId)) sourceId = sources[0].id;
      tradePriceSources.set(symbol, sourceId);
      select.innerHTML = sources.map(source => `<option value="${esc(source.id)}"${source.id === sourceId ? ' selected' : ''}>${esc(source.label)} · ${esc(source.dataset)}</option>`).join('');
      select.disabled = sources.length === 1;
      host.ondblclick = () => {
        if (select.disabled) return;
        select.value = sources[(sources.findIndex(item => item.id === sourceId) + 1) % sources.length].id;
        return select.onchange();
      };
      host.title = sources.length > 1 ? 'Doble clic para cambiar de fuente' : '';
      const source = sources.find(item => item.id === sourceId);
      const results = await Promise.all(sessions.map(async (session, i) => {
        const dailySource = session.sources.find(item => item.id === sourceId);
        const [payload, executions, correctionState] = await Promise.all([fetchPriceFile(dailySource.file), fetchPriceFile(session.executionsFile).catch(() => null), fetchChartCorrections()]);
        if (payload.dataset !== source.dataset || payload.provider !== source.provider) throw new Error('Price source mismatch');
        const dailyTrades = trades.filter(trade => tradePriceDate(trade) === dates[i]);
        const corrected = SpikeReviewCalendar.applyCorrections(payload, correctionState, dailySource.id);
        const data = tradePriceBars(corrected.payload, dailyTrades);
        return { corrected, bars: data.bars, executions: dailyTrades.map(trade => tradePriceFills(executions, trade)) };
      }));
      if (!current()) return;
      const window = tradePriceWindow(trades);
      const bars = results.flatMap(result => result.bars).sort((a, b) => a.time - b.time);
      const executions = results.flatMap(result => result.executions);
      const fills = executions.flatMap(result => result.fills);
      if (!bars.length) { status.textContent = 'Esta fuente no tiene velas en el intervalo de los trades.'; return; }
      const title = `${symbol}, ${trades.length} trades, ${source.label}, velas de 1 minuto, ${tradePriceClock.format(new Date(window.start * 1000))} a ${tradePriceClock.format(new Date(window.end * 1000))}, hora de Nueva York`;
      host.innerHTML = priceChartSvg(bars, window, fills, title, trades);
      const minutes = new Set();
      for (const interval of window.intervals) for (let time = Math.floor(interval.opened / 60) * 60; time <= Math.floor(interval.closed / 60) * 60; time += 60) minutes.add(time);
      const available = bars.filter(bar => minutes.has(bar.time)).length;
      const incomplete = available < minutes.size || !executions.every(item => item.complete) ? `Datos incompletos: ${available}/${minutes.size} minutos operados con vela${executions.every(item => item.complete) ? '' : '; faltan ejecuciones'}.` : '';
      status.textContent = [incomplete, ...results.map(result => chartCorrectionNotice(result.corrected))].filter(Boolean).join(' ');
      const points = minutePnlCurve(trades, bars, executions);
      if (points) renderChart(`calendar-ticker-chart-${index}`, [{ values: points, color: '#29d17e' }], { currency: true, axisLeftRatio: 0.107, axisLabelStart: true, timeAxis: true, labels: points.map(point => tradePriceClock.format(new Date(point[0]))), explanation: 'Estimación intratrade con ejecuciones y cierres de velas de un minuto; costes y PnL registrados se reflejan al cerrar cada operación. No se rellenan velas ausentes.' });
      return points;
    } catch (error) {
      if (!current()) return;
      status.textContent = 'No se pudieron cargar los precios o las correcciones locales. Pulsa Reintentar.';
      console.error('Ticker price chart:', error);
    }
  }));
  if (request !== tradePriceRequest || !rows.length || !groupResults.some(Boolean)) return;
  const curves = groups.map(([, trades], index) => groupResults[index] || calendarPnlCurve(trades));
  const times = [...new Set(curves.flatMap(curve => curve.map(point => Date.parse(point[0]))))].sort((a, b) => a - b);
  const positions = curves.map(() => 0), values = curves.map(() => 0);
  const points = times.map(time => {
    for (let i = 0; i < curves.length; i++) {
      while (positions[i] < curves[i].length && Date.parse(curves[i][positions[i]][0]) <= time) values[i] = curves[i][positions[i]++][1];
    }
    return [new Date(time).toISOString(), values.reduce((sum, value) => sum + value, 0)];
  });
  renderChart('calendar-day-chart', [{ values: points, color: '#29d17e' }], { currency: true, timeAxis: true, timeTicks: true, explanation: 'PnL acumulado de la sesión. Donde hay velas y ejecuciones completas se estima el resultado intratrade; en los demás casos se muestra el PnL al cierre. Los costes y el resultado registrados se reflejan al cerrar cada operación.' });
}
