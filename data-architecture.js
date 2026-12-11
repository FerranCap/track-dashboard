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
  for (const item of document.querySelectorAll('.storage-map-row > span, .storage-tree-name')) {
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
