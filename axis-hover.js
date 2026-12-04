'use strict';

function axisAttributes(config) {
  return `data-axis="${JSON.stringify(config).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`;
}

(function () {
  const tooltip = document.createElement('div');
  tooltip.className = 'axis-hover-tooltip';
  tooltip.hidden = true;
  document.body.appendChild(tooltip);
  const clock = new Intl.DateTimeFormat('es-ES', {timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  const formatNumber = (value, unit, decimals = 3) => `${new Intl.NumberFormat('es-ES', {maximumFractionDigits: decimals}).format(value)}${unit ? ` ${unit}` : ''}`;
  document.addEventListener('pointermove', event => {
    const svg = event.target.closest?.('svg[data-axis]');
    if (!svg) { tooltip.hidden = true; return; }
    let config;
    try { config = JSON.parse(svg.dataset.axis); } catch { tooltip.hidden = true; return; }
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) { tooltip.hidden = true; return; }
    const {x, y} = point.matrixTransform(matrix.inverse());
    let value = null;
    const inX = x >= config.left && x <= config.right;
    const inY = y >= config.top && y <= config.bottom;
    if (x < config.left && inY) {
      if (config.yMode === 'rows') {
        const index = Math.round((y - config.yStart) / config.yStep);
        if (index >= 0 && index < config.yLabels.length) value = config.yLabels[index];
      } else if (Number.isFinite(config.yMin) && Number.isFinite(config.yMax)) {
        value = formatNumber(config.yMax - (y-config.top)/(config.bottom-config.top)*(config.yMax-config.yMin), config.yUnit, config.yDecimals);
      }
    } else if (inX && (config.axisTop ? y < config.top : y > (config.xAxisTop ?? config.bottom))) {
      const ratio = (x-config.left)/(config.right-config.left);
      if (config.xTimes) {
        const time = config.xTimes[0] + ratio * (config.xTimes[1]-config.xTimes[0]);
        value = config.xClock ? `${clock.format(new Date(time))} NY` : new Date(time).toISOString().slice(0, 10);
      } else if (config.xLabels?.length) {
        const index = config.xMode === 'bins' ? Math.min(config.xLabels.length-1, Math.floor(ratio*config.xLabels.length)) : Math.round(ratio*(config.xLabels.length-1));
        value = config.xLabels[index];
      } else if (Number.isFinite(config.xMin) && Number.isFinite(config.xMax)) {
        const numeric = config.xMin + ratio*(config.xMax-config.xMin);
        if (config.xSeconds) value = `${clock.format(new Date(numeric*1000))} NY`;
        else if (config.xMinutes) { const minute = Math.round(numeric); value = `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')} NY`; }
        else value = formatNumber(numeric, config.xUnit);
      }
    }
    if (value === null || value === undefined) { tooltip.hidden = true; return; }
    tooltip.textContent = value;
    tooltip.hidden = false;
    tooltip.style.left = `${Math.min(event.clientX + 12, window.innerWidth - tooltip.offsetWidth - 8)}px`;
    tooltip.style.top = `${Math.max(4, event.clientY - tooltip.offsetHeight - 8)}px`;
  });
  document.addEventListener('pointerleave', () => { tooltip.hidden = true; });
})();
