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
  let crosshair = null;
  const hideCrosshair = () => { if (crosshair) crosshair.remove(); crosshair = null; };
  const xValue = (config, x) => {
    const ratio = (x - config.left) / (config.right - config.left);
    if (config.xTimes) {
      const time = config.xTimes[0] + ratio * (config.xTimes[1] - config.xTimes[0]);
      return config.xClock ? `${clock.format(new Date(time))} NY` : new Date(time).toISOString().slice(0, 10);
    }
    if (config.xLabels?.length) {
      const index = config.xMode === 'bins' ? Math.min(config.xLabels.length - 1, Math.floor(ratio * config.xLabels.length)) : Math.round(ratio * (config.xLabels.length - 1));
      return config.xLabels[index];
    }
    if (!Number.isFinite(config.xMin) || !Number.isFinite(config.xMax)) return null;
    const value = config.xMin + ratio * (config.xMax - config.xMin);
    if (config.xSeconds) return `${clock.format(new Date(value * 1000))} NY`;
    if (config.xMinutes) { const minute = Math.round(value); return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')} NY`; }
    return formatNumber(value, config.xUnit);
  };
  const yValue = (config, y) => {
    if (config.yMode === 'rows') {
      const index = Math.round((y - config.yStart) / config.yStep);
      return config.yLabels[index] ?? null;
    }
    if (!Number.isFinite(config.yMin) || !Number.isFinite(config.yMax)) return null;
    return formatNumber(config.yMax - (y - config.top) / (config.bottom - config.top) * (config.yMax - config.yMin), config.yUnit, config.yDecimals);
  };
  const showCrosshair = (svg, config, x, y) => {
    const horizontalValue = xValue(config, x), verticalValue = yValue(config, y);
    if (horizontalValue === null && verticalValue === null) { hideCrosshair(); return; }
    if (!crosshair || crosshair.parentNode !== svg) {
      hideCrosshair();
      crosshair = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      crosshair.setAttribute('pointer-events', 'none');
      svg.append(crosshair);
    }
    crosshair.replaceChildren();
    const add = (name, attributes, text) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      if (text !== undefined) node.textContent = text;
      crosshair.append(node);
      return node;
    };
    const line = {stroke: '#c4d5e8', 'stroke-width': '0.8', 'stroke-dasharray': '4 3', opacity: '0.85', 'vector-effect': 'non-scaling-stroke'};
    add('line', {...line, x1: x, x2: x, y1: config.top, y2: config.bottom});
    add('line', {...line, x1: config.left, x2: config.right, y1: y, y2: y});
    const label = (text, px, py, anchor) => {
      const node = add('text', {x: px, y: py, 'text-anchor': anchor, 'dominant-baseline': 'middle', fill: '#fff', 'font-size': '9'}, text);
      const box = node.getBBox();
      const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      for (const [key, value] of Object.entries({x: box.x - 3, y: box.y - 2, width: box.width + 6, height: box.height + 4, rx: 2, fill: '#344a64'})) background.setAttribute(key, value);
      crosshair.insertBefore(background, node);
    };
    if (verticalValue !== null) label(verticalValue, config.left - 4, y, 'end');
    if (horizontalValue !== null) label(horizontalValue, x, config.axisTop ? config.top - 8 : (config.xAxisTop ?? config.bottom) + 10, 'middle');
  };
  document.addEventListener('pointermove', event => {
    const svg = event.target.closest?.('svg[data-axis]');
    if (!svg) { tooltip.hidden = true; hideCrosshair(); return; }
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
    if (inX && inY) { tooltip.hidden = true; showCrosshair(svg, config, x, y); return; }
    hideCrosshair();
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
  document.addEventListener('pointerleave', () => { tooltip.hidden = true; hideCrosshair(); });
})();
