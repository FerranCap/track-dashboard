'use strict';

function analyzeReversion(bars, sessionComplete) {
  const counts = {up: {corrected: 0, uncorrected: 0, noise: 0, pending: 0, durations: [], extensions: [], reached: 0, notReached: 0}, down: {corrected: 0, uncorrected: 0, noise: 0, pending: 0, durations: [], extensions: [], reached: 0, notReached: 0}, ambiguousPivots: 0, impulses: []};
  let active = null, correctionSeed = null;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i], previous = bars[i - 1];
    if (bar.time - previous.time !== 60) {
      if (active) active.hasGap = true;
    }
    if (active) {
      const up = active.direction === 'up';
      const extreme = up ? Number(bar.high) : Number(bar.low);
      const extended = up ? extreme > active.extreme : extreme < active.extreme;
      const nextExtreme = extended ? extreme : active.extreme;
      const midpoint = (active.start + nextExtreme) / 2;
      const touched = up ? Number(bar.low) <= midpoint : Number(bar.high) >= midpoint;
      const oldMidpoint = (active.start + active.extreme) / 2;
      const touchedOld = up ? Number(bar.low) <= oldMidpoint : Number(bar.high) >= oldMidpoint;
      if (touched && extended && !touchedOld) {
        active.hasAmbiguity = true;
        active.extreme = nextExtreme;
        active.extremeTime = Number(bar.time);
        continue;
      }
      if (touched && active.hasGap) {
        const lastExtremeTime = extended ? Number(bar.time) : active.extremeTime;
        if (lastExtremeTime - active.startTime > 60) {
          counts[active.direction].pending++;
          counts.impulses.push({...active, extreme: nextExtreme, extremeTime: lastExtremeTime, outcome: 'pending', touched: true, endTime: Number(bar.time)});
        }
        correctionSeed = {bar, direction: active.direction, uncertain: true};
        active = null;
        i--;
      } else if (touched && (extended || active.hasAmbiguity)) {
        const lastExtremeTime = extended ? Number(bar.time) : active.extremeTime;
        if (lastExtremeTime - active.startTime > 60) {
          counts[active.direction].noise++;
          counts.impulses.push({...active, extreme: nextExtreme, extremeTime: lastExtremeTime, outcome: 'noise', endTime: Number(bar.time)});
        }
        correctionSeed = {bar, direction: active.direction, uncertain: true};
        active = null;
        i--;
      } else if (touched) { if (active.extremeTime - active.startTime > 60) { counts[active.direction].corrected++; counts[active.direction].extensions.push(100 * Math.abs(active.extreme - active.start) / active.start); counts[active.direction].durations.push((Number(bar.time) - active.extremeTime) / 60); counts.impulses.push({...active, outcome: 'corrected', endTime: Number(bar.time)}); } correctionSeed = {bar, direction: active.direction, uncertain: false}; active = null; i--; }
      else if (extended) { active.extreme = nextExtreme; active.extremeTime = Number(bar.time); }
      continue;
    }
    if (correctionSeed && Number(previous.time) === Number(correctionSeed.bar.time)) {
      const up = correctionSeed.direction === 'up';
      const start = Number(up ? previous.low : previous.high);
      const extreme = Number(up ? bar.high : bar.low);
      const advances = up ? Number(bar.low) > start && extreme > Number(previous.high) : Number(bar.high) < start && extreme < Number(previous.low);
      if (advances) {
        const midpoint = (start + extreme) / 2;
        active = {direction: correctionSeed.direction, start, extreme, startTime: Number(previous.time), extremeTime: Number(bar.time), hasAmbiguity: correctionSeed.uncertain || (up ? Number(bar.low) <= midpoint : Number(bar.high) >= midpoint), hasGap: Number(bar.time) - Number(previous.time) !== 60};
        correctionSeed = null;
        continue;
      }
      const oppositeStart = Number(up ? previous.high : previous.low);
      const oppositeExtreme = Number(up ? bar.low : bar.high);
      const reverses = up ? Number(bar.high) < oppositeStart && oppositeExtreme < oppositeStart : Number(bar.low) > oppositeStart && oppositeExtreme > oppositeStart;
      if (reverses) {
        const initialExtreme = Number(up ? previous.low : previous.high);
        const barExtends = up ? oppositeExtreme < initialExtreme : oppositeExtreme > initialExtreme;
        active = {direction: up ? 'down' : 'up', start: oppositeStart, extreme: barExtends ? oppositeExtreme : initialExtreme, startTime: Number(previous.time), extremeTime: Number(barExtends ? bar.time : previous.time), hasAmbiguity: true, hasGap: Number(bar.time) - Number(previous.time) !== 60};
        correctionSeed = null;
        continue;
      }
      correctionSeed = null;
    }
    if (i < 2) continue;
    const before = bars[i - 2];
    const low = Number(previous.low) < Number(before.low) && Number(previous.low) < Number(bar.low);
    const high = Number(previous.high) > Number(before.high) && Number(previous.high) > Number(bar.high);
    if (low && high) { counts.ambiguousPivots++; continue; }
    if (!low && !high) continue;
    const direction = low ? 'up' : 'down';
    const start = Number(low ? previous.low : previous.high);
    const extreme = Number(low ? bar.high : bar.low);
    if ((low && extreme <= start) || (high && extreme >= start)) continue;
    const midpoint = (start + extreme) / 2;
    active = {direction, start, extreme, startTime: Number(previous.time), extremeTime: Number(bar.time), hasAmbiguity: low ? Number(bar.low) <= midpoint : Number(bar.high) >= midpoint, hasGap: Number(bar.time) - Number(previous.time) !== 60 || Number(previous.time) - Number(before.time) !== 60};
  }
  if (active && active.extremeTime - active.startTime > 60) {
    const complete = sessionComplete && !active.hasGap && !active.hasAmbiguity;
    counts[active.direction][complete ? 'uncorrected' : 'pending']++;
    if (complete) counts[active.direction].extensions.push(100 * Math.abs(active.extreme - active.start) / active.start);
    counts.impulses.push({...active, outcome: complete ? 'uncorrected' : 'pending', endTime: Number(bars.at(-1).time)});
  }
  return counts;
}

