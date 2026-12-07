'use strict';

function patternStudyBandData(matches, currentPrice, horizon, referencePrice = currentPrice) {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) throw new Error('El precio actual de la captura no es válido.');
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) throw new Error('El precio inicial de la captura no es válido.');
  const quantile = (values, fraction) => {
    const position = (values.length - 1) * fraction;
    const lower = Math.floor(position), upper = Math.min(lower + 1, values.length - 1);
    return values[lower] + (values[upper] - values[lower]) * (position - lower);
  };
  return Array.from({ length: horizon + 1 }, (_, step) => {
    const prices = matches.map(match => match.future?.[step])
      .filter(value => typeof value === 'number' && Number.isFinite(value))
      .filter(value => value > -100)
      .map(value => ((currentPrice / referencePrice) * (1 + value / 100) - 1) * 100)
      .sort((a, b) => a - b);
    if (!prices.length) return null;
    const q10 = quantile(prices, .10), q25 = quantile(prices, .25), q75 = quantile(prices, .75), q90 = quantile(prices, .90);
    const extremeLower = prices.filter(value => value < q10).length;
    const lower = prices.filter(value => value >= q10 && value < q25).length;
    const central = prices.filter(value => value >= q25 && value <= q75).length;
    const upper = prices.filter(value => value > q75 && value <= q90).length;
    return { step, count: prices.length, min: prices[0], q10, q25, median: quantile(prices, .5), q75, q90,
      max: prices[prices.length - 1], extremeLower, lower, central, upper,
      extremeUpper: prices.length - extremeLower - lower - central - upper };
  });
}

function patternStudyChart(result) {
  if (!Number.isFinite(result.currentPrice) || result.currentPrice <= 0) throw new Error('No hay precios válidos en la captura.');
  const rawObserved = (result.observed || []).filter(point => Number.isInteger(point.minute) && Number.isFinite(point.price) && point.price > 0);
  const referencePrice = rawObserved[0]?.price;
  const observed = rawObserved.map(point => ({ minute: point.minute, price: (point.price / referencePrice - 1) * 100 }));
  if (!observed.length) throw new Error('No hay precios válidos en la captura.');
  const bands = patternStudyBandData(result.matches, result.currentPrice, result.horizon, referencePrice);
  const valid = bands.filter(Boolean);
  if (!valid.length) throw new Error('No hay evolución posterior disponible.');
  const currentMinute = observed[observed.length - 1].minute;
  const firstMinute = observed[0].minute;
  const lastMinute = currentMinute + result.horizon;
  const prices = [...observed.map(point => point.price), ...valid.flatMap(point => [point.min, point.max])];
  const min = Math.min(...prices), max = Math.max(...prices);
  const padding = Math.max((max - min) * .06, .1);
  const low = min - padding, high = max + padding;
  const left = 74, right = 970, top = 18, bottom = 260;
  const x = minute => left + (minute - firstMinute) / Math.max(1, lastMinute - firstMinute) * (right - left);
  const y = price => bottom - (price - low) / (high - low) * (bottom - top);
  const money = value => `${value.toFixed(2)} %`;
  const clock = minute => {
    const local = ((minute % 1440) + 1440) % 1440;
    return `${String(Math.floor(local / 60)).padStart(2, '0')}:${String(local % 60).padStart(2, '0')}${minute >= 1440 ? ' (+1 día)' : ''}`;
  };
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:low,yMax:high,yUnit:'%',yDecimals:2,xMin:firstMinute,xMax:lastMinute,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 1000 300" role="img" aria-label="Variación porcentual respecto a la primera vela de la captura y distribución histórica posterior"><rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="#101b2b"/>`;
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    svg += `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" stroke="#26354a"/><text x="5" y="${y(value) + 3}" fill="#a6b9ce" font-size="9">${money(value)}</text>`;
  }
  for (let i = 0; i <= 6; i++) {
    const m = Math.round(firstMinute + (lastMinute - firstMinute) * i / 6);
    svg += `<text x="${x(m)}" y="282" text-anchor="${i === 0 ? 'start' : i === 6 ? 'end' : 'middle'}" fill="#a6b9ce" font-size="9">${clock(m)}</text>`;
  }
  let history = '';
  observed.forEach((point, index) => {
    history += `${index && point.minute === observed[index - 1].minute + 1 ? 'L' : 'M'}${x(point.minute).toFixed(2)},${y(point.price).toFixed(2)} `;
  });
  svg += `<path d="${history}" fill="none" stroke="#70bbff" stroke-width="1.5"/><line x1="${x(currentMinute)}" x2="${x(currentMinute)}" y1="${top}" y2="${bottom}" stroke="#9db2cb" stroke-dasharray="4 4"/>`;
  const area = (from, to, color) => {
    let markup = '', run = [];
    const flush = () => {
      if (run.length > 1) {
        const upper = run.map(point => `${x(currentMinute + point.step).toFixed(2)},${y(point[to]).toFixed(2)}`);
        const lower = run.slice().reverse().map(point => `${x(currentMinute + point.step).toFixed(2)},${y(point[from]).toFixed(2)}`);
        markup += `<polygon points="${upper.concat(lower).join(' ')}" fill="${color}"/>`;
      }
      run = [];
    };
    bands.forEach(point => { if (!point) flush(); else run.push(point); });
    flush();
    return markup;
  };
  svg += area('q90', 'max', '#ff526eaa') + area('q75', 'q90', '#ffb52eaa') + area('q25', 'q75', '#20d4a080')
    + area('q10', 'q25', '#ffb52eaa') + area('min', 'q10', '#ff526eaa');
  const percentage = (count, total) => `${(count * 100 / total).toFixed(1)} %`;
  bands.forEach(point => {
    if (!point || point.step === 0) return;
    const title = `+${point.step} min · ${point.count} sesiones. Extremo inferior: ${percentage(point.extremeLower, point.count)} (${money(point.min)}–${money(point.q10)}); inferior: ${percentage(point.lower, point.count)} (${money(point.q10)}–${money(point.q25)}); central: ${percentage(point.central, point.count)} (${money(point.q25)}–${money(point.q75)}); superior: ${percentage(point.upper, point.count)} (${money(point.q75)}–${money(point.q90)}); extremo superior: ${percentage(point.extremeUpper, point.count)} (${money(point.q90)}–${money(point.max)}).`;
    const hitWidth = Math.max(2, (right - left) / Math.max(1, lastMinute - firstMinute));
    svg += `<rect x="${x(currentMinute + point.step) - hitWidth / 2}" y="${top}" width="${hitWidth}" height="${bottom - top}" fill="transparent"><title>${esc(title)}</title></rect>`;
  });
  svg += '</svg>';
  return svg;
}

