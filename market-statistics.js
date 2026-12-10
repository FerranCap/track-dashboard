'use strict';

(function () {
  let loaded = false;
  const number = value => value == null ? '\u2014' : `${value.toFixed(1)}%`;
  const cell = item => `${number(item.median)} <small>(n=${item.count})</small>`;
  const rate = item => `${number(item.percent)} <small>(n=${item.count})</small>`;
  const table = (headers, rows) => `<div style="overflow-x:auto"><table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const row = values => `<tr>${values.map(v => `<td>${v}</td>`).join('')}</tr>`;
  function trend(rows) {
    const values = rows.map(r => r.closeChange.median).filter(Number.isFinite);
    if (!values.length) return '<p class="muted">Sin datos suficientes para el gr\u00e1fico.</p>';
    const max = Math.max(1, ...values.map(Math.abs));
    const width = Math.max(300, rows.length * 90);
    const bars = rows.map((r, i) => {
      const v = r.closeChange.median;
      if (v == null) return '';
      const height = Math.abs(v) / max * 64;
      return `<rect x="${i * 90 + 28}" y="${v >= 0 ? 75 - height : 75}" width="34" height="${height}" fill="${v >= 0 ? '#55caa1' : '#f1848d'}"><title>${r.period}: ${number(v)}, n=${r.closeChange.count}</title></rect><text x="${i * 90 + 45}" y="157" text-anchor="middle" fill="#9fb3ce" font-size="10">${r.period}</text>`;
    }).join('');
    return `<div style="overflow-x:auto"><svg viewBox="0 0 ${width} 165" style="min-width:${width}px;max-height:180px;width:100%" role="img" aria-label="Variaci\u00f3n mediana al cierre por periodo"><line x1="0" y1="75" x2="${width}" y2="75" stroke="#71829b"/>${bars}</svg></div>`;
  }
  function movementChart(series, label) {
    const all = series.flatMap(line => line.points);
    if (!all.length) return '<p class="muted">Sin datos suficientes para el gr\u00e1fico.</p>';
    const low = Math.min(0, ...all.map(p => p.value)), high = Math.max(0, ...all.map(p => p.value));
    const span = Math.max(high - low, 1), first = Math.min(...all.map(p => p.minute)), last = Math.max(...all.map(p => p.minute));
    const x = minute => 55 + (minute - first) / Math.max(1, last - first) * 710;
    const y = value => 15 + (high - value) / span * 140;
    const time = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    const lines = series.map(line => {
      const path = line.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.minute).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
      return `<path d="${path}" fill="none" stroke="${line.color}" stroke-width="${line.width}" opacity="${line.opacity || 1}"><title>${line.label}</title></path>`;
    }).join('');
    return `<div style="overflow-x:auto"><svg viewBox="0 0 780 190" style="min-width:500px;width:100%;max-height:240px" role="img" aria-label="${label}"><line x1="55" x2="765" y1="${y(0)}" y2="${y(0)}" stroke="#71829b"/>${lines}<text x="3" y="20" fill="#9fb3ce" font-size="11">${number(high)}</text><text x="3" y="155" fill="#9fb3ce" font-size="11">${number(low)}</text><text x="55" y="180" fill="#9fb3ce" font-size="11">${time(first)}</text><text x="765" y="180" text-anchor="end" fill="#9fb3ce" font-size="11">${time(last)} NY</text></svg></div>`;
  }
  function movementCharts(day) {
    if (!day) return '<p class="muted">No hay datos preparados para esta fecha.</p>';
    const points = day.points || [];
    const metrics = [['mean', 'Movimiento medio', '#55caa1'], ['median', 'Movimiento mediano', '#77aaff']];
    const aggregates = metrics.map(([key, title, color]) => `<h3>${title}</h3>${movementChart([{label: title, color, width: 2, points: points.map(p => ({minute: p.minute, value: p[key]})).filter(p => Number.isFinite(p.value))}], title)}`).join('');
    const lines = (day.movements || []).map((movement, index) => ({label: `${movement.symbol} (${movement.dataset})`, color: `hsl(${Math.round(index * 137.508) % 360} 75% 65%)`, width: 0.8, opacity: 0.85, points: movement.points.map(([minute, value]) => ({minute, value}))}));
    const legend = lines.map(line => `<span style="color:${line.color}">\u25cf</span> ${line.label}`).join(' \u00b7 ');
    return `<p class="mini-caption">${day.included} de ${day.sessions} spikes con gr\u00e1fico; ${day.sessions - day.included} pendientes. Las medias y medianas interpolan los huecos interiores; la muestra puede variar por minuto.</p>${aggregates}<h3>Movimientos individuales</h3><p class="mini-caption">Una l\u00ednea por ticker, con la apertura de su primera vela disponible como referencia, sin gap. Los segmentos entre velas disponibles son estimaciones.</p>${movementChart(lines, 'Movimientos individuales de spikes')}<p class="mini-caption">${legend}</p>`;
  }
  async function load() {
    if (loaded || location.hash !== '#statistics') return;
    loaded = true;
    const status = document.getElementById('market-statistics-status');
    try {
      const response = await fetch('data/studies/statistics/summaries.json', {cache: 'no-store'});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json();
      if (data.schemaVersion !== 1 || data.algorithm !== 'spike-statistics-v1') throw new Error('Unsupported statistics');
      status.textContent = `${data.coverage.sessions} sesiones del registro; ${data.coverage.available} con gr\u00e1fico procesado y ${data.coverage.pending} pendientes. Cada m\u00e9trica puede tener menos observaciones. Son resultados de la última actualización; los cambios posteriores pueden estar pendientes.`;
      document.getElementById('market-statistics-bands').innerHTML = table(['Extensi\u00f3n PM', 'Sesiones', 'Cierre vs anterior', 'Cierre vs m\u00e1ximo PM', 'Superan m\u00e1ximo PM', 'Cierran sobre anterior'], data.bands.map(r => row([r.label, r.sessions, cell(r.closeChange), cell(r.closeFromPremarketHigh), rate(r.breakPremarketHigh), rate(r.abovePreviousClose)])));
      const days = data.recentMovements || [];
      const monthInput = document.getElementById('market-statistics-month');
      const calendar = document.getElementById('market-statistics-calendar');
      const dateStatus = document.getElementById('market-statistics-date-status');
      const previous = document.getElementById('market-statistics-prev');
      const next = document.getElementById('market-statistics-next');
      let selected = days.at(-1)?.date || '';
      let month = selected.slice(0, 7);
      const firstMonth = days[0]?.date.slice(0, 7) || '';
      const lastMonth = selected.slice(0, 7);
      const renderCalendar = () => {
        if (!month) {
          dateStatus.textContent = 'No hay sesiones preparadas.';
          return;
        }
        monthInput.value = month;
        previous.disabled = month <= firstMonth;
        next.disabled = month >= lastMonth;
        const [year, monthNumber] = month.split('-').map(Number);
        const offset = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
        const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
        const byDate = new Map(days.map(day => [day.date, day]));
        const cells = Array.from({length: Math.ceil((offset + length) / 7) * 7}, (_, index) => {
          const day = index - offset + 1;
          if (day < 1 || day > length) return '<span aria-hidden="true"></span>';
          const date = `${month}-${String(day).padStart(2, '0')}`;
          const entry = byDate.get(date);
          const detail = entry ? `${entry.included}/${entry.sessions} gr\u00e1ficos` : 'Sin estudio';
          return `<button type="button" class="journal-calendar-day${entry ? '' : ' journal-day-empty'}" data-statistics-date="${date}" aria-pressed="${date === selected}" aria-controls="market-statistics-movements" ${entry ? '' : 'disabled'}><span>${day}</span><small>${detail}</small></button>`;
        });
        calendar.innerHTML = ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(day => `<span class="journal-calendar-weekday" aria-hidden="true">${day}</span>`).join('') + cells.join('');
      };
      const showDay = () => {
        const day = days.find(item => item.date === selected);
        dateStatus.textContent = day ? `Sesi\u00f3n seleccionada: ${selected}` : 'No hay sesiones preparadas.';
        document.getElementById('market-statistics-movements').innerHTML = movementCharts(day);
        renderCalendar();
      };
      const shiftMonth = offset => {
        const [year, monthNumber] = month.split('-').map(Number);
        const candidate = new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
        if (candidate >= firstMonth && candidate <= lastMonth) { month = candidate; renderCalendar(); }
      };
      monthInput.min = firstMonth;
      monthInput.max = lastMonth;
      monthInput.addEventListener('change', () => {
        if (monthInput.value >= firstMonth && monthInput.value <= lastMonth) month = monthInput.value;
        renderCalendar();
      });
      previous.addEventListener('click', () => shiftMonth(-1));
      next.addEventListener('click', () => shiftMonth(1));
      calendar.addEventListener('click', event => {
        const button = event.target.closest('button[data-statistics-date]');
        if (button && !button.disabled) { selected = button.dataset.statisticsDate; showDay(); }
      });
      showDay();
      const dates = data.weekly.map(r => r.period);
      const end = dates.at(-1);
      const weeks = [];
      if (end) {
        const last = new Date(`${end}T00:00:00Z`);
        for (let i = 3; i >= 0; i--) {
          const d = new Date(last.getTime() - i * 7 * 86400000).toISOString().slice(0, 10);
          weeks.push(data.weekly.find(r => r.period === d) || null);
        }
      }
      const present = weeks.filter(Boolean);
      document.getElementById('market-statistics-weeks').innerHTML = trend(present);
      const columns = ['Periodo', 'Sesiones', 'Extensi\u00f3n PM', 'Cierre mediano vs anterior', 'Cierre medio vs anterior', '5 min', '15 min', '30 min', '60 min', 'Retroceso desde m\u00e1ximo'];
      const makeRow = r => row([r.period, r.sessions, cell(r.premarketExtension), cell(r.closeChange), `${number(r.closeChange.mean)} <small>(n=${r.closeChange.count})</small>`, cell(r.after5), cell(r.after15), cell(r.after30), cell(r.after60), cell(r.closeFromHigh)]);
      document.getElementById('market-statistics-week-table').innerHTML = table(columns, present.map(makeRow));
      const months = data.monthly.slice(-12);
      document.getElementById('market-statistics-months').innerHTML = trend(months);
      document.getElementById('market-statistics-month-table').innerHTML = table(columns, months.map(makeRow));
    } catch (error) {
      loaded = false;
      status.textContent = 'Estudios no disponibles o pendientes de actualizaci\u00f3n.';
    }
  }
  window.addEventListener('hashchange', load);
  load();
})();
