'use strict';

function studyVerticalTransform(originalLow, originalHigh, low, high, top, bottom) {
  const scale = (originalHigh - originalLow) / (high - low);
  const offset = top + (high - originalHigh) * (bottom - top) / (high - low) - scale * top;
  return { scale, offset };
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
  return svg + '</svg><div class="mini-caption watchlist-movements-legend" role="group" aria-label="Lineas de movimientos">' + sessions.map((session, index) => `<button type="button" class="watchlist-movement-toggle" data-movement-index="${index}" aria-pressed="true"><span class="watchlist-movement-dot" style="color:hsl(${Math.round(index * 137.508) % 360} 80% 65%)">&#9679;</span> ${esc(session.date.split('-').reverse().join('/'))} (${esc(session.dataset)})</button>`).join(' ') + '</div>';
}

function priceStudyChart(study, kind) {
  const rows = study.minutes.map(row => ({minute: row.minute, value: Number(row[kind]), count: row.count, interpolated: row.interpolated || 0})).filter(row => Number.isInteger(row.minute) && Number.isFinite(row.value) && row.count > 0);
  if (!rows.length) return '<p class="mini-caption">No hay datos suficientes para este estudio.</p>';
  const width = 1000, height = 300, left = 70, right = 980, top = 18, bottom = 265;
  const first = rows[0].minute, last = rows.at(-1).minute, span = Math.max(1, last - first);
  const min = Math.min(0, ...rows.map(row => row.value)), max = Math.max(0, ...rows.map(row => row.value));
  const pad = Math.max((max - min) * .08, .1), low = min - pad, high = max + pad;
  const x = minute => left + (minute - first) / span * (right - left);
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:low,yMax:high,yUnit:"%",yDecimals:0,xMin:first,xMax:last,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${kind === 'mean' ? 'Movimiento medio' : 'Movimiento mediano'} en porcentaje sobre la apertura de la primera vela disponible"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}" fill="#101b2b"/>`;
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
  const left = 86, right = 980, top = 28, rowHeight = 10, bottom = top + rowHeight * rows.length;
  const peak = Math.max(...rows.map(row => row.volume), 1);
  const volumeAxisMax = peak * 1.1;
  const x = value => left + value / volumeAxisMax * (right - left);
  const height = bottom + 30;
  const priceLow = Number(study.volumeProfile.priceLow), priceHigh = Number(study.volumeProfile.priceHigh);
  const initialY = (top + bottom) / 2;
  let svg = `<svg class="watchlist-study-svg watchlist-volume-profile-svg" viewBox="0 0 1000 ${height}" role="img" aria-label="Perfil de volumen acumulado por precio absoluto">`;
  for (let i = 0; i <= 4; i++) {
    const value = volumeAxisMax * i / 4;
    const px = x(value);
    const anchor = i === 4 ? 'end' : i === 0 ? 'start' : 'middle';
    svg += `<line x1="${px}" x2="${px}" y1="${top}" y2="${bottom}" stroke="#26354a"/><text x="${px}" y="18" text-anchor="${anchor}" fill="#a6b9ce" font-size="9">${Math.round(value).toLocaleString('en-US')}</text>`;
  }
  for (let i = 0; i <= 8; i++) {
    const fraction = i / 8;
    const price = priceHigh - (priceHigh - priceLow) * fraction;
    const py = top + (bottom - top) * fraction;
    svg += `<line x1="${left}" x2="${right}" y1="${py}" y2="${py}" stroke="#26354a"/><text x="5" y="${py + 3}" fill="#a6b9ce" font-size="9">$${price.toFixed(2)}</text>`;
  }
  rows.forEach((row, index) => {
    const py = top + index * rowHeight + 2;
    const priceLabel = `$${row.low.toFixed(2)}–$${row.high.toFixed(2)}`;
    svg += `<rect x="${left}" y="${py}" width="${Math.max(0, x(row.volume) - left)}" height="6" fill="#62b6ff"><title>${priceLabel} · ${row.volume.toLocaleString('en-US', {maximumFractionDigits: 0})} acciones acumuladas</title></rect>`;
  });
  svg += `<rect class="volume-profile-cursor-hit" x="${left}" y="${initialY - 6}" width="${right - left}" height="12" fill="transparent" style="cursor:ns-resize"/><line class="volume-profile-cursor" x1="${left}" x2="${right}" y1="${initialY}" y2="${initialY}" stroke="#f2bd4b" stroke-width="1.5" pointer-events="none"/><text class="volume-profile-above-label" x="${(left + right) / 2}" y="${initialY - 7}" text-anchor="middle" fill="#f2bd4b" font-size="10" font-weight="600" stroke="#101b2b" stroke-width="3" paint-order="stroke" pointer-events="none">0.00 M</text><text class="volume-profile-below-label" x="${(left + right) / 2}" y="${initialY + 14}" text-anchor="middle" fill="#f2bd4b" font-size="10" font-weight="600" stroke="#101b2b" stroke-width="3" paint-order="stroke" pointer-events="none">0.00 M</text><text class="volume-profile-cursor-price" x="${right - 4}" y="${initialY - 4}" text-anchor="end" fill="#f2bd4b" font-size="10" pointer-events="none">$${((priceLow + priceHigh) / 2).toFixed(2)}</text>`;
  return svg + `</svg><p class="mini-caption">${study.volumeProfile.binCount} niveles equidistantes entre $${priceLow.toFixed(2)} y $${priceHigh.toFixed(2)}. Volumen acumulado de todas las sesiones 1 min disponibles; asignado según el solapamiento de cada vela con el rango de precio.</p>`;
}

function initializeVolumeProfileCursor(container, study) {
  const svg = container.querySelector('.watchlist-volume-profile-svg');
  const hit = svg?.querySelector('.volume-profile-cursor-hit');
  const line = svg?.querySelector('.volume-profile-cursor');
  const label = svg?.querySelector('.volume-profile-cursor-price');
  const aboveLabel = svg?.querySelector('.volume-profile-above-label');
  const belowLabel = svg?.querySelector('.volume-profile-below-label');
  if (!svg || !hit || !line || !label || !aboveLabel || !belowLabel) return;
  const levels = study.volumeProfile.levels;
  const priceLow = Number(study.volumeProfile.priceLow), priceHigh = Number(study.volumeProfile.priceHigh);
  const top = 28, bottom = top + 10 * levels.length;
  const showStats = price => {
    let above = 0;
    for (const level of levels) {
      const low = Number(level.low), high = Number(level.high), volume = Number(level.volume);
      if (price <= low) above += volume;
      else if (price < high && high > low) above += volume * (high - price) / (high - low);
    }
    const total = levels.reduce((sum, level) => sum + Number(level.volume), 0);
    const millions = value => `${(value / 1e6).toFixed(2)} M`;
    aboveLabel.textContent = millions(above);
    belowLabel.textContent = millions(total - above);
  };
  const setPrice = clientY => {
    const point = svg.createSVGPoint();
    point.x = 0; point.y = clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const y = point.matrixTransform(matrix.inverse()).y;
    const clampedY = Math.max(top, Math.min(bottom, y));
    const price = priceHigh - (clampedY - top) / (bottom - top) * (priceHigh - priceLow);
    line.setAttribute('y1', String(clampedY)); line.setAttribute('y2', String(clampedY));
    hit.setAttribute('y', String(clampedY - 6));
    label.setAttribute('y', String(Math.max(top - 3, clampedY - 4)));
    label.textContent = `$${price.toFixed(2)}`;
    aboveLabel.setAttribute('y', String(clampedY - 7));
    belowLabel.setAttribute('y', String(clampedY + 14));
    showStats(price);
  };
  showStats((priceLow + priceHigh) / 2);
  let dragging = false;
  hit.addEventListener('pointerdown', event => {
    dragging = true;
    hit.setPointerCapture(event.pointerId);
    setPrice(event.clientY);
    event.preventDefault();
  });
  hit.addEventListener('pointermove', event => { if (dragging) setPrice(event.clientY); });
  const stop = () => { dragging = false; };
  hit.addEventListener('pointerup', stop);
  hit.addEventListener('pointercancel', stop);
}

function renderSavedPriceStudy(container, ticker, kind, study, status) {
const issues = [];
if (study.missingCharts.length) issues.push(`${study.missingCharts.length} sin gráfico`);
if (study.staleCorrections.length) issues.push(`${study.staleCorrections.length} correcciones pendientes; se usa la vela original`);
const detail = issues.length ? ` · Pendientes: ${issues.join(', ')}` : '';
if (kind === 'movements') {
  container.innerHTML = `<h4>Movimientos · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${movementsChart(study)}`;
} else if (kind === 'volume') {
  container.innerHTML = `<h4>Perfil de volumen · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${volumeProfileChart(study)}`;
  initializeVolumeProfileCursor(container, study);
} else {
  container.innerHTML = `<h4>${kind === 'mean' ? 'Movimiento medio' : 'Movimiento mediano'} · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)}</p>${priceStudyChart(study, kind)}`;
}
if (kind === 'movements') {
  container.querySelectorAll('.watchlist-movement-toggle').forEach(button => {
    const highlight = active => {
      const series = container.querySelector(`[data-movement-series="${button.dataset.movementIndex}"]`);
      if (series) series.classList.toggle('is-highlighted', active);
    };
    button.addEventListener('mouseenter', () => highlight(true));
    button.addEventListener('mouseleave', () => highlight(false));
    button.addEventListener('focus', () => highlight(true));
    button.addEventListener('blur', () => highlight(false));
    button.addEventListener('click', () => {
      const series = container.querySelector(`[data-movement-series="${button.dataset.movementIndex}"]`);
      if (!series) return;
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(active));
      series.style.display = active ? '' : 'none';
      container.querySelector('.watchlist-study-svg')?.dispatchEvent(new Event('movementvisibilitychange'));
    });
  });
}
const points = kind === 'movements'
  ? (study.movements || []).map(session => session.points.filter(([minute, value]) => Number.isInteger(minute) && Number.isFinite(Number(value)))).filter(points => points.length).flatMap((points, series) => points.map(([minute, value]) => ({minute, min: Number(value), max: Number(value), series})))
  : study.minutes.filter(row => row.count > 0).map(row => ({minute: row.minute, min: Number(row[kind]), max: Number(row[kind])}));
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
  const button = container.parentElement?.querySelector(`.watchlist-study-button[data-study="${kind}"]`);
  const finishLoading = typeof beginWatchlistLoading === 'function'
    ? beginWatchlistLoading(button, typeof watchlistTickerButton === 'function' ? watchlistTickerButton(container) : null) : () => {};
  finishLoading.progress?.(0);
  if (container.studyData && (kind !== 'volume' || container.studyData.volumeProfile)) renderSavedPriceStudy(container, ticker, kind, container.studyData, rebuild ? 'unverified' : (container.studyDataStatus || 'unverified'));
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
            if (kind !== 'volume') renderSavedPriceStudy(container, ticker, kind, cached.study, 'unverified');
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
        renderSavedPriceStudy(container, ticker, kind, container.studyData, 'stale');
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
      result.study.volumeProfile = profile.volumeProfile;
    }
    container.studyData = result.study;
    container.studyDataStatus = 'current';
    renderSavedPriceStudy(container, ticker, kind, result.study, 'current');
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
