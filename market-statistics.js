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
