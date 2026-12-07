'use strict';

let updateWatchlistTradeStats = () => {};
const watchlistLoadingTokens = new WeakMap();

function beginWatchlistLoading(...buttons) {
  const active = buttons.filter(Boolean);
  const token = Symbol('loading');
  for (const button of active) {
    let tokens = watchlistLoadingTokens.get(button);
    if (!tokens) { tokens = new Map(); watchlistLoadingTokens.set(button, tokens); }
    tokens.set(token, null);
    button.classList.add('watchlist-button-loading');
    button.setAttribute('aria-busy', 'true');
  }
  const refresh = button => {
    const tokens = watchlistLoadingTokens.get(button);
    const value = tokens?.size === 1 ? tokens.values().next().value : null;
    button.classList.toggle('watchlist-button-determinate', Number.isFinite(value));
    if (Number.isFinite(value)) button.style.setProperty('--watchlist-progress', String(value));
    else button.style.removeProperty('--watchlist-progress');
  };
  const finish = () => {
    for (const button of active) {
      const tokens = watchlistLoadingTokens.get(button);
      if (!tokens) continue;
      tokens.delete(token);
      if (!tokens.size) { button.classList.remove('watchlist-button-loading'); button.removeAttribute('aria-busy'); }
      refresh(button);
    }
  };
  finish.progress = value => {
    for (const button of active) {
      const tokens = watchlistLoadingTokens.get(button);
      if (tokens?.has(token)) { tokens.set(token, Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null); refresh(button); }
    }
  };
  for (const button of active) refresh(button);
  return finish;
}

function watchlistTickerButton(element) {
  const row = element.closest('.watchlist-trade-details');
  return row ? document.querySelector(`.watchlist-trades-toggle[aria-controls="${row.id}"]`) : null;
}

