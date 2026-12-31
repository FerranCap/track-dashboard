const dilutionPrompt = `Fundamentales rápidos · Track Dashboard · Español. Si falta el símbolo responde «Listo. Pásame un ticker». Máximo 120 segundos desde que lo recibas. Empieza de cero. No consultes ni reutilices informes anteriores.

0–80 s · Ejecuta python scripts/dilution_report.py TICKER --template con el símbolo real. Usa exclusivamente filings de la SEC para emisor, caja, capital, contratos, precios y fechas. Verifica ticker, CIK y clase en EDGAR. Consulta en paralelo últimos estados financieros, contratos vigentes, enmiendas y hechos posteriores hasta el corte. Solo para noticias puedes usar otras fuentes fiables. Detén la búsqueda a los 80 s.

80–105 s · Completa solo report con corte de Nueva York. Cita [n] con fecha, documento y enlace HTTPS directo. Sin «por confirmar», «sin verificar» ni avisos genéricos. Si falta evidencia usa null en cifras, «—» en texto y [] en listas. Conserva los ceros reales.
• Fechas visibles en DD/MM/AAAA (día/mes/año), también en textos, fuentes y chat. El 4 de marzo de 2027 se escribe 04/03/2027. Conserva AAAA-MM-DD en los campos internos asOf y news[].date.
• En incorporation indica jurisdiction, date (AAAA-MM-DD) y note con cita [n] del filing de la sociedad cotizada. Identifica el país y la jurisdicción concreta; no confundas constitución con sede física o residencia fiscal. Sin evidencia, usa null en jurisdiction y date y explica la limitación en note.
• En ownership.insiders y ownership.institutional indica percent, date (AAAA-MM-DD) y note con clase, alcance, limitaciones y cita [n]. Para insiders usa propiedad efectiva de directivos y consejeros; para institucionales, posiciones 13F reportadas sin duplicados. Usa la misma clase y base de acciones; no sumes 13D/13G y 13F. Sin evidencia suficiente usa null en percent y date y explica la limitación en note.
• Caja en meses ≈ efectivo no restringido / consumo mensual. Si flujo operativo menos CAPEX pagado es negativo, divide su valor absoluto entre los meses del periodo. En note indica fecha base, consumo y si la cifra es previa a una fusión o financiación relevante. Sin consumo positivo usa null.
• Una fila por instrumento y nivel activo o futuro, de menor a mayor precio USD. En name usa un nombre breve, como Warrants o Convertible notes. Omite instrumentos totalmente ejercidos o agotados. En name usa un nombre breve, como Warrants o Convertible notes. Omite instrumentos totalmente ejercidos o agotados. Indica ejercicio, conversión, suelo o fórmula. En sharesM pon millones de acciones nuevas remanentes. Si dependen del precio, marca estimated y explica el supuesto. En outstandingM usa millones en circulación antes de emitir, misma clase y base de split, con fecha y fuente. La app calcula 100 × sharesM / outstandingM.
• En issue indica desde cuándo está vigente la emisión y hasta cuándo es válida; si se ejerció parcialmente, indica cantidad y fecha de cada ejercicio conocido. Comprueba EFFECT y número de registro. Distingue cupo registrado, capacidad ejecutable y acciones ya emitidas. En condition resume el disparador, bloqueo, reajuste o tope compartido. Evita sumar vías solapadas. Usa available solo si es ejecutable al corte, conditional si falta un hito, blocked ante impedimento documentado y unknown si faltan datos.
• En cada nivel añade tooltips con textos breves y sencillos para name, price, shares, issue y condition. Explica los términos y qué significan las fechas y condiciones concretas para un lector sin formación financiera; usa solo hechos respaldados y no inventes datos.
• Máximo 3 noticias materiales de los últimos 30 días naturales desde newsFrom hasta el corte. Ordena por publicación descendente y resume el impacto en una línea. En cada noticia añade help con una explicación sencilla de sus términos y su impacto concreto, sin inventar hechos. newsReviewed solo true con revisión completa.
• summary = una frase sobre el riesgo inmediato. Sin análisis largo ni probabilidades.

105–120 s · Guarda report en JSON UTF-8. Ejecuta python scripts/dilution_report.py TICKER report.json y node scripts/test_dilution.js TICKER. Confirma ticker, corte y Watchlist → Fundamentales. Sin evidencia primaria suficiente o sin tiempo para validar, deja pendiente sin sobrescribir. No publiques ni cambies otros datos. Sin acceso al proyecto entrega la misma ficha breve en el chat e indica que no se guardó.`;

function copyDilutionPrompt(status, ticker = '') {
  const prompt = dilutionPrompt + (ticker ? '\n\nTicker solicitado: ' + ticker : '');
  return copyDilutionText(status, prompt, 'Prompt de fundamentales', 'Prompt rápido copiado. Pégalo en Luna con Track Dashboard abierto.');
}

