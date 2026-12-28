'use strict';

const volumeProfileStatePrefix = 'track-volume-profile-state-v1:';
const pendingVolumeProfileStates = new Map();
const volumeProfileSaveTimers = new Map();

function volumeProfileStateKey(ticker) {
  return volumeProfileStatePrefix + String(ticker).toUpperCase();
}

function loadVolumeProfileState(ticker) {
  try {
    const key = volumeProfileStateKey(ticker);
    const state = pendingVolumeProfileStates.get(key) || JSON.parse(localStorage.getItem(key) || 'null');
    if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
    if (state.temporaryProfile && (!Array.isArray(state.temporaryProfile.levels) || !state.temporaryProfile.binCount)) return null;
    return state;
  } catch { return null; }
}

function flushVolumeProfileState(key) {
  const state = pendingVolumeProfileStates.get(key);
  if (!state) return true;
  try { localStorage.setItem(key, JSON.stringify(state)); } catch { return false; }
  pendingVolumeProfileStates.delete(key);
  const timer = volumeProfileSaveTimers.get(key);
  if (timer) clearTimeout(timer);
  volumeProfileSaveTimers.delete(key);
  return true;
}

function saveVolumeProfileState(ticker, state) {
  const key = volumeProfileStateKey(ticker);
  pendingVolumeProfileStates.set(key, state);
  const timer = volumeProfileSaveTimers.get(key);
  if (timer) clearTimeout(timer);
  volumeProfileSaveTimers.set(key, setTimeout(() => flushVolumeProfileState(key), 120));
}

function clearVolumeProfileState(ticker) {
  const key = volumeProfileStateKey(ticker);
  const timer = volumeProfileSaveTimers.get(key);
  if (timer) clearTimeout(timer);
  volumeProfileSaveTimers.delete(key);
  pendingVolumeProfileStates.delete(key);
  try { localStorage.removeItem(key); } catch {}
}

function pruneVolumeProfileStates(tickers) {
  const allowed = new Set(tickers.map(ticker => String(ticker).toUpperCase()));
  try {
    const stale = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(volumeProfileStatePrefix) && !allowed.has(key.slice(volumeProfileStatePrefix.length))) stale.push(key);
    }
    for (const key of stale) {
      const timer = volumeProfileSaveTimers.get(key);
      if (timer) clearTimeout(timer);
      volumeProfileSaveTimers.delete(key);
      pendingVolumeProfileStates.delete(key);
      localStorage.removeItem(key);
    }
  } catch {}
}

window.addEventListener('beforeunload', () => {
  for (const key of pendingVolumeProfileStates.keys()) flushVolumeProfileState(key);
});
window.addEventListener('pagehide', () => {
  for (const key of pendingVolumeProfileStates.keys()) flushVolumeProfileState(key);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  for (const key of pendingVolumeProfileStates.keys()) flushVolumeProfileState(key);
});

function studyVerticalTransform(originalLow, originalHigh, low, high, top, bottom) {
  const scale = (originalHigh - originalLow) / (high - low);
  const offset = top + (high - originalHigh) * (bottom - top) / (high - low) - scale * top;
  return { scale, offset };
}

function enableMovementSelection(svg, buttons) {
  let press = null;
  const moved = event => Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4;
  svg.addEventListener('pointerdown', event => {
    press = null;
    if (event.button !== 0 || !event.isPrimary) return;
    const series = event.target.closest('[data-movement-series]');
    if (!series) return;
    press = {id: event.pointerId, x: event.clientX, y: event.clientY, index: series.dataset.movementSeries};
  });
  svg.addEventListener('pointermove', event => {
    if (press?.id === event.pointerId && moved(event)) press = null;
  });
  svg.addEventListener('pointercancel', () => { press = null; });
  svg.addEventListener('pointerup', event => {
    if (press?.id !== event.pointerId) return;
    const button = buttons.get(press.index);
    const select = !moved(event);
    press = null;
    if (select) button?.click();
  });
}

