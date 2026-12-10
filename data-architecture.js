'use strict';

function formatStorageBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'No disponible';
  if (bytes < 1024) return `${new Intl.NumberFormat('es-ES').format(bytes)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit++;
  } while (value >= 1024 && unit < units.length - 1);
  return `${new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(value)} ${units[unit]}`;
}

function storageValue(payload, key) {
  return key.split('.').reduce((value, part) => value?.[part], payload);
}

async function loadArchitectureStorage() {
  const status = document.getElementById('architecture-storage-status');
  if (!status) return;
  for (const item of document.querySelectorAll('.storage-map-row > span:not(.data-version-badge), .storage-tree-name')) {
    item.title = item.textContent.trim();
  }
  try {
    const response = await fetch(`data/storage-sizes.json?v=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Storage sizes: HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.schemaVersion !== 1 || payload.scope !== 'repository_data_on_disk'
      || !Number.isFinite(payload.totalBytes) || !payload.directories || !payload.files || !payload.subdirectories) {
      throw new Error('Invalid storage size inventory.');
    }
    const rows = [...document.querySelectorAll('[data-storage-value]')];
    for (const row of rows) {
      const key = row.dataset.storageValue;
      const bytes = Number(storageValue(payload, key));
      row.textContent = formatStorageBytes(bytes);
    }
    status.textContent = '';
  } catch (error) {
    for (const row of document.querySelectorAll('[data-storage-value]')) row.textContent = 'No disponible';
    status.textContent = 'No hay una medición de tamaño disponible. Ejecuta python scripts/build_storage_sizes.py.';
    console.warn('Architecture storage inventory unavailable:', error);
  }
}

loadArchitectureStorage();