async function initializeWatchlist() {
  const storageKey = 'track-watchlist-v1';
  const maxTickers = 20;
  const fields = [
    ['country', 'Country', 'select'],
    ['float', 'Float (M)', 'number'],
    ['marketCap', 'Mk (M)', 'number'],
    ['news', 'News', 'textarea'],
    ['institutionalOwnership', 'IO (%)', 'number'],
    ['dilutionHistory', 'Dilution Hist', 'select'],
    ['dilutiveShares', 'Dilutive Shares', 'text'],
    ['overheadVolume', 'OH Volume', 'textarea'],
    ['underheadVolume', 'UH Volume', 'textarea'],
    ['zeroZone', 'Zero Zone', 'select'],
    ['extension', 'Ext (%)', 'number']
  ];
  const body = document.getElementById('watchlist-rows');
  const form = document.getElementById('watchlist-add-form');
  const symbolInput = document.getElementById('watchlist-symbol');
  const status = document.getElementById('watchlist-status');
  const table = body.closest('table');
  const columns = [...table.querySelectorAll('col')];
  const headers = [...table.tHead.rows[0].cells];
  const layoutKey = 'track-watchlist-columns-v6';
  const tradeDetails = new Map();
  const countryControls = [];
  const similarityPanels = new Map();
  let watchlistSpikeSource = null;
  let watchlistSpikeEvents = [];
  let watchlistSpikeRequest = null;
  let watchlistPriceIndex = null;
  let watchlistPriceIndexRequest = null;
  let watchlistPriceIndexLoaded = false;
  const similaritySettingsKey = 'track-watchlist-similarity-v1';
  const defaultSimilaritySettings = { country: true, float: { enabled: true, below: 30, above: 30 }, marketCap: { enabled: true, below: 30, above: 30 } };
  let similaritySettings = structuredClone(defaultSimilaritySettings);
  try {
    const saved = JSON.parse(localStorage.getItem(similaritySettingsKey));
    for (const key of ['float', 'marketCap']) {
      const item = saved?.[key];
      if (typeof item?.enabled === 'boolean' && Number.isFinite(item.below) && item.below >= 0 && item.below <= 100 && Number.isFinite(item.above) && item.above >= 0) similaritySettings[key] = item;
    }
    if (typeof saved?.country === 'boolean') similaritySettings.country = saved.country;
  } catch {}
  const settingsPanel = document.querySelector('.watchlist-settings');
  const countrySetting = settingsPanel.querySelector('[data-similar-country]');
  countrySetting.checked = similaritySettings.country;
  for (const key of ['float', 'marketCap']) {
    settingsPanel.querySelector(`[data-similar-enabled="${key}"]`).checked = similaritySettings[key].enabled;
    for (const direction of ['below', 'above']) settingsPanel.querySelector(`[data-similar-${direction}="${key}"]`).value = similaritySettings[key][direction];
  }
  settingsPanel.addEventListener('input', event => {
    const control = event.target;
    if (!control.validity.valid || (control.type === 'number' && control.value === '')) return;
    if (control === countrySetting) similaritySettings.country = control.checked;
    for (const key of ['float', 'marketCap']) {
      if (control.dataset.similarEnabled === key) similaritySettings[key].enabled = control.checked;
      for (const direction of ['below', 'above']) if (control.dataset[`similar${direction[0].toUpperCase()}${direction.slice(1)}`] === key) similaritySettings[key][direction] = Number(control.value);
    }
    try { localStorage.setItem(similaritySettingsKey, JSON.stringify(similaritySettings)); } catch {}
    for (const panel of similarityPanels.values()) panel.refresh();
  });

  let similaritySource;
  let similarityRecords = [];
  let webPanel = null;
  let activeWebLink = null;
  let entries = [];
  let storageReadable = true;
  const localService = location.hostname === '127.0.0.1' && location.port === '8765';

  async function localWatchlistRequest(method, payload) {
    const options = { method };
    if (payload !== undefined) { options.headers = { 'Content-Type': 'application/json' }; options.body = payload; }
    const response = await fetch('/api/watchlist', options);
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || 'Watchlist service unavailable');
    }
    return response.json();
  }

  function getSimilarityRecords() {
    if (similaritySource !== dataset) {
      similaritySource = dataset;
      similarityRecords = buildWatchlistSimilarityIndex(dataset, secCapitalIssuers, secCapitalTrades);
    }
    return similarityRecords;
  }

  function applyColumnWidths(widths) {
    const total = widths.reduce((sum, width) => sum + width, 0);
    widths.forEach((width, index) => { columns[index].style.width = `${width / total * 100}%`; });
  }

  function saveColumnWidths() {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(headers.map(header => header.getBoundingClientRect().width)));
    } catch {}
  }

  try {
    let widths = JSON.parse(localStorage.getItem(layoutKey) || 'null');
    if (!widths) {
      const previousWidths = JSON.parse(localStorage.getItem('track-watchlist-columns-v5') || 'null');
      if (Array.isArray(previousWidths) && previousWidths.length === columns.length + 1) {
        widths = previousWidths.filter((_, index) => index !== 12);
      }
    }
    if (Array.isArray(widths) && widths.length === columns.length && widths.every(width => Number.isFinite(width) && width > 0)) {
      applyColumnWidths(widths);
    }
  } catch {}

  headers.slice(0, -1).forEach((header, index) => {
    const handle = document.createElement('span');
    handle.className = 'watchlist-column-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', `Ajustar ancho: ${header.textContent.trim()}`);
    handle.title = 'Arrastra para ajustar el ancho';
    let drag = null;

    function resize(widths, delta) {
      const next = widths.slice();
      const pairWidth = widths[index] + widths[index + 1];
      const minimum = Math.min(24, pairWidth / 2);
      next[index] = Math.max(minimum, Math.min(pairWidth - minimum, widths[index] + delta));
      next[index + 1] = pairWidth - next[index];
      applyColumnWidths(next);
    }

    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag = { x: event.clientX, widths: headers.map(cell => cell.getBoundingClientRect().width) };
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add('watchlist-resizing');
    });
    handle.addEventListener('pointermove', event => {
      if (drag) resize(drag.widths, event.clientX - drag.x);
    });
    const finish = () => {
      if (!drag) return;
      drag = null;
      document.body.classList.remove('watchlist-resizing');
      saveColumnWidths();
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      resize(headers.map(cell => cell.getBoundingClientRect().width), event.key === 'ArrowRight' ? 4 : -4);
      saveColumnWidths();
    });
    header.append(handle);
  });
  try {
    const local = localService ? (await localWatchlistRequest('GET')).entries : null;
    const saved = local ?? JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(saved) || saved.some(entry => !entry || typeof entry.ticker !== 'string' || !entry.ticker.trim())) {
      throw new Error('Invalid watchlist data');
    }
    entries = saved;
    if (localService && local === null) await localWatchlistRequest('POST', JSON.stringify({ entries }));
  } catch {
    storageReadable = false;
    status.textContent = 'No se pudo leer la lista guardada. Recarga antes de editarla.';
  }

  let saveQueue = Promise.resolve();
  let saveFailed = false;
  let pendingSaves = 0;
  window.addEventListener('beforeunload', event => {
    if (pendingSaves || saveFailed) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  window.trackFlushWatchlist = async () => {
    await saveQueue;
    if (saveFailed && localService) {
      try {
        await localWatchlistRequest('POST', JSON.stringify({ entries }));
        saveFailed = false;
      } catch {}
    }
    return !saveFailed;
  };
  function save() {
    try {
      if (localService) {
        const snapshot = JSON.stringify({ entries });
        pendingSaves++;
        saveQueue = saveQueue.catch(() => {}).then(async () => {
          await localWatchlistRequest('POST', snapshot);
          saveFailed = false;
          status.textContent = '';
        }).catch(() => { saveFailed = true; status.textContent = 'No se pudo guardar. Mantén esta pestaña abierta para conservar los cambios.'; })
          .finally(() => { pendingSaves--; });
      } else {
        localStorage.setItem(storageKey, JSON.stringify(entries));
        saveFailed = false;
        status.textContent = '';
      }
    } catch {
      saveFailed = true;
      status.textContent = 'No se pudo guardar. Mantén esta pestaña abierta para conservar los cambios.';
    }
  }

  function updateFieldHighlight(control, key) {
    const value = control.value.trim();
    const number = Number(value);
    const numeric = value !== '' && Number.isFinite(number);
    const highlighted = (key === 'marketCap' && numeric && number > 90)
      || (key === 'institutionalOwnership' && numeric && number >= 50)
      || (key === 'extension' && numeric && number < 45)
      || (key === 'dilutionHistory' && value === 'Growth');
    control.classList.toggle('watchlist-field-warning', highlighted);
  }

  function countryOptions() {
    const counts = new Map();
    for (const trade of dataset?.trades || []) {
      const country = incorporationCountry(dataset?.tickerProfiles?.[trade.symbol]);
      if (country) counts.set(country, (counts.get(country) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([country]) => [country, country]);
  }

  function populateOptions(control, options, savedValue) {
    const value = String(savedValue ?? '');
    const choices = [['', 'Sin definir'], ...options];
    if (value && !choices.some(([key]) => key === value)) choices.push([value, value]);
    const signature = JSON.stringify(choices);
    if (control.dataset.options !== signature) {
      control.replaceChildren();
      for (const [key, label] of choices) {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = label;
        control.append(option);
      }
      control.dataset.options = signature;
    }
    control.value = value;
  }

  function closeWebPanel(restoreFocus = false) {
    const previousLink = activeWebLink;
    webPanel?.remove();
    webPanel = null;
    activeWebLink = null;
    previousLink?.setAttribute('aria-expanded', 'false');
    previousLink?.removeAttribute('aria-controls');
    document.body.classList.remove('watchlist-web-open');
    if (restoreFocus && previousLink?.isConnected) previousLink.focus();
    requestAnimationFrame(fitRows);
  }

  function openWebPanel(link, linksRow, ticker) {
    if (activeWebLink === link) {
      closeWebPanel(true);
      return;
    }
    closeWebPanel();
    activeWebLink = link;
    webPanel = document.createElement('tr');
    webPanel.className = 'watchlist-web-row';
    const cell = document.createElement('td');
    cell.colSpan = fields.length + 2;
    const panel = document.createElement('section');
    panel.className = 'watchlist-web-panel';
    panel.id = 'watchlist-web-panel';
    panel.setAttribute('aria-label', `${link.textContent}: ${ticker}`);
    const toolbar = document.createElement('div');
    toolbar.className = 'watchlist-web-toolbar';
    const title = document.createElement('strong');
    title.textContent = `${ticker} \u00b7 ${link.textContent}`;
    const externalLink = document.createElement('a');
    externalLink.className = 'watchlist-link';
    externalLink.href = link.href;
    externalLink.target = '_blank';
    externalLink.rel = 'noopener noreferrer';
    externalLink.textContent = 'Abrir fuera';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'secondary';
    close.textContent = 'Cerrar';
    close.addEventListener('click', () => closeWebPanel(true));
    toolbar.append(title, externalLink, close);
    const hint = document.createElement('p');
    hint.className = 'watchlist-web-hint';
    hint.textContent = 'Si la web no se muestra, usa \u00abAbrir fuera\u00bb.';
    const frame = document.createElement('iframe');
    frame.className = 'watchlist-web-frame';
    frame.title = `${link.textContent}: ${ticker}`;
    frame.src = link.href;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allowFullscreen = true;
    panel.append(toolbar, hint, frame);
    cell.append(panel);
    webPanel.append(cell);
    linksRow.after(webPanel);
    link.setAttribute('aria-expanded', 'true');
    link.setAttribute('aria-controls', panel.id);
    document.body.classList.add('watchlist-web-open');
    requestAnimationFrame(() => {
      if (panel.isConnected) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function fitRows() {
    const view = document.getElementById('view-watchlist');
    if (view.hidden) return;
    view.style.setProperty('--watchlist-row-height', '42px');
  }

  function render() {
    closeWebPanel();
    tradeDetails.clear();
    const previousSimilarityPanels = new Map(similarityPanels);
    similarityPanels.clear();
    countryControls.length = 0;
    body.replaceChildren();
    document.getElementById('watchlist-add').disabled = !storageReadable || entries.length >= maxTickers;
    entries.forEach((entry, index) => {
      const row = document.createElement('tr');
      row.className = 'watchlist-entry';
      const tickerCell = document.createElement('th');
      tickerCell.scope = 'row';
      tickerCell.title = entry.ticker;
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'watchlist-trades-toggle';
      expand.textContent = entry.ticker;
      expand.hidden = true;
      expand.setAttribute('aria-expanded', 'false');
      expand.setAttribute('aria-label', `Ver estad\u00edsticas de ${entry.ticker}`);
      tickerCell.append(expand);
      row.append(tickerCell);
      fields.forEach(([key, label, type]) => {
        const cell = document.createElement('td');
        const control = document.createElement(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input');
        control.setAttribute('aria-label', `${entry.ticker}: ${label}`);
        if (key === 'zeroZone') control.classList.add('watchlist-zero-zone');
        if (type === 'select') {
          const options = key === 'country' ? countryOptions()
            : key === 'dilutionHistory' ? ['Dilutive hist', 'Holding', 'Growth'].map(value => [value, value])
              : [['near', 'Cerca'], ['far', 'Lejos']];
          populateOptions(control, options, entry[key]);
          if (key === 'country') countryControls.push({ control, entry });
        } else if (type === 'textarea') {
          const multiline = ['news', 'overheadVolume', 'underheadVolume'].includes(key);
          control.rows = multiline ? 2 : 1;
          if (multiline) control.classList.add('watchlist-two-lines');
        } else {
          control.type = type;
          if (type === 'number') {
            control.step = 'any';
            if (key !== 'extension') control.min = '0';
            if (key === 'institutionalOwnership') control.max = '100';
          }
        }
        control.value = String(entry[key] ?? '');
        control.disabled = !storageReadable;
        updateFieldHighlight(control, key);
        control.addEventListener('input', () => {
          entry[key] = control.value;
          updateFieldHighlight(control, key);
          save();
          similarityPanels.get(entry.ticker)?.refresh();
        });
        cell.append(control);
        row.append(cell);
      });
      const actionCell = document.createElement('td');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'watchlist-remove';
      remove.textContent = '\u2212';
      remove.setAttribute('aria-label', `Eliminar ${entry.ticker}`);
      remove.disabled = !storageReadable;
      remove.addEventListener('click', async () => {
        if (!localService) {
          entries.splice(index, 1);
          save();
          render();
          return;
        }
        body.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = true; });
        document.getElementById('watchlist-add').disabled = true;
        try {
          if (!await window.trackFlushWatchlist()) throw new Error('No se pudieron guardar los cambios pendientes.');
          await localWatchlistRequest('POST', JSON.stringify({ action: 'remove', ticker: entry.ticker }));
          entries = entries.filter(item => item.ticker !== entry.ticker);
          status.textContent = '';
        } catch (error) {
          status.textContent = error.message || 'No se pudo eliminar el ticker y su caché.';
        }
        render();
      });
      actionCell.append(remove);
      row.append(actionCell);
      body.append(row);
      const linksRow = document.createElement('tr');
      linksRow.className = 'watchlist-links-row';
      const tickerSpacer = document.createElement('td');
      tickerSpacer.setAttribute('aria-hidden', 'true');
      const linksCell = document.createElement('td');
      linksCell.colSpan = fields.length + 1;
      const dilutionLink = document.createElement('a');
      dilutionLink.className = 'watchlist-link';
      dilutionLink.textContent = 'DilutionTracker';
      dilutionLink.href = `https://dilutiontracker.com/app/search/${encodeURIComponent(entry.ticker)}`;
      dilutionLink.target = '_blank';
      dilutionLink.rel = 'noopener noreferrer';
      dilutionLink.setAttribute('aria-label', `Abrir ${entry.ticker} en DilutionTracker (nueva pesta\u00f1a)`);
      const finvizLink = document.createElement('a');
      finvizLink.className = 'watchlist-link';
      finvizLink.textContent = 'Finviz';
      finvizLink.href = `https://elite.finviz.com/stock?t=${encodeURIComponent(entry.ticker)}&p=d`;
      finvizLink.target = '_blank';
      finvizLink.rel = 'noopener noreferrer';
      finvizLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Finviz (nueva pesta\u00f1a)`);
      const yahooLink = document.createElement('a');
      yahooLink.className = 'watchlist-link';
      yahooLink.textContent = 'Yahoo';
      yahooLink.href = `https://finance.yahoo.com/quote/${encodeURIComponent(entry.ticker)}/key-statistics/`;
      yahooLink.target = '_blank';
      yahooLink.rel = 'noopener noreferrer';
      yahooLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Yahoo Finance (nueva pesta\u00f1a)`);
      const quantLink = document.createElement('a');
      quantLink.className = 'watchlist-link';
      quantLink.textContent = 'Quant';
      quantLink.href = `https://quantyouredge.com/chart/${encodeURIComponent(entry.ticker)}`;
      quantLink.target = '_blank';
      quantLink.rel = 'noopener noreferrer';
      quantLink.setAttribute('aria-label', `Abrir ${entry.ticker} en Quant (nueva pesta\u00f1a)`);
      for (const link of [dilutionLink]) {
        link.setAttribute('aria-label', `Ver ${entry.ticker} en ${link.textContent} dentro de Watchlist`);
        link.setAttribute('aria-expanded', 'false');
        link.addEventListener('click', event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openWebPanel(link, linksRow, entry.ticker);
        });
      }
      const linksBar = document.createElement('div');
      linksBar.className = 'watchlist-links-bar';
      linksBar.append(dilutionLink, finvizLink, yahooLink, quantLink);
      const captureButton = document.createElement('button');
      captureButton.type = 'button';
      captureButton.className = 'watchlist-capture-action';
      captureButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h3l1.5-2h7L17 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="3.5"/></svg>';
      captureButton.setAttribute('aria-label', `Capturar pantalla para ${entry.ticker}`);
      captureButton.disabled = !localService || !storageReadable;
      captureButton.title = localService ? 'Capturar la pantalla principal' : 'Disponible en la aplicación local';
      const showCapture = document.createElement('button');
      showCapture.type = 'button';
      showCapture.className = 'watchlist-capture-action';
      showCapture.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
      showCapture.setAttribute('aria-label', `Ver última captura de ${entry.ticker}`);
      showCapture.title = 'Ver última captura';
      showCapture.disabled = true;
      const deleteCapture = document.createElement('button');
      deleteCapture.type = 'button';
      deleteCapture.className = 'watchlist-capture-action watchlist-capture-delete';
      deleteCapture.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>';
      deleteCapture.setAttribute('aria-label', `Borrar última captura de ${entry.ticker}`);
      deleteCapture.title = 'Borrar última captura';
      deleteCapture.disabled = true;
      const captureProgress = document.createElement('span');
      captureProgress.className = 'watchlist-capture-progress';
      captureProgress.hidden = true;
      captureProgress.setAttribute('role', 'progressbar');
      captureProgress.setAttribute('aria-label', `Procesando captura de ${entry.ticker}`);
      captureProgress.setAttribute('aria-valuemin', '0');
      captureProgress.setAttribute('aria-valuemax', '100');
      const progressFill = document.createElement('span');
      progressFill.className = 'watchlist-capture-progress-fill';
      captureProgress.append(progressFill);
      let progressHideTimer = null;
      let tickerCaptureProgress = null;
      const progressPhases = { capture: 'Capturando pantalla', ticker: 'Leyendo ticker', chart: 'Interpretando gráfico', done: 'Captura procesada', pending: 'Gráfico pendiente', error: 'Error al capturar' };
      const updateCaptureProgress = (value, phase) => {
        progressFill.style.transform = `scaleX(${Math.max(0, Math.min(1, value / 100))})`;
        captureProgress.setAttribute('aria-valuenow', String(value));
        captureProgress.setAttribute('aria-valuetext', progressPhases[phase] || 'Preparando captura');
        captureProgress.title = progressPhases[phase] || 'Preparando captura';
        const completedPhases = { start: 0, capture: 0, ticker: 1 / 3, chart: 2 / 3, done: 1, pending: 1 };
        tickerCaptureProgress?.(Object.hasOwn(completedPhases, phase) ? completedPhases[phase] : null);
      };
      const setCaptureAvailable = (available, tickerStatus, detectedTicker) => {
        showCapture.disabled = !available;
        deleteCapture.disabled = !available;
        captureButton.classList.toggle('has-capture', available);
        const mismatch = available && tickerStatus === 'mismatch';
        const unverified = available && tickerStatus !== 'match' && !mismatch;
        for (const button of [captureButton, showCapture]) {
          button.classList.toggle('ticker-mismatch', mismatch);
          button.classList.toggle('ticker-unverified', unverified);
        }
        const detail = mismatch ? `Ticker detectado: ${detectedTicker}; esperado: ${entry.ticker}`
          : unverified ? 'Ticker de la captura sin verificar' : available ? 'Ticker leído coincide con la entrada' : 'Sin captura guardada';
        captureButton.title = `Capturar pantalla · ${detail}`;
        showCapture.title = `Ver última captura · ${detail}`;
      };
      if (localService) fetch(`/api/watchlist-capture?ticker=${encodeURIComponent(entry.ticker)}&status=1`)
        .then(response => { if (!response.ok) throw new Error('Status unavailable'); return response.json(); })
        .then(result => setCaptureAvailable(result.available === true, result.tickerStatus, result.detectedTicker))
        .catch(() => { status.textContent = `No se pudo comprobar la captura de ${entry.ticker}.`; });
      const capturePanel = document.createElement('div');
      capturePanel.hidden = true;
      const captureImage = document.createElement('img');
      captureImage.alt = `Última captura guardada para ${entry.ticker}`;
      captureImage.style.maxWidth = '100%';
      captureImage.style.height = 'auto';
      const captureInfo = document.createElement('p');
      captureImage.addEventListener('error', () => { captureInfo.textContent = 'No hay ninguna captura disponible para este ticker.'; });
      const generatedChart = document.createElement('canvas');
      generatedChart.width = 1200;
      generatedChart.height = 360;
      generatedChart.style.maxWidth = '100%';
      generatedChart.setAttribute('aria-label', `Gráfico estimado de un minuto para ${entry.ticker}`);
      const generatedInfo = document.createElement('p');
      capturePanel.append(captureInfo, captureImage, generatedInfo, generatedChart);
      const drawEstimatedBars = (bars, calibration) => {
        const calibratedLayout = Number.isFinite(calibration?.width) && Number.isFinite(calibration?.height)
          && calibration.width >= 200 && calibration.width <= 10000 && calibration.height >= 200 && calibration.height <= 10000
          && Number.isFinite(calibration?.priceTopY) && Number.isFinite(calibration?.priceBottomY)
          && Number.isFinite(calibration?.volumeTopY) && Number.isFinite(calibration?.volumeBottomY)
          && calibration.priceTopY < calibration.priceBottomY && calibration.priceBottomY < calibration.volumeTopY
          && calibration.volumeTopY < calibration.volumeBottomY && calibration.volumeBottomY < calibration.height;
        generatedChart.width = calibratedLayout ? calibration.width : 1200;
        generatedChart.height = calibratedLayout ? calibration.height : 360;
        const ctx = generatedChart.getContext('2d');
        const width = generatedChart.width, height = generatedChart.height;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = '#0d1421'; ctx.fillRect(0, 0, width, height);
        const values = bars.flatMap(bar => [Number(bar.high), Number(bar.low)]).filter(Number.isFinite);
        const calibratedPrices = Number.isFinite(calibration?.priceTop) && Number.isFinite(calibration?.priceBottom) && calibration.priceTop > calibration.priceBottom;
        const high = calibratedPrices ? calibration.priceTop : Math.max(...values);
        const low = calibratedPrices ? calibration.priceBottom : Math.min(...values);
        const span = high - low || 1;
        const volume = Number.isFinite(calibration?.volumeTop) && calibration.volumeTop > 0
          ? calibration.volumeTop : Math.max(1, ...bars.map(bar => Number(bar.volume) || 0));
        const left = calibratedLayout ? 0 : 58, right = calibratedLayout ? width - 53 : width - 12;
        const top = calibratedLayout ? calibration.priceTopY : 18, bottom = calibratedLayout ? calibration.priceBottomY : 250;
        const volTop = calibratedLayout ? calibration.volumeTopY : 267, volBottom = calibratedLayout ? calibration.volumeBottomY : 332;
        const minute = value => { const [hour, part] = value.split(':').map(Number); return hour * 60 + part; };
        const calibratedTime = Number.isFinite(calibration?.firstX) && Number.isFinite(calibration?.firstMinute)
          && Number.isFinite(calibration?.pixelsPerMinute) && calibration.pixelsPerMinute > 0
          && Number.isFinite(calibration?.width);
        const firstMinute = calibratedTime ? calibration.firstMinute - calibration.firstX / calibration.pixelsPerMinute : minute(bars[0].time);
        const minuteCount = calibratedTime ? (calibration.width - 53) / calibration.pixelsPerMinute
          : Math.max(1, minute(bars[bars.length - 1].time) - firstMinute + 1);
        const x = index => left + (minute(bars[index].time) - firstMinute + (calibratedTime ? 0 : .5)) * (right - left) / minuteCount;
        const y = price => bottom - (price - low) / span * (bottom - top);
        bars.forEach((bar, index) => {
          const open = Number(bar.open), close = Number(bar.close);
          const color = close >= open ? '#29d17e' : '#f05b62';
          ctx.strokeStyle = color; ctx.fillStyle = color;
          ctx.beginPath(); ctx.moveTo(x(index), y(Number(bar.high))); ctx.lineTo(x(index), y(Number(bar.low))); ctx.stroke();
          const candleWidth = Math.max(1, Math.min(7, (right - left) / minuteCount * .65));
          ctx.fillRect(x(index) - candleWidth / 2, Math.min(y(open), y(close)), candleWidth, Math.max(1, Math.abs(y(open) - y(close))));
          if (bar.volume !== null) ctx.fillRect(x(index) - candleWidth / 2, volBottom - Number(bar.volume) / volume * (volBottom - volTop), candleWidth, Number(bar.volume) / volume * (volBottom - volTop));
        });
      };
      const displayCapture = () => {
        const finishLoading = beginWatchlistLoading(showCapture, expand);
        capturePanel.hidden = false;
        captureInfo.textContent = '';
        captureImage.src = `/api/watchlist-capture?ticker=${encodeURIComponent(entry.ticker)}&v=${Date.now()}`;
        generatedChart.hidden = true;
        generatedInfo.textContent = 'Preparando gráfico estimado…';
        fetch(`/api/watchlist-capture?ticker=${encodeURIComponent(entry.ticker)}&bars=1`).then(response => {
          if (!response.ok) throw new Error('Chart unavailable');
          return response.json();
        }).then(result => {
          if (!Array.isArray(result.bars) || !result.bars.length) throw new Error('Chart pending');
          drawEstimatedBars(result.bars, result.calibration);
          generatedChart.hidden = false;
          generatedInfo.textContent = '';
        }).catch(() => { generatedInfo.textContent = 'Gráfico pendiente: no se pudo verificar el ticker o interpretar los ejes.'; })
          .finally(finishLoading);
      };
      showCapture.addEventListener('click', () => {
        if (!capturePanel.hidden) capturePanel.hidden = true;
        else displayCapture();
      });
      captureButton.addEventListener('click', async () => {
        const finishLoading = beginWatchlistLoading(expand);
        tickerCaptureProgress = finishLoading.progress;
        captureButton.disabled = true;
        clearTimeout(progressHideTimer);
        captureProgress.hidden = false;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!captureProgress.hidden) captureProgress.classList.add('is-visible');
        }));
        updateCaptureProgress(0, 'start');
        let polling = true;
        const pollProgress = async () => {
          if (!polling) return;
          try {
            const response = await fetch(`/api/watchlist-capture-progress?ticker=${encodeURIComponent(entry.ticker)}`);
            if (response.ok && polling) {
              const state = await response.json();
              if (polling && state.phase !== 'idle') updateCaptureProgress(state.value, state.phase);
            }
          } catch {}
          if (polling) setTimeout(pollProgress, 300);
        };
        setTimeout(pollProgress, 300);
        try {
          const response = await fetch('/api/watchlist-capture', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticker: entry.ticker })
          });
          if (!response.ok) throw new Error('Capture failed');
          const result = await response.json();
          updateCaptureProgress(100, result.barsStatus === 'ready' ? 'done' : 'pending');
          setCaptureAvailable(true, result.tickerStatus, result.detectedTicker);
          capturePanel.hidden = true;
          captureImage.removeAttribute('src');
        } catch {
          updateCaptureProgress(100, 'error');
          status.textContent = `No se pudo capturar la pantalla para ${entry.ticker}.`;
        } finally {
          polling = false;
          tickerCaptureProgress = null;
          captureButton.disabled = false;
          progressHideTimer = setTimeout(() => {
            captureProgress.classList.remove('is-visible');
            progressHideTimer = setTimeout(() => { captureProgress.hidden = true; }, 220);
          }, 800);
          finishLoading();
        }
      });
      deleteCapture.addEventListener('click', async () => {
        const finishLoading = beginWatchlistLoading(expand, deleteCapture);
        deleteCapture.disabled = true;
        try {
          const response = await fetch('/api/watchlist-capture', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticker: entry.ticker, action: 'delete' })
          });
          if (!response.ok) throw new Error('Delete failed');
          const result = await response.json();
          setCaptureAvailable(result.available, result.tickerStatus, result.detectedTicker);
          capturePanel.hidden = true;
          captureImage.removeAttribute('src');
        } catch {
          deleteCapture.disabled = false;
          status.textContent = `No se pudo borrar la captura de ${entry.ticker}.`;
        } finally {
          finishLoading();
        }
      });
      linksBar.append(captureButton, showCapture, deleteCapture, captureProgress);
      linksCell.append(linksBar, capturePanel);
      linksRow.append(tickerSpacer, linksCell);
      body.append(linksRow);
      const similar = previousSimilarityPanels.get(entry.ticker) || createWatchlistSimilarPanel(entry, {
        columnCount: fields.length + 2,
        getSettings: () => similaritySettings,
        getSource: () => dataset,
        getRecords: getSimilarityRecords,
        onLayout: () => requestAnimationFrame(fitRows)
      });
      similarityPanels.set(entry.ticker, similar);
      const detailRow = document.createElement('tr');
      detailRow.className = 'watchlist-trade-details';
      detailRow.id = `watchlist-trades-${index}`;
      detailRow.hidden = true;
      const detailCell = document.createElement('td');
      detailCell.colSpan = fields.length + 2;
      detailRow.append(detailCell);
      body.append(detailRow);
      const separator = document.createElement('tr');
      separator.className = 'watchlist-ticker-separator';
      separator.setAttribute('aria-hidden', 'true');
      const separatorCell = document.createElement('td');
      separatorCell.colSpan = fields.length + 2;
      separator.append(separatorCell);
      body.append(separator);
      expand.setAttribute('aria-controls', detailRow.id);
      expand.addEventListener('click', () => {
        const opening = detailRow.hidden;
        for (const item of tradeDetails.values()) {
          item.row.hidden = true;
          item.button.setAttribute('aria-expanded', 'false');
        }
        detailRow.hidden = !opening;
        expand.setAttribute('aria-expanded', String(opening));
        if (opening) {
          const finishLoading = beginWatchlistLoading(expand);
          requestAnimationFrame(() => setTimeout(() => {
            if (!expand.isConnected || detailRow.hidden) { finishLoading(); return; }
            try {
              updateWatchlistTradeStats(entry.ticker);
              const item = tradeDetails.get(entry.ticker);
              const requests = [watchlistSpikeRequest, watchlistPriceIndexRequest, item?.preparedPromise].filter(Boolean);
              if (!requests.length) finishLoading.progress(1);
              let completed = 0;
              for (const request of requests) Promise.resolve(request).finally(() => {
                completed++;
                finishLoading.progress(completed / requests.length);
              }).catch(() => {});
              Promise.allSettled(requests).finally(finishLoading);
            } catch (error) {
              finishLoading();
              console.error('Watchlist ticker:', error);
            }
          }, 0));
        }
        requestAnimationFrame(fitRows);
      });
      tradeDetails.set(entry.ticker, { row: detailRow, cell: detailCell, button: expand, index, signature: '' });
    });
    updateWatchlistTradeStats();
    requestAnimationFrame(fitRows);
  }

  updateWatchlistTradeStats = (onlyTicker = null) => {
    if (dataset && watchlistSpikeSource !== dataset && !watchlistSpikeRequest && typeof fetchSpikeIndex === 'function') {
      const source = dataset;
      watchlistSpikeSource = source;
      watchlistSpikeEvents = [];
      watchlistSpikeRequest = fetchSpikeIndex(source).then(index => {
        if (dataset === source && index) watchlistSpikeEvents = index.events;
      }).catch(() => {}).finally(() => {
        watchlistSpikeRequest = null;
        if (dataset === source) updateWatchlistTradeStats();
      });
    }
    if (!watchlistPriceIndexLoaded && !watchlistPriceIndexRequest) {
      watchlistPriceIndexRequest = fetchPriceFile('data/prices/index.json').then(index => {
        watchlistPriceIndex = index;
      }).catch(() => {}).finally(() => {
        watchlistPriceIndexRequest = null;
        watchlistPriceIndexLoaded = true;
        updateWatchlistTradeStats();
      });
    }
    const options = countryOptions();
    for (const { control, entry } of countryControls) populateOptions(control, options, entry.country);
    for (const item of similarityPanels.values()) item.refresh();
    for (const [ticker, item] of tradeDetails) {
      if (onlyTicker && ticker !== onlyTicker) continue;
      const history = dataset && typeof indexedTickerTrades === 'function' ? indexedTickerTrades(ticker, dataset) : (dataset?.trades || []).filter(trade => trade.symbol.toUpperCase() === ticker.toUpperCase());
      const tickerSpikes = watchlistSpikeSource === dataset ? watchlistSpikeEvents.filter(event => event.ticker === ticker) : [];
      item.button.hidden = false;
      if (item.preparedDataset !== dataset) {
        item.preparedDataset = dataset;
        item.preparedRequested = false;
        item.prepared = null;
      }
      if (history.length && !item.row.hidden && !item.preparedRequested && typeof fetchGenerated === 'function') {
        item.preparedRequested = true;
        const originalDataset = dataset;
        item.preparedPromise = fetchGenerated(`tickers/${ticker}.json`).then(prepared => {
          if (dataset !== originalDataset || tradeDetails.get(ticker) !== item) return;
          if (prepared?.schemaVersion === 1 && prepared.symbol === ticker && typeof queryTradeIndex !== 'undefined' && queryTradeIndex?.tickerSignatures?.[ticker] === prepared.tradeSignature) item.prepared = prepared;
          if (!item.row.hidden) updateWatchlistTradeStats(ticker);
        }).finally(() => { item.preparedPromise = null; });
      }
      const rows = displayPnlRows(history);
      const preparedStats = typeof queryTradeIndex !== 'undefined' && queryTradeIndex && item.prepared
        ? (pnlDisplayUnit === 'r' ? item.prepared.statisticsR : item.prepared.statistics) : null;
      const usePrepared = preparedStats && preparedStats.trades === rows.length && item.prepared.tradeIds.length === history.length;
      const stats = usePrepared || !rows.length ? null : statistics(rows);
      const values = [
        ['Trades', String(history.length)],
        ['PnL', signed(usePrepared ? preparedStats.pnl : stats?.pnl ?? 0)],
        ['Win rate', pct(usePrepared ? preparedStats.wins : stats?.wins.length ?? 0, rows.length)],
        ['Profit factor', usePrepared ? preparedStats.profitFactorUnbounded ? '\u221e' : num(preparedStats.profitFactor) : stats?.pf === Infinity ? '\u221e' : num(stats?.pf ?? 0)],
        ['PnL medio', money(usePrepared ? preparedStats.meanPnl ?? 0 : stats?.expectancy ?? 0)],
        ['Mejor trade', rows.length ? signed(usePrepared ? preparedStats.bestPnl : Math.max(...stats.values)) : '\u2014'],
        ['Peor trade', rows.length ? signed(usePrepared ? preparedStats.worstPnl : Math.min(...stats.values)) : '\u2014']
      ];
      const missing = history.length - rows.length;

      const latestDate = history.length ? history.map(trade => tradePriceDate(trade)).sort().at(-1) : null;
      const latest = history.filter(trade => tradePriceDate(trade) === latestDate).sort((a, b) => Date.parse(a.opened) - Date.parse(b.opened));
      const lastRecord = latest.length ? getSimilarityRecords().find(record => record.trade.id === latest.at(-1).id) : null;
      const country = incorporationCountry(dataset?.tickerProfiles?.[ticker]) || 'Sin confirmar';
      const historicalFloat = lastRecord?.float;
      const marketCap = lastRecord?.marketCap;
      const formatMillions = value => Number.isFinite(value) ? `${num(value / 1e6, 2)} M` : 'Sin dato revisado';
      const referenceValues = [['País de incorporación', country], ['Float histórico', formatMillions(historicalFloat?.value)], ['Capitalización estimada', formatMillions(marketCap?.value)]];
      const tradeDates = [...new Set(history.map(tradePriceDate))].sort().reverse();
      const spikeDates = [...new Set(tickerSpikes.map(event => event.date))].sort().reverse();
      const markupValues = entries => entries.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('');
      const spikeValue = (value, formatter) => Number.isFinite(value) ? formatter(value) : '—';
      const spikeHeaders = [
        ['Fecha', 'Fecha del evento en Nueva York. S indica que no hay un trade asociado ese día.'],
        ['Sesión', 'Sesión del mercado indicada en el registro del spike.'],
        ['Gap %', 'Variación porcentual de apertura respecto al cierre previo, según el registro fuente.'],
        ['Spike %', 'Porcentaje de subida del spike indicado en el registro fuente.'],
        ['Cambio cierre %', 'Variación porcentual al cierre indicada en el registro fuente.'],
        ['Cierre previo', 'Precio de cierre anterior indicado en el registro, en USD.'],
        ['Open', 'Precio de apertura indicado en el registro, en USD.'],
        ['High', 'Precio máximo indicado en el registro, en USD.'],
        ['Close', 'Precio de cierre indicado en el registro, en USD.'],
        ['Volumen', 'Volumen de acciones indicado en el registro fuente.'],
        ['Capitalización', 'Capitalización de mercado indicada en el registro fuente, en USD; no está verificada independientemente.'],
        ['Public float · USD', 'Valor monetario del public float indicado en el registro fuente, en USD; no es un número de acciones.'],
        ['Acciones en circulación', 'Número de acciones en circulación indicado en el registro fuente; no está verificado independientemente.']
      ];
      const spikeRows = tickerSpikes.slice().sort((a, b) => b.date.localeCompare(a.date)).map(event => {
        const dateLabel = event.date.split('-').reverse().join('/') + (event.tradeIds.length ? '' : ' S');
        const values = [
          dateLabel, event.session,
          spikeValue(event.gapPercentage, value => `${num(value, 2)}%`),
          spikeValue(event.spikePercentage, value => `${num(value, 2)}%`),
          spikeValue(event.closePercentage, value => `${num(value, 2)}%`),
          spikeValue(event.previousClose, usdMoney), spikeValue(event.open, usdMoney),
          spikeValue(event.high, usdMoney), spikeValue(event.close, usdMoney),
          Number.isFinite(event.volume) ? integerFormat.format(event.volume) : '—',
          spikeValue(event.marketCapSourceUsd, usdMoney), spikeValue(event.publicFloatUsd, usdMoney),
          spikeValue(event.sharesOutstanding, value => integerFormat.format(value))
        ];
        return `<tr>${values.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`;
      }).join('');
      const spikeMarkup = tickerSpikes.length ? `<details class="watchlist-spikes"><summary aria-label="Mostrar u ocultar la tabla de spikes"><span class="watchlist-spike-open-icon" aria-hidden="true">▼</span><span class="watchlist-spike-closed-icon" aria-hidden="true">▶</span><span class="watchlist-spike-collapsed-label">Spikes</span></summary><div class="watchlist-spike-table-wrap"><table class="watchlist-spike-table" data-default-sort-column="3" data-default-sort-direction="descending"><thead><tr>${spikeHeaders.map(([header, description]) => `<th title="${esc(description)}">${esc(header)}</th>`).join('')}</tr></thead><tbody>${spikeRows}</tbody></table></div></details>` : '';
      const sessionDates = [...new Set([...tradeDates, ...spikeDates])];
      const sessions = sessionDates.map(date => ({ date, spike: spikeDates.includes(date) && !tradeDates.includes(date) }))
        .sort((a, b) => b.date.localeCompare(a.date));
      const sessionButtons = sessions.map((session, index) => `<button type="button" class="watchlist-session-button secondary" data-session-index="${index}" aria-pressed="false" disabled>${esc(session.date.split('-').reverse().join('/') + (session.spike ? ' S' : ''))}</button>`).join('');
      const sessionCharts = sessions.map((session, index) => `<div class="watchlist-session-chart" data-session-index="${index}" hidden>${calendarPriceMarkup(`watchlist-${item.index}-${index}`)}</div>`).join('');
      const sessionsMarkup = `<div class="watchlist-session-buttons" role="group" aria-label="Gráficos por sesión">${sessionButtons}</div><div class="watchlist-study-buttons" role="group" aria-label="Estudios del movimiento">${sessions.length ? '<span class="watchlist-study-state" role="status">Comprobando...</span><button type="button" class="secondary watchlist-study-button" data-study="movements" aria-pressed="false">Movimientos</button><button type="button" class="secondary watchlist-study-button" data-study="mean" aria-pressed="false">Movimiento medio</button><button type="button" class="secondary watchlist-study-button" data-study="median" aria-pressed="false">Movimiento mediano</button>' : ''}<button type="button" class="secondary watchlist-study-button" data-study="similar" aria-pressed="false">Rango Estadístico</button><button type="button" class="secondary watchlist-study-button" data-study="followups" aria-pressed="false">Seguimientos</button></div><div class="watchlist-session-charts">${sessionCharts}</div><div class="watchlist-study-panel" hidden></div>`;
      const referenceNote = `Referencias hist\u00f3ricas de la sesi\u00f3n ${latestDate}.${historicalFloat ? ` Float: ${historicalFloat.asOf}.` : ''}${marketCap ? ' Capitalizaci\u00f3n calculada para la entrada.' : ''}`;
      const historyMarkup = history.length ? `<dl class="watchlist-history-stats" title="${esc(referenceNote)}">${markupValues(referenceValues)}</dl><dl class="watchlist-history-stats watchlist-trade-stats">${markupValues(values)}</dl>${missing ? `<p class="watchlist-history-label">${missing} trades sin R excluidos de los resultados.</p>` : ''}` : '<p class="watchlist-history-label">Sin trades realizados en este ticker.</p>';
      const html = `${historyMarkup}${spikeMarkup}<div class="watchlist-similar-host"></div>${sessionsMarkup}`;
      if (item.signature !== html) {
        item.cell.innerHTML = html;
        item.cell.querySelector('.watchlist-similar-host').append(similarityPanels.get(ticker).disclosure);
        const spikes = item.cell.querySelector('.watchlist-spikes');
        if (spikes) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'watchlist-spike-columns';
          button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"></circle><path d="m15 15 5 5"></path></svg>';
          const updateColumns = () => {
            spikes.classList.toggle('show-all-columns', !!item.showAllSpikeColumns);
            button.setAttribute('aria-pressed', String(!!item.showAllSpikeColumns));
            button.setAttribute('aria-label', item.showAllSpikeColumns ? 'Mostrar columnas principales' : 'Mostrar todas las columnas');
            button.title = button.getAttribute('aria-label');
          };
          button.addEventListener('click', () => {
            item.showAllSpikeColumns = !item.showAllSpikeColumns;
            updateColumns();
          });
          spikes.insertBefore(button, spikes.querySelector('.watchlist-spike-table-wrap'));
          updateColumns();
        }
        item.signature = html;
      }
      const studyPanel = item.cell.querySelector('.watchlist-study-panel');
      if (studyPanel && !studyPanel.studyInitialized) {
        studyPanel.studyInitialized = true;
        studyPanel.dataset.ticker = ticker;
        checkPriceStudyStatus(studyPanel, ticker);
        item.cell.querySelectorAll('.watchlist-study-button').forEach(button => button.addEventListener('click', () => {
          const opening = studyPanel.hidden || studyPanel.dataset.kind !== button.dataset.study;
          const switching = opening && !studyPanel.hidden;
          studyPanel.style.minHeight = switching ? `${studyPanel.getBoundingClientRect().height}px` : '';
          item.cell.querySelectorAll('.watchlist-session-chart').forEach(chart => { chart.hidden = true; });
          item.cell.querySelectorAll('.watchlist-session-button, .watchlist-study-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          studyPanel.hidden = !opening;
          studyPanel.dataset.kind = button.dataset.study;
          button.setAttribute('aria-pressed', String(opening));
          if (opening && ['similar', 'followups'].includes(button.dataset.study)) { studyPanel.studyRequest = null; showWatchlistPatternStudy(studyPanel, ticker); }
          else if (opening) showPriceStudy(studyPanel, ticker, button.dataset.study);
          else studyPanel.studyRequest = null;
        }));
        studyPanel.addEventListener('price-study-updated', () => {
          studyPanel.studyDataStatus = 'stale';
          checkPriceStudyStatus(studyPanel, ticker);
          if (!studyPanel.hidden && studyPanel.dataset.kind && !['similar', 'followups'].includes(studyPanel.dataset.kind)) showPriceStudy(studyPanel, ticker, studyPanel.dataset.kind);
        });
      }
      if (!item.row.hidden) item.cell.querySelectorAll('.watchlist-session-chart').forEach(container => {
        if (container.availabilityRequested) return;
        container.availabilityRequested = true;
        const index = Number(container.dataset.sessionIndex);
        const session = sessions[index];
        const panel = container.querySelector('.calendar-ticker-price');
        const button = item.cell.querySelector(`.watchlist-session-button[data-session-index="${index}"]`);
        const sessionDate = session.date;
        const sessionTrades = history.filter(trade => tradePriceDate(trade) === sessionDate);
        const sessionEvent = tickerSpikes.find(event => event.date === sessionDate) || null;
        const spikeEvent = session.spike ? sessionEvent : null;
        const converted = new Map(displayPnlRows(sessionTrades).map(trade => [trade.id, trade]));
        const chartTrades = sessionTrades.map(trade => converted.get(trade.id) || { ...trade, pnl: NaN });
        button.addEventListener('click', () => {
          const opening = container.hidden;
          const study = item.cell.querySelector('.watchlist-study-panel');
          if (study) { study.hidden = true; study.studyRequest = null; study.style.minHeight = ''; }
          item.cell.querySelectorAll('.watchlist-study-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          item.cell.querySelectorAll('.watchlist-session-chart').forEach(chart => { chart.hidden = true; });
          item.cell.querySelectorAll('.watchlist-session-button').forEach(control => control.setAttribute('aria-pressed', 'false'));
          container.hidden = !opening;
          button.setAttribute('aria-pressed', String(opening));
          if (opening && !panel.priceRequest) renderWatchlistPriceChart(panel, chartTrades, spikeEvent, sessionEvent);
        });
        fetchPriceFile('data/prices/index.json').then(indexData => {
          if (!container.isConnected) return;
          const sources = SpikeReviewCalendar.selectSources(indexData.tickers?.[ticker]?.[sessionDate]?.sources);
          const available = sources.some(source => source.barCount === undefined || source.barCount > 0);
          button.disabled = !available;
          if (!available) button.title = 'Sin datos de precios para esta sesión';
        }).catch(() => {
          if (!container.isConnected) return;
          button.disabled = false;
          button.title = 'No se ha podido comprobar la disponibilidad de precios';
        });
      });
    }
    requestAnimationFrame(fitRows);
  };

  document.getElementById('watchlist-add').disabled = !storageReadable;
  document.getElementById('watchlist-add').addEventListener('click', () => {
    if (!storageReadable || entries.length >= maxTickers) return;
    form.hidden = false;
    symbolInput.focus();
  });
  document.getElementById('watchlist-cancel').addEventListener('click', () => {
    form.reset();
    symbolInput.setCustomValidity('');
    form.hidden = true;
    document.getElementById('watchlist-add').focus();
  });
  symbolInput.addEventListener('input', () => symbolInput.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!storageReadable || entries.length >= maxTickers) return;
    const ticker = symbolInput.value.trim().toUpperCase();
    if (!ticker || entries.some(entry => entry.ticker.toUpperCase() === ticker)) {
      symbolInput.setCustomValidity(ticker ? 'Este ticker ya está en la watchlist.' : 'Introduce un ticker.');
      symbolInput.reportValidity();
      return;
    }
    entries.push({ ticker });
    save();
    render();
    form.reset();
    form.hidden = true;
    const addedRow = body.querySelectorAll('.watchlist-entry')[entries.length - 1];
    const historyButton = addedRow.querySelector('.watchlist-trades-toggle');
    if (!historyButton.hidden) historyButton.click();
    addedRow.querySelector('input').focus();
  });
  window.addEventListener('resize', fitRows);
  window.addEventListener('hashchange', () => requestAnimationFrame(fitRows));
  render();
}
