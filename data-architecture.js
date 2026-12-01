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
    const generated = new Date(payload.generatedAt);
    const updated = Number.isFinite(generated.getTime()) ? generated.toLocaleString('es-ES') : 'fecha no disponible';
    status.textContent = `Medición en disco del repositorio · actualizado ${updated}. Las filas anidadas ya están incluidas en el tamaño de su carpeta principal. prices/ cuenta los originales DBN y Parquet del repositorio; la web publica los charts e índices necesarios.`;
  } catch (error) {
    for (const row of document.querySelectorAll('[data-storage-value]')) row.textContent = 'No disponible';
    status.textContent = 'No hay una medición de tamaño disponible. Ejecuta python scripts/build_storage_sizes.py.';
    console.warn('Architecture storage inventory unavailable:', error);
  }
}

loadArchitectureStorage();