function patternStudyLegend() {
  const items = [
    ['#ff526e', '10 % extremo inferior'], ['#ffb52e', '15 % inferior'], ['#20d4a0', '50 % central'],
    ['#ffb52e', '15 % superior'], ['#ff526e', '10 % extremo superior'], ['#70bbff', 'Captura']
  ];
  return `<div class="pattern-study-legend" aria-label="Bandas de la distribución de sesiones">${items.map(([color, label]) => `<span><i style="--legend-color:${color}"></i>${label}</span>`).join('')}</div>`;
}

function patternFollowupChart(result) {
  const observed = (result.observed || []).slice(-result.length);
  if (!observed.length || !Number.isFinite(observed[0].price) || observed[0].price <= 0) throw new Error('No hay precios válidos en la captura.');
  const first = observed[0].minute, current = observed[observed.length - 1].minute, last = current + result.horizon;
  const series = result.matches.map(match => {
    if (!Array.isArray(match.history) || !match.history.length) throw new Error('El estudio guardado necesita recalcularse para mostrar los seguimientos.');
    const end = match.history[match.history.length - 1];
    return [...match.history, ...match.future.slice(1).map(value => value === null ? null : ((1 + end / 100) * (1 + value / 100) - 1) * 100)];
  });
  const capture = observed.map(point => (point.price / observed[0].price - 1) * 100);
  const values = [...capture, ...series.flat()].filter(Number.isFinite);
  const minimum = Math.min(...values), maximum = Math.max(...values), padding = Math.max((maximum - minimum) * .06, .1);
  const low = minimum - padding, high = maximum + padding;
  const left = 74, right = 970, top = 18, bottom = 260;
  const x = minute => left + (minute - first) / Math.max(1, last - first) * (right - left);
  const y = value => bottom - (value - low) / (high - low) * (bottom - top);
  let svg = `<svg ${typeof axisAttributes === 'function' ? axisAttributes({left,right,top,bottom,yMin:low,yMax:high,yUnit:'%',yDecimals:2,xMin:first,xMax:last,xMinutes:true}) : ''} class="watchlist-study-svg" viewBox="0 0 1000 300" role="img" aria-label="Seguimientos históricos desde el inicio de la captura"><rect x="${left}" y="${top}" width="${right-left}" height="${bottom-top}" fill="#101b2b"/>`;
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4;
    svg += `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" stroke="#26354a"/><text x="5" y="${y(value)+3}" fill="#a6b9ce" font-size="9">${value.toFixed(2)} %</text>`;
  }
  for (let i = 0; i <= 6; i++) {
    const minute = Math.round(first + (last-first) * i / 6), local = ((minute % 1440) + 1440) % 1440;
    const label = `${String(Math.floor(local / 60)).padStart(2, '0')}:${String(local % 60).padStart(2, '0')}`;
    svg += `<text x="${x(minute)}" y="282" text-anchor="${i === 0 ? 'start' : i === 6 ? 'end' : 'middle'}" fill="#a6b9ce" font-size="9">${label}</text>`;
  }
  const path = (points, color, width) => {
    let d = '', previous = null;
    for (const point of points) {
      if (!Number.isFinite(point.value)) { previous = null; continue; }
      d += `${previous !== null && point.minute === previous + 1 ? 'L' : 'M'}${x(point.minute).toFixed(2)},${y(point.value).toFixed(2)} `;
      previous = point.minute;
    }
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}"/>`;
  };
  const points = [];
  series.forEach(values => {
    const line = values.map((value, i) => ({minute: first + i, value}));
    svg += path(line, '#8fbfff77', 1);
    line.forEach(point => { if (Number.isFinite(point.value)) points.push({minute: point.minute, min: point.value, max: point.value}); });
  });
  const captureLine = observed.map((point, i) => ({minute: point.minute, value: capture[i]}));
  svg += path(captureLine, '#ffffff', 1.8) + `<line x1="${x(current)}" x2="${x(current)}" y1="${top}" y2="${bottom}" stroke="#9db2cb" stroke-dasharray="4 4"/></svg>`;
  captureLine.forEach(point => points.push({minute: point.minute, min: point.value, max: point.value}));
  return {svg, points, first, last};
}