function reversionReached(impulse) {
  return impulse.outcome === 'corrected' || impulse.outcome === 'noise' || impulse.touched === true;
}

async function showReversionStudy(container, ticker, selectedDate = null, selectedSource = null, onReady = null) {
  const request = {};
  container.studyRequest = request;
  container.innerHTML = `<h4>Reversi\u00f3n a la media \u00b7 ${ticker}</h4><p>Cargando estudio precalculado\u2026</p>`;
  try {
    const response = await fetch(`/api/reversion-study?ticker=${encodeURIComponent(ticker)}`, {cache: 'no-store'});
    if (!response.ok) throw new Error('Reversion study unavailable');
    const cached = await response.json();
    if (container.studyRequest !== request || container.hidden) return;
    if (!cached.current || !cached.data) {
      onReady?.(null);
      container.innerHTML = `<h4>Reversi\u00f3n a la media \u00b7 ${ticker}</h4><p>Estudio ausente o desactualizado. Ejecuta el constructor local.</p>`;
      return;
    }
    const sessions = Object.entries(cached.data.sessions || {}).filter(([date]) => !selectedDate || date === selectedDate);
    const totals = {up: {corrected: 0, uncorrected: 0, noise: 0, pending: 0, durations: [], extensions: [], reached: 0, notReached: 0}, down: {corrected: 0, uncorrected: 0, noise: 0, pending: 0, durations: [], extensions: [], reached: 0, notReached: 0}, ambiguousPivots: 0};
    let failed = 0, stale = 0, basic = 0, analyzed = 0;
    let selectedResult = null;
    for (const [date, session] of sessions) {
      if (session.status !== 'current' || (selectedSource && session.source !== selectedSource)) {
        if (session.reason === 'stale_corrections') stale++; else failed++;
        continue;
      }
      const resultCounts = session.result;
      for (const direction of ['up', 'down']) {
        for (const key of ['corrected', 'uncorrected', 'noise', 'pending']) totals[direction][key] += resultCounts[direction][key];
        totals[direction].durations.push(...resultCounts[direction].durations);
        totals[direction].extensions.push(...resultCounts[direction].extensions);
      }
      for (const impulse of resultCounts.impulses) totals[impulse.direction][reversionReached(impulse) ? 'reached' : 'notReached']++;
      totals.ambiguousPivots += resultCounts.ambiguousPivots;
      analyzed++;
      if (session.dataset === 'XNAS.BASIC') basic++;
      if (selectedDate === date) selectedResult = resultCounts;
    }
    onReady?.(selectedResult);
    if (container.studyRequest !== request || container.hidden) return;
    const row = (label, values) => {
      const total = values.reached + values.notReached;
      const pct = (n, d) => d ? `${(100 * n / d).toFixed(1)} %` : 'Sin datos';
      const stats = items => {
        const sorted = [...items].sort((a, b) => a - b);
        if (!sorted.length) return [null, null];
        const middle = Math.floor(sorted.length / 2);
        return [sorted.reduce((sum, value) => sum + value, 0) / sorted.length, sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2];
      };
      const [mean, median] = stats(values.durations);
      const [extensionMean, extensionMedian] = stats(values.extensions);
      const format = (value, unit) => value === null ? 'Sin datos' : `${value.toFixed(1)} ${unit}`;
      return `<tr><td>${label}</td><td>${pct(values.reached, total)} (${values.reached}/${total})</td><td>${values.reached}</td><td>${format(mean, 'min')}</td><td>${format(median, 'min')}</td><td>${format(extensionMean, '%')}</td><td>${format(extensionMedian, '%')}</td><td>${values.notReached}</td><td>${pct(values.noise, total)} (${values.noise})</td><td>${values.pending}</td></tr>`;
    };
    container.innerHTML = `<h4>Reversi\u00f3n a la media \u00b7 ${ticker}${selectedDate ? ` \u00b7 ${selectedDate.split('-').reverse().join('/')}` : ' \u00b7 Todas las sesiones'}</h4><div class="table-wrap"><table class="reversion-study-table"><thead><tr><th>Impulso</th><th>Correcci\u00f3n al 50 %</th><th>Alcanzan 50 %</th><th>Tiempo medio</th><th>Tiempo mediano</th><th>Extensi\u00f3n media</th><th>Extensi\u00f3n mediana</th><th>No alcanzan 50 %</th><th>Ruido</th><th>Datos pendientes</th></tr></thead><tbody>${row('Alcista', totals.up)}${row('Bajista', totals.down)}</tbody></table></div><p class="mini-caption">${analyzed} sesiones analizadas; ${basic} con XNAS.BASIC como cobertura parcial. ${failed} sesiones sin datos utilizables; ${stale} con correcciones pendientes de revisi\u00f3n. Extremos simult\u00e1neos sin direcci\u00f3n: ${totals.ambiguousPivots}.</p><p class="mini-caption">Gr\u00e1fico: push alcista en verde y bajista en rojo, siempre con l\u00ednea continua; la correcci\u00f3n observada se dibuja en blanco discontinuo. Los casos ambiguos y pendientes siguen separados en sus contadores. Solo se incluyen impulsos cuyo extremo est\u00e1 a m\u00e1s de un minuto de la vela inicial. La extensi\u00f3n es la distancia porcentual desde el precio inicial hasta el extremo, sobre el precio inicial; se muestra como magnitud positiva en ambos sentidos y usa impulsos resueltos sin ambig\u00fcedad. El tiempo de correcci\u00f3n se mide desde la vela del \u00faltimo extremo hasta la vela que alcanza el 50 %, con precisi\u00f3n de un minuto; sus valores medio y mediano usan solo correcciones sin ambig\u00fcedad. El porcentaje divide los pushes que alcanzan el 50 % por todos los detectados, incluidos los ambiguos y los que siguen abiertos. Los que no alcanzaron el 50 % antes de terminar los datos cuentan como no alcanzados. Los casos con huecos o con orden intravela desconocido son estimaciones, no resultados confirmados. Datos pendientes se solapa con los dem\u00e1s recuentos; los huecos no prueban qu\u00e9 ocurri\u00f3 durante ellos. Los extremos se detectan con las velas observadas anterior y siguiente; si no son consecutivas, el caso queda pendiente; tras una correcci\u00f3n, la siguiente vela puede iniciar un push en cualquiera de los dos sentidos desde un extremo de la vela de correcci\u00f3n; cuando el orden intravela no est\u00e1 confirmado, se se\u00f1ala como ambiguo. Las fuentes no cubren todos los mercados.</p>`;
  } catch (error) {
    if (container.studyRequest === request && !container.hidden) container.innerHTML = `<h4>Reversi\u00f3n a la media \u00b7 ${ticker}</h4><p>No se ha podido comprobar el estudio precalculado. Estudio pendiente.</p>`;
  }
}

if (typeof module !== 'undefined') module.exports = {analyzeReversion, reversionReached};
