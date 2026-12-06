'use strict';

function showWatchlistPatternStudy(panel, ticker) {
  panel.innerHTML = `<div class="pattern-study-header"><h4>Gráficos similares y evolución posterior · ${esc(ticker)}</h4><details class="pattern-study-settings"><summary aria-label="Configuración del estudio" title="Configuración del estudio">⚙</summary><form class="pattern-study-form"><label><input name="whole" type="checkbox" checked> Comparar el gráfico entero</label><label class="pattern-minutes" hidden>Últimos minutos <input name="minutes" type="number" min="2" max="600" step="1" value="10"></label><label>Evolución posterior (minutos) <input name="horizon" type="number" min="1" max="120" step="1" value="30"></label><label>Máximo de sesiones <input name="limit" type="number" min="1" max="100" step="1" value="20"></label><label>Diferencia máxima de hora (minutos; 0 = cualquiera) <input name="timeWindow" type="number" min="0" max="720" step="1" value="0"></label><label><input name="sameTicker" type="checkbox"> Solo este ticker</label><button type="submit">Apply</button></form></details></div><p class="mini-caption">Se comparan cierres aproximados de la captura; la última vela puede estar incompleta. Sin fecha de sesión, no se puede garantizar que los casos sean anteriores. Los gráficos históricos provienen de sesiones seleccionadas por operaciones o spikes y sus fuentes tienen cobertura parcial; no son una cinta SIP completa.</p><div class="pattern-study-results" role="status">Configura el estudio y pulsa Apply.</div>`;
  const form = panel.querySelector('form');
  const results = panel.querySelector('.pattern-study-results');
  const whole = form.elements.whole;
  const minutesLabel = panel.querySelector('.pattern-minutes');
  let edited = false;
  let restartNext = false;
  form.addEventListener('input', () => { edited = true; });
  fetch(`/api/watchlist-pattern-checkpoint?ticker=${encodeURIComponent(ticker)}`, { cache: 'no-store' })
    .then(response => response.ok ? response.json() : null)
    .then(result => {
      const saved = result?.checkpoint;
      if (!saved || edited || !results.isConnected || !saved.config) return;
      for (const key of ['minutes', 'horizon', 'limit', 'timeWindow']) {
        if (Number.isInteger(saved.config[key])) form.elements[key].value = String(saved.config[key]);
      }
      whole.checked = saved.config.whole === true;
      form.elements.sameTicker.checked = saved.config.sameTicker === true;
      minutesLabel.hidden = whole.checked;
      results.textContent = saved.state === 'complete'
        ? 'Hay un resultado guardado. Pulsa Apply para comprobar las fuentes y recuperarlo.'
        : `Estudio guardado: ${saved.processed || 0} de ${saved.total || 0} sesiones revisadas. Pulsa Apply para continuar.`;
    }).catch(() => {});
  whole.addEventListener('change', () => { minutesLabel.hidden = whole.checked; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    edited = true;
    if (!form.reportValidity()) return;
    panel.querySelector('.pattern-study-settings').open = false;
    const config = { whole: whole.checked, minutes: Number(form.elements.minutes.value), horizon: Number(form.elements.horizon.value),
      limit: Number(form.elements.limit.value), timeWindow: Number(form.elements.timeWindow.value), sameTicker: form.elements.sameTicker.checked };
    const restart = restartNext;
    restartNext = false;
    const button = form.querySelector('button');
    const studyButton = panel.parentElement?.querySelector('.watchlist-study-button[data-study="similar"]');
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
    results.textContent = 'Buscando sesiones comparables…';
    try {
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      if (!panel.isConnected || !results.isConnected) return;
      const response = await fetch('/api/watchlist-pattern', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticker, config, job, restart }) });
      const result = await response.json();
      if (!response.ok && result.stale) {
        results.textContent = result.error;
        const restartButton = document.createElement('button');
        restartButton.type = 'button';
        restartButton.className = 'secondary';
        restartButton.textContent = 'Reiniciar estudio';
        restartButton.addEventListener('click', () => { restartNext = true; form.requestSubmit(); });
        results.append(' ', restartButton);
        return;
      }
      if (!response.ok) throw new Error(result.error || 'No se pudo completar el estudio.');
      if (result.paused) { results.textContent = 'Estudio guardado. Pulsa Apply para continuar.'; return; }
      polling = false;
      completed = true;
      updateProgress(1, 1, 'done');
      if (!panel.isConnected || panel.dataset.kind !== 'similar' || !results.isConnected) return;
      if (!result.matches.length) {
        results.textContent = 'No se encontraron sesiones con suficientes velas consecutivas y evolución posterior para estos filtros.';
        return;
      }
      const format = value => `${value >= 0 ? '+' : ''}${value.toFixed(2)} %`;
      const summary = result.summary;
      const charts = result.matches.map(match => {
        const future = match.future.map(value => value + match.pattern[match.pattern.length - 1]);
        const all = [...match.pattern, ...future];
        const minimum = Math.min(...all), maximum = Math.max(...all), span = maximum - minimum || 1;
        const line = (values, start, width) => values.map((value, i) => `${(start + i * width / Math.max(1, values.length - 1)).toFixed(1)},${(85 - (value - minimum) / span * 70).toFixed(1)}`).join(' ');
        const hour = `${String(Math.floor(match.endMinute / 60)).padStart(2, '0')}:${String(match.endMinute % 60).padStart(2, '0')}`;
        return `<article class="pattern-study-case"><strong>${esc(match.symbol)} · ${esc(match.date)} · ${hour}</strong><span>${esc(match.source)} · diferencia ${match.distance.toFixed(2)} puntos porcentuales</span><svg viewBox="0 0 300 100" role="img" aria-label="Tramo comparable y evolución posterior"><line x1="150" x2="150" y1="5" y2="90" stroke="#62778e" stroke-dasharray="3 3"/><polyline points="${line(match.pattern, 5, 145)}" fill="none" stroke="#70bbff" stroke-width="2"/><polyline points="${line(future, 150, 145)}" fill="none" stroke="#68d69d" stroke-width="2"/></svg><span>Final ${format(match.change)} · máximo ${format(match.high)} · mínimo ${format(match.low)}</span></article>`;
      });
      results.innerHTML = `<p class="mini-caption">${result.matches.length} sesiones de ${result.tickers} tickers · ${result.eligibleSessions} sesiones con datos suficientes · un caso por sesión · ${result.staleSkipped} sesiones omitidas por correcciones desactualizadas.</p><p class="mini-caption">A ${result.horizon} min: mediana ${format(summary.median)} · percentiles 25–75 ${format(summary.p25)} / ${format(summary.p75)} · ${summary.positive} de ${result.matches.length} cierres positivos. No son probabilidades verificadas ni predicciones.</p><p class="mini-caption">Azul: forma comparable; verde: evolución posterior. Comparación de cierres relativos al inicio; no se interpolan huecos. Máximos y mínimos son cierres de minuto, no extremos intraminuto.</p><div class="pattern-study-cases"></div>`;
      const cases = results.querySelector('.pattern-study-cases');
      for (let index = 0; index < charts.length; index += 8) {
        if (!results.isConnected || panel.dataset.kind !== 'similar') break;
        cases.insertAdjacentHTML('beforeend', charts.slice(index, index + 8).join(''));
        if (index + 8 < charts.length) await new Promise(resolve => requestAnimationFrame(resolve));
      }
    } catch (error) {
      if (panel.isConnected && results.isConnected) results.textContent = error.message || 'No se pudo completar el estudio.';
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