function showWatchlistPatternStudy(panel, ticker) {
  const kind = panel.dataset.kind;
  const followups = kind === 'followups';
  panel.innerHTML = `<div class="pattern-study-header"><h4>Rango Estadístico · ${esc(ticker)}</h4><details class="pattern-study-settings"><summary aria-label="Configuración del estudio" title="Configuración del estudio">⚙</summary><form class="pattern-study-form"><label><input name="whole" type="checkbox" checked> Comparar el gráfico entero</label><label class="pattern-minutes" hidden>Últimos minutos <input name="minutes" type="number" min="2" max="600" step="1" value="10"></label><label>Máximo de sesiones <input name="limit" type="number" min="1" max="100" step="1" value="99"></label><label>Diferencia máxima de hora (minutos; 0 = cualquiera) <input name="timeWindow" type="number" min="0" max="720" step="1" value="0"></label><label>Millones de USD negociados en la sesión (mínimo) <input name="minimumDollarMillions" type="number" min="0" max="1000000" step="any" value="5"></label><label>Margen del precio inicial (%; 0 = cualquiera) <input name="priceMarginPercent" type="number" min="0" max="10000" step="any" value="25"></label><label><input name="sameTicker" type="checkbox"> Solo este ticker</label><button type="submit">Apply</button></form></details></div><div class="pattern-study-results" role="status">Configura el estudio y pulsa Apply.</div>`;
  const form = panel.querySelector('form');
  if (followups) panel.querySelector('h4').textContent = `Seguimientos · ${ticker}`;
  const results = panel.querySelector('.pattern-study-results');
  const whole = form.elements.whole;
  const minutesLabel = panel.querySelector('.pattern-minutes');
  const renderResult = (result, verifying = false) => {
    const volumeNote = result.volumeSkipped !== undefined && Number(form.elements.minimumDollarMillions.value) > 0
      ? `<p class="mini-caption">Filtro de volumen: ${result.volumeSkipped} sesiones por debajo del mínimo y ${result.volumeMissing} sin volumen utilizable. Estimación: suma del cierre de cada vela multiplicado por su volumen disponible; la cobertura puede ser parcial.</p>` : '';
    if (!result.matches.length) {
      results.textContent = verifying ? 'Resultado guardado sin sesiones comparables; comprobando las fuentes…' : 'No se encontraron sesiones con suficientes velas consecutivas y evolución posterior para estos filtros.';
      results.insertAdjacentHTML('beforeend', volumeNote);
      if (verifying) results.insertAdjacentHTML('beforeend', '<span class="pattern-study-verifying"></span>');
      return;
    }
    const sampleNote = result.matches.length < 10 ? ' Muestra pequeña: interpreta las proporciones con cautela.' : '';
    if (followups) {
      const chart = patternFollowupChart(result);
      results.innerHTML = `<p class="mini-caption">${result.matches.length} sesiones de ${result.tickers} tickers · variación desde el inicio de cada tramo · la línea blanca es la captura.${sampleNote}</p>${chart.svg}`;
      enableStudyNavigation(results, chart.first, chart.last, 74, 970, 18, 260, chart.points);
      if (verifying) results.insertAdjacentHTML('afterbegin', '<p class="mini-caption pattern-study-verifying">Resultado guardado; comprobando si las fuentes han cambiado…</p>');
      return;
    }
    const volumeDetails = volumeNote ? `Filtro de volumen: ${result.volumeSkipped} sesiones por debajo del mínimo y ${result.volumeMissing} sin volumen utilizable. Estimación: suma del cierre de cada vela multiplicado por su volumen disponible; la cobertura puede ser parcial.` : '';
    results.innerHTML = `<p class="mini-caption">${result.matches.length} sesiones de ${result.tickers} tickers · ${result.eligibleSessions} sesiones con datos suficientes · un caso por sesión · ${result.staleSkipped} sesiones omitidas por correcciones desactualizadas.${sampleNote}${volumeDetails ? ` <span class="pattern-study-volume-info" tabindex="0" title="${esc(volumeDetails)}" aria-label="${esc(volumeDetails)}">ⓘ</span>` : ''}</p>${patternStudyChart(result)}${patternStudyLegend()}`;
    const observed = result.observed.filter(point => Number.isInteger(point.minute) && Number.isFinite(point.price) && point.price > 0);
    if (observed.length) {
      const currentMinute = observed[observed.length - 1].minute;
      const referencePrice = observed[0].price;
      const points = observed.map(point => ({minute: point.minute, min: (point.price / referencePrice - 1) * 100, max: (point.price / referencePrice - 1) * 100}));
      for (const band of patternStudyBandData(result.matches, result.currentPrice, result.horizon, referencePrice)) {
        if (band) points.push({minute: currentMinute + band.step, min: band.min, max: band.max});
      }
      enableStudyNavigation(results, observed[0].minute, currentMinute + result.horizon, 74, 970, 18, 260, points);
    }
    if (verifying) results.insertAdjacentHTML('afterbegin', '<p class="mini-caption pattern-study-verifying">Resultado guardado; comprobando si las fuentes han cambiado…</p>');
  };
  let edited = false;
  let restartNext = false;
  form.addEventListener('input', () => { edited = true; });
  fetch(`/api/watchlist-pattern-checkpoint?ticker=${encodeURIComponent(ticker)}`, { cache: 'no-store' })
    .then(response => response.ok ? response.json() : null)
    .then(result => {
      const saved = result?.checkpoint;
      if (!saved || edited || !results.isConnected || panel.hidden || panel.dataset.kind !== kind || !saved.config || !Number.isFinite(saved.config.minimumDollarMillions) || !Object.hasOwn(saved.config, 'priceMarginPercent')) return;
      for (const key of ['minutes', 'limit', 'timeWindow', 'minimumDollarMillions', 'priceMarginPercent']) {
        if (Number.isFinite(saved.config[key])) form.elements[key].value = String(saved.config[key]);
      }
      whole.checked = saved.config.whole === true;
      if (saved.config.priceMarginPercent === null) form.elements.priceMarginPercent.value = '0';
      form.elements.sameTicker.checked = saved.config.sameTicker === true;
      minutesLabel.hidden = whole.checked;
      if (saved.state === 'complete' || saved.result) {
        if (followups && saved.result?.matches?.some(match => !Array.isArray(match.history))) {
          restartNext = true;
          form.requestSubmit();
          return;
        }
        if (saved.verifiedThisRun && saved.result && Array.isArray(saved.result.matches) && Array.isArray(saved.result.observed)) {
          renderResult(saved.result);
          return;
        }
        if (saved.result && Array.isArray(saved.result.matches) && Array.isArray(saved.result.observed)) renderResult(saved.result, true);
        else results.textContent = 'Comprobando el estudio guardado…';
        if (!saved.active) form.requestSubmit();
      } else {
        results.textContent = `Estudio guardado: ${saved.processed || 0} de ${saved.total || 0} sesiones revisadas. Pulsa Apply para continuar.`;
      }
    }).catch(() => {});
  whole.addEventListener('change', () => { minutesLabel.hidden = whole.checked; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    edited = true;
    if (!form.reportValidity()) return;
    panel.querySelector('.pattern-study-settings').open = false;
    const config = { whole: whole.checked, minutes: Number(form.elements.minutes.value),
      limit: Number(form.elements.limit.value), timeWindow: Number(form.elements.timeWindow.value), sameTicker: form.elements.sameTicker.checked };
    const minimumDollarMillions = Number(form.elements.minimumDollarMillions.value);
    config.minimumDollarMillions = minimumDollarMillions;
    config.priceMarginPercent = Number(form.elements.priceMarginPercent.value);
    const restart = restartNext;
    restartNext = false;
    const button = form.querySelector('button');
    const studyButton = panel.parentElement?.querySelector(`.watchlist-study-button[data-study="${kind}"]`);
    const finishLoading = beginWatchlistLoading(studyButton, watchlistTickerButton(panel));
    const originalLabel = studyButton?.textContent;
    const job = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
    let polling = true;
    let completed = false;
    const updateProgress = (current, total, phase = 'scan') => {
      if (!studyButton || !Number.isFinite(total) || total <= 0) return;
      const step = Math.max(0, Math.min(1, current / total));
      const phaseOffset = phase === 'prepare' ? 0 : phase === 'verify' ? 2 : 1;
      const percent = phase === 'done' ? 100 : Math.floor((phaseOffset + step) * 100 / 3);
      const label = phase === 'prepare' ? 'Comprobando fuentes' : phase === 'verify' ? 'Verificando fuentes' : 'Sesiones revisadas';
      finishLoading.progress(percent / 100);
      studyButton.setAttribute('aria-label', `${originalLabel}: ${percent} %, ${label}: ${current} de ${total}`);
      studyButton.title = `${label}: ${current} de ${total}`;
    };
    const pollProgress = async () => {
      if (!polling) return;
      try {
        const response = await fetch(`/api/watchlist-pattern-progress?job=${job}`, { cache: 'no-store' });
        if (response.ok) {
          const progress = await response.json();
          if (polling) updateProgress(progress.current, progress.total, progress.phase);
        }
      } catch {}
      if (polling) setTimeout(pollProgress, 300);
    };
    setTimeout(pollProgress, 300);
    button.disabled = true;
    if (!results.querySelector('.pattern-study-verifying')) results.textContent = 'Buscando sesiones comparables…';
    try {
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      if (!panel.isConnected || !results.isConnected) return;
      const response = await fetch('/api/watchlist-pattern', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticker, config, job, restart }) });
      const result = await response.json();
      if (!response.ok && result.stale) {
        const notice = results.querySelector('.pattern-study-verifying');
        if (notice) notice.textContent = result.error;
        else results.textContent = result.error;
        const restartButton = document.createElement('button');
        restartButton.type = 'button';
        restartButton.className = 'secondary';
        restartButton.textContent = 'Reiniciar estudio';
        restartButton.addEventListener('click', () => { restartNext = true; form.requestSubmit(); });
        (notice || results).append(' ', restartButton);
        return;
      }
      if (!response.ok) throw new Error(result.error || 'No se pudo completar el estudio.');
      if (result.paused) { results.textContent = 'Estudio guardado. Pulsa Apply para continuar.'; return; }
      polling = false;
      completed = true;
      updateProgress(1, 1, 'done');
      if (!panel.isConnected || panel.dataset.kind !== kind || !results.isConnected) return;
      renderResult(result);
    } catch (error) {
      if (panel.isConnected && results.isConnected) {
        const notice = results.querySelector('.pattern-study-verifying');
        if (notice) notice.textContent = error.message || 'No se pudo comprobar el estudio guardado.';
        else results.textContent = error.message || 'No se pudo completar el estudio.';
      }
    } finally {
      polling = false;
      if (completed) await new Promise(resolve => setTimeout(resolve, 200));
      if (studyButton) {
        studyButton.textContent = originalLabel;
        studyButton.removeAttribute('title');
        studyButton.removeAttribute('aria-label');
      }
      button.disabled = false;
      finishLoading();
    }
  });
}