function enableStudyNavigation(container, first, last, left, right, top, bottom, points) {
  const svg = container.querySelector('.watchlist-study-svg');
  if (!svg || last <= first || typeof SpikeReviewCalendar === 'undefined') return;
  const ns = 'http://www.w3.org/2000/svg';
  const clip = document.createElementNS(ns, 'clipPath');
  const clipId = `study-clip-${Math.random().toString(36).slice(2)}`;
  clip.id = clipId;
  const rect = document.createElementNS(ns, 'rect');
  for (const [key, value] of Object.entries({ x: left, y: top, width: right - left, height: bottom - top })) rect.setAttribute(key, value);
  clip.append(rect);
  const defs = document.createElementNS(ns, 'defs');
  defs.append(clip);
  svg.prepend(defs);
  const wrapper = document.createElementNS(ns, 'g');
  wrapper.setAttribute('clip-path', `url(#${clipId})`);
  const content = document.createElementNS(ns, 'g');
  wrapper.append(content);
  const children = [...svg.children];
  const background = children.find(node => node.tagName.toLowerCase() === 'rect');
  for (const node of children) {
    const tag = node.tagName.toLowerCase();
    if (node === defs || node === background || tag === 'text' || (tag === 'line' && node.getAttribute('y1') === node.getAttribute('y2'))) continue;
    content.append(node);
  }
  svg.append(wrapper);
  const ticks = [...svg.querySelectorAll('text')].filter(node => Number(node.getAttribute('y')) === 282);
  const yTicks = [...svg.querySelectorAll('text')].filter(node => Number(node.getAttribute('x')) === 5);
  let axis;
  try { axis = JSON.parse(svg.dataset.axis); } catch { return; }
  const originalLow = axis.yMin, originalHigh = axis.yMax;
  content.querySelectorAll('path, polyline, line, circle').forEach(node => node.setAttribute('vector-effect', 'non-scaling-stroke'));
  let start = 0, end = 1000, drag = null;
  const render = () => {
    const scale = 1000 / (end - start);
    const firstVisible = first + (last - first) * start / 1000;
    const lastVisible = first + (last - first) * end / 1000;
    const activeSeries = new Set([...container.querySelectorAll('.watchlist-movement-toggle[aria-pressed="true"]')].map(button => Number(button.dataset.movementIndex)));
    const visible = points.filter(point => point.minute >= firstVisible && point.minute <= lastVisible && (point.series === undefined || activeSeries.has(point.series)));
    let low = originalLow, high = originalHigh;
    if (visible.length && (points[0]?.series !== undefined || start !== 0 || end !== 1000)) {
      const bounds = visible.reduce(([min, max], point) => [Math.min(min, point.min), Math.max(max, point.max)], [Infinity, -Infinity]);
      const padding = Math.max((bounds[1] - bounds[0]) * .08, .1);
      low = bounds[0] - padding; high = bounds[1] + padding;
    }
    const { scale: yScale, offset: yOffset } = studyVerticalTransform(originalLow, originalHigh, low, high, top, bottom);
    content.setAttribute('transform', `translate(${left - scale * (left + (right - left) * start / 1000)} ${yOffset}) scale(${scale} ${yScale})`);
    ticks.forEach((tick, index) => {
      const minute = Math.round(first + (last - first) * (start + (end - start) * index / Math.max(1, ticks.length - 1)) / 1000);
      tick.textContent = `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    });
    yTicks.forEach(tick => {
      const y = Number(tick.getAttribute('y')) - 3;
      const value = high - (y - top) / (bottom - top) * (high - low);
      tick.textContent = `${value.toFixed(2)} %`;
    });
    svg.dataset.axis = JSON.stringify({ ...axis, xMin: firstVisible, xMax: lastVisible, yMin: low, yMax: high });
  };
  svg.addEventListener('movementvisibilitychange', render);
  const position = event => {
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    return { x: point.matrixTransform(matrix.inverse()).x, width: (right - left) * Math.hypot(matrix.a, matrix.b) };
  };
  svg.addEventListener('wheel', event => {
    const point = position(event);
    if (!point || point.x < left || point.x > right || !event.deltaY) return;
    const range = SpikeReviewCalendar.zoomRange(start, end, (point.x - left) / (right - left), event.deltaY, 1000 * 2 / (last - first));
    if (!range) return;
    event.preventDefault();
    [start, end] = range;
    render();
  }, { passive: false });
  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.pointerType !== 'mouse') return;
    const point = position(event);
    if (!point || point.x < left || point.x > right) return;
    drag = { id: event.pointerId, x: event.clientX, width: point.width, start, end };
    svg.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  svg.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const range = SpikeReviewCalendar.panRange(drag.start, drag.end, event.clientX - drag.x, drag.width);
    if (range) { [start, end] = range; render(); }
  });
  const stop = event => { if (drag?.id === event.pointerId) drag = null; };
  svg.addEventListener('pointerup', stop);
  svg.addEventListener('pointercancel', stop);
}

function movementsChart(study) {
  const sessions = (study.movements || []).map(session => ({...session, points: session.points.map(([minute, value]) => [minute, Number(value)]).filter(([minute, value]) => Number.isInteger(minute) && Number.isFinite(value))})).filter(session => session.points.length);
  const points = sessions.flatMap(session => session.points);
  if (!points.length) return '<p class="mini-caption">No hay velas disponibles para este estudio.</p>';
  const [first, last, min, max] = points.reduce(([first, last, min, max], [minute, value]) => [Math.min(first, minute), Math.max(last, minute), Math.min(min, value), Math.max(max, value)], [Infinity, -Infinity, Infinity, -Infinity]);
  const pad = Math.max((max - min) * .08, max * .01, .01), low = min - pad, high = max + pad;
  const x = minute => 70 + (minute - first) / Math.max(1, last - first) * 910;
  const y = value => 265 - (value - low) / (high - low) * 247;
  const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left:70,right:980,top:18,bottom:265,yMin:low,yMax:high,yUnit:"%",yDecimals:0,xMin:first,xMax:last,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 1000 300" role="img" aria-label="Punto medio del máximo y mínimo por sesión en porcentaje"><rect x="70" y="18" width="910" height="247" fill="#101b2b"/>`; 
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    svg += `<line x1="70" x2="980" y1="${y(value)}" y2="${y(value)}" stroke="#26354a"/><text x="5" y="${y(value)+3}" fill="#a6b9ce" font-size="7">${value.toFixed(0)}%</text>`;
  }
  for (let i = 0; i <= 8; i++) {
    const minute = Math.round(first + (last - first) * i / 8);
    svg += `<text x="${x(minute)}" y="282" text-anchor="${i === 0 ? 'start' : i === 8 ? 'end' : 'middle'}" fill="#a6b9ce" font-size="7">${clock(minute)}</text>`;
  }
  sessions.forEach((session, index) => {
    const color = `hsl(${Math.round(index * 137.508) % 360} 80% 65%)`;
    svg += `<g data-movement-series="${index}"><title>${esc(session.date)} · ${esc(session.dataset)} · Tramos entre velas: estimaciones</title>`;
    if (session.points.length === 1) {
      const [minute, value] = session.points[0];
      svg += `<circle cx="${x(minute)}" cy="${y(value)}" r="2" fill="${color}"/>`;
    } else {
      svg += `<polyline fill="none" stroke="${color}" stroke-width="1.3" points="${session.points.map(([minute, value]) => `${x(minute)},${y(value)}`).join(' ')}"/>`;
    }
    svg += '</g>';
  });
  return svg + '</svg><div class="mini-caption watchlist-movements-legend" role="group" aria-label="Lineas de movimientos">' + sessions.map((session, index) => `<button type="button" class="watchlist-movement-toggle" data-movement-index="${index}" data-session-date="${esc(session.date)}" aria-pressed="true"><span class="watchlist-movement-dot" style="color:hsl(${Math.round(index * 137.508) % 360} 80% 65%)">&#9679;</span> ${esc(session.date.split('-').reverse().join('/'))} <span class="watchlist-movement-volume-label">(volumen pendiente)</span></button>`).join(' ') + '</div>';
}

function priceStudyChart(study, kind) {
  const field = kind === 'weightedMean' ? 'weightedMean' : kind === 'weightedMedian' ? 'weightedMedian' : kind;
  const countField = kind === 'weightedMean' ? 'countMean' : kind === 'weightedMedian' ? 'countMedian' : 'count';
  const interpolatedField = kind === 'weightedMean' ? 'interpolatedMean' : kind === 'weightedMedian' ? 'interpolatedMedian' : 'interpolated';
  const title = kind === 'mean' ? 'Movimiento medio' : kind === 'median' ? 'Movimiento mediano' : kind === 'weightedMean' ? 'Media ponderada por rango de USD' : 'Mediana ponderada por rango de USD';
  const rows = study.minutes.map(row => ({minute: row.minute, value: Number(row[field]), count: Number(row[countField] || 0), interpolated: Number(row[interpolatedField] || 0)})).filter(row => Number.isInteger(row.minute) && Number.isFinite(row.value) && row.count > 0);
  if (!rows.length) return '<p class="mini-caption">No hay datos suficientes para este estudio.</p>';
  const width = 1000, height = 300, left = 70, right = 980, top = 18, bottom = 265;
  const first = rows[0].minute, last = rows.at(-1).minute, span = Math.max(1, last - first);
  const min = Math.min(0, ...rows.map(row => row.value)), max = Math.max(0, ...rows.map(row => row.value));
  const pad = Math.max((max - min) * .08, .1), low = min - pad, high = max + pad;
  const x = minute => left + (minute - first) / span * (right - left);
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:low,yMax:high,yUnit:"%",yDecimals:0,xMin:first,xMax:last,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title} en porcentaje sobre la apertura de la primera vela disponible"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}" fill="#101b2b"/>`;
  for (let i = 0; i <= 4; i++) {
    const value = low + (high-low) * i / 4;
    svg += `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" stroke="#26354a"/><text x="5" y="${y(value)+3}" fill="#a6b9ce" font-size="7">${value.toFixed(0)}%</text>`;
  }
  for (let i = 0; i <= 8; i++) {
    const minute = Math.round(first + span * i / 8);
    svg += `<text x="${x(minute)}" y="282" text-anchor="${i === 0 ? 'start' : i === 8 ? 'end' : 'middle'}" fill="#a6b9ce" font-size="7">${clock(minute)}</text>`;
  }
  let segment = [];
  const flush = () => { if (segment.length) svg += `<polyline fill="none" stroke="#62b6ff" stroke-width="1" points="${segment.join(' ')}"/>`; segment = []; };
  rows.forEach((row, i) => { if (i && row.minute !== rows[i-1].minute + 1) flush(); segment.push(`${x(row.minute)},${y(row.value)}`); });
  flush();
  rows.forEach((row, i) => {
    const isolated = (i === 0 || row.minute !== rows[i - 1].minute + 1) && (i === rows.length - 1 || rows[i + 1].minute !== row.minute + 1);
    svg += `<circle cx="${x(row.minute)}" cy="${y(row.value)}" r="${isolated ? 3 : 5}" fill="${isolated ? '#62b6ff' : 'transparent'}"><title>${clock(row.minute)} NY · ${row.value.toFixed(2)}% · ${row.count} sesiones · ${row.interpolated} interpoladas (estimadas)</title></circle>`;
  });
  return svg + '</svg>';
}

