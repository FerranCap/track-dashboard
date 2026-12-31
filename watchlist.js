'use strict';

let updateWatchlistTradeStats = () => {};
const watchlistLoadingTokens = new WeakMap();

function beginWatchlistLoading(...buttons) {
  const active = buttons.filter(Boolean);
  const token = Symbol('loading');
  for (const button of active) {
    let tokens = watchlistLoadingTokens.get(button);
    if (!tokens) { tokens = new Map(); watchlistLoadingTokens.set(button, tokens); }
    tokens.set(token, null);
    button.classList.add('watchlist-button-loading');
    button.setAttribute('aria-busy', 'true');
  }
  const refresh = button => {
    const tokens = watchlistLoadingTokens.get(button);
    const value = tokens?.size === 1 ? tokens.values().next().value : null;
    button.classList.toggle('watchlist-button-determinate', Number.isFinite(value));
    if (Number.isFinite(value)) button.style.setProperty('--watchlist-progress', String(value));
    else button.style.removeProperty('--watchlist-progress');
  };
  const finish = () => {
    for (const button of active) {
      const tokens = watchlistLoadingTokens.get(button);
      if (!tokens) continue;
      tokens.delete(token);
      if (!tokens.size) { button.classList.remove('watchlist-button-loading'); button.removeAttribute('aria-busy'); }
      refresh(button);
    }
  };
  finish.progress = value => {
    for (const button of active) {
      const tokens = watchlistLoadingTokens.get(button);
      if (tokens?.has(token)) { tokens.set(token, Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null); refresh(button); }
    }
  };
  for (const button of active) refresh(button);
  return finish;
}

function watchlistTickerButton(element) {
  const row = element.closest('.watchlist-trade-details');
  return row ? document.querySelector(`.watchlist-trades-toggle[aria-controls="${row.id}"]`) : null;
}

function watchlistRegionScheduleTimes(count, now, immediate) {
  if (!count) return [];
  const step = 10000 / count;
  return Array.from({ length: count }, (_, index) => now + (index + (immediate ? 0 : 1)) * step);
}

function watchlistNextRegionTime(due, now) {
  return due + (Math.floor(Math.max(0, now - due) / 10000) + 1) * 10000;
}

function watchlistCapturePassesFilters(ticker, prices, changes, filters) {
  if (!filters.valid) return false;
  for (const [minimum, maximum, values] of [
    [filters.priceMin, filters.priceMax, prices],
    [filters.changeMin, filters.changeMax, changes]
  ]) {
    if (minimum === null && maximum === null) continue;
    const value = values?.[ticker];
    if (typeof value !== 'number' || !Number.isFinite(value)
        || (minimum !== null && value < minimum) || (maximum !== null && value > maximum)) return false;
  }
  return true;
}