async function pendingFundamentalTickers(tickers, local) {
  const today = dilutionDate();
  return (await Promise.all(tickers.map(async ticker => {
    let report;
    if (local) {
      const response = await fetch('/api/dilution?ticker=' + encodeURIComponent(ticker), {cache: 'no-store'});
      if (!response.ok) throw new Error('No se pudo leer el informe de ' + ticker + '.');
      const data = await response.json();
      if (!data || !Object.hasOwn(data, 'report')) throw new Error('Respuesta no v\u00e1lida para ' + ticker + '.');
      report = data.report;
    } else {
      const raw = localStorage.getItem('track-dilution-v1-' + ticker);
      report = raw === null ? null : JSON.parse(raw);
    }
    if (report !== null && (!report || report.ticker !== ticker)) throw new Error('Informe no v\u00e1lido para ' + ticker + '.');
    return report === null || report.asOf !== today ? ticker : null;
  }))).filter(Boolean);
}

async function copyPendingFundamentals(status, tickers, local) {
  if (!tickers.length) { status.textContent = 'La watchlist est\u00e1 vac\u00eda.'; return; }
  status.textContent = 'Comprobando informes...';
  try {
    const pending = await pendingFundamentalTickers([...new Set(tickers)], local);
    if (!pending.length) { status.textContent = 'Todos los tickers tienen informe de fundamentales de hoy (Nueva York).'; return; }
    const instructions = '\n\nTickers pendientes: ' + pending.join(', ')
      + '. Procesa cada ticker por separado y guarda su informe antes de continuar con el siguiente. El l\u00edmite de 120 segundos se aplica a cada ticker.';
    await copyDilutionText(status, dilutionPrompt + instructions, 'Prompt de fundamentales pendientes',
      'Prompt copiado: ' + pending.length + ' ticker' + (pending.length === 1 ? '' : 's') + ' sin informe de hoy (Nueva York).');
  } catch (error) {
    status.textContent = 'No se pudo comprobar la lista de informes: ' + error.message;
  }
}

async function copyDilutionText(status, text, label, confirmation) {
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = confirmation;
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.setAttribute('aria-label', label);
    status.replaceChildren('Pulsa Ctrl+C para copiar el texto seleccionado.', field);
    field.focus();
    field.select();
  }
}

const macroCopy = document.getElementById('copy-dilution');
macroCopy.onclick = () => copyDilutionPrompt(document.getElementById('dilution-status'));

function formatDilutionDates(text) {
  return String(text).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1');
}

function dilutionDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/New_York'}).format(now);
}