function volumeProfileChart(study) {
  const rows = study.volumeProfile?.levels?.map(row => ({low: Number(row.low), high: Number(row.high), price: Number(row.price), volume: Number(row.volume)}))
    .filter(row => Number.isFinite(row.price) && Number.isFinite(row.volume) && row.volume >= 0) || [];
  if (!rows.length) return '<p class="mini-caption">No hay datos de volumen para este estudio.</p>';
  rows.reverse();
  const left = 86, right = 980, top = 28, rowHeight = 2, bottom = top + rowHeight * rows.length;
  const peak = Math.max(...rows.map(row => row.volume), 1);
  const initialReference = Number(study.volumeProfile.minimumVolumeReference) || 0;
  const volumeAxisMax = Math.max(peak, initialReference) * 1.1;
  const x = value => left + value / volumeAxisMax * (right - left);
  const height = bottom + 30;
  const priceLow = Number(study.volumeProfile.priceLow), priceHigh = Number(study.volumeProfile.priceHigh);
  const initialY = (top + bottom) / 2;
  const initialThreshold = 0;
  let svg = `<svg class="watchlist-study-svg watchlist-volume-profile-svg" viewBox="0 0 1000 ${height}" role="img" aria-label="Perfil de volumen acumulado por precio absoluto">`;
  for (let i = 0; i <= 4; i++) {
    const value = volumeAxisMax * i / 4;
    const px = x(value);
    const anchor = i === 4 ? 'end' : i === 0 ? 'start' : 'middle';
    const volumeTick = value === 0 ? '0 M' : `${(value / 1e6).toFixed(1)} M`;
    svg += `<line x1="${px}" x2="${px}" y1="${top}" y2="${bottom}" stroke="#26354a"/><text x="${px}" y="18" text-anchor="${anchor}" fill="#a6b9ce" font-size="9">${volumeTick}</text>`;
  }
  for (let i = 0; i <= 8; i++) {
    const fraction = i / 8;
    const price = priceHigh - (priceHigh - priceLow) * fraction;
    const py = top + (bottom - top) * fraction;
    svg += `<line class="volume-profile-price-grid" data-axis-index="${i}" x1="${left}" x2="${right}" y1="${py}" y2="${py}" stroke="#26354a"/><text class="volume-profile-price-tick" data-axis-index="${i}" x="5" y="${py + 3}" fill="#a6b9ce" font-size="9">$${price.toFixed(2)}</text>`;
  }
  svg += `<path class="volume-profile-area" fill="#62b6ff" fill-opacity="0.92"><title>Volumen acumulado por precio</title></path>`;
  svg += `<rect class="volume-profile-cursor-hit" x="${left}" y="${initialY - 6}" width="${right - left}" height="12" fill="transparent" style="cursor:ns-resize"/><rect class="volume-profile-minimum-hit" x="${x(initialThreshold) - 6}" y="${top}" width="12" height="${bottom - top}" fill="transparent" style="cursor:ew-resize"/><line class="volume-profile-minimum-reference" x1="${x(initialReference)}" x2="${x(initialReference)}" y1="${top}" y2="${bottom}" stroke="#f08c5a" stroke-width="1.5" stroke-dasharray="3 3" opacity="0.35" visibility="${initialReference > 0 ? 'visible' : 'hidden'}" pointer-events="none"/><line class="volume-profile-minimum-line" x1="${x(initialThreshold)}" x2="${x(initialThreshold)}" y1="${top}" y2="${bottom}" stroke="#f08c5a" stroke-width="1.5" pointer-events="none"/><text class="volume-profile-minimum-label" x="${x(initialThreshold) + 8}" y="${top + 14}" fill="#f08c5a" font-size="9" font-weight="600" stroke="#101b2b" stroke-width="3" paint-order="stroke" pointer-events="none">Min: ${(initialThreshold / 1e6).toFixed(2)} M</text><line class="volume-profile-cursor" x1="${left}" x2="${right}" y1="${initialY}" y2="${initialY}" stroke="#f2bd4b" stroke-width="1.5" pointer-events="none"/><text class="volume-profile-above-label" x="${(left + right) / 2}" y="${initialY - 7}" text-anchor="middle" fill="#f2bd4b" font-size="10" font-weight="600" stroke="#101b2b" stroke-width="3" paint-order="stroke" pointer-events="none">0.00 M acciones · $0.00 M USD</text><text class="volume-profile-below-label" x="${(left + right) / 2}" y="${initialY + 14}" text-anchor="middle" fill="#f2bd4b" font-size="10" font-weight="600" stroke="#101b2b" stroke-width="3" paint-order="stroke" pointer-events="none">0.00 M acciones · $0.00 M USD</text><text class="volume-profile-cursor-price" x="${right - 4}" y="${initialY - 4}" text-anchor="end" fill="#f2bd4b" font-size="10" pointer-events="none">$${((priceLow + priceHigh) / 2).toFixed(2)}</text>`;
  return svg + `</svg><div class="volume-profile-footer"><p class="mini-caption volume-profile-visible-count"></p><div class="volume-profile-actions"><button type="button" class="secondary volume-profile-recalculate">Recalcular ${study.volumeProfile.binCount} niveles</button><button type="button" class="secondary volume-profile-restore" disabled>Volver a default</button></div></div>`;
}

const VOLUME_PROFILE_PRICE_TOLERANCE = 0.001;
const VOLUME_PROFILE_MAX_REFINEMENTS = 100;

