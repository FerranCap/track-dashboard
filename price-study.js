'use strict';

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
    svg += `<g><title>${esc(session.date)} · ${esc(session.dataset)}</title>`;
    if (session.points.length === 1) {
      const [minute, value] = session.points[0];
      svg += `<circle cx="${x(minute)}" cy="${y(value)}" r="2" fill="${color}"/>`;
    } else {
      svg += `<polyline fill="none" stroke="${color}" stroke-width="1.3" points="${session.points.map(([minute, value]) => `${x(minute)},${y(value)}`).join(' ')}"/>`;
    }
    svg += '</g>';
  });
  return svg + '</svg><p class="mini-caption watchlist-movements-legend">' + sessions.map((session, index) => `<span style="color:hsl(${Math.round(index * 137.508) % 360} 80% 65%)">●</span> ${esc(session.date)} (${esc(session.dataset)})`).join(' · ') + '</p>';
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
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:low,yMax:high,yUnit:"%",yDecimals:0,xMin:first,xMax:last,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${kind === 'mean' ? 'Movimiento medio' : 'Movimiento mediano'} en porcentaje sobre el cierre de la primera vela disponible"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}" fill="#101b2b"/>`;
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
    svg += `<circle cx="${x(row.minute)}" cy="${y(row.value)}" r="${isolated ? 3 : 5}" fill="${isolated ? '#62b6ff' : 'transparent'}"><title>${clock(row.minute)} NY · ${row.value.toFixed(2)}% · ${row.count} sesiones · ${row.interpolated} interpoladas</title></circle>`;
  });
  return svg + '</svg>';
}

async function showPriceStudy(container, ticker, kind, rebuild = false) {
  const token = Symbol('study');
  container.studyRequest = token;
  const button = container.parentElement?.querySelector(`.watchlist-study-button[data-study="${kind}"]`);
  const finishLoading = typeof beginWatchlistLoading === 'function'
    ? beginWatchlistLoading(button, typeof watchlistTickerButton === 'function' ? watchlistTickerButton(container) : null) : () => {};
  finishLoading.progress?.(0);
  if (!container.studyData || rebuild) container.innerHTML = '<p class="mini-caption">Cargando estudio…</p>';
  try {
    if (typeof requestAnimationFrame === 'function') await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    if (container.studyRequest !== token || !container.isConnected) return;
    let result = container.studyData && !rebuild ? {status: 'current', study: container.studyData} : null;
    if (!result) {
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
      container.innerHTML = `<p class="watchlist-study-stale">${result.status === 'stale' ? 'Estudio desactualizado por cambios en los datos.' : 'Estudio todavía no generado.'}</p><button class="secondary watchlist-study-rebuild" type="button">Actualizar estudio</button>`;
      container.querySelector('.watchlist-study-rebuild').onclick = () => showPriceStudy(container, ticker, kind, true);
      return;
    }
    const study = result.study;
    container.studyData = study;
    checkPriceStudyStatus(container, ticker);
    const issues = [];
    if (study.missingCharts.length) issues.push(`${study.missingCharts.length} sin gráfico`);
    if (study.staleCorrections.length) issues.push(`${study.staleCorrections.length} correcciones pendientes; se usa la vela original`);
    const detail = issues.length ? ` · Pendientes: ${issues.join(', ')}` : '';
    if (kind === 'movements') {
      container.innerHTML = `<h4>Movimientos · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones${esc(detail)} · Huecos interiores interpolados (estimaciones)</p>${movementsChart(study)}`;
    } else {
      container.innerHTML = `<h4>${kind === 'mean' ? 'Movimiento medio' : 'Movimiento mediano'} · ${esc(ticker)}</h4><p class="mini-caption">${study.includedSessions} de ${study.sessions} sesiones · Referencia: cierre de la primera vela disponible de cada sesión (0 %)${esc(detail)} · Minutos de Nueva York · Huecos entre velas interpolados; pasa el ratón por la línea para ver las sesiones y estimaciones.</p>${priceStudyChart(study, kind)}`;
    }
    finishLoading.progress?.(1);
  } catch (error) {
    if (container.studyRequest === token && container.isConnected) container.innerHTML = `<p class="watchlist-study-stale">No se pudo cargar el estudio: ${esc(error.message)}</p>`;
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
    if (result.status !== 'current') container.studyData = null;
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