function initializeDataVersions() {
  const panel = document.getElementById('data-version-panel');
  if (!panel) return;
  const status = document.getElementById('data-version-status');
  const studies = document.getElementById('data-version-studies');
  const sourceList = document.getElementById('data-version-sources');
  const refresh = document.getElementById('data-version-refresh');
  const local = location.hostname === '127.0.0.1' && location.port === '8765';
  const sourceRows = {
    trades: 'files.trades', spikes: 'files.spikeEvents', profiles: 'files.tickerProfiles',
    capital: 'files.capitalHistory', news: 'directories.news', risk: 'files.sessionRisk',
    journal: 'files.journal', prices: 'files.priceIndex', corrections: 'files.priceCorrections'
  };
  const studyRows = {
    trades_data: 'files.trades', charts: 'files.priceIndex',
    movement: 'subdirectories.studiesMovement', reversion: 'subdirectories.studiesReversion',
    statistics: 'subdirectories.studiesStatistics', volume: 'subdirectories.generatedMetrics',
    query: 'files.queryManifest', capital_context: 'files.tradeCapital',
    news_context: 'files.tradeContext', completeness: 'files.dataCompleteness',
    query_trades: 'files.tradeIndex', query_spikes: 'files.spikeIndex', query_news: 'files.newsIndex',
    query_similarity: 'files.similarityIndex', query_ticker_summary: 'files.tickerSummary',
    query_tickers: 'subdirectories.generatedTickers', query_sessions: 'subdirectories.generatedSessions',
    query_news_tickers: 'subdirectories.generatedNewsTickers'
  };
  const labels = {trades_data: 'Operaciones consolidadas', charts: 'Gráficos de precios',
    movement: 'Movimiento', reversion: 'Reversión a la media',
    statistics: 'Estadísticas de spikes', volume: 'Volumen por sesión', query: 'Índices y resúmenes',
    capital_context: 'Capital por operación', news_context: 'Noticias por operación',
    completeness: 'Inventario de datos', query_trades: 'Índice de operaciones',
    query_spikes: 'Índice de spikes', query_news: 'Índice de noticias',
    query_similarity: 'Índice de similitud', query_ticker_summary: 'Resumen por ticker',
    query_tickers: 'Datos por ticker', query_sessions: 'Datos por sesión',
    query_news_tickers: 'Noticias por ticker'};
  const mathematicalStudies = new Set(['movement', 'reversion', 'statistics', 'volume']);
  const sourceNames = {trade_exports: 'Exportaciones de operaciones', trades: 'Operaciones', spikes: 'Spikes', profiles: 'Perfiles',
    capital: 'Capital', news: 'Noticias', contexts: 'Contextos', risk: 'Riesgo',
    journal: 'Diario', prices: 'Gráficos', corrections: 'Correcciones', price_presence: 'Presencia de precios'};
  let busy = false;
  let timer;
  let verified = false;
  let latestData = null;

  function badge(rowKey, text, state) {
    const row = document.querySelector(`[data-storage-row="${rowKey}"]`);
    if (!row) return;
    let node = row.querySelector('.data-version-badge');
    if (!node) {
      node = document.createElement('span');
      node.className = 'data-version-badge';
      row.insertBefore(node, row.querySelector('.storage-map-weight'));
    }
    node.textContent = text;
    node.title = text;
    node.dataset.state = state;
  }

  function render(data) {
    verified = true;
    latestData = data;
    sourceList.replaceChildren();
    for (const [key, source] of Object.entries(data.sources)) {
      const item = document.createElement('span');
      item.textContent = `${sourceNames[key] || key} ${source.version}${source.missing?.length ? ' · archivos pendientes' : ''}`;
      sourceList.append(item);
    }
    for (const [key, row] of Object.entries(sourceRows)) {
      if (data.sources[key]) {
        const source = data.sources[key];
        badge(row, `${source.version}${source.missing?.length ? ' · Archivos pendientes' : ''}`,
          source.missing?.length ? 'pending' : 'source');
      }
    }
    studies.replaceChildren();
    for (const [key, label] of Object.entries(labels)) {
      const item = data.studies[key];
      if (!item) continue;
      const current = item.status === 'current';
      const version = item.version || 'Sin versión verificada';
      badge(studyRows[key], `${version} · ${current ? 'Actualizado' : 'Pendiente'}`, item.status);
      const card = document.createElement('article');
      const title = document.createElement('strong'); title.textContent = label;
      const detail = document.createElement('span');
      detail.textContent = `${version} · ${current ? 'Actualizado' : 'Pendiente'}`;
      const sources = document.createElement('small');
      const used = Object.entries(item.sourceVersions).map(([name, value]) => `${sourceNames[name] || name} ${value}`);
      sources.textContent = used.length ? `Actualizado con: ${used.join(' · ')}` : 'Sin versión de origen acreditada';
      const currentSources = document.createElement('small');
      currentSources.textContent = `Fuentes actuales: ${item.dependencies.map(name => `${sourceNames[name] || name} ${data.sources[name].version}`).join(' · ')}`;
      if (item.verificationGroup) currentSources.textContent += ' · Verificación conjunta de consultas';
      card.append(title, detail, sources, currentSources);
      if (mathematicalStudies.has(key)) {
        const button = document.createElement('button'); button.type = 'button';
        button.textContent = 'Actualizar'; button.disabled = busy || !item.available;
        if (!item.available) button.title = item.reason || 'Actualización no disponible.';
        button.addEventListener('click', () => start(key));
        card.append(button);
      }
      studies.append(card);
    }
  }

  function renderProgress(progress = {}) {
    studies.replaceChildren();
    const studyProgress = progress.studies || {};
    for (const [key, label] of Object.entries(labels)) {
      const item = latestData?.studies?.[key];
      const phase = studyProgress[key];
      const card = document.createElement('article');
      const title = document.createElement('strong'); title.textContent = label;
      const detail = document.createElement('span');
      detail.textContent = item ? `${item.version || 'Sin versión verificada'} · Último resultado: ${item.status === 'current' ? 'Actualizado' : 'Pendiente'}` : 'Sin comprobar';
      const sources = document.createElement('small'); sources.textContent = local ? 'Comprobando las versiones locales' : 'Disponible en la aplicación local';
      const progressIndicator = document.createElement(mathematicalStudies.has(key) ? 'button' : 'small');
      if (mathematicalStudies.has(key)) { progressIndicator.type = 'button'; progressIndicator.disabled = true; }
      progressIndicator.className = 'data-version-progress';
      progressIndicator.dataset.progress = phase || 'waiting';
      progressIndicator.textContent = phase === 'running' ? 'Comprobando…' : phase === 'done' ? 'Comprobado' : progress.action === key ? 'Actualizando…' : 'En espera';
      if (progress.action === key && !phase) progressIndicator.dataset.progress = 'running';
      card.append(title, detail, sources, progressIndicator); studies.append(card);
    }
    const sourceStates = Object.values(progress.sources || {});
    const completedSources = sourceStates.filter(value => value === 'done').length;
    const completedStudies = Object.values(studyProgress).filter(value => value === 'done').length;
    refresh.dataset.progress = progress.stage === 'storage' ? 'running' : 'waiting';
    const totalSources = Object.keys(sourceNames).length;
    const totalStudies = Object.keys(labels).length;
    const count = completedSources + completedStudies;
    const total = totalSources + totalStudies;
    refresh.style.setProperty('--version-progress', `${Math.min(100, count / total * 100)}%`);
    refresh.classList.add('data-version-progress', 'data-version-overall');
    refresh.textContent = progress.stage === 'storage' ? 'Midiendo archivos…' : `Comprobando ${count}/${total}`;
    status.textContent = progress.stage === 'source' ? `Comprobando fuentes: ${completedSources}/${totalSources}.`
      : progress.stage === 'study' ? `Comprobando estudios: ${completedStudies}/${totalStudies}.`
        : progress.stage === 'storage' ? 'Actualizando los tamaños de almacenamiento…'
          : progress.action ? 'Actualizando el estudio; después se comprobarán las versiones…' : 'Preparando comprobación…';
  }

  async function showRecorded() {
    try {
      const response = await fetch('data/versions.json', {cache: 'no-store'});
      if (!response.ok) return;
      const data = await response.json();
      if (verified && !busy) return;
      for (const [key, row] of Object.entries(sourceRows)) {
        const source = data.sources?.[key];
        if (source && Number.isInteger(source.revision))
          badge(row, `V0.${source.revision} · Sin comprobar`, 'pending');
      }
      for (const [key, row] of Object.entries(studyRows)) {
        const record = data.studies?.[key];
        badge(row, record && Number.isInteger(record.revision)
          ? `V0.${record.revision} · Sin comprobar` : 'Sin versión verificada', 'pending');
      }
    } catch (error) { console.warn('Recorded versions unavailable:', error); }
  }

  async function poll() {
    try {
      const response = await fetch('/api/data-versions', {cache: 'no-store'});
      if (!response.ok) throw new Error('No se pudo consultar el estado.');
      const result = await response.json();
      busy = result.phase === 'running'; refresh.disabled = busy;
      if (result.data && !busy && !result.error) render(result.data);
      if (busy) { renderProgress(result.progress || {}); return void (timer = setTimeout(poll, 3000)); }
      refresh.classList.remove('data-version-progress', 'data-version-overall');
      refresh.textContent = 'Comprobar versiones';
      if (result.error && !latestData) renderProgress();
      status.textContent = result.error ? `No se completó: ${result.error}` : result.data?.checkedAt
          ? `Comprobado: ${new Date(result.data.checkedAt).toLocaleString('es-ES')}` : 'Versiones comprobadas.';
    } catch (error) { busy = false; refresh.disabled = false; refresh.classList.remove('data-version-progress', 'data-version-overall'); refresh.textContent = 'Comprobar versiones'; status.textContent = error.message; }
  }

  async function start(action) {
    clearTimeout(timer); busy = true; verified = false; refresh.disabled = true;
    for (const button of studies.querySelectorAll('button')) button.disabled = true;
    status.textContent = 'Iniciando comprobación…';
    renderProgress({action: action === 'refresh' ? null : action});
    showRecorded();
    try {
      const response = await fetch('/api/data-versions', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action})});
      if (!response.ok) throw new Error('No se pudo iniciar; comprueba si ya hay otra actualización.');
      await poll();
    } catch (error) { busy = false; refresh.disabled = false; refresh.classList.remove('data-version-progress', 'data-version-overall'); refresh.textContent = 'Comprobar versiones'; status.textContent = error.message; }
  }
  renderProgress();
  showRecorded();
  if (!local) {
    refresh.hidden = true;
    status.textContent = 'Se muestran las últimas versiones registradas, sin comprobar. Las actualizaciones requieren la aplicación local.';
    return;
  }
  refresh.addEventListener('click', () => start('refresh'));
  document.querySelectorAll('a[data-view="data-home"]').forEach(link => link.addEventListener('click', () => {
    if (!busy) start('refresh');
  }));
  if (location.hash === '#data-home') poll();
}
initializeDataVersions();