async function calculateTemporaryVolumeProfile(ticker, study, maxPrice, minimumVolume) {
  if (!Number.isFinite(maxPrice) || maxPrice <= 0) throw new Error('Rango de precio no válido');
  const [indexResponse, correctionsResponse] = await Promise.all([
    fetch('data/prices/index.json', {cache: 'no-store'}),
    fetch('data/prices/chart-corrections.json', {cache: 'no-store'})
  ]);
  if (!indexResponse.ok || !correctionsResponse.ok) throw new Error('No se pudieron cargar las fuentes de precios');
  const [priceIndex, correctionData] = await Promise.all([indexResponse.json(), correctionsResponse.json()]);
  const tickerSessions = priceIndex.tickers?.[ticker] || {};
  const sessions = (study.movements || []).map(session => {
    const sources = tickerSessions[session.date]?.sources || [];
    const preferred = sources.filter(source => source.dataset === 'DIRECT.BASIC3');
    const selected = preferred.length ? preferred : sources.filter(source => source.dataset === 'XNAS.BASIC');
    if (selected.length !== 1 || selected[0].dataset !== session.dataset) throw new Error(`Fuente ambigua o ausente para ${session.date}`);
    if (typeof selected[0].file !== 'string' || !selected[0].file.startsWith('data/prices/tickers/')) throw new Error('Ruta de gráfico no válida');
    return {date: session.date, source: selected[0]};
  });
  if (!sessions.length) throw new Error('No hay sesiones de 1 min para recalcular');
  const charts = await Promise.all(sessions.map(async session => {
    const response = await fetch(session.source.file, {cache: 'no-store'});
    if (!response.ok) throw new Error(`No se pudo cargar el gráfico del ${session.date}`);
    const chart = await response.json();
    if (chart.symbol !== ticker || chart.date !== session.date || chart.dataset !== session.source.dataset || chart.interval !== '1m') {
      throw new Error(`El gráfico del ${session.date} no coincide con el índice de precios`);
    }
    return {...session, chart};
  }));
  const corrections = correctionData.corrections || [];
  const sourceBars = [];
  for (const {date, source, chart} of charts) {
    const overrides = new Map(corrections.filter(item => item.symbol === ticker && item.date === date && item.source === source.id).map(item => [item.time, item]));
    for (const bar of chart.bars || []) {
      let low = Number(bar.low), high = Number(bar.high);
      const override = overrides.get(bar.time);
      if (override && override.original && ['open', 'high', 'low', 'close'].every(key => String(bar[key]) === String(override.original[key]))) {
        const correctedLow = Number(override.low), correctedHigh = Number(override.high);
        if (Number.isFinite(correctedLow) && Number.isFinite(correctedHigh) && correctedLow > 0 && correctedHigh >= correctedLow) {
          low = correctedLow; high = correctedHigh;
        }
      }
      const volume = Number(bar.volume);
      if (Number.isFinite(volume) && volume >= 0 && Number.isFinite(low) && Number.isFinite(high) && high >= low) sourceBars.push({low, high, volume});
    }
  }
  if (!sourceBars.length) throw new Error('Las sesiones no contienen barras OHLCV válidas');

  const binCount = Number(study.volumeProfile.binCount) || 200;
  const makeLevels = range => {
    const width = range / binCount;
    const volumes = Array(binCount).fill(0);
    for (const bar of sourceBars) {
      if (bar.high === bar.low) {
        if (bar.low >= 0 && bar.low <= range) volumes[Math.min(binCount - 1, Math.floor(bar.low / width))] += bar.volume;
        continue;
      }
      const low = Math.max(0, bar.low), high = Math.min(range, bar.high);
      if (high <= low) continue;
      const firstBin = Math.min(binCount - 1, Math.floor(low / width));
      const lastBin = Math.min(binCount - 1, Math.floor(Math.max(low, high - width * 1e-12) / width));
      for (let bin = firstBin; bin <= lastBin; bin++) {
        const binLow = bin * width, binHigh = bin === binCount - 1 ? range : (bin + 1) * width;
        const overlap = Math.max(0, Math.min(high, binHigh) - Math.max(low, binLow));
        if (overlap > 0) volumes[bin] += bar.volume * overlap / (bar.high - bar.low);
      }
    }
    return volumes.map((volume, index) => ({
      low: String(index * width),
      high: String(index === binCount - 1 ? range : (index + 1) * width),
      price: String((index + 0.5) * width),
      volume: String(volume)
    }));
  };

  let range = maxPrice;
  let threshold = Math.max(0, minimumVolume);
  for (let pass = 0; pass < VOLUME_PROFILE_MAX_REFINEMENTS; pass++) {
    const levels = makeLevels(range);
    const peak = Math.max(...levels.map(level => Number(level.volume)), 0);
    threshold = Math.min(threshold, peak);
    const visibleLevels = levels.filter(level => Number(level.volume) > 0 && Number(level.volume) >= threshold);
    const visibleHigh = Math.max(...visibleLevels.map(level => Number(level.high)), 0.01);
    const sourceVolume = sourceBars.reduce((sum, bar) => sum + bar.volume, 0);
    const profile = {binCount, priceLow: '0', priceHigh: String(range), minimumVolume: '0', minimumVolumeReference: String(minimumVolume), totalSourceVolume: sourceVolume, sourceFingerprint: study.fingerprint,
      method: 'temporary_1m_recalculation', levels};
    if (Math.abs(range - visibleHigh) <= VOLUME_PROFILE_PRICE_TOLERANCE) return profile;
    if (visibleHigh >= range) return profile;
    range = visibleHigh;
  }
  throw new Error('El rango de precios no convergió; mueve ligeramente el umbral e inténtalo otra vez');
}
function initializeVolumeProfileCursor(container, ticker, study, status) {
  const svg = container.querySelector('.watchlist-volume-profile-svg');
  const cursorHit = svg?.querySelector('.volume-profile-cursor-hit');
  const cursorLine = svg?.querySelector('.volume-profile-cursor');
  const cursorPriceLabel = svg?.querySelector('.volume-profile-cursor-price');
  const aboveLabel = svg?.querySelector('.volume-profile-above-label');
  const belowLabel = svg?.querySelector('.volume-profile-below-label');
  const minimumHit = svg?.querySelector('.volume-profile-minimum-hit');
  const minimumLine = svg?.querySelector('.volume-profile-minimum-line');
  const minimumReferenceLine = svg?.querySelector('.volume-profile-minimum-reference');
  const minimumLabel = svg?.querySelector('.volume-profile-minimum-label');
  const recalculateButton = container.querySelector('.volume-profile-recalculate');
  const restoreButton = container.querySelector('.volume-profile-restore');
  const visibleCountLabel = container.querySelector('.volume-profile-visible-count');
  if (!svg || !cursorHit || !cursorLine || !cursorPriceLabel || !aboveLabel || !belowLabel || !minimumHit || !minimumLine || !minimumReferenceLine || !minimumLabel || !visibleCountLabel || !recalculateButton || !restoreButton) return;

  if (!study.volumeProfileTemporary || !container.defaultVolumeProfile) container.defaultVolumeProfile = study.volumeProfile;
  const levels = study.volumeProfile.levels;
  const peak = Math.max(...levels.map(level => Number(level.volume)), 1);
  const totalSourceVolume = Number(study.volumeProfile.totalSourceVolume) || levels.reduce((sum, level) => sum + Number(level.volume), 0);
  const minimumVolumeReference = Number(study.volumeProfile.minimumVolumeReference) || 0;
  const volumeAxisMax = Math.max(peak, minimumVolumeReference) * 1.1;
  const left = 86, right = 980, top = 28, bottom = top + 2 * levels.length;
  const plotHeight = bottom - top;
  let minimumVolume = Number(study.volumeProfile.minimumVolume) || 0;
  let visiblePriceHigh = Number(study.volumeProfile.priceHigh);
  let cursorPrice = (Number(study.volumeProfile.priceLow) + visiblePriceHigh) / 2;
  let activeLevels = levels;
  const savedState = loadVolumeProfileState(ticker);
  if (Number.isFinite(Number(savedState?.minimumVolume))) minimumVolume = Number(savedState.minimumVolume);
  if (Number.isFinite(Number(savedState?.cursorPrice))) cursorPrice = Number(savedState.cursorPrice);
  const millions = value => `${(value / 1e6).toFixed(1)} M`;
  const millionsUsd = value => `${(value / 1e6).toFixed(1)} M USD`;
  const persistState = (immediate = false) => {
    const state = loadVolumeProfileState(ticker) || {};
    state.minimumVolume = minimumVolume;
    state.cursorPrice = cursorPrice;
    if (study.volumeProfileTemporary) state.temporaryProfile = study.volumeProfile;
    else delete state.temporaryProfile;
    saveVolumeProfileState(ticker, state);
    if (immediate) {
      const key = volumeProfileStateKey(ticker);
      if (!flushVolumeProfileState(key)) throw new Error('No se pudo guardar el perfil temporal en la caché local');
    }
  };

  const showStats = price => {
    let above = 0, below = 0, aboveUsd = 0, belowUsd = 0;
    for (const level of activeLevels) {
      const low = Number(level.low), high = Number(level.high), volume = Number(level.volume);
      const midpoint = Number(level.price) || (low + high) / 2;
      if (price <= low) {
        above += volume;
        aboveUsd += volume * midpoint;
      } else if (price >= high || high <= low) {
        below += volume;
        belowUsd += volume * midpoint;
      } else {
        const range = high - low;
        const density = volume / range;
        above += density * (high - price);
        below += density * (price - low);
        aboveUsd += density * (high * high - price * price) / 2;
        belowUsd += density * (price * price - low * low) / 2;
      }
    }
    aboveLabel.textContent = `${millions(above)} acciones · ${millionsUsd(aboveUsd)}`;
    belowLabel.textContent = `${millions(below)} acciones · ${millionsUsd(belowUsd)}`;
  };

  const setCursorPrice = price => {
    cursorPrice = Math.max(0, Math.min(visiblePriceHigh, price));
    const y = bottom - cursorPrice / visiblePriceHigh * plotHeight;
    cursorLine.setAttribute('y1', String(y)); cursorLine.setAttribute('y2', String(y));
    cursorHit.setAttribute('y', String(y - 6));
    cursorPriceLabel.setAttribute('y', String(y - 4));
    cursorPriceLabel.textContent = `$${cursorPrice.toFixed(2)}`;
    aboveLabel.setAttribute('y', String(y - 7));
    belowLabel.setAttribute('y', String(y + 14));
    showStats(cursorPrice);
    persistState();
  };

  const renderThreshold = value => {
    minimumVolume = Math.max(0, Math.min(peak, value));
    activeLevels = levels.filter(level => Number(level.volume) > 0 && Number(level.volume) >= minimumVolume);
    visiblePriceHigh = Math.max(...activeLevels.map(level => Number(level.high)), 0.01);
    const onScreenVolume = activeLevels.reduce((sum, level) => sum + Number(level.volume), 0);
    const volumePercent = totalSourceVolume > 0 ? Math.min(100, onScreenVolume / totalSourceVolume * 100) : 0;
    visibleCountLabel.textContent = `${activeLevels.length}/${levels.length} niveles visibles · ${volumePercent.toFixed(1)}% del volumen en pantalla`;
    const x = left + minimumVolume / volumeAxisMax * (right - left);
    minimumLine.setAttribute('x1', String(x)); minimumLine.setAttribute('x2', String(x));
    minimumHit.setAttribute('x', String(x - 6));
    minimumLabel.setAttribute('x', String(Math.min(right - 6, x + 8)));
    minimumLabel.setAttribute('text-anchor', x > right - 120 ? 'end' : 'start');
    minimumLabel.textContent = `Min: ${millions(minimumVolume)}`;
    const referenceX = left + minimumVolumeReference / volumeAxisMax * (right - left);
    minimumReferenceLine.setAttribute('x1', String(referenceX));
    minimumReferenceLine.setAttribute('x2', String(referenceX));
    minimumReferenceLine.setAttribute('visibility', minimumVolumeReference > 0 ? 'visible' : 'hidden');
    const areaPoints = levels.map(level => {
      const volume = Number(level.volume);
      const visible = volume > 0 && volume >= minimumVolume && Number(level.low) < visiblePriceHigh;
      const price = (Number(level.low) + Number(level.high)) / 2;
      return {x: visible ? left + volume / volumeAxisMax * (right - left) : left, y: bottom - price / visiblePriceHigh * plotHeight};
    }).filter(point => Number.isFinite(point.x) && Number.isFinite(point.y)).sort((a, b) => a.y - b.y);
    let areaPath = `M ${left} ${top} L ${areaPoints[0]?.x ?? left} ${areaPoints[0]?.y ?? top}`;
    for (let i = 1; i < areaPoints.length; i++) {
      const previous = areaPoints[i - 1], current = areaPoints[i];
      const midY = (previous.y + current.y) / 2;
      areaPath += ` Q ${previous.x} ${midY} ${current.x} ${current.y}`;
    }
    areaPath += ` L ${left} ${bottom} Z`;
    svg.querySelector('.volume-profile-area')?.setAttribute('d', areaPath);
    for (let i = 0; i <= 8; i++) {
      const fraction = i / 8;
      const y = top + plotHeight * fraction;
      const price = visiblePriceHigh * (1 - fraction);
      const grid = svg.querySelector(`.volume-profile-price-grid[data-axis-index="${i}"]`);
      const tick = svg.querySelector(`.volume-profile-price-tick[data-axis-index="${i}"]`);
      grid?.setAttribute('y1', String(y)); grid?.setAttribute('y2', String(y));
      tick?.setAttribute('y', String(y + 3));
      if (tick) tick.textContent = `$${price.toFixed(2)}`;
    }
    setCursorPrice(cursorPrice);
    const currentRange = Number(study.volumeProfile.priceHigh);
    recalculateButton.disabled = Math.abs(visiblePriceHigh - currentRange) < Math.max(VOLUME_PROFILE_PRICE_TOLERANCE, currentRange * 0.000001);
    restoreButton.disabled = !study.volumeProfileTemporary;
  };

  renderThreshold(minimumVolume);
  let cursorDragging = false;
  cursorHit.addEventListener('pointerdown', event => {
    cursorDragging = true;
    cursorHit.setPointerCapture(event.pointerId);
    const point = svg.createSVGPoint(); point.x = 0; point.y = event.clientY;
    const y = point.matrixTransform(svg.getScreenCTM().inverse()).y;
    setCursorPrice(visiblePriceHigh * (bottom - Math.max(top, Math.min(bottom, y))) / plotHeight);
    event.preventDefault();
  });
  cursorHit.addEventListener('pointermove', event => {
    if (!cursorDragging) return;
    const point = svg.createSVGPoint(); point.x = 0; point.y = event.clientY;
    const y = point.matrixTransform(svg.getScreenCTM().inverse()).y;
    setCursorPrice(visiblePriceHigh * (bottom - Math.max(top, Math.min(bottom, y))) / plotHeight);
  });
  const stopCursor = () => { cursorDragging = false; };
  cursorHit.addEventListener('pointerup', stopCursor);
  cursorHit.addEventListener('pointercancel', stopCursor);

  let minimumDragging = false;
  const setMinimumFromPointer = clientX => {
    const point = svg.createSVGPoint(); point.x = clientX; point.y = 0;
    const x = point.matrixTransform(svg.getScreenCTM().inverse()).x;
    renderThreshold(Math.max(0, Math.min(peak, (x - left) / (right - left) * volumeAxisMax)));
  };
  minimumHit.addEventListener('pointerdown', event => {
    minimumDragging = true;
    minimumHit.setPointerCapture(event.pointerId);
    setMinimumFromPointer(event.clientX);
    event.preventDefault();
  });
  minimumHit.addEventListener('pointermove', event => { if (minimumDragging) setMinimumFromPointer(event.clientX); });
  const stopMinimum = () => { minimumDragging = false; };
  minimumHit.addEventListener('pointerup', stopMinimum);
  minimumHit.addEventListener('pointercancel', stopMinimum);

  recalculateButton.addEventListener('click', async () => {
    const targetHigh = visiblePriceHigh;
    const currentRange = Number(study.volumeProfile.priceHigh);
    if (Math.abs(targetHigh - currentRange) < Math.max(VOLUME_PROFILE_PRICE_TOLERANCE, currentRange * 0.000001)) return;
    recalculateButton.disabled = true;
    recalculateButton.textContent = 'Recalculando…';
    recalculateButton.removeAttribute('title');
    try {
      const profile = await calculateTemporaryVolumeProfile(ticker, study, targetHigh, minimumVolume);
      if (!container.isConnected) return;
      study.volumeProfile = profile;
      study.volumeProfileTemporary = true;
      minimumVolume = 0;
      container.studyData = study;
      persistState(true);
      renderSavedPriceStudy(container, ticker, 'volume', study, status);
    } catch (error) {
      if (container.isConnected) {
        recalculateButton.disabled = false;
        recalculateButton.textContent = `Recalcular ${study.volumeProfile.binCount} niveles`;
        recalculateButton.title = error.message;
      }
    }
  });
  restoreButton.addEventListener('click', () => {
    if (!study.volumeProfileTemporary || !container.defaultVolumeProfile) return;
    study.volumeProfile = container.defaultVolumeProfile;
    study.volumeProfileTemporary = false;
    container.studyData = study;
    persistState();
    renderSavedPriceStudy(container, ticker, 'volume', study, status);
  });
}
function renderSavedPriceStudy(container, ticker, kind, study, status) {
const issues = [];
if (study.missingCharts.length) issues.push(`${study.missingCharts.length} sin gráfico`);
if (study.staleCorrections.length) issues.push(`${study.staleCorrections.length} correcciones pendientes; se usa la vela original`);
const detail = issues.length ? ` · Pendientes: ${issues.join(', ')}` : '';
if (kind === 'movements') {
  container.innerHTML = `<div class="watchlist-movement-heading"><h4>Movimientos · ${esc(ticker)}</h4><button type="button" class="watchlist-movement-reset" aria-label="Activar todas las líneas" title="Activar todas las líneas"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/></svg></button><label class="watchlist-movement-volume-filter"><input type="checkbox" class="watchlist-movement-volume-checkbox" aria-label="Ajustar opacidad según la posición del volumen por sesión" checked><span>Opacidad por volumen</span></label></div><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${movementsChart(study)}`;
} else if (kind === 'volume') {
  container.innerHTML = `<h4>Perfil de volumen · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${volumeProfileChart(study)}`;
  initializeVolumeProfileCursor(container, ticker, study, status);
} else if (kind === 'weightedMean' || kind === 'weightedMedian') {
  const heading = kind === 'weightedMean' ? 'Media' : 'Mediana';
  const enabled = true;
  container.innerHTML = `<div class="watchlist-study-heading"><h4>${heading} · ${esc(ticker)}</h4><label class="watchlist-movement-volume-filter"><input type="checkbox" class="watchlist-volume-weighted-checkbox" aria-label="Ponderar por volumen" checked ${enabled ? '' : 'disabled'}><span>Ponderar por volumen</span></label></div><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${priceStudyChart(study, kind)}`;
} else if (kind === 'mean' || kind === 'median') {
  const heading = kind === 'mean' ? 'Media' : 'Mediana';
  const enabled = true;
  const checked = container.volumeWeightedByKind?.[kind] ?? true;
  container.innerHTML = `<div class="watchlist-study-heading"><h4>${heading} · ${esc(ticker)}</h4><label class="watchlist-movement-volume-filter"><input type="checkbox" class="watchlist-volume-weighted-checkbox" aria-label="Ponderar por volumen" ${checked ? 'checked' : ''} ${enabled ? '' : 'disabled'}><span>Ponderar por volumen</span></label></div><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${priceStudyChart(study, kind)}`;
} else {
  container.innerHTML = `<h4>${kind === 'mean' ? 'Movimiento medio' : 'Movimiento mediano'} · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${priceStudyChart(study, kind)}`;
}
if (kind === 'mean' || kind === 'median' || kind === 'weightedMean' || kind === 'weightedMedian') {
  const checkbox = container.querySelector('.watchlist-volume-weighted-checkbox');
  checkbox?.addEventListener('change', async () => {
    const baseKind = kind === 'weightedMean' ? 'mean' : kind === 'weightedMedian' ? 'median' : kind;
    container.volumeWeightedByKind ||= {};
    container.volumeWeightedByKind[baseKind] = checkbox.checked;
    if (!checkbox.checked) {
      renderSavedPriceStudy(container, ticker, baseKind, container.studyData || study, container.studyDataStatus || status);
      return;
    }
    checkbox.disabled = true;
    try {
      const response = await fetch(`data/studies/precalculated/volume_weighted_movement/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'});
      if (!response.ok) throw new Error('El estudio ponderado aún no está generado para este ticker.');
      const weightedStudy = await response.json();
      if (weightedStudy.symbol !== ticker || !Array.isArray(weightedStudy.minutes)) throw new Error('El estudio ponderado no corresponde al ticker.');
      renderSavedPriceStudy(container, ticker, baseKind === 'mean' ? 'weightedMean' : 'weightedMedian', weightedStudy, 'current');
    } catch (error) {
      checkbox.checked = false;
      checkbox.parentElement.title = error.message;
      container.volumeWeightedByKind[baseKind] = false;
      renderSavedPriceStudy(container, ticker, baseKind, container.studyData || study, container.studyDataStatus || status);
    }
  });
}
if (kind === 'movements') {
  fetch(`data/generated/metrics/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'}).then(response => {
    if (!response.ok) throw new Error('Volume metrics unavailable');
    return response.json();
  }).then(metrics => {
    if (metrics.symbol && metrics.symbol !== ticker) return;
    container.querySelectorAll('.watchlist-movement-toggle').forEach(button => {
      const metric = metrics.sessions?.[button.dataset.sessionDate];
      const usd = metric?.status === 'estimated' ? Number(metric.usd) : NaN;
      const label = button.querySelector('.watchlist-movement-volume-label');
      if (label) label.textContent = Number.isFinite(usd) ? `(${(usd / 1_000_000).toFixed(0)} M USD)` : '(volumen pendiente)';
    });
  }).catch(() => {});
  const volumeCheckbox = container.querySelector('.watchlist-movement-volume-checkbox');
  volumeCheckbox?.addEventListener('change', async () => {
    const groups = [...container.querySelectorAll('[data-movement-series]')];
    const setOpacity = (element, opacity) => {
      element.style.opacity = opacity;
      element.style.pointerEvents = opacity === '0' ? 'none' : '';
    };
    if (!volumeCheckbox.checked) {
      groups.forEach(element => setOpacity(element, ''));
      volumeCheckbox.disabled = false;
      volumeCheckbox.parentElement.title = '';
      return;
    }
    volumeCheckbox.disabled = true;
    volumeCheckbox.parentElement.title = 'Cargando volumen estimado por sesión…';
    try {
      const response = await fetch(`data/generated/metrics/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'});
      if (!response.ok) throw new Error('No se pudo cargar el volumen por sesión.');
      const metrics = await response.json();
      if (metrics.symbol && metrics.symbol !== ticker) throw new Error('El volumen cargado no corresponde al ticker.');
      const sessions = (study.movements || []).filter(session => session.points?.length);
      const ranked = sessions.map((session, index) => {
        const metric = metrics.sessions?.[session.date];
        const usd = metric?.status === 'estimated' ? Number(metric.usd) : NaN;
        return {index, usd};
      }).filter(item => Number.isFinite(item.usd));
      ranked.sort((a, b) => a.usd - b.usd || a.index - b.index);
      const opacityByIndex = new Map();
      for (let start = 0; start < ranked.length;) {
        let end = start + 1;
        while (end < ranked.length && ranked[end].usd === ranked[start].usd) end++;
        const rank = (start + end - 1) / 2;
        const opacity = ranked.length < 2 ? 1 : rank / (ranked.length - 1);
        for (let i = start; i < end; i++) opacityByIndex.set(ranked[i].index, opacity);
        start = end;
      }
      groups.forEach((element, index) => setOpacity(element, String(opacityByIndex.get(index) ?? 1)));
      const pending = sessions.length - ranked.length;
      volumeCheckbox.parentElement.title = pending ? `${pending} sesiones sin volumen estimado; se muestran con opacidad completa.` : 'Opacidad distribuida por posición en el rango de volumen; los empates comparten nivel.';
    } catch (error) {
      volumeCheckbox.checked = false;
      volumeCheckbox.parentElement.title = error.message || 'No se pudo aplicar el filtro de volumen.';
      groups.forEach(element => setOpacity(element, ''));
    } finally {
      volumeCheckbox.disabled = false;
    }
  });
  volumeCheckbox?.dispatchEvent(new Event('change'));
  const movementButtons = new Map();
  container.querySelectorAll('.watchlist-movement-toggle').forEach(button => {
    const series = container.querySelector(`[data-movement-series="${button.dataset.movementIndex}"]`);
    if (!series) return;
    movementButtons.set(button.dataset.movementIndex, button);
    const shape = series.querySelector('polyline, circle');
    const hit = shape.cloneNode(false);
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', '9');
    hit.setAttribute('fill', 'none');
    hit.setAttribute('vector-effect', 'non-scaling-stroke');
    hit.setAttribute('class', 'movement-hit');
    series.insertBefore(hit, shape);
    const highlight = active => {
      series.classList.toggle('is-highlighted', active);
    };
    button.addEventListener('mouseenter', () => highlight(true));
    button.addEventListener('mouseleave', () => highlight(false));
    button.addEventListener('focus', () => highlight(true));
    button.addEventListener('blur', () => highlight(false));
    button.addEventListener('click', () => {
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(active));
      series.style.display = active ? '' : 'none';
      container.querySelector('.watchlist-study-svg')?.dispatchEvent(new Event('movementvisibilitychange'));
    });
  });
  const movementSvg = container.querySelector('.watchlist-study-svg');
  if (movementSvg) enableMovementSelection(movementSvg, movementButtons);
  container.querySelector('.watchlist-movement-reset')?.addEventListener('click', () => {
    container.querySelectorAll('.watchlist-movement-toggle').forEach(button => {
      button.setAttribute('aria-pressed', 'true');
      const series = container.querySelector(`[data-movement-series="${button.dataset.movementIndex}"]`);
      if (series) series.style.display = '';
    });
    container.querySelector('.watchlist-study-svg')?.dispatchEvent(new Event('movementvisibilitychange'));
  });
}
const points = kind === 'movements'
  ? (study.movements || []).map(session => session.points.filter(([minute, value]) => Number.isInteger(minute) && Number.isFinite(Number(value)))).filter(points => points.length).flatMap((points, series) => points.map(([minute, value]) => ({minute, min: Number(value), max: Number(value), series})))
  : study.minutes.filter(row => (kind === 'weightedMean' ? row.countMean : kind === 'weightedMedian' ? row.countMedian : row.count) > 0).map(row => {
    const field = kind === 'weightedMean' ? 'weightedMean' : kind === 'weightedMedian' ? 'weightedMedian' : kind;
    return {minute: row.minute, min: Number(row[field]), max: Number(row[field])};
  });
const validPoints = points.filter(point => Number.isInteger(point.minute) && Number.isFinite(point.min) && Number.isFinite(point.max));
if (validPoints.length) {
  const bounds = validPoints.reduce(([min, max], point) => [Math.min(min, point.minute), Math.max(max, point.minute)], [Infinity, -Infinity]);
  enableStudyNavigation(container, bounds[0], bounds[1], 70, 980, 18, 265, validPoints);
}
  if (status !== 'current') {
    const notice = document.createElement('p');
    notice.className = 'watchlist-study-stale price-study-notice';
    notice.textContent = status === 'stale' ? 'Estudio guardado desactualizado por cambios en los datos.' : 'Estudio guardado; comprobando las fuentes...';
    container.prepend(notice);
    if (status === 'stale') {
      const button = document.createElement('button');
      button.className = 'secondary watchlist-study-rebuild';
      button.textContent = 'Actualizar estudio';
      button.onclick = () => showPriceStudy(container, ticker, kind, true);
      notice.append(' ', button);
    }
  }
}

async function showPriceStudy(container, ticker, kind, rebuild = false) {
  const token = Symbol('study');
  container.studyRequest = token;
  container.volumeWeightedByKind ||= {};
  const wantsWeighted = (kind === 'mean' || kind === 'median') && container.volumeWeightedByKind[kind] !== false;
  if (wantsWeighted) container.volumeWeightedByKind[kind] = true;
  const button = container.parentElement?.querySelector(`.watchlist-study-button[data-study="${kind}"]`);
  const finishLoading = typeof beginWatchlistLoading === 'function'
    ? beginWatchlistLoading(button, typeof watchlistTickerButton === 'function' ? watchlistTickerButton(container) : null) : () => {};
  finishLoading.progress?.(0);
  if (kind === 'weightedMean' || kind === 'weightedMedian') {
    container.innerHTML = '<p class="mini-caption">Cargando estudio ponderado por USD…</p>';
    try {
      const response = await fetch(`data/studies/precalculated/volume_weighted_movement/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'});
      if (!response.ok) throw new Error(ticker === 'OLOX' ? 'El estudio ponderado de OLOX todavía no está generado.' : 'El cálculo piloto todavía solo está disponible para OLOX.');
      const study = await response.json();
      if (container.studyRequest !== token || !container.isConnected) return;
      if (study.symbol !== ticker || !Array.isArray(study.minutes)) throw new Error('El archivo del estudio no corresponde al ticker.');
      renderSavedPriceStudy(container, ticker, kind, study, 'current');
    } catch (error) {
      if (container.studyRequest === token && container.isConnected) container.innerHTML = `<p class="watchlist-study-stale">${esc(error.message)}</p>`;
    } finally {
      finishLoading();
    }
    return;
  }
  if (wantsWeighted) container.innerHTML = '<p class="mini-caption">Cargando estudio ponderado…</p>';
  else if (container.studyData && (kind !== 'volume' || container.studyData.volumeProfile)) renderSavedPriceStudy(container, ticker, kind, container.studyData, rebuild ? 'unverified' : (container.studyDataStatus || 'unverified'));
  else container.innerHTML = '<p class="mini-caption">Cargando estudio…</p>';
  try {
    if (typeof requestAnimationFrame === 'function') await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    if (container.studyRequest !== token || !container.isConnected) return;
    let result = container.studyData && !rebuild && container.studyDataStatus === 'current' ? {status: 'current', study: container.studyData} : null;
    if (!result) {
      if (!container.studyData) {
        const cachedResponse = await fetch(`/api/price-study?ticker=${encodeURIComponent(ticker)}&cached=1`, {cache:'no-store'});
        if (cachedResponse.ok) {
          const cached = await cachedResponse.json();
          if (container.studyRequest !== token || !container.isConnected) return;
          if (cached.study) {
            container.studyData = cached.study;
            container.studyDataStatus = 'unverified';
            if (kind !== 'volume' && !wantsWeighted) renderSavedPriceStudy(container, ticker, kind, cached.study, 'unverified');
          }
        }
      }
      const response = rebuild
        ? await fetch('/api/price-study', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticker})})
        : await fetch(`/api/price-study?ticker=${encodeURIComponent(ticker)}`, {cache:'no-store'});
      finishLoading.progress?.(1 / 3);
      result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Estudio no disponible');
    }
    finishLoading.progress?.(2 / 3);
    if (container.studyRequest !== token || !container.isConnected) return;
    if (result.status !== 'current') {
      if (container.studyData) {
        container.studyDataStatus = 'stale';
        if (wantsWeighted) {
          const weightedResponse = await fetch(`data/studies/precalculated/volume_weighted_movement/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'});
          if (!weightedResponse.ok) throw new Error('El estudio ponderado todavía no está generado para este ticker.');
          const weightedStudy = await weightedResponse.json();
          renderSavedPriceStudy(container, ticker, kind === 'mean' ? 'weightedMean' : 'weightedMedian', weightedStudy, 'stale');
        } else renderSavedPriceStudy(container, ticker, kind, container.studyData, 'stale');
        return;
      }
      container.innerHTML = `<p class="watchlist-study-stale">${result.status === 'stale' ? 'Estudio desactualizado por cambios en los datos.' : 'Estudio todavía no generado.'}</p><button class="secondary watchlist-study-rebuild" type="button">Actualizar estudio</button>`;
      container.querySelector('.watchlist-study-rebuild').onclick = () => showPriceStudy(container, ticker, kind, true);
      return;
    }
    if (kind === 'volume') {
      const profileResponse = await fetch(`data/studies/precalculated/volume_profile/${encodeURIComponent(ticker)}.json`, {cache:'no-store'});
      if (!profileResponse.ok) throw new Error('Perfil precalculado no disponible');
      const profile = await profileResponse.json();
      if (profile.symbol !== ticker || profile.fingerprint !== result.study.fingerprint || !profile.volumeProfile) {
        throw new Error('El perfil de volumen está desactualizado');
      }
      container.defaultVolumeProfile = profile.volumeProfile;
      const savedState = loadVolumeProfileState(ticker);
      if (savedState?.temporaryProfile?.sourceFingerprint === result.study.fingerprint) {
        result.study.volumeProfile = savedState.temporaryProfile;
        result.study.volumeProfileTemporary = true;
      } else {
        if (savedState?.temporaryProfile) {
          delete savedState.temporaryProfile;
          saveVolumeProfileState(ticker, savedState);
        }
        result.study.volumeProfile = profile.volumeProfile;
      }
    }
    container.studyData = result.study;
    container.studyDataStatus = 'current';
    if (wantsWeighted) {
      const weightedResponse = await fetch(`data/studies/precalculated/volume_weighted_movement/${encodeURIComponent(ticker)}.json`, {cache: 'no-store'});
      if (!weightedResponse.ok) throw new Error('El estudio ponderado todavía no está generado para este ticker.');
      const weightedStudy = await weightedResponse.json();
      if (weightedStudy.symbol !== ticker || !Array.isArray(weightedStudy.minutes)) throw new Error('El estudio ponderado no corresponde al ticker.');
      renderSavedPriceStudy(container, ticker, kind === 'mean' ? 'weightedMean' : 'weightedMedian', weightedStudy, 'current');
    } else renderSavedPriceStudy(container, ticker, kind, result.study, 'current');
    checkPriceStudyStatus(container, ticker);
    finishLoading.progress?.(1);
  } catch (error) {
    if (container.studyRequest === token && container.isConnected) {
      const notice = container.querySelector('.price-study-notice');
      if (notice) notice.textContent = `No se pudo comprobar el estudio guardado: ${error.message}`;
      else container.innerHTML = `<p class="watchlist-study-stale">No se pudo cargar el estudio: ${esc(error.message)}</p>`;
    }
  } finally {
    finishLoading();
  }
}
async function checkPriceStudyStatus(container, ticker) {
  const label = container.parentElement.querySelector('.watchlist-study-state');
  if (!label) return;
  const request = Symbol('study status');
  container.studyStatusRequest = request;
  try {
    const response = await fetch(`/api/price-study?ticker=${encodeURIComponent(ticker)}`, {cache:'no-store'});
    if (!response.ok) throw new Error('Unavailable');
    const result = await response.json();
    if (!container.isConnected || container.studyStatusRequest !== request) return;
    container.studyDataStatus = result.status;
    if (result.status === 'current' && result.study) container.studyData = result.study;
    label.textContent = result.status === 'current' ? '' : result.status === 'stale' ? 'Estudio desactualizado' : 'Estudio pendiente de generar';
    label.classList.toggle('is-stale', result.status !== 'current');
  } catch {
    if (container.isConnected && container.studyStatusRequest === request) { label.textContent = 'Estado del estudio no disponible'; label.classList.add('is-stale'); }
  }
}
window.addEventListener('focus', () => {
  document.querySelectorAll('#view-watchlist .watchlist-study-panel[data-ticker]').forEach(panel => checkPriceStudyStatus(panel, panel.dataset.ticker));
});
window.addEventListener('hashchange', () => {
  if (location.hash === '#watchlist') document.querySelectorAll('#view-watchlist .watchlist-study-panel[data-ticker]').forEach(panel => checkPriceStudyStatus(panel, panel.dataset.ticker));
});
