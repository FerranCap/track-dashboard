'use strict';

const ALARMS_STORAGE_KEY = 'track-dashboard-alarms-v1';
const ALARMS_LOCAL_SERVICE = location.hostname === '127.0.0.1' && location.port === '8765';
let alarms = [];
let alarmsVolume = 80;
let alarmEditingId = null;
let alarmAudioContext = null;
let alarmsStorageAvailable = true;
let alarmsSaveQueue = Promise.resolve();
let alarmsSaveFailed = false;
let alarmsSavePending = 0;

function alarmValidate(items) {
  if (!Array.isArray(items) || items.length > 1000) throw new Error('Invalid alarm list');
  return items.filter(item => item && typeof item.id === 'string' && typeof item.text === 'string'
    && item.text.trim() && Number.isFinite(item.triggerAt) && Number.isFinite(item.createdAt)
    && ['active', 'triggered', 'disabled'].includes(item.status))
    .map(item => ({
      id: item.id,
      text: item.text.slice(0, 500),
      createdAt: item.createdAt,
      triggerAt: item.triggerAt,
      triggeredAt: Number.isFinite(item.triggeredAt) ? item.triggeredAt : null,
      delayMinutes: Number.isInteger(item.delayMinutes) && item.delayMinutes >= 1 && item.delayMinutes <= 525600
        ? item.delayMinutes : Math.max(1, Math.min(525600, Math.round((item.triggerAt - item.createdAt) / 60000))),
      status: item.status
    }));
}

function alarmReadStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(ALARMS_STORAGE_KEY) || 'null');
    if (!saved) return [];
    if (saved.schemaVersion !== 1) throw new Error('Invalid alarm storage');
    alarmsVolume = Number.isInteger(saved.volume) ? Math.max(0, Math.min(100, saved.volume)) : 80;
    return alarmValidate(saved.alarms);
  } catch {
    alarmsStorageAvailable = false;
    return [];
  }
}

async function alarmLocalRequest(method, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = payload;
  }
  const response = await fetch('/api/alarms', options);
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || 'Alarm service unavailable');
  }
  return response.json();
}

async function alarmLoad() {
  if (!ALARMS_LOCAL_SERVICE) return alarmReadStorage();
  const response = await alarmLocalRequest('GET');
  alarmsVolume = Number.isInteger(response.volume) ? Math.max(0, Math.min(100, response.volume)) : 80;
  const saved = response.alarms;
  if (saved === null) {
    const legacy = alarmReadStorage();
    await alarmLocalRequest('POST', JSON.stringify({ alarms: legacy, volume: alarmsVolume }));
    return legacy;
  }
  return alarmValidate(saved);
}

function alarmPersist() {
  if (!ALARMS_LOCAL_SERVICE) {
    try {
      localStorage.setItem(ALARMS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, alarms, volume: alarmsVolume }));
      alarmsStorageAvailable = true;
      return Promise.resolve(true);
    } catch {
      alarmsStorageAvailable = false;
      return Promise.resolve(false);
    }
  }
  const snapshot = JSON.stringify({ alarms, volume: alarmsVolume });
  alarmsSavePending++;
  alarmsSaveQueue = alarmsSaveQueue.catch(() => {}).then(async () => {
    await alarmLocalRequest('POST', snapshot);
    alarmsSaveFailed = false;
  }).catch(() => {
    alarmsSaveFailed = true;
  }).finally(() => {
    alarmsSavePending--;
  });
  return alarmsSaveQueue.then(() => !alarmsSaveFailed);
}

function alarmFormatTime(value) {
  return new Intl.DateTimeFormat('es-ES', {
    timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value)) + ' ET';
}

function alarmFormatRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours} h ${minutes} min`;
  if (minutes) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

function alarmStatusLabel(item) {
  if (item.status === 'triggered') return `Ha sonado · ${alarmFormatTime(item.triggeredAt || item.triggerAt)}`;
  if (item.status === 'disabled') return 'Desactivada';
  return `Activa · ${alarmFormatTime(item.triggerAt)}`;
}

function alarmRender() {
  if (alarmEditingId) return;
  const list = document.getElementById('alarm-list');
  const now = Date.now();
  const ordered = [...alarms].sort((a, b) => {
    if (a.status === 'active' && b.status !== 'active') return -1;
    if (b.status === 'active' && a.status !== 'active') return 1;
    return a.status === 'active' ? a.triggerAt - b.triggerAt : (b.triggeredAt || b.createdAt) - (a.triggeredAt || a.createdAt);
  });
  list.replaceChildren();
  if (!ordered.length) {
    const empty = document.createElement('p');
    empty.className = 'alarm-empty mini-caption';
    empty.textContent = 'Todavía no hay alarmas.';
    list.append(empty);
    return;
  }
  for (const item of ordered) {
    const row = document.createElement('article');
    row.className = `alarm-item alarm-${item.status}`;
    const details = document.createElement('div');
    details.className = 'alarm-item-details';
    const text = document.createElement('p');
    text.className = 'alarm-item-text';
    text.textContent = item.text;
    const state = document.createElement('p');
    state.className = 'alarm-item-state';
    state.textContent = item.status === 'active'
      ? `${alarmStatusLabel(item)} · en ${alarmFormatRemaining(item.triggerAt - now)}`
      : alarmStatusLabel(item);
    details.append(text, state);
    const actions = document.createElement('div');
    actions.className = 'alarm-item-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'secondary';
    edit.dataset.alarmAction = 'edit';
    edit.dataset.alarmId = item.id;
    edit.textContent = 'Editar';
    actions.append(edit);
    if (item.status === 'active') {
      const disable = document.createElement('button');
      disable.type = 'button';
      disable.className = 'secondary';
      disable.dataset.alarmAction = 'disable';
      disable.dataset.alarmId = item.id;
      disable.textContent = 'Desactivar';
      actions.append(disable);
    } else {
      const reactivate = document.createElement('button');
      reactivate.type = 'button';
      reactivate.className = 'secondary';
      reactivate.dataset.alarmAction = 'reactivate';
      reactivate.dataset.alarmId = item.id;
      reactivate.textContent = 'Reactivar';
      actions.append(reactivate);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'alarm-remove secondary';
    remove.dataset.alarmAction = 'remove';
    remove.dataset.alarmId = item.id;
    remove.textContent = 'Eliminar';
    actions.append(remove);
    const editor = document.createElement('form');
    editor.className = 'alarm-edit-form';
    editor.dataset.alarmId = item.id;
    editor.hidden = true;
    const minutesLabel = document.createElement('label');
    minutesLabel.textContent = 'Minutos';
    const minutesInput = document.createElement('input');
    minutesInput.type = 'number';
    minutesInput.min = '1';
    minutesInput.max = '525600';
    minutesInput.step = '1';
    minutesInput.value = String(item.delayMinutes);
    minutesInput.required = true;
    minutesLabel.append(minutesInput);
    const textLabel = document.createElement('label');
    textLabel.textContent = 'Texto de la alarma';
    const textInput = document.createElement('input');
    textInput.type = 'text';
    textInput.maxLength = 500;
    textInput.value = item.text;
    textInput.required = true;
    textLabel.append(textInput);
    const saveEdit = document.createElement('button');
    saveEdit.type = 'submit';
    saveEdit.textContent = 'Guardar';
    const cancelEdit = document.createElement('button');
    cancelEdit.type = 'button';
    cancelEdit.className = 'secondary';
    cancelEdit.dataset.alarmAction = 'cancel-edit';
    cancelEdit.dataset.alarmId = item.id;
    cancelEdit.textContent = 'Cancelar';
    editor.append(minutesLabel, textLabel, saveEdit, cancelEdit);
    row.append(details, actions, editor);
    list.append(row);
  }
}

async function alarmChime() {
  if (alarmsVolume <= 0) return;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    alarmAudioContext ||= new AudioContextClass();
    if (alarmAudioContext.state === 'suspended') await alarmAudioContext.resume();
    const start = alarmAudioContext.currentTime;
    [660, 880].forEach((frequency, index) => {
      const oscillator = alarmAudioContext.createOscillator();
      const gain = alarmAudioContext.createGain();
      const onset = start + index * 0.16;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, onset);
      gain.gain.linearRampToValueAtTime(0.65 * alarmsVolume / 100, onset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, onset + 0.13);
      oscillator.connect(gain);
      gain.connect(alarmAudioContext.destination);
      oscillator.start(onset);
      oscillator.stop(onset + 0.14);
    });
    await new Promise(resolve => window.setTimeout(resolve, 650));
  } catch {}
}

function alarmSpeak(items) {
  const status = document.getElementById('alarm-status');
  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
    status.textContent = 'La alarma ha sonado, pero la voz no está disponible en este navegador.';
    return;
  }
  try {
    const utterance = new SpeechSynthesisUtterance(items.map(item => item.text).join('. '));
    utterance.lang = 'es-ES';
    utterance.rate = 0.8;
    utterance.volume = alarmsVolume / 100;
    window.speechSynthesis.speak(utterance);
    status.textContent = items.length === 1 ? 'Alarma anunciada por voz.' : `${items.length} alarmas anunciadas por voz.`;
  } catch {
    status.textContent = 'La alarma ha sonado, pero no se pudo iniciar la voz.';
  }
}

async function alarmCheckDue() {
  const now = Date.now();
  const due = alarms.filter(item => item.status === 'active' && item.triggerAt <= now);
  if (!due.length) return;
  for (const item of due) {
    item.status = 'triggered';
    item.triggeredAt = now;
  }
  const saved = await alarmPersist();
  alarmRender();
  await alarmChime();
  alarmSpeak(due);
  if (!saved) document.getElementById('alarm-status').textContent = 'La alarma sonó, pero no se pudo guardar el cambio.';
}

async function initializeAlarms() {
  const form = document.getElementById('alarm-form');
  const list = document.getElementById('alarm-list');
  const status = document.getElementById('alarm-status');
  const submit = form.querySelector('[type="submit"]');
  window.trackFlushAlarms = async () => {
    await alarmsSaveQueue;
    if (alarmsSaveFailed && ALARMS_LOCAL_SERVICE) {
      try {
        await alarmLocalRequest('POST', JSON.stringify({ alarms, volume: alarmsVolume }));
        alarmsSaveFailed = false;
      } catch {}
    }
    return !alarmsSaveFailed;
  };
  submit.disabled = true;
  try {
    alarms = await alarmLoad();
    alarmsStorageAvailable = true;
  } catch {
    alarmsStorageAvailable = false;
    status.textContent = 'No se pudieron leer las alarmas guardadas.';
    alarmRender();
    return;
  }
  submit.disabled = false;
  const volumeControl = document.getElementById('alarm-volume');
  const volumeLabel = document.getElementById('alarm-volume-label');
  volumeControl.value = String(alarmsVolume);
  volumeControl.style.setProperty('--volume-level', `${alarmsVolume}%`);
  volumeLabel.value = `${alarmsVolume}%`;
  volumeControl.addEventListener('input', () => {
    alarmsVolume = Number(volumeControl.value);
    volumeControl.style.setProperty('--volume-level', `${alarmsVolume}%`);
    volumeLabel.value = `${alarmsVolume}%`;
  });
  volumeControl.addEventListener('change', async () => {
    if (!await alarmPersist()) status.textContent = 'No se pudo guardar el volumen de las alarmas.';
  });
  alarmRender();
  await alarmCheckDue();
  window.setInterval(() => {
    alarmCheckDue();
    alarmRender();
  }, 1000);
  if (!ALARMS_LOCAL_SERVICE) {
    window.addEventListener('storage', event => {
      if (event.key !== ALARMS_STORAGE_KEY) return;
      alarms = alarmReadStorage();
      alarmCheckDue();
      alarmRender();
    });
  }
  window.addEventListener('beforeunload', event => {
    if (alarmsSavePending || alarmsSaveFailed) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!alarmsStorageAvailable) return;
    const delay = Number(document.getElementById('alarm-delay').value);
    const text = document.getElementById('alarm-text').value.trim();
    if (!Number.isInteger(delay) || delay < 1 || delay > 525600 || !text || text.length > 500) return;
    const now = Date.now();
    const alarm = {
      id: globalThis.crypto?.randomUUID?.() || `alarm-${now}-${Math.random().toString(36).slice(2)}`,
      text,
      createdAt: now,
      triggerAt: now + delay * 60000,
      triggeredAt: null,
      delayMinutes: delay,
      status: 'active'
    };
    alarms.push(alarm);
    const saved = await alarmPersist();
    alarmRender();
    status.textContent = saved ? `Alarma programada para ${alarmFormatTime(alarm.triggerAt)}.`
      : 'No se pudo guardar la alarma. Comprueba la conexión e inténtalo de nuevo.';
    if (!saved) submit.disabled = true;
    form.reset();
    document.getElementById('alarm-delay').value = '5';
    document.getElementById('alarm-text').focus();
  });
  list.addEventListener('click', async event => {
    const button = event.target.closest('[data-alarm-action]');
    if (!button) return;
    const item = alarms.find(alarm => alarm.id === button.dataset.alarmId);
    if (!item) return;
    if (button.dataset.alarmAction === 'edit') {
      const editor = button.closest('.alarm-item').querySelector('.alarm-edit-form');
      editor.hidden = !editor.hidden;
      alarmEditingId = editor.hidden ? null : item.id;
      button.closest('.alarm-item').classList.toggle('is-editing', !editor.hidden);
      if (!editor.hidden) editor.querySelector('input').focus();
      return;
    }
    if (button.dataset.alarmAction === 'cancel-edit') {
      alarmEditingId = null;
      alarmRender();
      return;
    }
    if (button.dataset.alarmAction === 'reactivate' && item.status !== 'active') {
      const now = Date.now();
      item.status = 'active';
      item.createdAt = now;
      item.triggerAt = now + item.delayMinutes * 60000;
      item.triggeredAt = null;
      status.textContent = `Alarma reactivada para ${alarmFormatTime(item.triggerAt)}.`;
    } else if (button.dataset.alarmAction === 'disable' && item.status === 'active') {
      item.status = 'disabled';
      item.triggeredAt = null;
      status.textContent = 'Alarma desactivada.';
    } else if (button.dataset.alarmAction === 'remove') {
      alarms = alarms.filter(alarm => alarm.id !== item.id);
      status.textContent = 'Alarma eliminada.';
    }
    if (!await alarmPersist()) status.textContent = 'No se pudo guardar el cambio de la alarma.';
    alarmRender();
  });
  list.addEventListener('submit', async event => {
    const editor = event.target.closest('.alarm-edit-form');
    if (!editor) return;
    event.preventDefault();
    const item = alarms.find(alarm => alarm.id === editor.dataset.alarmId);
    if (!item) return;
    const delay = Number(editor.querySelector('input').value);
    const text = editor.querySelector('input[type="text"]').value.trim();
    if (!Number.isInteger(delay) || delay < 1 || delay > 525600 || !text || text.length > 500) return;
    item.text = text;
    item.delayMinutes = delay;
    if (item.status === 'active') {
      item.createdAt = Date.now();
      item.triggerAt = item.createdAt + delay * 60000;
    }
    if (!await alarmPersist()) status.textContent = 'No se pudo guardar la alarma editada.';
    else status.textContent = item.status === 'active'
      ? `Alarma actualizada para ${alarmFormatTime(item.triggerAt)}.` : 'Alarma actualizada.';
    alarmEditingId = null;
    alarmRender();
  });
}