function showDilution(panel, ticker, local) {
  const request = {};
  panel.studyRequest = request;
  panel.classList.remove('is-error');
  panel.innerHTML = `<div class="dilution-study">
    <article>Cargando informe…</article>
    <div class="dilution-footer">
    <nav class="dilution-sources"></nav>
    <div class="dilution-actions" role="group">
      <button class="secondary" type="button" data-copy-ticker>Copiar ticker</button>
      <button class="secondary" type="button" data-copy>Copiar prompt con ticker</button>
      <button class="secondary" type="button" data-refresh aria-label="Actualizar vista" title="Actualizar vista">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 10a9 9 0 1 0-1 6M21 4v6h-6"/>
        </svg>
      </button>
    </div>
    </div>
    <div role="status"></div>
    <div class="dilution-tip" role="tooltip" popover="manual"></div>
  </div>`;
  const root = panel.firstElementChild;
  const article = root.querySelector('article');
  const sources = root.querySelector('.dilution-sources');
  const tip = root.querySelector('.dilution-tip');
  function explain(node, message) {
    message = formatDilutionDates(message);
    if (node.tagName !== 'A' && node.tagName !== 'SUMMARY') node.tabIndex = 0;
    node.ariaDescription = message;
    if (!tip.showPopover) {
      node.title = message;
      return;
    }
    node.classList.add('dilution-help');
    function show(event) {
      const rect = node.getBoundingClientRect();
      const pointer = event.type === 'mouseenter' || event.type === 'mousemove';
      const x = pointer ? event.clientX : rect.left + rect.width / 2;
      const anchorY = pointer && Number.isFinite(event.clientY) ? event.clientY : rect.bottom;
      tip.textContent = message;
      if (!tip.matches(':popover-open')) tip.showPopover();
      tip.style.left = Math.max(8, Math.min(x - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8)) + 'px';
      tip.style.top = Math.max(8, anchorY + tip.offsetHeight + 16 <= innerHeight
        ? anchorY + 8 : (pointer ? anchorY : rect.top) - tip.offsetHeight - 8) + 'px';
    }
    node.onmouseenter = node.onmousemove = node.onfocus = show;
    node.onmouseleave = node.onblur = () => tip.hidePopover();
  }
  root.onkeydown = event => { if (event.key === 'Escape') tip.hidePopover?.(); };
  const status = root.querySelector('[role=status]');
  const key = 'track-dilution-v1-' + ticker;
  root.querySelector('.dilution-actions').ariaLabel = 'Fundamentales · ' + ticker;
  root.querySelector('[data-copy-ticker]').onclick = () => copyDilutionText(status, ticker, 'Ticker', ticker + ' copiado.');
  root.querySelector('[data-copy]').onclick = () => copyDilutionPrompt(status, ticker);
  root.querySelector('[data-refresh]').onclick = () => showDilution(panel, ticker, local);

  function validate(report) {
    const filled = value => typeof value === 'string' && value.trim();
    if (report?.ticker !== ticker) throw Error('El informe debe corresponder a ' + ticker);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(report.asOf) || !Number.isFinite(Date.parse(report.asOf))
      || new Date(report.asOf).toISOString().slice(0, 10) !== report.asOf
      || !filled(report.issuer) || !filled(report.summary)
      || !Array.isArray(report.sources) || !report.sources.length
      || !report.sources.every(s => filled(s?.label) && filled(s.url) && new URL(s.url).protocol === 'https:')) {
      throw Error('Revisa la fecha, el emisor, el resumen y las fuentes HTTPS.');
    }
    if ('levels' in report && (!Array.isArray(report.levels) || !Array.isArray(report.news)
      || !filled(report.cash?.note) || typeof report.newsReviewed !== 'boolean')) {
      throw Error('Revisa la caja, los niveles y las noticias.');
    }
  }
  function render(report, today) {
    if (panel.studyRequest !== request) return;
    article.replaceChildren();
    sources.replaceChildren();
    if (!report) {
      article.textContent = 'Sin informe para ' + ticker + '. ' + (local
        ? 'Pega el prompt en Luna con Track Dashboard abierto. El informe aparecerá aquí automáticamente.'
        : 'Consulta el informe en la app local de Track Dashboard.');
      return;
    }
    validate(report);
    function add(tag, value, parent = article, className = '') {
      const element = document.createElement(tag);
      element.textContent = formatDilutionDates(value);
      element.className = className;
      parent.append(element);
      return element;
    }
    tip.hidePopover?.();
    const compact = Array.isArray(report.levels);
    const time = report.time || report.session?.time;
    const issuer = report.issuer + ' · Corte ' + report.asOf + (time ? ' ' + time : '') + ' NY'
      + (today !== report.asOf ? ' · Informe histórico' : '');
    const number = value => value.toLocaleString('es-ES', {maximumSignificantDigits: 6});
    const compactNumber = value => value > 0 && value < 0.01 ? '< 0,01' : value.toLocaleString('es-ES', {maximumFractionDigits: 2});
    const summary = add('div', '', article, 'dilution-summary');
    const incorporation = report.incorporation;
    const jurisdiction = typeof incorporation?.jurisdiction === 'string'
      && incorporation.jurisdiction.trim() && incorporation.date && incorporation.note;
    const location = add('div', '', summary, 'dilution-metric dilution-incorporation');
    add('small', 'Constitución', location);
    add('strong', jurisdiction ? incorporation.jurisdiction : 'Pendiente', location);
    explain(location, jurisdiction ? 'Fecha de referencia: ' + incorporation.date + ' · ' + incorporation.note
      : incorporation?.note || 'Sin jurisdicción de constitución verificada en este informe.');
    const ownership = add('div', '', summary, 'dilution-ownership');
    for (const [key, label] of [['insiders', 'Insiders'], ['institutional', 'Institucional']]) {
      const item = report.ownership?.[key];
      const valid = typeof item?.percent === 'number' && Number.isFinite(item.percent)
        && item.percent >= 0 && item.percent <= 100 && item.date && item.note;
      const row = add('div', '', ownership, 'dilution-metric' + (valid ? '' : ' is-pending'));
      add('small', label, row);
      add('strong', valid ? number(item.percent) + ' %' : 'Pendiente', row);
      explain(row, valid ? 'Fecha de referencia: ' + item.date + ' · ' + item.note
        : item?.note || 'Sin porcentaje verificado en este informe.');
    }
    const oldCash = !compact && report.overview?.metrics?.find(metric => /autonomía|meses/i.test(metric.label + metric.value));
    const cash = add('div', '', article, 'dilution-cash');
    const months = report.cash?.months;
    const value = months == null ? oldCash?.value || 'Sin estimación' : (months > 0 && months < 0.01 ? '' : '≈ ') + compactNumber(months) + ' meses';
    add('strong', 'Caja · ' + value, cash);
    explain(cash, [issuer, report.cash?.note || oldCash?.note, compact && report.summary].filter(Boolean).join(' · '));

    const levels = report.levels ?? report.session?.instruments ?? [];
    const states = {available: 'Disponible', conditional: 'Condicionada', blocked: 'Bloqueada', unknown: '—'};
    if (levels.length) {
      const list = add('div', '', article, 'dilution-instruments');
      const headings = add('div', '', list, 'dilution-columns');
      const labels = ['Instrumento', 'Precio USD', compact ? 'Acciones nuevas' : 'Capacidad', 'Emisión'];
      labels.forEach(label => add('small', label, headings));
      for (const item of levels) {
        const row = add('div', '', list, 'dilution-columns');
        function cell(index, text) {
          const box = add('div', '', row);
          add('small', labels[index], box, 'dilution-mobile');
          add('strong', text, box);
          return box;
        }
        const name = cell(0, item.name);
        add('span', states[item.state] || states.unknown, name, 'dilution-state state-' + item.state);
        const help = item.tooltips || {};
        explain(name, help.name || item.help || 'Tipo de acuerdo que puede dar lugar a nuevas acciones.');
        const price = cell(1, compact ? item.price : item.level == null ? 'Sin nivel fijo verificado' : '$' + number(item.level));
        explain(price, help.price || 'Precio o fórmula aplicable al instrumento; consulta sus condiciones para saber cómo se utiliza.');
        const count = item.sharesM;
        const shares = cell(2, !compact ? item.capacity : count == null ? '—'
          : (item.estimated ? '≈ ' : '') + number(count) + ' M');
        if (count != null && report.outstandingM > 0) {
          const ratio = compactNumber(100 * count / report.outstandingM);
          add('small', (ratio.startsWith('<') ? '' : '≈ ') + ratio + ' % sobre acciones en circulación', shares, 'dilution-ratio');
          explain(shares, (help.shares || 'Cantidad de acciones nuevas que podrían emitirse, no acciones ya emitidas.') + ' Base de ' + number(report.outstandingM) + ' M de acciones en circulación antes de la emisión.');
        }
        if (!(count != null && report.outstandingM > 0)) explain(shares, help.shares || 'Cantidad de acciones nuevas que podrían emitirse. Un guión indica que falta el dato.');
        const issue = cell(3, item.issue || '—');
        explain(issue, help.issue || 'La vigencia indica cuándo se puede usar el acuerdo. Un ejercicio convierte el derecho en acciones; las fechas se refieren a la información disponible en el informe.');
        const condition = add('div', '', row, 'dilution-condition state-' + item.state);
        add('strong', 'Condiciones de activación', condition);
        add('span', item.condition, condition);
        explain(condition, help.condition || 'Estas condiciones describen los requisitos o límites que pueden afectar a la emisión de acciones.');
      }
    } else add('small', 'Sin instrumentos verificados al corte.');
    add('h4', 'Noticias · 30 días hasta ' + report.asOf);
    if (report.newsReviewed && !report.news.length) add('small', 'Sin noticias relevantes en las fuentes revisadas.');
    for (const news of (report.news || []).slice(0, 3)) {
      const line = add('div', '', article, 'dilution-news');
      add('small', news.date, line);
      add('span', news.text, line);
      explain(line, news.help || 'Esta noticia resume un hecho publicado en la fecha indicada. Consulta la fuente citada para conocer los detalles y su posible efecto.');
    }
    explain(add('small', 'Fuentes', sources), 'Cada número corresponde a una referencia entre corchetes del informe. Selecciónalo para abrir el documento original.');
    report.sources.forEach((source, i) => {
      const link = add('a', '[' + (i + 1) + ']', sources);
      explain(link, source.label);
      link.ariaLabel = (i + 1) + '. ' + formatDilutionDates(source.label);
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    });
  }
  async function loadReport() {
    if (!local) return JSON.parse(localStorage.getItem(key) || 'null');
    const response = await fetch('/api/dilution?ticker=' + encodeURIComponent(ticker), {cache:'no-store'});
    if (!response.ok) throw Error('No se pudo cargar el informe. Reinicia la app local y vuelve a intentarlo.');
    return (await response.json()).report;
  }
  let displayed;
  async function refresh() {
    try {
      const report = await loadReport();
      const now = new Date();
      const today = dilutionDate(now);
      const content = today + JSON.stringify(report);
      if (content !== displayed) {
        render(report, today);
        displayed = content;
      }
    } catch (error) {
      displayed = undefined;
      article.textContent = error.message;
      sources.replaceChildren();
    }
    if (local && panel.studyRequest === request && root.isConnected) {
      setTimeout(() => {
        if (panel.studyRequest !== request || !root.isConnected) return;
        return refresh();
      }, 5000);
    }
  }
  refresh();
}
