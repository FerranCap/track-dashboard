'use strict';

(function () {
  const button = document.getElementById('sidebar-toggle');
  const sidebar = document.getElementById('sidebar');
  if (!button || !sidebar) return;
  sidebar.querySelectorAll('a[data-view]').forEach(link => {
    link.title = link.textContent.trim();
  });
  let collapsed = true;
  try { collapsed = localStorage.getItem('track-sidebar-collapsed') !== 'false'; } catch {}
  const sync = () => {
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    button.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? 'Desplegar men\u00fa lateral' : 'Plegar men\u00fa lateral';
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  sync();
  button.addEventListener('click', () => {
    collapsed = !collapsed;
    try { localStorage.setItem('track-sidebar-collapsed', String(collapsed)); } catch {}
    sync();
  });
})();