async function initializeAlpacaCredentials() {
  const form = document.getElementById('alpaca-credentials-form');
  const status = document.getElementById('alpaca-credentials-status');
  if (!form || !status) return;
  if (location.hostname !== '127.0.0.1' || location.port !== '8765') {
    form.hidden = true;
    status.textContent = 'Disponible solo en la aplicaci?n local.';
    return;
  }
  const key = document.getElementById('alpaca-key');
  const secret = document.getElementById('alpaca-secret');
  const editKey = document.getElementById('alpaca-edit-key');
  const editSecret = document.getElementById('alpaca-edit-secret');
  const save = document.getElementById('alpaca-save');
  function lockFields() {
    for (const input of [key, secret]) { input.readOnly = true; input.tabIndex = -1; }
    save.hidden = true;
  }
  function editField(input) {
    input.readOnly = false;
    input.tabIndex = 0;
    save.hidden = false;
    input.focus();
  }
  lockFields();
  editKey.addEventListener('click', () => editField(key));
  editSecret.addEventListener('click', () => editField(secret));
  try {
    const response = await fetch('/api/alpaca-credentials', { cache: 'no-store', headers: { 'X-Track-Local': '1' } });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (result.credentials) {
      key.value = result.credentials.key;
      secret.value = result.credentials.secret;
      status.textContent = '';
    } else {
      status.textContent = 'Todav?a no hay claves guardadas.';
      editField(key);
      editField(secret);
    }
  } catch { status.textContent = 'No se pudo consultar la configuraci?n local.'; }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      const response = await fetch('/api/alpaca-credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: key.value.trim(), secret: secret.value.trim() }) });
      if (!response.ok) throw new Error();
      key.value = key.value.trim(); secret.value = secret.value.trim();
      lockFields();
      status.textContent = 'Claves guardadas en este equipo. La conexi?n con Alpaca a?n est? pendiente.';
    } catch { status.textContent = 'No se pudieron guardar las claves.'; }
    finally { save.disabled = false; }
  });
}
initializeAlpacaCredentials();