function renderAlpacaContext(studyPanel, ticker, data, requestToken) {
  if (studyPanel.studyRequest !== requestToken || studyPanel.hidden) return;
  const bars = Array.isArray(data.bars) ? data.bars.map(bar => ({ ...bar, timestamp: Number(bar.timestamp) || new Date(bar.time).getTime() / 1000 }))
    .filter(bar => [bar.open, bar.high, bar.low, bar.close, bar.timestamp].every(value => Number.isFinite(Number(value)))) : [];
  if (!bars.length) { studyPanel.textContent = 'Alpaca no devolvió velas para los últimos siete días.'; return; }
  const latest = data.latest && Number.isFinite(Number(data.latest.price)) ? data.latest : { price: bars[bars.length - 1].close, timestamp: bars[bars.length - 1].timestamp };
  const chartStart = bars[0].timestamp;
  const chartEnd = Math.max(bars[bars.length - 1].timestamp, Number(latest.timestamp) || 0);
  const periodColors = { PM: '#6787ec', M: '#3eaa82', AM: '#ad71d4' };
  let fullRange = 0;
  const periods = (Array.isArray(data.periods) ? data.periods : []).map(period => {
    const start = Math.max(chartStart, Number(period.start)), end = Math.min(chartEnd, Number(period.end));
    if (!(end > start) || !periodColors[period.label]) return null;
    const item = { ...period, start, end, activeStart: fullRange };
    fullRange += end - start;
    item.activeEnd = fullRange;
    return item;
  }).filter(Boolean);
  if (!fullRange) fullRange = Math.max(1, chartEnd - chartStart);
  const activeTime = timestamp => {
    for (const period of periods) {
      if (timestamp < period.start) return period.activeStart;
      if (timestamp <= period.end) return period.activeStart + timestamp - period.start;
    }
    return fullRange;
  };
  const barTimes = bars.map(bar => activeTime(bar.timestamp));
  const lowestIndex = bars.reduce((lowest, bar, index) => Number(bar.low) < Number(bars[lowest].low) ? index : lowest, 0);
  const lowestPrice = Number(bars[lowestIndex].low);
  const latestDay = bars[bars.length - 1].time.slice(0, 10);
  const latestDayStart = bars.findIndex(bar => bar.time.slice(0, 10) === latestDay);
  const dayStartPrice = Number(bars[latestDayStart].open);
  const lowestTime = barTimes[lowestIndex], dayStartTime = barTimes[latestDayStart];
  const extension = (dayStartPrice - lowestPrice) / lowestPrice * 100;
  const extensionLabel = `${extension >= 0 ? '+' : ''}${extension.toFixed(2)}%`;
  const width = 900, height = 365, left = 62, right = 830, top = 18, bottom = 328;
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateFmt = new Intl.DateTimeFormat('es-ES', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York' });
  const navigation = { width, left, right, fullRange, start: 0, end: fullRange, minRange: Math.min(fullRange, 900), render: null, drag: null };
  const legend = `<div class="watchlist-context-legend" style="display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#b9c6d6;margin:4px 0 8px"><span><i style="display:inline-block;width:9px;height:9px;background:${periodColors.PM};opacity:.7;margin-right:4px"></i>PM Premarket (04:00-09:30 NY)</span><span><i style="display:inline-block;width:9px;height:9px;background:${periodColors.M};opacity:.7;margin-right:4px"></i>M Mercado regular (09:30-16:00 NY)</span><span><i style="display:inline-block;width:9px;height:9px;background:${periodColors.AM};opacity:.7;margin-right:4px"></i>AM After-hours (16:00-20:00 NY)</span></div>`;
  navigation.render = () => {
    const viewRange = Math.max(1, navigation.end - navigation.start);
    const xValue = value => left + (value - navigation.start) / viewRange * (right - left);
    const xTime = timestamp => xValue(activeTime(timestamp));
    let visibleBars = bars.filter((bar, index) => barTimes[index] >= navigation.start && barTimes[index] <= navigation.end);
    if (!visibleBars.length) {
      const nearest = barTimes.reduce((best, value, index) => Math.abs(value - (navigation.start + navigation.end) / 2) < Math.abs(barTimes[best] - (navigation.start + navigation.end) / 2) ? index : best, 0);
      visibleBars = [bars[nearest]];
    }
    const prices = visibleBars.flatMap(bar => [Number(bar.high), Number(bar.low)]);
    prices.push(dayStartPrice, lowestPrice);
    let low = Math.min(...prices), high = Math.max(...prices);
    const padding = Math.max((high - low) * .08, high * .002);
    low -= padding; high += padding;
    const y = price => bottom - (price - low) / (high - low || 1) * (bottom - top);
    const bodyWidth = Math.max(1.5, Math.min(9, (right - left) * 900 / viewRange * .7));
    const sessionBackgrounds = periods.map(period => {
      const start = Math.max(navigation.start, period.activeStart), end = Math.min(navigation.end, period.activeEnd);
      if (!(end > start)) return '';
      return `<rect x="${xValue(start)}" y="${top}" width="${xValue(end) - xValue(start)}" height="${bottom - top}" fill="${periodColors[period.label]}" fill-opacity=".12"/>`;
    }).join('');
    const ticks = [0, .25, .5, .75, 1].map(fraction => {
      const py = top + fraction * (bottom - top), price = high - fraction * (high - low);
      return `<g><line x1="${left}" x2="${right}" y1="${py}" y2="${py}" stroke="#28364a"/><text x="${left - 8}" y="${py + 4}" text-anchor="end" fill="#b9c6d6" font-size="12">${usd.format(price)}</text></g>`;
    }).join('');
    const sessionTimeline = periods.filter(period => period.label === 'M' && period.end > chartStart && period.end <= chartEnd)
      .map(period => {
        const closeTime = period.activeEnd;
        if (closeTime < navigation.start || closeTime > navigation.end) return '';
        const boundary = xValue(closeTime), anchor = boundary < left + 45 ? 'start' : boundary > right - 45 ? 'end' : 'middle';
        return `<g><line x1="${boundary}" x2="${boundary}" y1="${top}" y2="${bottom}" stroke="#a6b9ce" stroke-opacity=".24" stroke-width="1"/><line x1="${boundary}" x2="${boundary}" y1="${bottom}" y2="${bottom + 5}" stroke="#8292a8"/><text x="${boundary}" y="${bottom + 22}" text-anchor="${anchor}" fill="#b9c6d6" font-size="11">${dateFmt.format(new Date(Number(period.end) * 1000))}</text></g>`;
      }).join('');
    const candles = visibleBars.map(bar => {
      const open = Number(bar.open), close = Number(bar.close), color = close >= open ? '#29d17e' : '#f05b62';
      const center = xTime(bar.timestamp), bodyTop = Math.min(y(open), y(close)), bodyHeight = Math.max(1, Math.abs(y(open) - y(close)));
      return `<g stroke="${color}" fill="${color}"><line x1="${center}" x2="${center}" y1="${y(Number(bar.high))}" y2="${y(Number(bar.low))}"/><rect x="${center - bodyWidth / 2}" y="${bodyTop}" width="${bodyWidth}" height="${bodyHeight}"/></g>`;
    }).join('');
    const priceLine = `<line x1="${left}" x2="${right}" y1="${y(dayStartPrice)}" y2="${y(dayStartPrice)}" stroke="#ffc857" stroke-dasharray="5 4"/><text x="${right + 10}" y="${y(dayStartPrice)}" dominant-baseline="middle" text-anchor="start" fill="#ffc857" font-size="12">${usd.format(dayStartPrice)}</text>`;
    const lowX = xValue(lowestTime), openX = xValue(dayStartTime), lowY = y(lowestPrice), openY = y(dayStartPrice);
    const segmentLeft = Math.max(left, Math.min(lowX, openX)), segmentRight = Math.min(right, Math.max(lowX, openX));
    let extensionMarkup = '';
    if (segmentRight >= segmentLeft) {
      const lineYAt = chartX => openX === lowX ? lowY : lowY + (chartX - lowX) / (openX - lowX) * (openY - lowY);
      const segmentY1 = lineYAt(segmentLeft), segmentY2 = lineYAt(segmentRight);
      const markers = `${lowX >= left && lowX <= right ? `<circle cx="${lowX}" cy="${lowY}" r="3" fill="#55c9e8"/>` : ''}${openX >= left && openX <= right ? `<circle cx="${openX}" cy="${openY}" r="3" fill="#55c9e8"/>` : ''}`;
      const labelX = (segmentLeft + segmentRight) / 2, labelY = (segmentY1 + segmentY2) / 2 + 26;
      extensionMarkup = `<line x1="${segmentLeft}" y1="${segmentY1}" x2="${segmentRight}" y2="${segmentY2}" stroke="#55c9e8" stroke-opacity=".28" stroke-width="2" stroke-dasharray="5 4"/>${markers}<text x="${Math.max(left + 8, Math.min(right - 8, labelX))}" y="${Math.max(top + 14, Math.min(bottom - 8, labelY))}" text-anchor="middle" fill="#7de2fa" font-size="13" font-weight="700">${extensionLabel}</text>`;
    }
    const chart = `<svg class="watchlist-study-svg watchlist-context-chart" style="touch-action:none;cursor:grab" viewBox="0 0 ${width} ${height}" role="img" aria-label="15 minute candles for ${ticker}"><rect width="100%" height="100%" fill="#0d1421"/>${sessionBackgrounds}${ticks}${sessionTimeline}${candles}${extensionMarkup}${priceLine}</svg>`;
    studyPanel.innerHTML = `<div class="watchlist-study-heading"><h4>Contexto · velas de 15 minutos · últimos 7 días</h4></div>${legend}${chart}`;
  };
  studyPanel.contextNavigation = navigation;
  navigation.render();
}

async function initializeWatchlist() {
  const storageKey = 'track-watchlist-v1';
  const studySelectionKey = 'track-watchlist-study-selection-v1';
  const maxTickers = 20;
  const fields = [
    ['country', 'Country', 'select'],
    ['float', 'Float (M)', 'number'],
    ['marketCap', 'Mk (M)', 'number'],
    ['news', 'News', 'textarea'],
    ['institutionalOwnership', 'IO (%)', 'number'],
    ['overheadVolume', 'OH Volume', 'textarea'],
    ['currentPrice', 'Precio', 'calculated'],
    ['captureChange', 'Change %', 'capture']
  ];
  const body = document.getElementById('watchlist-rows');
  const form = document.getElementById('watchlist-add-form');
  const symbolInput = document.getElementById('watchlist-symbol');
  const status = document.getElementById('watchlist-status');
  const table = body.closest('table');
  const columns = [...table.querySelectorAll('col')];
  const headers = [...table.tHead.rows[0].cells];
  const layoutKey = 'track-watchlist-columns-v10';
  let watchlistSort = null;
  const tradeDetails = new Map();
  const liveLevelsKey = 'track-watchlist-live-levels-v1';
  let liveLevels = {};
  try { liveLevels = JSON.parse(localStorage.getItem(liveLevelsKey)) || {}; } catch {}
  if (!liveLevels || typeof liveLevels !== 'object' || Array.isArray(liveLevels)) liveLevels = {};
  const saveLiveLevels = () => { try { localStorage.setItem(liveLevelsKey, JSON.stringify(liveLevels)); } catch {} };
  const liveAlerts = new Map();
  let liveAudio = null;
  function enableLiveAudio() {
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      liveAudio ||= new Audio();
      if (liveAudio.state === 'suspended') liveAudio.resume().catch(() => {});
    } catch (error) { console.error('Live alert audio unavailable:', error); }
  }
  function playLiveAlert(ticker) {
    try {
      if (!liveAudio || liveAudio.state !== 'running') throw new Error('Audio unavailable');
      const start = liveAudio.currentTime;
      for (const [offset, frequency] of [[0, 880], [0.2, 1100]]) {
        const tone = liveAudio.createOscillator();
        const gain = liveAudio.createGain();
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(1, start + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.17);
        tone.connect(gain); gain.connect(liveAudio.destination);
        tone.start(start + offset); tone.stop(start + offset + 0.18);
      }
    } catch (error) { console.error('Live alert audio failed:', error); }
    if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
      const message = new SpeechSynthesisUtterance(ticker.split('').join(' '));
      message.lang = 'es-ES';
      message.volume = 1;
      message.rate = 0.7;
      window.speechSynthesis.speak(message);
    }
  }
  const countryControls = [];
  const similarityPanels = new Map();
  let watchlistSpikeSource = null;
  let watchlistSpikeEvents = [];
  let watchlistSpikeRequest = null;
  let watchlistPriceIndex = null;
  let watchlistPriceIndexRequest = null;
  let watchlistPriceIndexLoaded = false;
  const similaritySettingsKey = 'track-watchlist-similarity-v1';
  const defaultSimilaritySettings = { country: true, float: { enabled: true, below: 30, above: 30 }, marketCap: { enabled: true, below: 30, above: 30 } };
  let similaritySettings = structuredClone(defaultSimilaritySettings);
  try {
    const saved = JSON.parse(localStorage.getItem(similaritySettingsKey));
    for (const key of ['float', 'marketCap']) {
      const item = saved?.[key];
      if (typeof item?.enabled === 'boolean' && Number.isFinite(item.below) && item.below >= 0 && item.below <= 100 && Number.isFinite(item.above) && item.above >= 0) similaritySettings[key] = item;
    }
    if (typeof saved?.country === 'boolean') similaritySettings.country = saved.country;
  } catch {}
  const settingsPanel = document.querySelector('.watchlist-settings');
  const captureFilterKey = 'track-watchlist-capture-filters-v1';
  const captureFilterNames = ['priceMin', 'priceMax', 'changeMin', 'changeMax'];
  const captureFilterStatus = document.getElementById('watchlist-filters-status');
  let captureFilters = { priceMin: null, priceMax: null, changeMin: null, changeMax: null, valid: true };
  try {
    const saved = JSON.parse(localStorage.getItem(captureFilterKey) || 'null');
    if (saved) {
      for (const key of captureFilterNames) {
        if (saved[key] !== null && (typeof saved[key] !== 'number' || !Number.isFinite(saved[key]) || (key.startsWith('price') && saved[key] < 0))) throw new Error('Invalid capture filter');
        captureFilters[key] = saved[key];
        settingsPanel.querySelector(`[data-capture-filter="${key}"]`).value = saved[key] ?? '';
      }
      if ((captureFilters.priceMin !== null && captureFilters.priceMax !== null && captureFilters.priceMin > captureFilters.priceMax)
          || (captureFilters.changeMin !== null && captureFilters.changeMax !== null && captureFilters.changeMin > captureFilters.changeMax)) throw new Error('Invalid capture range');
    }
  } catch {
    captureFilters.valid = false;
    captureFilterStatus.textContent = 'No se pudieron leer los filtros. Revísalos antes de añadir tickers automáticamente.';
  }
  settingsPanel.addEventListener('input', event => {
    if (!event.target.matches('[data-capture-filter]')) return;
    const next = { valid: true };
    for (const key of captureFilterNames) {
      const control = settingsPanel.querySelector(`[data-capture-filter="${key}"]`);
      if (!control.validity.valid) next.valid = false;
      next[key] = control.value === '' ? null : Number(control.value);
      if (next[key] !== null && !Number.isFinite(next[key])) next.valid = false;
    }
    if ((next.priceMin !== null && next.priceMax !== null && next.priceMin > next.priceMax)
        || (next.changeMin !== null && next.changeMax !== null && next.changeMin > next.changeMax)) next.valid = false;
    captureFilters = next;
    if (!next.valid) {
      captureFilterStatus.textContent = 'Revisa los valores: el mínimo no puede superar el máximo. La incorporación automática está pausada.';
      return;
    }
    try {
      localStorage.setItem(captureFilterKey, JSON.stringify(next));
      captureFilterStatus.textContent = 'Filtros guardados.';
    } catch { captureFilterStatus.textContent = 'Los filtros están activos, pero no se pudieron guardar.'; }
  });

  let similaritySource;
  let similarityRecords = [];
  let webPanel = null;
  let activeWebLink = null;
  let entries = [];
  let studySelections = {};
  try { studySelections = JSON.parse(localStorage.getItem(studySelectionKey) || '{}'); } catch {}
  if (!studySelections || typeof studySelections !== 'object' || Array.isArray(studySelections)) studySelections = {};
  const saveStudySelection = (ticker, study) => {
    if (study) studySelections[ticker] = study;
    else delete studySelections[ticker];
    try { localStorage.setItem(studySelectionKey, JSON.stringify(studySelections)); } catch {}
  };
  let storageReadable = true;
  const localService = location.hostname === '127.0.0.1' && location.port === '8765';
  const regionButton = document.getElementById('watchlist-select-region');
  const regionsContainer = document.getElementById('watchlist-regions');
  const regionsStatus = document.getElementById('watchlist-regions-status');
  const regionStorageKey = 'track-watchlist-screen-regions-v2';
  const legacyRegionKey = 'track-watchlist-screen-region-v1';
  let regions = [];
  let regionTimer = null;
  let regionsReadable = true;
  let watchlistReadyForRegions = false;
  const recentDetectedTickers = new Map();
  const detectedTickerSound = new Audio('watchlist-notification.wav');
  detectedTickerSound.preload = 'auto';
  const validRegion = region => region && ['x', 'y', 'width', 'height'].every(key => Number.isInteger(region[key]) && Math.abs(region[key]) <= 50000)
    && region.width >= 2 && region.width <= 20000 && region.height >= 2 && region.height <= 20000;
  regionButton.disabled = !localService;
  if (!localService) regionButton.title = 'Disponible en la aplicación local';

  function saveRegions() {
    try {
      localStorage.setItem(regionStorageKey, JSON.stringify(regions.map(item => item.region)));
      return true;
    } catch {
      regionsStatus.textContent = 'No se pudieron guardar las zonas para la próxima apertura.';
      return false;
    }
  }
  function showRegionResult(item, result) {
    item.image.src = `data:image/png;base64,${result.image}`;
    item.lastCapture = new Date();
    item.captureError = Boolean(result.ocrError);
    updateRegionCountdown(item);
    renderRegionText(item.text, result);
    item.tickers.textContent = result.ocrError ? 'No disponible.' : result.tickers?.length
      ? `(${result.tickers.length}) ${result.tickers.join(', ')}` : 'No se ha identificado una columna Ticker con símbolos.';
    item.detectedTickers = result.ocrError || !Array.isArray(result.tickers) ? [] : result.tickers;
    item.changes = !result.ocrError && result.changes && typeof result.changes === 'object' ? result.changes : {};
    item.changeEstimates = !result.ocrError && result.changeEstimates && typeof result.changeEstimates === 'object' ? result.changeEstimates : {};
    item.prices = !result.ocrError && result.prices && typeof result.prices === 'object' ? result.prices : {};
    if (watchlistReadyForRegions) {
      addDetectedTickers(item);
      updateCaptureChangeCells();
    }
  }
  function renderRegionText(container, result) {
    container.replaceChildren();
    const width = Number(result.width), height = Number(result.height);
    if (result.ocrError || !result.text || !Array.isArray(result.lines) || !(width > 0) || !(height > 0)) {
      container.textContent = result.ocrError || result.text || 'No se ha detectado texto.';
      return;
    }
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.style.width = `${width}px`;
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Texto detectado: ${result.text}`);
    svg.classList.add('watchlist-region-ocr-layout');
    const estimates = Object.keys(result.changeEstimates || {});
    const notes = [];
    if (result.lines.some(line => line.words?.some(word => word.alternative))) {
      notes.push('Texto dudoso en naranja. Pasa el cursor para ver la otra lectura.');
    }
    if (estimates.length) notes.push(`Cambio estimado en amarillo (no se usa para filtrar): ${estimates.join(', ')}.`);
    if (result.warnings?.length) notes.push(`Revisar: ${result.warnings.join(' · ')}.`);
    if (notes.length) {
      const notice = document.createElement('div');
      notice.className = 'watchlist-ocr-notice';
      notice.textContent = notes.join(' ');
      container.append(notice);
    }
    for (const line of result.lines) {
      for (const word of line.words || []) {
        const x = Number(word.x), y = Number(word.y), wordWidth = Number(word.width), wordHeight = Number(word.height);
        if (typeof word.text !== 'string' || ![x, y, wordWidth, wordHeight].every(Number.isFinite) || !(wordWidth > 0 && wordHeight > 0)) continue;
        const text = document.createElementNS(namespace, 'text');
        text.setAttribute('x', String(x));
        text.setAttribute('y', String(y + wordHeight));
        text.setAttribute('font-size', String(wordHeight));
        text.setAttribute('textLength', String(wordWidth));
        text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
        if (word.estimated || word.uncertain) text.setAttribute('fill', word.estimated ? '#ffd369' : '#ff9191');
        text.textContent = word.estimated ? `≈${word.text}` : word.text;
        if (word.alternative) {
          text.setAttribute('fill', '#ffad66');
          const title = document.createElementNS(namespace, 'title');
          title.textContent = `Otra lectura posible: ${word.alternative}`;
          text.append(title);
        }
        svg.append(text);
      }
    }
    container.append(svg);
  }
  function setCaptureChangeCell(cell, ticker) {
    const sources = regions.filter(item => !item.captureError && item.lastCapture
      && [item.changes?.[ticker], item.changeEstimates?.[ticker]].some(value => typeof value === 'number' && Number.isFinite(value)));
    sources.sort((a, b) => b.lastCapture - a.lastCapture);
    const source = sources[0];
    if (!source) {
      delete cell.dataset.sortValue;
      delete cell.dataset.estimated;
      cell.textContent = 'Sin datos';
      cell.title = 'No hay un Change % identificado para este ticker en las capturas actuales.';
      return;
    }
    const estimated = !(typeof source.changes?.[ticker] === 'number' && Number.isFinite(source.changes[ticker]));
    const value = estimated ? source.changeEstimates[ticker] : source.changes[ticker];
    cell.dataset.sortValue = String(value);
    cell.dataset.estimated = String(estimated);
    cell.textContent = `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
    cell.title = estimated
      ? `Estimación OCR de la zona ${regions.indexOf(source) + 1}: el símbolo de porcentaje no se leyó con claridad. Comprueba la captura. No se usa para filtrar nuevos tickers.`
      : `Leído mediante OCR de la zona ${regions.indexOf(source) + 1} a las ${source.lastCapture.toLocaleTimeString('es-ES')}. Comprueba posibles errores de lectura.`;
  }
  function updateCaptureChangeCells() {
    if (!watchlistReadyForRegions) return;
    for (const row of body.querySelectorAll('.watchlist-entry')) {
      const cell = row.querySelector('[data-capture-change]');
      if (cell) setCaptureChangeCell(cell, row.dataset.ticker);
    }
    if (watchlistSort?.index === fields.findIndex(field => field[0] === 'captureChange') + 1) sortWatchlistRows();
  }
  const detectionKey = 'track-watchlist-detections-v1';
  const detectionStatus = document.getElementById('watchlist-detected-status');
  document.querySelectorAll('[data-embedded-site]').forEach(link => {
    if (window.chrome?.webview && link.dataset.embeddedSite === 'panel') {
      link.remove();
      return;
    }
    link.addEventListener('click', event => {
      if (!window.chrome?.webview) return;
      event.preventDefault();
      window.chrome.webview.postMessage('site-open:' + link.dataset.embeddedSite);
    });
  });
  function preloadSitesForWatchlist() {
    if (window.chrome?.webview) window.chrome.webview.postMessage(location.hash === '#watchlist' ? 'site-preload' : 'site-hide');
  }
  window.addEventListener('hashchange', preloadSitesForWatchlist);
  preloadSitesForWatchlist();
  const detectionPanel = document.getElementById('watchlist-detected-panel');
  const pendingList = document.getElementById('watchlist-detected-pending');
  const discardedList = document.getElementById('watchlist-discarded-list');
  let detections = {pending: [], discarded: [], savedEntries: {}};
  let detectionsReadable = true;
  try {
    const stored = JSON.parse(localStorage.getItem(detectionKey) || 'null');
    if (stored !== null) {
      if (!stored || !Array.isArray(stored.pending) || !Array.isArray(stored.discarded)
          || [...stored.pending, ...stored.discarded].some(ticker => typeof ticker !== 'string' || !/^[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?$/.test(ticker))) throw Error('Invalid detections');
      detections = {pending: [...new Set(stored.pending)], discarded: [...new Set(stored.discarded)], savedEntries: stored.savedEntries && typeof stored.savedEntries === 'object' && !Array.isArray(stored.savedEntries) ? stored.savedEntries : {}};
      detections.pending = detections.pending.filter(ticker => !detections.discarded.includes(ticker));
    }
  } catch {
    detectionsReadable = false;
    detectionStatus.textContent = 'No se pudo leer la lista de tickers detectados. Recarga antes de continuar.';
  }
  function saveDetections(next) {
    try {
      next = {...next, savedEntries: next.savedEntries || detections.savedEntries};
      localStorage.setItem(detectionKey, JSON.stringify(next));
      detections = next;
      return true;
    } catch {
      detectionStatus.textContent = 'No se pudieron guardar los tickers detectados.';
      return false;
    }
  }
  function renderDetections() {
    document.getElementById('watchlist-clear-pending').disabled = !detectionsReadable || !detections.pending.length;
    document.getElementById('watchlist-clear-discarded').disabled = !detectionsReadable || !detections.discarded.length;
    pendingList.replaceChildren();
    discardedList.replaceChildren();
    document.getElementById('watchlist-discarded-count').textContent = String(detections.discarded.length)
      + (detections.discarded.length ? ' (' + detections.discarded.join(', ') + ')' : '');
    function draw(ticker, container, pending) {
      const row = document.createElement('div');
      row.className = 'watchlist-detected-item';
      const name = document.createElement('strong');
      name.textContent = ticker;
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.className = 'secondary';
      accept.textContent = pending ? 'Añadir' : 'Reactivar';
      accept.setAttribute('aria-label', (pending ? 'Añadir ' : 'Reactivar ') + ticker + ' en la watchlist');
      accept.onclick = async () => {
        if (!storageReadable) { detectionStatus.textContent = 'No se pudo leer la watchlist.'; return; }
        if (!entries.some(entry => entry.ticker.toUpperCase() === ticker)) {
          if (entries.length >= maxTickers) { detectionStatus.textContent = 'La watchlist está llena (máximo ' + maxTickers + ').'; return; }
          accept.disabled = true;
          const savedEntry = detections.savedEntries[ticker];
          entries.push(savedEntry && savedEntry.ticker === ticker ? {...savedEntry, invalid: false} : {ticker});
          save();
          render();
          if (!await window.trackFlushWatchlist()) {
            detectionStatus.textContent = 'No se pudo guardar la watchlist; el ticker sigue pendiente.';
            accept.disabled = false;
            return;
          }
        }
        const savedEntries = {...detections.savedEntries};
        delete savedEntries[ticker];
        const next = {pending: detections.pending.filter(value => value !== ticker), discarded: detections.discarded.filter(value => value !== ticker), savedEntries};
        if (saveDetections(next)) { detectionStatus.textContent = ''; renderDetections(); }
      };
      row.append(name, accept);
      if (pending) {
        const reject = document.createElement('button');
        reject.type = 'button';
        reject.className = 'secondary';
        reject.textContent = 'Descartar';
        reject.setAttribute('aria-label', 'Descartar ' + ticker);
        reject.onclick = () => {
          const next = {pending: detections.pending.filter(value => value !== ticker), discarded: [...detections.discarded, ticker]};
          if (saveDetections(next)) { detectionStatus.textContent = ''; renderDetections(); }
        };
        row.append(reject);
      }
      container.append(row);
    }
    detections.pending.forEach(ticker => draw(ticker, pendingList, true));
    detections.discarded.forEach(ticker => draw(ticker, discardedList, false));
    if (!detections.discarded.length) {
      const empty = document.createElement('small');
      empty.textContent = 'No hay tickers descartados.';
      discardedList.append(empty);
    }
  }
  const clearDetectionsDialog = document.getElementById('watchlist-clear-detections-dialog');
  let clearDetectionGroup = null;
  for (const [group, label] of [['pending', 'detectados'], ['discarded', 'descartados']]) {
    document.getElementById('watchlist-clear-' + group).onclick = event => {
      event?.stopPropagation();
      if (!detectionsReadable || !detections[group].length) return;
      clearDetectionGroup = group;
      document.getElementById('watchlist-clear-detections-title').textContent = `\u00bfBorrar todos los tickers ${label}?`;
      document.getElementById('watchlist-clear-detections-description').textContent = group === 'discarded'
        ? 'Se eliminar\u00e1n los descartados y sus datos guardados. Podr\u00e1n volver a detectarse.'
        : 'Se eliminar\u00e1n los tickers pendientes. Podr\u00e1n volver a detectarse.';
      clearDetectionsDialog.showModal();
    };
  }
  document.getElementById('watchlist-clear-detections-cancel').onclick = () => clearDetectionsDialog.close();
  document.getElementById('watchlist-clear-detections-confirm').onclick = () => {
    clearDetectionsDialog.close();
    if (!detectionsReadable || !clearDetectionGroup) return;
    const savedEntries = {...detections.savedEntries};
    for (const ticker of detections[clearDetectionGroup]) delete savedEntries[ticker];
    const next = {...detections, [clearDetectionGroup]: [], savedEntries};
    if (saveDetections(next)) { detectionStatus.textContent = ''; renderDetections(); }
    clearDetectionGroup = null;
  };
  async function discardWatchlistEntry(entry) {
    if (!detectionsReadable) { detectionStatus.textContent = 'No se pudo leer la lista de descartados.'; return false; }
    const ticker = entry.ticker.toUpperCase();
    const next = {pending: detections.pending.filter(value => value !== ticker),
      discarded: [...new Set([...detections.discarded, ticker])],
      savedEntries: {...detections.savedEntries, [ticker]: {...entry, ticker}}};
    if (!saveDetections(next)) return false;
    entries = entries.filter(item => item !== entry);
    save();
    render();
    renderDetections();
    if (!await window.trackFlushWatchlist()) {
      detectionStatus.textContent = 'No se pudo guardar la watchlist; ' + ticker + ' se conserva en descartados.';
      return false;
    }
    detectionStatus.textContent = '';
    return true;
  }
  function addDetectedTickers(item) {
    if (!storageReadable || !detectionsReadable) return;
    const proposed = [];
    let filtered = 0;
    for (const ticker of item.detectedTickers || []) {
      if (typeof ticker !== 'string' || !/^[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?$/.test(ticker)
          || entries.some(entry => entry.ticker.toUpperCase() === ticker)
          || detections.pending.includes(ticker) || detections.discarded.includes(ticker) || proposed.includes(ticker)) continue;
      if (!watchlistCapturePassesFilters(ticker, item.prices, item.changes, captureFilters)) { filtered++; continue; }
      proposed.push(ticker);
    }
    if (proposed.length && saveDetections({pending: [...detections.pending, ...proposed], discarded: detections.discarded})) {
      renderDetections();
      detectionStatus.textContent = 'Nuevos tickers detectados: ' + proposed.join(', ') + '. Revisa la lectura y decide si añadirlos.';
      detectedTickerSound.currentTime = 0;
      detectedTickerSound.play().catch(() => {});
    }
    if (filtered && captureFilters.valid) captureFilterStatus.textContent = `${filtered} ticker(s) omitidos por los filtros o por falta de datos legibles.`;
    else if (captureFilters.valid) captureFilterStatus.textContent = '';
  }
  document.getElementById('watchlist-add-captured').addEventListener('click', () => {
    if (!storageReadable || !detectionsReadable) {
      detectionStatus.textContent = 'No se pudieron leer las listas. Recarga antes de continuar.';
      return;
    }
    const proposed = new Set();
    for (const item of regions) {
      if (item.captureError || !item.lastCapture) continue;
      for (const ticker of item.detectedTickers || []) {
        if (typeof ticker !== 'string' || !/^[A-Z0-9](?:[A-Z0-9.\-]{0,22}[A-Z0-9])?$/.test(ticker)
            || entries.some(entry => entry.ticker.toUpperCase() === ticker)
            || detections.pending.includes(ticker) || detections.discarded.includes(ticker)) continue;
        proposed.add(ticker);
      }
    }
    if (!proposed.size) {
      detectionStatus.textContent = 'No hay tickers nuevos en las capturas disponibles.';
      return;
    }
    if (saveDetections({...detections, pending: [...detections.pending, ...proposed]})) {
      renderDetections();
      detectionStatus.textContent = `Tickers a\u00f1adidos a detectados: ${[...proposed].join(', ')}.`;
    }
  });
  function addRegion(region, result = null) {
    const panel = document.createElement('div');
    panel.className = 'watchlist-region-preview';
    const heading = document.createElement('div');
    heading.className = 'watchlist-region-item-heading';
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'watchlist-region-toggle';
    label.setAttribute('aria-expanded', 'true');
    const actions = document.createElement('div');
    actions.className = 'watchlist-region-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Editar zona';
    edit.className = 'secondary watchlist-region-action';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Eliminar zona';
    remove.className = 'secondary watchlist-region-action';
    const itemStatus = document.createElement('p');
    itemStatus.setAttribute('role', 'status');
    itemStatus.textContent = 'Restaurando zona guardada…';
    const image = document.createElement('img');
    image.alt = 'Vista previa de la zona seleccionada';
    const title = document.createElement('h3');
    title.textContent = 'Texto detectado';
    const text = document.createElement('div');
    text.className = 'watchlist-region-ocr';
    const tickerTitle = document.createElement('h3');
    tickerTitle.textContent = 'Tickers detectados (pendientes de revisión)';
    const tickers = document.createElement('p');
    const content = document.createElement('div');
    content.append(itemStatus, image, tickerTitle, tickers, title, text);
    label.addEventListener('click', () => {
      content.hidden = !content.hidden;
      label.setAttribute('aria-expanded', String(!content.hidden));
    });
    actions.append(edit, remove);
    heading.append(label, actions);
    panel.append(heading, content);
    regionsContainer.append(panel);
    const item = { region, panel, label, status: itemStatus, image, text, tickers, lastCapture: null, captureError: false, refreshing: false, nextRefresh: result ? Date.now() + 10000 : 0 };
    regions.push(item);
    edit.addEventListener('click', () => selectRegion(item));
    remove.addEventListener('click', () => {
      const previous = regions;
      regions = regions.filter(entry => entry !== item);
      if (!saveRegions()) { regions = previous; return; }
      panel.remove();
      updateRegionLabels();
      updateCaptureChangeCells();
      rebalanceRegions();
    });
    updateRegionLabels();
    if (result) showRegionResult(item, result);
  }
  function updateRegionLabels() {
    regions.forEach((item, index) => { item.label.textContent = `Zona ${index + 1}`; });
  }
  function updateRegionCountdown(item) {
    const last = item.lastCapture ? `Última captura: ${item.lastCapture.toLocaleTimeString('es-ES')} · ` : '';
    if (item.refreshing) {
      item.status.textContent = `${last}Capturando y leyendo…`;
      return;
    }
    const seconds = Math.max(0, Math.ceil((item.nextRefresh - Date.now()) / 1000));
    const next = seconds ? `${seconds} s` : 'en espera';
    item.status.textContent = item.captureError
      ? `${last}No se pudo actualizar · Próximo intento: ${next}`
      : `${last}Próxima captura: ${next}`;
  }
  setInterval(() => { for (const item of regions) updateRegionCountdown(item); }, 1000);
  function rebalanceRegions(immediate = false) {
    const times = watchlistRegionScheduleTimes(regions.length, Date.now(), immediate);
    regions.forEach((item, index) => {
      item.nextRefresh = times[index];
      updateRegionCountdown(item);
    });
    scheduleRegions();
  }
  function scheduleRegions() {
    clearTimeout(regionTimer);
    if (!regions.length || regionButton.disabled) return;
    const next = Math.min(...regions.map(item => item.nextRefresh));
    regionTimer = setTimeout(refreshRegions, Math.max(0, next - Date.now()));
  }
  function setRegionsBusy(busy) {
    regionButton.disabled = busy || !regionsReadable || !localService;
    regionsContainer.querySelectorAll('.watchlist-region-action').forEach(button => { button.disabled = busy || !regionsReadable; });
  }
  async function refreshRegions() {
    const item = regions.reduce((first, entry) => !first || entry.nextRefresh < first.nextRefresh ? entry : first, null);
    if (!item) return;
    const due = item.nextRefresh;
    setRegionsBusy(true);
    item.refreshing = true;
    updateRegionCountdown(item);
    try {
      const response = await fetch('/api/screen-region', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: item.region })
      });
      if (!response.ok) throw new Error('No se pudo actualizar la zona.');
      const result = await response.json();
      if (regions.includes(item)) showRegionResult(item, result);
    } catch {
      if (regions.includes(item)) {
        item.captureError = true;
        updateCaptureChangeCells();
      }
    } finally {
      item.nextRefresh = watchlistNextRegionTime(due, Date.now());
      item.refreshing = false;
      if (regions.includes(item)) updateRegionCountdown(item);
      setRegionsBusy(false);
      scheduleRegions();
    }
  }
  async function selectRegion(item = null) {
    if (regionButton.disabled) return;
    clearTimeout(regionTimer);
    setRegionsBusy(true);
    regionsStatus.textContent = 'Selecciona una zona arrastrando el ratón; pulsa Esc para cancelar.';
    try {
      const response = await fetch('/api/screen-region', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      if (!response.ok) throw new Error('No se pudo seleccionar la zona.');
      const result = await response.json();
      if (result.image && validRegion(result.region)) {
        if (item) {
          const previousRegion = item.region;
          item.region = result.region;
          if (saveRegions()) {
            item.nextRefresh = Date.now() + 10000;
            showRegionResult(item, result);
            regionsStatus.textContent = 'Zona actualizada.';
          } else item.region = previousRegion;
        } else {
          addRegion(result.region, result);
          if (saveRegions()) regionsStatus.textContent = 'Zona capturada.';
        }
      } else regionsStatus.textContent = 'Selección cancelada.';
    } catch (error) {
      regionsStatus.textContent = error.message || 'No se pudo seleccionar la zona.';
    } finally {
      setRegionsBusy(false);
      rebalanceRegions();
    }
  }
  regionButton.addEventListener('click', () => selectRegion());
  if (localService) {
    try {
      const saved = localStorage.getItem(regionStorageKey);
      const legacy = saved === null ? JSON.parse(localStorage.getItem(legacyRegionKey) || 'null') : null;
      const stored = saved === null ? (legacy ? [legacy] : []) : JSON.parse(saved);
      if (!Array.isArray(stored) || !stored.every(validRegion)) throw new Error('Invalid saved regions');
      stored.forEach(region => addRegion(region));
      if (saved === null && legacy && saveRegions()) localStorage.removeItem(legacyRegionKey);
      rebalanceRegions(true);
    } catch {
      regionsReadable = false;
      regionButton.disabled = true;
      regionsStatus.textContent = 'No se pudieron leer las zonas guardadas. Recarga antes de editarlas.';
    }
  }
  const alpacaContextCache = new Map();

  async function localWatchlistRequest(method, payload) {
    const options = { method };
    if (payload !== undefined) { options.headers = { 'Content-Type': 'application/json' }; options.body = payload; }
    const response = await fetch('/api/watchlist', options);
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || 'Watchlist service unavailable');
    }
    return response.json();
  }

  function getAlpacaContext(ticker) {
    if (!localService) return Promise.reject(new Error('Disponible en la aplicación local'));
    const cached = alpacaContextCache.get(ticker);
    if (cached?.data) return Promise.resolve(cached.data);
    if (cached?.promise) return cached.promise;
    const state = { data: null, promise: null };
    state.promise = fetch(`/api/alpaca-context?ticker=${encodeURIComponent(ticker)}`, { cache: 'no-store', headers: { 'X-Track-Local': '1' } })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Datos no disponibles'); return data; })
      .then(data => { state.data = data; return data; })
      .catch(error => { alpacaContextCache.delete(ticker); throw error; })
      .finally(() => { state.promise = null; });
    alpacaContextCache.set(ticker, state);
    return state.promise;
  }

  function getSimilarityRecords() {
    if (similaritySource !== dataset) {
      similaritySource = dataset;
      similarityRecords = buildWatchlistSimilarityIndex(dataset, secCapitalIssuers, secCapitalTrades);
    }
    return similarityRecords;
  }

  function applyColumnWidths(widths) {
    const total = widths.reduce((sum, width) => sum + width, 0);
    widths.forEach((width, index) => { columns[index].style.width = `${width / total * 100}%`; });
  }

  function saveColumnWidths() {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(headers.map(header => header.getBoundingClientRect().width)));
    } catch {}
  }

  try {
    let widths = JSON.parse(localStorage.getItem(layoutKey) || 'null');
    if (!widths) {
      const previousWidths = JSON.parse(localStorage.getItem('track-watchlist-columns-v9') || 'null');
      if (Array.isArray(previousWidths) && previousWidths.length === 11) {
        widths = [...previousWidths.slice(0, 8), previousWidths[8], previousWidths[10]];
      }
    }
    if (Array.isArray(widths) && widths.length === columns.length && widths.every(width => Number.isFinite(width) && width > 0)) {
      applyColumnWidths(widths);
    }
  } catch {}

  function sortWatchlistRows() {
    const groups = [];
    for (const row of body.children) {
      if (row.classList.contains('watchlist-entry')) groups.push([row]);
      else if (groups.length) groups[groups.length - 1].push(row);
    }
    const originalPosition = ticker => entries.findIndex(entry => entry.ticker.toUpperCase() === ticker);
    const valueFor = row => {
      if (!watchlistSort) return originalPosition(row.dataset.ticker);
      if (watchlistSort.index === 0) return row.dataset.ticker;
      const cell = row.children[watchlistSort.index];
      const field = fields[watchlistSort.index - 1];
      const raw = ['calculated', 'capture'].includes(field[2]) ? cell.dataset.sortValue : cell.querySelector('input, select, textarea')?.value;
      if (raw === undefined || raw === null || String(raw).trim() === '') return null;
      if (['number', 'calculated', 'capture'].includes(field[2])) {
        const number = Number(raw);
        return Number.isFinite(number) ? number : null;
      }
      return String(raw).trim();
    };
    const sorted = groups.slice().sort((a, b) => {
      const left = valueFor(a[0]), right = valueFor(b[0]);
      if (left === null || right === null) return left === right ? originalPosition(a[0].dataset.ticker) - originalPosition(b[0].dataset.ticker) : left === null ? 1 : -1;
      const comparison = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), 'es', { sensitivity: 'base', numeric: true });
      return comparison ? comparison * (watchlistSort?.direction || 1) : originalPosition(a[0].dataset.ticker) - originalPosition(b[0].dataset.ticker);
    });
    if (sorted.some((group, index) => group !== groups[index])) {
      for (const group of sorted) for (const row of group) body.append(row);
    }
    body.querySelectorAll('.watchlist-order-controls').forEach((controls, position) => {
      controls.querySelector('[data-direction="-1"]').disabled = !storageReadable || !!watchlistSort || position === 0;
      controls.querySelector('[data-direction="1"]').disabled = !storageReadable || !!watchlistSort || position === entries.length - 1;
      controls.title = watchlistSort ? 'Restablece el orden manual pulsando de nuevo el encabezado.' : '';
    });
  }

  headers.slice(0, -1).forEach((header, index) => {
    const label = header.textContent.trim();
    const sortButton = document.createElement('button');
    sortButton.type = 'button';
    sortButton.className = 'watchlist-sort-button';
    sortButton.textContent = label;
    sortButton.title = 'Ordenar ascendente, descendente o restablecer';
    header.textContent = '';
    header.append(sortButton);
    sortButton.addEventListener('click', () => {
      watchlistSort = watchlistSort?.index !== index ? { index, direction: 1 }
        : watchlistSort.direction === 1 ? { index, direction: -1 } : null;
      headers.slice(0, -1).forEach((item, itemIndex) => {
        item.removeAttribute('aria-sort');
        const button = item.querySelector('.watchlist-sort-button');
        button.classList.remove('ascending', 'descending');
        if (watchlistSort?.index === itemIndex) {
          item.setAttribute('aria-sort', watchlistSort.direction === 1 ? 'ascending' : 'descending');
          button.classList.add(watchlistSort.direction === 1 ? 'ascending' : 'descending');
        }
      });
      sortWatchlistRows();
    });
    const handle = document.createElement('span');
    handle.className = 'watchlist-column-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', `Ajustar ancho: ${header.textContent.trim()}`);
    handle.title = 'Arrastra para ajustar el ancho';
    let drag = null;

    function resize(widths, delta) {
      const next = widths.slice();
      const pairWidth = widths[index] + widths[index + 1];
      const minimum = Math.min(24, pairWidth / 2);
      next[index] = Math.max(minimum, Math.min(pairWidth - minimum, widths[index] + delta));
      next[index + 1] = pairWidth - next[index];
      applyColumnWidths(next);
    }

    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag = { x: event.clientX, widths: headers.map(cell => cell.getBoundingClientRect().width) };
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add('watchlist-resizing');
    });
    handle.addEventListener('pointermove', event => {
      if (drag) resize(drag.widths, event.clientX - drag.x);
    });
    const finish = () => {
      if (!drag) return;
      drag = null;
      document.body.classList.remove('watchlist-resizing');
      saveColumnWidths();
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      resize(headers.map(cell => cell.getBoundingClientRect().width), event.key === 'ArrowRight' ? 4 : -4);
      saveColumnWidths();
    });
    header.append(handle);
  });
  try {
    const local = localService ? (await localWatchlistRequest('GET')).entries : null;
    const saved = local ?? JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(saved) || saved.some(entry => !entry || typeof entry.ticker !== 'string' || !entry.ticker.trim())) {
      throw new Error('Invalid watchlist data');
    }
    entries = saved;
    if (typeof pruneVolumeProfileStates === 'function') pruneVolumeProfileStates(entries.map(entry => entry.ticker));
    if (localService && local === null) await localWatchlistRequest('POST', JSON.stringify({ entries }));
  } catch {
    storageReadable = false;
    status.textContent = 'No se pudo leer la lista guardada. Recarga antes de editarla.';
  }

  const pendingFundamentalsButton = document.getElementById('watchlist-copy-pending-fundamentals');
  pendingFundamentalsButton.onclick = async () => {
    const message = document.getElementById('watchlist-fundamentals-status');
    if (!storageReadable || !detectionsReadable) { message.textContent = 'No se pudieron leer la watchlist o los tickers detectados.'; return; }
    pendingFundamentalsButton.disabled = true;
    try { await copyPendingFundamentals(message, [...entries.map(entry => entry.ticker.trim().toUpperCase()), ...detections.pending], localService); }
    finally { pendingFundamentalsButton.disabled = false; }
  };

  let saveQueue = Promise.resolve();
  let saveFailed = false;
  let pendingSaves = 0;
  window.addEventListener('beforeunload', event => {
    if (pendingSaves || saveFailed) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  window.trackFlushWatchlist = async () => {
    await saveQueue;
    if (saveFailed && localService) {
      try {
        await localWatchlistRequest('POST', JSON.stringify({ entries }));
        saveFailed = false;
      } catch {}
    }
    return !saveFailed;
  };
  function save() {
    try {
      if (localService) {
        const snapshot = JSON.stringify({ entries });
        pendingSaves++;
        saveQueue = saveQueue.catch(() => {}).then(async () => {
          await localWatchlistRequest('POST', snapshot);
          saveFailed = false;
          status.textContent = '';
        }).catch(() => { saveFailed = true; status.textContent = 'No se pudo guardar. Mantén esta pestaña abierta para conservar los cambios.'; })
          .finally(() => { pendingSaves--; });
      } else {
        localStorage.setItem(storageKey, JSON.stringify(entries));
        saveFailed = false;
        status.textContent = '';
      }
    } catch {
      saveFailed = true;
      status.textContent = 'No se pudo guardar. Mantén esta pestaña abierta para conservar los cambios.';
    }
  }

  function updateFieldHighlight(control, key) {
    const value = control.value.trim();
    const number = Number(value);
    const numeric = value !== '' && Number.isFinite(number);
    const highlighted = (key === 'marketCap' && numeric && number > 90)
      || (key === 'institutionalOwnership' && numeric && number >= 50);
    control.classList.toggle('watchlist-field-warning', highlighted);
  }

  function countryOptions() {
    const counts = new Map();
    for (const trade of dataset?.trades || []) {
      const country = incorporationCountry(dataset?.tickerProfiles?.[trade.symbol]);
      if (country) counts.set(country, (counts.get(country) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([country]) => [country, country]);
  }

  function populateOptions(control, options, savedValue) {
    const value = String(savedValue ?? '');
    const choices = [['', 'Sin definir'], ...options];
    if (value && !choices.some(([key]) => key === value)) choices.push([value, value]);
    const signature = JSON.stringify(choices);
    if (control.dataset.options !== signature) {
      control.replaceChildren();
      for (const [key, label] of choices) {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = label;
        control.append(option);
      }
      control.dataset.options = signature;
    }
    control.value = value;
  }

  function closeWebPanel(restoreFocus = false) {
    const previousLink = activeWebLink;
    webPanel?.remove();
    webPanel = null;
    activeWebLink = null;
    previousLink?.setAttribute('aria-expanded', 'false');
    previousLink?.removeAttribute('aria-controls');
    document.body.classList.remove('watchlist-web-open');
    if (restoreFocus && previousLink?.isConnected) previousLink.focus();
    requestAnimationFrame(fitRows);
  }

  function openWebPanel(link, linksRow, ticker) {
    if (activeWebLink === link) {
      closeWebPanel(true);
      return;
    }
    closeWebPanel();
    activeWebLink = link;
    webPanel = document.createElement('tr');
    webPanel.className = 'watchlist-web-row';
    const cell = document.createElement('td');
    cell.colSpan = fields.length + 2;
    const panel = document.createElement('section');
    panel.className = 'watchlist-web-panel';
    panel.id = 'watchlist-web-panel';
    panel.setAttribute('aria-label', `${link.textContent}: ${ticker}`);
    const toolbar = document.createElement('div');
    toolbar.className = 'watchlist-web-toolbar';
    const title = document.createElement('strong');
    title.textContent = `${ticker} \u00b7 ${link.textContent}`;
    const externalLink = document.createElement('a');
    externalLink.className = 'watchlist-link';
    externalLink.href = link.href;
    externalLink.target = '_blank';
    externalLink.rel = 'noopener noreferrer';
    externalLink.textContent = 'Abrir fuera';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'secondary';
    close.textContent = 'Cerrar';
    close.addEventListener('click', () => closeWebPanel(true));
    toolbar.append(title, externalLink, close);
    const hint = document.createElement('p');
    hint.className = 'watchlist-web-hint';
    hint.textContent = 'Si la web no se muestra, usa \u00abAbrir fuera\u00bb.';
    const frame = document.createElement('iframe');
    frame.className = 'watchlist-web-frame';
    frame.title = `${link.textContent}: ${ticker}`;
    frame.src = link.href;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allowFullscreen = true;
    panel.append(toolbar, hint, frame);
    cell.append(panel);
    webPanel.append(cell);
    linksRow.after(webPanel);
    link.setAttribute('aria-expanded', 'true');
    link.setAttribute('aria-controls', panel.id);
    document.body.classList.add('watchlist-web-open');
    requestAnimationFrame(() => {
      if (panel.isConnected) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function fitRows() {
    const view = document.getElementById('view-watchlist');
    if (view.hidden) return;
    view.style.setProperty('--watchlist-row-height', '42px');
  }

  function render() {
    closeWebPanel();
    tradeDetails.clear();
    const previousSimilarityPanels = new Map(similarityPanels);
    similarityPanels.clear();
    countryControls.length = 0;
    body.replaceChildren();
    document.getElementById('watchlist-add').disabled = !storageReadable || entries.length >= maxTickers;
    document.getElementById('watchlist-clear').disabled = !storageReadable || !entries.length;
    entries.forEach((entry, index) => {
      const row = document.createElement('tr');
      row.className = 'watchlist-entry';
      row.dataset.ticker = entry.ticker.toUpperCase();
      row.classList.toggle('watchlist-new-detected', (recentDetectedTickers.get(row.dataset.ticker) || 0) > Date.now());
      row.classList.toggle('watchlist-invalid', entry.invalid === true);
      const tickerCell = document.createElement('th');
      tickerCell.scope = 'row';
      tickerCell.title = entry.ticker;
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'watchlist-trades-toggle';
      expand.textContent = entry.ticker;
      expand.hidden = true;
      expand.setAttribute('aria-expanded', 'false');
      expand.setAttribute('aria-label', `Ver estad\u00edsticas de ${entry.ticker}`);
      tickerCell.append(expand);
      row.append(tickerCell);
      fields.forEach(([key, label, type]) => {
        const cell = document.createElement('td');
        if (type === 'capture') {
          cell.dataset.captureChange = '';
          setCaptureChangeCell(cell, row.dataset.ticker);
          row.append(cell);
          return;
        }
        if (type === 'calculated') {
          cell.className = 'watchlist-extension';
          cell.textContent = localService ? 'Cargando…' : 'No disponible';
          cell.title = 'Último precio disponible del contexto de Alpaca IEX; no es una cotización continua.';
          if (localService) {
            getAlpacaContext(entry.ticker).then(data => {
              const latest = data.latest;
              if (!(Number(latest?.price) > 0)) throw new Error('No price available');
              cell.dataset.sortValue = String(Number(latest.price));
              cell.textContent = `$${Number(latest.price).toFixed(4)}`;
              cell.title += ` Fecha: ${latest.time || 'desconocida'} (${latest.source || 'fuente no especificada'}).`;
              if (watchlistSort?.index === fields.findIndex(field => field[0] === key) + 1 && cell.isConnected) sortWatchlistRows();
            }).catch(() => { cell.textContent = 'No disponible'; });
          }
          row.append(cell);
          return;
        }
        const control = document.createElement(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input');
        control.setAttribute('aria-label', `${entry.ticker}: ${label}`);
        if (type === 'select') {
          const options = countryOptions();
          populateOptions(control, options, entry[key]);
          if (key === 'country') countryControls.push({ control, entry });
        } else if (type === 'textarea') {
          const multiline = ['news', 'overheadVolume'].includes(key);
          control.rows = multiline ? 2 : 1;
          if (multiline) control.classList.add('watchlist-two-lines');
        } else {
          control.type = type;
          if (type === 'number') {
            control.step = 'any';
            control.min = '0';
            if (key === 'institutionalOwnership') control.max = '100';
          }
        }
        control.value = String(entry[key] ?? '');
        control.disabled = !storageReadable;
        updateFieldHighlight(control, key);
        control.addEventListener('input', () => {
          entry[key] = control.value;
          updateFieldHighlight(control, key);
          save();
          similarityPanels.get(entry.ticker)?.refresh();
        });
        control.addEventListener('change', () => { if (watchlistSort) sortWatchlistRows(); });
        cell.append(control);
        row.append(cell);
      });
      const actionCell = document.createElement('td');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'watchlist-remove';
      remove.textContent = '\u2212';
      remove.setAttribute('aria-label', `Eliminar ${entry.ticker}`);
      remove.disabled = !storageReadable;
      remove.addEventListener('click', async () => {
        if (!localService) {
          entries = entries.filter(item => item !== entry);
          if (typeof clearVolumeProfileState === 'function') clearVolumeProfileState(entry.ticker);
          save();
          render();
          return;
        }
        body.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = true; });
        document.getElementById('watchlist-add').disabled = true;
        try {
          if (!await window.trackFlushWatchlist()) throw new Error('No se pudieron guardar los cambios pendientes.');
          await localWatchlistRequest('POST', JSON.stringify({ action: 'remove', ticker: entry.ticker }));
          entries = entries.filter(item => item.ticker !== entry.ticker);
          if (typeof clearVolumeProfileState === 'function') clearVolumeProfileState(entry.ticker);
          status.textContent = '';
        } catch (error) {
          status.textContent = error.message || 'No se pudo eliminar el ticker y su caché.';
        }
        render();
      });
      const invalid = document.createElement('button');
      invalid.type = 'button';
      invalid.className = 'watchlist-invalid-toggle';
      invalid.textContent = '!';
      invalid.disabled = !storageReadable;
      const updateInvalidButton = () => {
        const marked = entry.invalid === true;
        const label = `Mover ${entry.ticker} a descartados`;
        invalid.setAttribute('aria-pressed', String(marked));
        invalid.setAttribute('aria-label', label);
        invalid.title = label;
        row.classList.toggle('watchlist-invalid', marked);
      };
      updateInvalidButton();
      invalid.addEventListener('click', async () => {
        invalid.disabled = true;
        await discardWatchlistEntry(entry);
        if (row.isConnected) invalid.disabled = !storageReadable;
      });
      actionCell.append(remove, invalid);
      row.append(actionCell);
      body.append(row);
      const linksRow = document.createElement('tr');
      linksRow.className = 'watchlist-links-row';
      const tickerSpacer = document.createElement('td');
      const orderControls = document.createElement('div');
      orderControls.className = 'watchlist-order-controls';
      for (const [direction, label, symbol] of [[-1, 'Subir', '\u25b2'], [1, 'Bajar', '\u25bc']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = symbol;
        button.dataset.direction = String(direction);
        button.setAttribute('aria-label', `${label} ${entry.ticker} en la lista`);
        button.title = `${label} ${entry.ticker}`;
        button.addEventListener('click', () => {
          const current = entries.indexOf(entry);
          const target = current + direction;
          if (current < 0 || target < 0 || target >= entries.length) return;
          [entries[current], entries[target]] = [entries[target], entries[current]];
          const rows = [...body.children];
          const start = rows.indexOf(row);
          let end = start + 1;
          while (end < rows.length && !rows[end].classList.contains('watchlist-entry')) end++;
          const group = rows.slice(start, end);
          const nextEntry = direction < 0
            ? rows.slice(0, start).findLast(item => item.classList.contains('watchlist-entry'))
            : rows.slice(end + 1).find(item => item.classList.contains('watchlist-entry')) || null;
          for (const item of group) body.insertBefore(item, nextEntry);
          body.querySelectorAll('.watchlist-order-controls').forEach((controls, position) => {
            controls.querySelector('[data-direction="-1"]').disabled = !storageReadable || position === 0;
            controls.querySelector('[data-direction="1"]').disabled = !storageReadable || position === entries.length - 1;
          });
          save();
          if (!button.disabled) button.focus();
        });
        button.disabled = !storageReadable || (direction < 0 ? index === 0 : index === entries.length - 1);
        orderControls.append(button);
      }
      tickerSpacer.append(orderControls);
      const linksCell = document.createElement('td');
      linksCell.colSpan = fields.length + 1;
      const dilutionLink = document.createElement('a');
      dilutionLink.className = 'watchlist-link';
      dilutionLink.textContent = 'DilutionTracker';
      dilutionLink.href = `https://dilutiontracker.com/app/search/${encodeURIComponent(entry.ticker)}`;
      dilutionLink.target = '_blank';
      dilutionLink.rel = 'noopener noreferrer';
      dilutionLink.setAttribute('aria-label', `Abrir ${entry.ticker} en DilutionTracker (nueva pesta\u00f1a)`);
      const finvizLink = document.createElement('a');
      finvizLink.className = 'watchlist-link';
      finvizLink.textContent = 'Finviz';
      finvizLink.href = `https://elite.finviz.com/stock?t=${encodeURIComponent(entry.ticker)}&p=d`;
      finvizLink.target = '_blank';
      finvizLink.rel = 'noopener noreferrer';
      finvizLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Finviz (nueva pesta\u00f1a)`);
      const yahooLink = document.createElement('a');
      yahooLink.className = 'watchlist-link';
      yahooLink.textContent = 'Yahoo';
      yahooLink.href = `https://finance.yahoo.com/quote/${encodeURIComponent(entry.ticker)}/key-statistics/`;
      yahooLink.target = '_blank';
      yahooLink.rel = 'noopener noreferrer';
      yahooLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Yahoo Finance (nueva pesta\u00f1a)`);
      const quantLink = document.createElement('a');
      quantLink.className = 'watchlist-link';
      quantLink.textContent = 'Quant';
      quantLink.href = `https://quantyouredge.com/chart/${encodeURIComponent(entry.ticker)}`;
      quantLink.target = '_blank';
      quantLink.rel = 'noopener noreferrer';
      quantLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Quant (nueva pesta\u00f1a)`);
      for (const link of [dilutionLink]) {
        link.setAttribute('aria-label', `Ver ${entry.ticker} en ${link.textContent} dentro de Watchlist`);
        link.setAttribute('aria-expanded', 'false');
        link.addEventListener('click', event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openWebPanel(link, linksRow, entry.ticker);
        });
      }
      const linksBar = document.createElement('div');
      linksBar.className = 'watchlist-links-bar';
      linksBar.append(dilutionLink, finvizLink, yahooLink, quantLink);
      const drawEstimatedBars = (bars, calibration, chart) => {
        const calibratedLayout = Number.isFinite(calibration?.width) && Number.isFinite(calibration?.height)
          && calibration.width >= 200 && calibration.width <= 10000 && calibration.height >= 200 && calibration.height <= 10000
          && Number.isFinite(calibration?.priceTopY) && Number.isFinite(calibration?.priceBottomY)
          && Number.isFinite(calibration?.volumeTopY) && Number.isFinite(calibration?.volumeBottomY)
          && calibration.priceTopY < calibration.priceBottomY && calibration.priceBottomY < calibration.volumeTopY
          && calibration.volumeTopY < calibration.volumeBottomY && calibration.volumeBottomY < calibration.height;
        chart.width = calibratedLayout ? calibration.width : 1200;
        chart.height = calibratedLayout ? calibration.height : 620;
        const ctx = chart.getContext('2d');
        const width = chart.width, height = chart.height;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = '#0d1421'; ctx.fillRect(0, 0, width, height);
        const values = bars.flatMap(bar => [Number(bar.high), Number(bar.low)]).filter(Number.isFinite);
        const calibratedPrices = Number.isFinite(calibration?.priceTop) && Number.isFinite(calibration?.priceBottom) && calibration.priceTop > calibration.priceBottom;
        const observedHigh = Math.max(...values), observedLow = Math.min(...values);
        const padding = Math.max((observedHigh - observedLow) * 0.07, observedHigh * 0.005);
        const high = calibratedPrices ? calibration.priceTop : observedHigh + padding;
        const low = calibratedPrices ? calibration.priceBottom : Math.max(observedLow * 0.01, observedLow - padding);
        const span = high - low || 1;
        const volume = Number.isFinite(calibration?.volumeTop) && calibration.volumeTop > 0
          ? calibration.volumeTop : Math.max(1, ...bars.map(bar => Number(bar.volume) || 0));
        const left = calibratedLayout ? 0 : 58, right = calibratedLayout ? width - 53 : width - 12;
        const top = calibratedLayout ? calibration.priceTopY : 18, bottom = calibratedLayout ? calibration.priceBottomY : 590;
        const volTop = calibratedLayout ? calibration.volumeTopY : 500, volBottom = calibratedLayout ? calibration.volumeBottomY : 592;
        const minute = value => { const [hour, part] = value.split(':').map(Number); return hour * 60 + part; };
        const calibratedTime = Number.isFinite(calibration?.firstX) && Number.isFinite(calibration?.firstMinute)
          && Number.isFinite(calibration?.pixelsPerMinute) && calibration.pixelsPerMinute > 0
          && Number.isFinite(calibration?.width);
        const firstMinute = calibratedTime ? calibration.firstMinute - calibration.firstX / calibration.pixelsPerMinute : minute(bars[0].time);
        const minuteCount = calibratedTime ? (calibration.width - 53) / calibration.pixelsPerMinute
          : Math.max(1, minute(bars[bars.length - 1].time) - firstMinute + 1);
        const x = index => left + (minute(bars[index].time) - firstMinute + (calibratedTime ? 0 : .5)) * (right - left) / minuteCount;
        const y = price => bottom - (price - low) / span * (bottom - top);
        chart.priceScale = { low, high, top, bottom, height };
        {
          ctx.fillStyle = '#b9c6d6'; ctx.font = '12px sans-serif';
          ctx.fillText(high.toFixed(2), 4, top + 5);
          ctx.fillText(low.toFixed(2), 4, bottom);
          ctx.fillText(bars[0].time, left, height - 8);
          ctx.textAlign = 'right'; ctx.fillText(bars[bars.length - 1].time, right, height - 8); ctx.textAlign = 'left';
        }
        bars.forEach((bar, index) => {
          const open = Number(bar.open), close = Number(bar.close);
          const color = close >= open ? '#29d17e' : '#f05b62';
          ctx.strokeStyle = color; ctx.fillStyle = color;
          ctx.beginPath(); ctx.moveTo(x(index), y(Number(bar.high))); ctx.lineTo(x(index), y(Number(bar.low))); ctx.stroke();
          const candleWidth = Math.max(1, Math.min(7, (right - left) / minuteCount * .65));
          ctx.fillRect(x(index) - candleWidth / 2, Math.min(y(open), y(close)), candleWidth, Math.max(1, Math.abs(y(open) - y(close))));
        });
        {
          for (const level of (Array.isArray(liveLevels[entry.ticker]) ? liveLevels[entry.ticker] : [])) {
            if (!Number.isFinite(level) || level < low || level > high) continue;
            const currentPrice = Number(lastBars[lastBars.length - 1]?.close);
            const levelColor = Number.isFinite(currentPrice) && currentPrice > 0
              ? level > currentPrice ? '#42d99a' : level < currentPrice ? '#ff7185' : '#ffc857'
              : '#ffc857';
            ctx.strokeStyle = levelColor; ctx.setLineDash([6, 4]); ctx.beginPath();
            ctx.moveTo(left, y(level)); ctx.lineTo(right, y(level)); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = levelColor; ctx.fillText(level.toFixed(4), left + 4, y(level) - 4);
          }
          if (Number.isFinite(chart.hoverY) && chart.hoverY >= top && chart.hoverY <= bottom) {
            const price = low + (bottom - chart.hoverY) / (bottom - top) * (high - low);
            ctx.strokeStyle = '#a6d1ff'; ctx.setLineDash([4, 4]); ctx.beginPath();
            ctx.moveTo(left, chart.hoverY); ctx.lineTo(right, chart.hoverY); ctx.stroke(); ctx.setLineDash([]);
            const label = price.toFixed(4);
            ctx.font = 'bold 13px sans-serif';
            const labelWidth = ctx.measureText(label).width + 12;
            const labelY = Math.max(top, Math.min(bottom - 20, chart.hoverY - 10));
            ctx.fillStyle = '#31577d'; ctx.fillRect(right - labelWidth, labelY, labelWidth, 20);
            ctx.fillStyle = '#fff'; ctx.fillText(label, right - labelWidth + 6, labelY + 14);
          }
        }
      };
      const alpacaButton = document.createElement('button');
      alpacaButton.type = 'button';
      alpacaButton.className = 'watchlist-capture-action';
      alpacaButton.textContent = 'IEX';
      alpacaButton.title = 'Activar seguimiento en vivo con Alpaca IEX';
      alpacaButton.setAttribute('aria-pressed', 'false');
      alpacaButton.disabled = !localService;
      const alpacaPanel = document.createElement('div');
      alpacaPanel.className = 'watchlist-live-panel';
      alpacaPanel.hidden = true;
      const alpacaStatus = document.createElement('p');
      alpacaStatus.setAttribute('role', 'status');
      const alpacaChart = document.createElement('canvas');
      alpacaChart.style.maxWidth = '100%';
      alpacaChart.setAttribute('aria-label', `Velas IEX de hoy para ${entry.ticker}. Haz clic para a\u00f1adir un nivel.`);
      const levelList = document.createElement('div');
      levelList.className = 'watchlist-live-levels';
      const minimizeLive = document.createElement('button');
      minimizeLive.type = 'button';
      minimizeLive.className = 'watchlist-live-minimize';
      minimizeLive.textContent = 'Minimizar gr\u00e1fico';
      minimizeLive.hidden = true;
      minimizeLive.setAttribute('aria-expanded', 'true');
      const liveContent = document.createElement('div');
      liveContent.append(alpacaStatus, alpacaChart, levelList);
      alpacaPanel.append(liveContent);
      minimizeLive.addEventListener('click', () => {
        liveContent.hidden = !liveContent.hidden;
        minimizeLive.textContent = liveContent.hidden ? 'Mostrar gr\u00e1fico' : 'Minimizar gr\u00e1fico';
        minimizeLive.setAttribute('aria-expanded', String(!liveContent.hidden));
      });
      let alpacaTimer = null;
      let alpacaRequest = 0;
      let previousPrice = null;
      let lastBars = [];
      let lastDate = null;
      let windowSize = null;
      let windowStart = 0;
      let followLatest = true;
      let drag = null;
      let dragged = false;
      function drawLiveChart() {
        if (!lastBars.length) return;
        const count = Math.min(lastBars.length, windowSize || lastBars.length);
        windowStart = followLatest ? lastBars.length - count : Math.max(0, Math.min(windowStart, lastBars.length - count));
        drawEstimatedBars(lastBars.slice(windowStart, windowStart + count), null, alpacaChart);
      }
      function zoomLive(factor, anchor = 0.5) {
        if (!lastBars.length) return;
        const count = Math.min(lastBars.length, windowSize || lastBars.length);
        const next = Math.min(lastBars.length, Math.max(Math.min(5, lastBars.length), Math.round(count * factor)));
        windowStart = Math.max(0, Math.min(lastBars.length - next, Math.round(windowStart + anchor * (count - next))));
        windowSize = next === lastBars.length ? null : next;
        followLatest = windowStart + next >= lastBars.length;
        drawLiveChart();
      }
      alpacaChart.addEventListener('wheel', event => {
        if (!lastBars.length) return;
        event.preventDefault();
        const bounds = alpacaChart.getBoundingClientRect();
        const anchor = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
        zoomLive(event.deltaY < 0 ? 0.7 : 1.4, anchor);
      }, { passive: false });
      alpacaChart.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !lastBars.length) return;
        dragged = false;
        drag = { x: event.clientX, start: windowStart, count: Math.min(lastBars.length, windowSize || lastBars.length) };
        alpacaChart.setPointerCapture(event.pointerId);
      });
      const levels = () => Array.isArray(liveLevels[entry.ticker]) ? liveLevels[entry.ticker].filter(value => Number.isFinite(value) && value > 0) : [];
      const updateAlert = () => {
        const alert = liveAlerts.get(entry.ticker);
        const message = alert?.message;
        expand.setAttribute('aria-label', message ? `${message} Pulsa para reconocer la alerta` : `Ver estad\u00edsticas de ${entry.ticker}`);
        row.classList.toggle('watchlist-price-alert', !!message);
        linksRow.classList.toggle('watchlist-price-alert', !!message);
        for (const target of [row, linksRow]) {
          target.classList.toggle('watchlist-alert-up', alert?.direction === 'up');
          target.classList.toggle('watchlist-alert-down', alert?.direction === 'down');
        }
        expand.classList.toggle('watchlist-price-alert-button', !!message);
      };
      updateAlert();
      const drawLiveLevels = () => {
        levelList.replaceChildren();
        levels().sort((a, b) => a - b).forEach(level => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = `${level} USD`;
          const currentPrice = Number(lastBars[lastBars.length - 1]?.close);
          const position = Number.isFinite(currentPrice) && currentPrice > 0
            ? level > currentPrice ? 'above' : level < currentPrice ? 'below' : '' : '';
          if (position) button.classList.add(`watchlist-level-${position}`);
          const positionLabel = position === 'above' ? ' por encima del precio' : position === 'below' ? ' por debajo del precio' : '';
          button.setAttribute('aria-label', `Eliminar nivel ${level} USD de ${entry.ticker}${positionLabel}`);
          button.addEventListener('click', () => {
            liveLevels[entry.ticker] = levels().filter(value => value !== level);
            saveLiveLevels(); drawLiveLevels();
          });
          levelList.append(button);
        });
        if (lastBars.length) drawLiveChart();
      };
      const addLevel = value => {
        const level = Number(value);
        if (!Number.isFinite(level) || level <= 0) return;
        liveLevels[entry.ticker] = [...new Set([...levels(), level])];
        saveLiveLevels(); drawLiveLevels();
      };
      alpacaChart.addEventListener('pointermove', event => {
        const bounds = alpacaChart.getBoundingClientRect();
        if (!bounds.height || !lastBars.length) return;
        if (drag && Math.abs(event.clientX - drag.x) > 3) dragged = true;
        if (drag && dragged) {
          windowStart = Math.max(0, Math.min(lastBars.length - drag.count, Math.round(drag.start - (event.clientX - drag.x) / bounds.width * drag.count)));
          followLatest = windowStart + drag.count >= lastBars.length;
        }
        alpacaChart.hoverY = (event.clientY - bounds.top) * alpacaChart.height / bounds.height;
        drawLiveChart();
      });
      alpacaChart.addEventListener('pointerleave', () => {
        alpacaChart.hoverY = null;
        if (lastBars.length) drawLiveChart();
      });
      alpacaChart.addEventListener('pointerup', () => { drag = null; });
      alpacaChart.addEventListener('pointercancel', () => { drag = null; dragged = false; });
      alpacaChart.addEventListener('click', event => {
        if (dragged) { dragged = false; return; }
        const scale = alpacaChart.priceScale;
        if (!scale) return;
        const bounds = alpacaChart.getBoundingClientRect();
        const y = (event.clientY - bounds.top) * scale.height / bounds.height;
        if (y < scale.top || y > scale.bottom) return;
        addLevel(Number((scale.low + (scale.bottom - y) / (scale.bottom - scale.top) * (scale.high - scale.low)).toFixed(4)));
      });
      drawLiveLevels();
      async function refreshAlpaca() {
        const request = ++alpacaRequest;
        try {
          const response = await fetch(`/api/alpaca-session?ticker=${encodeURIComponent(entry.ticker)}`, { cache: 'no-store', headers: { 'X-Track-Local': '1' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Datos no disponibles');
          if (alpacaPanel.hidden || !alpacaPanel.isConnected || request !== alpacaRequest) return;
          if (!Array.isArray(result.bars)) throw new Error('Respuesta de precios inv\u00e1lida');
          if (lastDate !== result.date) { previousPrice = null; lastDate = result.date; windowSize = null; followLatest = true; }
          lastBars = result.bars;
          alpacaChart.hidden = !lastBars.length;
          if (lastBars.length) {
            const price = Number(lastBars[lastBars.length - 1].close);
            if (Number.isFinite(price) && price > 0) {
              const pending = liveAlerts.get(entry.ticker)?.levels || [];
              const crossed = previousPrice === null ? [] : levels().filter(level => !pending.includes(level) &&
                ((previousPrice < level && price >= level) || (previousPrice > level && price <= level)));
              if (crossed.length) {
                const triggered = [...new Set([...pending, ...crossed])];
                const direction = price > previousPrice ? 'up' : 'down';
                const priorDirection = liveAlerts.get(entry.ticker)?.direction;
                liveAlerts.set(entry.ticker, { levels: triggered, direction: priorDirection && priorDirection !== direction ? 'mixed' : direction, message: `${entry.ticker}: cruce de ${triggered.join(', ')} USD (\u00faltimo ${price} USD).` });
                updateAlert();
                playLiveAlert(entry.ticker);
              }
              previousPrice = price;
            }
            drawLiveLevels();
          }
          alpacaStatus.textContent = lastBars.length ? '' : 'Sin velas disponibles para hoy.';
        } catch (error) {
          if (!alpacaPanel.hidden && request === alpacaRequest) alpacaStatus.textContent = `Alpaca IEX: ${error.message}. Reintentando; los cruces pueden no detectarse.`;
        }
        if (!alpacaPanel.hidden && alpacaPanel.isConnected && request === alpacaRequest) alpacaTimer = setTimeout(refreshAlpaca, 5000);
      }
      alpacaButton.addEventListener('click', () => {
        if (alpacaPanel.hidden) enableLiveAudio();
        alpacaPanel.hidden = !alpacaPanel.hidden;
        alpacaButton.setAttribute('aria-pressed', String(!alpacaPanel.hidden));
        alpacaButton.classList.toggle('is-live', !alpacaPanel.hidden);
        minimizeLive.hidden = alpacaPanel.hidden;
        clearTimeout(alpacaTimer);
        alpacaRequest++;
        previousPrice = null;
        if (!alpacaPanel.hidden) { alpacaStatus.textContent = 'Consultando Alpaca IEX...'; refreshAlpaca(); }
      });
      linksBar.append(alpacaButton, minimizeLive);
      linksCell.append(linksBar, alpacaPanel);
      linksRow.append(tickerSpacer, linksCell);
      body.append(linksRow);
      const similar = previousSimilarityPanels.get(entry.ticker) || createWatchlistSimilarPanel(entry, {
        columnCount: fields.length + 2,
        getSettings: () => similaritySettings,
        getSource: () => dataset,
        getRecords: getSimilarityRecords,
        onLayout: () => requestAnimationFrame(fitRows)
      });
      similarityPanels.set(entry.ticker, similar);
      const detailRow = document.createElement('tr');
      detailRow.className = 'watchlist-trade-details';
      detailRow.id = `watchlist-trades-${index}`;
      detailRow.hidden = true;
      const detailCell = document.createElement('td');
      detailCell.colSpan = fields.length + 2;
      detailRow.append(detailCell);
      body.append(detailRow);
      const separator = document.createElement('tr');
      separator.className = 'watchlist-ticker-separator';
      separator.setAttribute('aria-hidden', 'true');
      const separatorCell = document.createElement('td');
      separatorCell.colSpan = fields.length + 2;
      separator.append(separatorCell);
      body.append(separator);
      expand.setAttribute('aria-controls', detailRow.id);
      const acknowledgeAlert = () => {
        const alert = liveAlerts.get(entry.ticker);
        if (alert) {
          liveLevels[entry.ticker] = levels().filter(level => !alert.levels.includes(level));
          saveLiveLevels();
          liveAlerts.delete(entry.ticker);
          updateAlert();
          drawLiveLevels();
        }
      };
      row.addEventListener('click', acknowledgeAlert);
      linksRow.addEventListener('click', acknowledgeAlert);
      expand.addEventListener('click', () => {
        const opening = detailRow.hidden;
        detailRow.hidden = !opening;
        expand.setAttribute('aria-expanded', String(opening));
        if (opening) {
          const item = tradeDetails.get(entry.ticker);
          if (item) {
            const restoreToken = {};
            item.studyRestoreRequest = restoreToken;
            const restoreStudy = async () => {
              const panel = item.cell.querySelector('.watchlist-study-panel');
              if (!panel || !detailRow.isConnected || detailRow.hidden || item.studyRestoreRequest !== restoreToken) return;
              let selected = studySelections[entry.ticker];
              if (!selected) {
                await checkPriceStudyStatus(panel, entry.ticker);
                if (item.studyRestoreRequest !== restoreToken || detailRow.hidden) return;
                if (panel.studyDataStatus === 'current') selected = 'movements';
              }
              if (!selected) return;
              const control = [...item.cell.querySelectorAll('.watchlist-study-button')].find(button => button.dataset.study === selected);
              if (control && (panel.hidden || panel.dataset.kind !== selected)) control.click();
            };
            restoreStudy().catch(() => {});
          }
          const finishLoading = beginWatchlistLoading(expand);
          requestAnimationFrame(() => setTimeout(() => {
            if (!expand.isConnected || detailRow.hidden) { finishLoading(); return; }
            try {
              updateWatchlistTradeStats(entry.ticker);
              const item = tradeDetails.get(entry.ticker);
              const requests = [watchlistSpikeRequest, watchlistPriceIndexRequest, item?.preparedPromise].filter(Boolean);
              if (!requests.length) finishLoading.progress(1);
              let completed = 0;
              for (const request of requests) Promise.resolve(request).finally(() => {
                completed++;
                finishLoading.progress(completed / requests.length);
              }).catch(() => {});
              Promise.allSettled(requests).finally(finishLoading);
            } catch (error) {
              finishLoading();
              console.error('Watchlist ticker:', error);
            }
          }, 0));
        }
        requestAnimationFrame(fitRows);
      });
      tradeDetails.set(entry.ticker, { row: detailRow, cell: detailCell, button: expand, index, signature: '' });
    });
    updateWatchlistTradeStats();
    sortWatchlistRows();
    requestAnimationFrame(fitRows);
  }

  updateWatchlistTradeStats = (onlyTicker = null) => {
    if (dataset && watchlistSpikeSource !== dataset && !watchlistSpikeRequest && typeof fetchSpikeIndex === 'function') {
      const source = dataset;
      watchlistSpikeSource = source;
      watchlistSpikeEvents = [];
      watchlistSpikeRequest = fetchSpikeIndex(source).then(index => {
        if (dataset === source && index) watchlistSpikeEvents = index.events;
      }).catch(() => {}).finally(() => {
        watchlistSpikeRequest = null;
        if (dataset === source) updateWatchlistTradeStats();
      });
    }
    if (!watchlistPriceIndexLoaded && !watchlistPriceIndexRequest) {
      watchlistPriceIndexRequest = fetchPriceFile('data/prices/index.json').then(index => {
        watchlistPriceIndex = index;
      }).catch(() => {}).finally(() => {
        watchlistPriceIndexRequest = null;
        watchlistPriceIndexLoaded = true;
        updateWatchlistTradeStats();
      });
    }
    const options = countryOptions();
    for (const { control, entry } of countryControls) populateOptions(control, options, entry.country);
    for (const item of similarityPanels.values()) item.refresh();
    for (const [ticker, item] of tradeDetails) {
      if (onlyTicker && ticker !== onlyTicker) continue;
      const history = dataset && typeof indexedTickerTrades === 'function' ? indexedTickerTrades(ticker, dataset) : (dataset?.trades || []).filter(trade => trade.symbol.toUpperCase() === ticker.toUpperCase());
      const tickerSpikes = watchlistSpikeSource === dataset ? watchlistSpikeEvents.filter(event => event.ticker === ticker) : [];
      item.button.hidden = false;
      if (item.preparedDataset !== dataset) {
        item.preparedDataset = dataset;
        item.preparedRequested = false;
        item.prepared = null;
      }
      if (history.length && !item.row.hidden && !item.preparedRequested && typeof fetchGenerated === 'function') {
        item.preparedRequested = true;
        const originalDataset = dataset;
        item.preparedPromise = fetchGenerated(`tickers/${ticker}.json`).then(prepared => {
          if (dataset !== originalDataset || tradeDetails.get(ticker) !== item) return;
          if (prepared?.schemaVersion === 1 && prepared.symbol === ticker && typeof queryTradeIndex !== 'undefined' && queryTradeIndex?.tickerSignatures?.[ticker] === prepared.tradeSignature) item.prepared = prepared;
          if (!item.row.hidden) updateWatchlistTradeStats(ticker);
        }).finally(() => { item.preparedPromise = null; });
      }
      const rows = displayPnlRows(history);
      const preparedStats = typeof queryTradeIndex !== 'undefined' && queryTradeIndex && item.prepared
        ? (pnlDisplayUnit === 'r' ? item.prepared.statisticsR : item.prepared.statistics) : null;
      const usePrepared = preparedStats && preparedStats.trades === rows.length && item.prepared.tradeIds.length === history.length;
      const stats = usePrepared || !rows.length ? null : statistics(rows);
      const values = [
        ['Trades', String(history.length)],
        ['PnL', signed(usePrepared ? preparedStats.pnl : stats?.pnl ?? 0)],
        ['Win rate', pct(usePrepared ? preparedStats.wins : stats?.wins.length ?? 0, rows.length)],
        ['Profit factor', usePrepared ? preparedStats.profitFactorUnbounded ? '\u221e' : num(preparedStats.profitFactor) : stats?.pf === Infinity ? '\u221e' : num(stats?.pf ?? 0)],
        ['PnL medio', money(usePrepared ? preparedStats.meanPnl ?? 0 : stats?.expectancy ?? 0)],
        ['Mejor trade', rows.length ? signed(usePrepared ? preparedStats.bestPnl : Math.max(...stats.values)) : '\u2014'],
        ['Peor trade', rows.length ? signed(usePrepared ? preparedStats.worstPnl : Math.min(...stats.values)) : '\u2014']
      ];
      const missing = history.length - rows.length;

      const latestDate = history.length ? history.map(trade => tradePriceDate(trade)).sort().at(-1) : null;
      const latest = history.filter(trade => tradePriceDate(trade) === latestDate).sort((a, b) => Date.parse(a.opened) - Date.parse(b.opened));
      const lastRecord = latest.length ? getSimilarityRecords().find(record => record.trade.id === latest.at(-1).id) : null;
      const country = incorporationCountry(dataset?.tickerProfiles?.[ticker]) || 'Sin confirmar';
      const historicalFloat = lastRecord?.float;
      const marketCap = lastRecord?.marketCap;
      const formatMillions = value => Number.isFinite(value) ? `${num(value / 1e6, 2)} M` : 'Sin dato revisado';
      const referenceValues = [['País de incorporación', country], ['Float histórico', formatMillions(historicalFloat?.value)], ['Capitalización estimada', formatMillions(marketCap?.value)]];
      const tradeDates = [...new Set(history.map(tradePriceDate))].sort().reverse();
      const spikeDates = [...new Set(tickerSpikes.map(event => event.date))].sort().reverse();
      const markupValues = entries => entries.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('');
      const spikeValue = (value, formatter) => Number.isFinite(value) ? formatter(value) : '—';
      const spikeHeaders = [
        ['Fecha', 'Fecha del evento en Nueva York. S indica que no hay un trade asociado ese día.'],
        ['Sesión', 'Sesión del mercado indicada en el registro del spike.'],
        ['Gap %', 'Variación porcentual de apertura respecto al cierre previo, según el registro fuente.'],
        ['Spike %', 'Porcentaje de subida del spike indicado en el registro fuente.'],
        ['Cambio cierre %', 'Variación porcentual al cierre indicada en el registro fuente.'],
        ['Cierre previo', 'Precio de cierre anterior indicado en el registro, en USD.'],
        ['Open', 'Precio de apertura indicado en el registro, en USD.'],
        ['High', 'Precio máximo indicado en el registro, en USD.'],
        ['Close', 'Precio de cierre indicado en el registro, en USD.'],
        ['Volumen', 'Volumen de acciones indicado en el registro fuente.'],
        ['Capitalización', 'Capitalización de mercado indicada en el registro fuente, en USD; no está verificada independientemente.'],
        ['Public float · USD', 'Valor monetario del public float indicado en el registro fuente, en USD; no es un número de acciones.'],
        ['Acciones en circulación', 'Número de acciones en circulación indicado en el registro fuente; no está verificado independientemente.']
      ];
      const spikeRows = tickerSpikes.slice().sort((a, b) => b.date.localeCompare(a.date)).map(event => {
        const dateLabel = event.date.split('-').reverse().join('/') + (event.tradeIds.length ? '' : ' S');
        const values = [
          dateLabel, event.session,
          spikeValue(event.gapPercentage, value => `${num(value, 2)}%`),
          spikeValue(event.spikePercentage, value => `${num(value, 2)}%`),
          spikeValue(event.closePercentage, value => `${num(value, 2)}%`),
          spikeValue(event.previousClose, usdMoney), spikeValue(event.open, usdMoney),
          spikeValue(event.high, usdMoney), spikeValue(event.close, usdMoney),
          Number.isFinite(event.volume) ? integerFormat.format(event.volume) : '—',
          spikeValue(event.marketCapSourceUsd, usdMoney), spikeValue(event.publicFloatUsd, usdMoney),
          spikeValue(event.sharesOutstanding, value => integerFormat.format(value))
        ];
        return `<tr>${values.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`;
      }).join('');
      const spikeMarkup = tickerSpikes.length ? `<details class="watchlist-spikes"><summary aria-label="Mostrar u ocultar la tabla de spikes"><span class="watchlist-spike-open-icon" aria-hidden="true">▼</span><span class="watchlist-spike-closed-icon" aria-hidden="true">▶</span><span class="watchlist-spike-collapsed-label">Spikes</span></summary><div class="watchlist-spike-table-wrap"><table class="watchlist-spike-table" data-default-sort-column="3" data-default-sort-direction="descending"><thead><tr>${spikeHeaders.map(([header, description]) => `<th title="${esc(description)}">${esc(header)}</th>`).join('')}</tr></thead><tbody>${spikeRows}</tbody></table></div></details>` : '';
      const sessionDates = [...new Set([...tradeDates, ...spikeDates])];
      const sessions = sessionDates.map(date => ({ date, spike: spikeDates.includes(date) && !tradeDates.includes(date) }))
        .sort((a, b) => b.date.localeCompare(a.date));
      const sessionButtons = sessions.map((session, index) => `<button type="button" class="watchlist-session-button secondary" data-session-index="${index}" aria-pressed="false" disabled>${esc(session.date.split('-').reverse().join('/') + (session.spike ? ' S' : ''))}</button>`).join('');
      const sessionCharts = sessions.map((session, index) => `<div class="watchlist-session-chart" data-session-index="${index}" hidden>${calendarPriceMarkup(`watchlist-${item.index}-${index}`)}</div>`).join('');
      const sessionsMarkup = `<div class="watchlist-session-buttons" role="group" aria-label="Gráficos por sesión">${sessionButtons}</div><div class="watchlist-study-buttons" role="group" aria-label="Estudios del ticker">${sessions.length ? '<span class="watchlist-study-state" role="status">Comprobando...</span><button type="button" class="secondary watchlist-study-button" data-study="movements" aria-pressed="false">Movimientos</button><button type="button" class="secondary watchlist-study-button" data-study="mean" aria-pressed="false">Media</button><button type="button" class="secondary watchlist-study-button" data-study="median" aria-pressed="false">Mediana</button>' : ''}<button type="button" class="secondary watchlist-study-button" data-study="context" aria-pressed="false">Contexto</button>${sessions.length ? '<button type="button" class="secondary watchlist-study-button" data-study="volume" aria-pressed="false">Perfil de volumen</button>' : ''}<button type="button" class="secondary watchlist-study-button" data-study="reversion" aria-pressed="false" ${''}>Reversi\u00f3n a la media</button><button type="button" class="secondary watchlist-study-button" data-study="dilution" aria-pressed="false">Fundamentales</button></div><div class="watchlist-session-charts">${sessionCharts}</div><div class="watchlist-study-panel" hidden></div>`;
      const referenceNote = `Referencias hist\u00f3ricas de la sesi\u00f3n ${latestDate}.${historicalFloat ? ` Float: ${historicalFloat.asOf}.` : ''}${marketCap ? ' Capitalizaci\u00f3n calculada para la entrada.' : ''}`;
      const historyMarkup = history.length ? `<dl class="watchlist-history-stats" title="${esc(referenceNote)}">${markupValues(referenceValues)}</dl><dl class="watchlist-history-stats watchlist-trade-stats">${markupValues(values)}</dl>${missing ? `<p class="watchlist-history-label">${missing} trades sin R excluidos de los resultados.</p>` : ''}` : '';
      const html = `${historyMarkup}${spikeMarkup}<div class="watchlist-similar-host"></div>${sessionsMarkup}`;
      if (item.signature !== html) {
        item.cell.innerHTML = html;
        item.cell.querySelector('.watchlist-similar-host').append(similarityPanels.get(ticker).disclosure);
        const spikes = item.cell.querySelector('.watchlist-spikes');
        if (spikes) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'watchlist-spike-columns';
          button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"></circle><path d="m15 15 5 5"></path></svg>';
          const updateColumns = () => {
            spikes.classList.toggle('show-all-columns', !!item.showAllSpikeColumns);
            button.setAttribute('aria-pressed', String(!!item.showAllSpikeColumns));
            button.setAttribute('aria-label', item.showAllSpikeColumns ? 'Mostrar columnas principales' : 'Mostrar todas las columnas');
            button.title = button.getAttribute('aria-label');
          };
          button.addEventListener('click', () => {
            item.showAllSpikeColumns = !item.showAllSpikeColumns;
            updateColumns();
          });
          spikes.insertBefore(button, spikes.querySelector('.watchlist-spike-table-wrap'));
          updateColumns();
        }
        item.signature = html;
      }
      const studyPanel = item.cell.querySelector('.watchlist-study-panel');
      if (studyPanel && !studyPanel.studyInitialized) {
        studyPanel.studyInitialized = true;
        studyPanel.dataset.ticker = ticker;
        checkPriceStudyStatus(studyPanel, ticker);
        studyPanel.addEventListener('wheel', event => {
          const svg = event.target.closest?.('.watchlist-context-chart');
          const navigation = studyPanel.contextNavigation;
          if (!svg || !navigation || !event.deltaY) return;
          const bounds = svg.getBoundingClientRect();
          const chartX = (event.clientX - bounds.left) * navigation.width / bounds.width;
          if (chartX < navigation.left || chartX > navigation.right) return;
          event.preventDefault();
          const fraction = (chartX - navigation.left) / (navigation.right - navigation.left);
          const currentRange = navigation.end - navigation.start;
          const nextRange = Math.max(navigation.minRange, Math.min(navigation.fullRange, currentRange * (event.deltaY < 0 ? .8 : 1.25)));
          const anchor = navigation.start + fraction * currentRange;
          navigation.start = Math.max(0, Math.min(navigation.fullRange - nextRange, anchor - fraction * nextRange));
          navigation.end = navigation.start + nextRange;
          navigation.render();
        }, { passive: false });
        studyPanel.addEventListener('pointerdown', event => {
          const svg = event.target.closest?.('.watchlist-context-chart');
          const navigation = studyPanel.contextNavigation;
          if (!svg || !navigation || event.button !== 0) return;
          const bounds = svg.getBoundingClientRect();
          const chartX = (event.clientX - bounds.left) * navigation.width / bounds.width;
          if (chartX < navigation.left || chartX > navigation.right) return;
          navigation.drag = { pointerId: event.pointerId, x: event.clientX, start: navigation.start, end: navigation.end,
            plotWidth: bounds.width * (navigation.right - navigation.left) / navigation.width };
          studyPanel.setPointerCapture(event.pointerId);
          event.preventDefault();
        });
        studyPanel.addEventListener('pointermove', event => {
          const navigation = studyPanel.contextNavigation, drag = navigation?.drag;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const range = drag.end - drag.start;
          const shift = -(event.clientX - drag.x) / drag.plotWidth * range;
          navigation.start = Math.max(0, Math.min(navigation.fullRange - range, drag.start + shift));
          navigation.end = navigation.start + range;
          navigation.render();
        });
        const stopContextDrag = event => {
          const navigation = studyPanel.contextNavigation;
          if (navigation?.drag?.pointerId === event.pointerId) navigation.drag = null;
        };
        studyPanel.addEventListener('pointerup', stopContextDrag);
        studyPanel.addEventListener('pointercancel', stopContextDrag);
        item.cell.querySelectorAll('.watchlist-study-button').forEach(button => button.addEventListener('click', () => {
          const opening = !!studyPanel.reversionSessionRequested || (studyPanel.hidden && !studyPanel.reversionLoading) || studyPanel.dataset.kind !== button.dataset.study;
          saveStudySelection(ticker, button.dataset.study);
          studyPanel.reversionSessionRequested = false;
          studyPanel.studyRequest = null;
          studyPanel.reversionLoading = false;
          const selectedChart = item.cell.querySelector('.watchlist-session-chart:not([hidden])');
          const keepChart = opening && button.dataset.study === 'reversion' && selectedChart;
          item.cell.querySelectorAll('.watchlist-session-chart .calendar-ticker-price').forEach(panel => {
            panel.reversionActive = false;
            panel.reversionResult = null;
            panel.redrawReversion?.();
          });
          studyPanel.style.minHeight = '';
          if (!keepChart && !(button.dataset.study === 'reversion' && selectedChart)) {
            item.cell.querySelectorAll('.watchlist-session-chart').forEach(chart => { chart.hidden = true; });
            item.cell.querySelectorAll('.watchlist-session-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          }
          item.cell.querySelectorAll('.watchlist-study-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          studyPanel.hidden = !opening;
          studyPanel.dataset.kind = button.dataset.study;
          button.setAttribute('aria-pressed', String(opening));
          if (opening && button.dataset.study === 'reversion') {
            studyPanel.hidden = true;
            studyPanel.reversionLoading = true;
            const loadingToken = {};
            studyPanel.studyRequest = loadingToken;
            const finishLoading = beginWatchlistLoading(button);
            const loadReversion = async (date = null, sourceId = null, chartPanel = null) => {
              const staging = document.createElement('div');
              let result = null;
              try {
                await showReversionStudy(staging, ticker, date, sourceId, value => { result = value; });
                if (studyPanel.studyRequest !== loadingToken) return;
                studyPanel.innerHTML = staging.innerHTML;
                studyPanel.hidden = false;
                studyPanel.reversionLoading = false;
                if (chartPanel) { chartPanel.reversionResult = result; chartPanel.redrawReversion?.(); }
              } finally { finishLoading(); }
            };
            if (keepChart) {
              const panel = selectedChart.querySelector('.calendar-ticker-price');
              panel.reversionActive = true;
              panel.reversionRefresh = (date, sourceId, pending) => {
                if (pending) { studyPanel.textContent = 'Correcciones pendientes de revisi\u00f3n; estudio no disponible.'; studyPanel.hidden = false; studyPanel.reversionLoading = false; finishLoading(); }
                else loadReversion(date, sourceId, panel);
              };
              if (panel.reversionData) panel.reversionRefresh(panel.reversionData.date, panel.reversionData.sourceId, panel.reversionData.pending);
              else if (panel.priceRequest) { /* Wait for chart data. */ } else { finishLoading(); studyPanel.reversionLoading = false; }
              panel.redrawReversion?.();
            } else loadReversion();
          } else if (opening && button.dataset.study === 'context') {
            const requestToken = {};
            studyPanel.studyRequest = requestToken;
            studyPanel.classList.remove('is-error');
            studyPanel.textContent = 'Cargando velas de 15 minutos de Alpaca…';
            getAlpacaContext(ticker)
              .then(data => {
                renderAlpacaContext(studyPanel, ticker, data, requestToken);
              })
              .catch(error => { if (studyPanel.studyRequest === requestToken && !studyPanel.hidden) { studyPanel.classList.add('is-error'); studyPanel.textContent = `No se pudo cargar el contexto de Alpaca: ${error.message}`; } });
          } else if (opening && button.dataset.study === 'dilution') {
            showDilution(studyPanel, ticker, localService);
          } else if (opening) showPriceStudy(studyPanel, ticker, button.dataset.study);
          else studyPanel.studyRequest = null;
        }));
        studyPanel.addEventListener('price-study-updated', () => {
          studyPanel.studyDataStatus = 'stale';
          checkPriceStudyStatus(studyPanel, ticker);
          if (!studyPanel.hidden && studyPanel.dataset.kind && !['reversion', 'context', 'dilution'].includes(studyPanel.dataset.kind)) showPriceStudy(studyPanel, ticker, studyPanel.dataset.kind);
        });
      }
      if (!item.row.hidden) item.cell.querySelectorAll('.watchlist-session-chart').forEach(container => {
        if (container.availabilityRequested) return;
        container.availabilityRequested = true;
        const index = Number(container.dataset.sessionIndex);
        const session = sessions[index];
        const panel = container.querySelector('.calendar-ticker-price');
        const button = item.cell.querySelector(`.watchlist-session-button[data-session-index="${index}"]`);
        const sessionDate = session.date;
        const sessionTrades = history.filter(trade => tradePriceDate(trade) === sessionDate);
        const sessionEvent = tickerSpikes.find(event => event.date === sessionDate) || null;
        const spikeEvent = session.spike ? sessionEvent : null;
        const converted = new Map(displayPnlRows(sessionTrades).map(trade => [trade.id, trade]));
        const chartTrades = sessionTrades.map(trade => converted.get(trade.id) || { ...trade, pnl: NaN });
        button.addEventListener('click', () => {
          const opening = container.hidden;
          const study = item.cell.querySelector('.watchlist-study-panel');
          const keepReversionStudy = opening && study && !study.hidden && study.dataset.kind === 'reversion';
          item.cell.querySelectorAll('.watchlist-session-chart .calendar-ticker-price').forEach(chartPanel => { chartPanel.reversionActive = false; chartPanel.redrawReversion?.(); });
          if (study && !keepReversionStudy) { study.hidden = true; study.studyRequest = null; study.reversionLoading = false; study.style.minHeight = ''; }
          item.cell.querySelectorAll('.watchlist-study-button').forEach(control => control.setAttribute('aria-pressed', String(keepReversionStudy && control.dataset.study === 'reversion')));
          item.cell.querySelectorAll('.watchlist-session-chart').forEach(chart => { chart.hidden = true; });
          item.cell.querySelectorAll('.watchlist-session-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          container.hidden = !opening;
          button.setAttribute('aria-pressed', String(opening));
          if (opening && !panel.priceRequest) renderWatchlistPriceChart(panel, chartTrades, spikeEvent, sessionEvent);
          if (keepReversionStudy) {
            study.reversionSessionRequested = true;
            item.cell.querySelector('.watchlist-study-button[data-study="reversion"]')?.click();
          }
        });
        fetchPriceFile('data/prices/index.json').then(indexData => {
          if (!container.isConnected) return;
          const sources = SpikeReviewCalendar.selectSources(indexData.tickers?.[ticker]?.[sessionDate]?.sources);
          const available = sources.some(source => source.barCount === undefined || source.barCount > 0);
          button.disabled = !available;
          if (!available) button.title = 'Sin datos de precios para esta sesión';
        }).catch(() => {
          if (!container.isConnected) return;
          button.disabled = false;
          button.title = 'No se ha podido comprobar la disponibilidad de precios';
        });
      });
    }
    requestAnimationFrame(fitRows);
  };

  document.getElementById('watchlist-add').disabled = !storageReadable;
  const clearDialog = document.getElementById('watchlist-clear-dialog');
  document.getElementById('watchlist-clear').addEventListener('click', () => clearDialog.showModal());
  document.getElementById('watchlist-clear-cancel').addEventListener('click', () => clearDialog.close());
  document.getElementById('watchlist-clear-confirm').addEventListener('click', async () => {
    clearDialog.close();
    const clearButton = document.getElementById('watchlist-clear');
    clearButton.disabled = true;
    body.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = true; });
    document.getElementById('watchlist-add').disabled = true;
    try {
      if (localService && !await window.trackFlushWatchlist()) throw new Error('No se pudieron guardar los cambios pendientes.');
      for (const entry of [...entries]) {
        if (localService) await localWatchlistRequest('POST', JSON.stringify({ action: 'remove', ticker: entry.ticker }));
        entries = entries.filter(item => item !== entry);
        if (typeof clearVolumeProfileState === 'function') clearVolumeProfileState(entry.ticker);
      }
      if (!localService) save();
      else status.textContent = '';
    } catch (error) {
      status.textContent = error.message || 'No se pudieron borrar todos los tickers.';
    }
    render();
  });
  document.getElementById('watchlist-add').addEventListener('click', () => {
    if (!storageReadable || entries.length >= maxTickers) return;
    form.hidden = false;
    symbolInput.focus();
  });
  document.getElementById('watchlist-cancel').addEventListener('click', () => {
    form.reset();
    symbolInput.setCustomValidity('');
    form.hidden = true;
    document.getElementById('watchlist-add').focus();
  });
  symbolInput.addEventListener('input', () => symbolInput.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!storageReadable || entries.length >= maxTickers) return;
    const ticker = symbolInput.value.trim().toUpperCase();
    if (!ticker || entries.some(entry => entry.ticker.toUpperCase() === ticker)) {
      symbolInput.setCustomValidity(ticker ? 'Este ticker ya está en la watchlist.' : 'Introduce un ticker.');
      symbolInput.reportValidity();
      return;
    }
    const savedEntry = detections.savedEntries[ticker];
    entries.push(savedEntry && savedEntry.ticker === ticker ? {...savedEntry, invalid: false} : { ticker });
    if (detections.pending.includes(ticker) || detections.discarded.includes(ticker)) {
      const savedEntries = {...detections.savedEntries};
      delete savedEntries[ticker];
      saveDetections({pending: detections.pending.filter(value => value !== ticker), discarded: detections.discarded.filter(value => value !== ticker), savedEntries});
      renderDetections();
    }
    save();
    render();
    getAlpacaContext(ticker).catch(() => {});
    form.reset();
    form.hidden = true;
    const addedRow = [...body.querySelectorAll('.watchlist-entry')].find(row => row.dataset.ticker === ticker);
    const historyButton = addedRow.querySelector('.watchlist-trades-toggle');
    if (!historyButton.hidden) historyButton.click();
    addedRow.querySelector('input').focus();
  });
  window.addEventListener('resize', fitRows);
  window.addEventListener('hashchange', () => requestAnimationFrame(fitRows));
  render();
  renderDetections();
  watchlistReadyForRegions = true;
  for (const item of regions) addDetectedTickers(item);
}
