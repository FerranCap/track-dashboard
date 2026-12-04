'use strict';

const SpikeReviewCalendar = (() => {
  const palette = ['#d58a32', '#42bd83', '#629af5', '#d975c4', '#d9c65e', '#53bfc2', '#e0786c', '#9c87e4'];
  function colors(versions) {
    return Object.fromEntries(versions.map((version, index) => [version, palette[index] || `hsl(${Math.round(index * 137.508) % 360} 65% 58%)`]));
  }
  function reviewStatus(state, symbol, date, source) {
    if (!Array.isArray(state?.reviews) || !Array.isArray(state?.versions) || !state.initialVersion) return null;
    const versions = [...new Set([...state.versions, ...state.reviews.map(item => item.version)])];
    const review = state.reviews.find(item => item.symbol === symbol && item.date === date && item.source === source);
    const version = review?.version || state.initialVersion;
    const stale = Boolean(review && !review.sourceCurrent);
    return {version, stale, color: stale ? '#7a8798' : colors(versions)[version]};
  }
  function selectSources(sources) {
    if (!Array.isArray(sources)) return [];
    const detailed = sources.filter(source => source.dataset === 'DIRECT.BASIC3');
    return detailed.length ? detailed : sources.filter(source => source.dataset === 'XNAS.BASIC');
  }
  function build(index, state) {
    const versions = [...new Set([...(state.versions || []), ...state.reviews.map(item => item.version)])];
    const versionColors = colors(versions);
    const reviewed = new Map(state.reviews.map(item => [JSON.stringify([item.symbol, item.date, item.source]), item]));
    const dates = {};
    for (const [ticker, sessions] of Object.entries(index.tickers || {})) {
      for (const [date, session] of Object.entries(sessions)) {
        const sources = selectSources(session.sources);
        if (!sources.length) continue;
        const charts = sources.map(source => {
          const review = reviewed.get(JSON.stringify([ticker, date, source.id]));
          const version = review?.version || state.initialVersion;
          const stale = Boolean(review && !review.sourceCurrent);
          return {source: source.id, label: source.label, version, stale, color: stale ? '#7a8798' : versionColors[version]};
        });
        (dates[date] ||= []).push({ticker, charts});
      }
    }
    for (const sessions of Object.values(dates)) sessions.sort((a, b) => a.ticker.localeCompare(b.ticker));
    return {dates, versions, versionColors, latestVersion: state.latestVersion};
  }
  function tradedTickers(trades, date, sessionDate) {
    if (!Array.isArray(trades)) return null;
    return new Set(trades.filter(trade => sessionDate(trade) === date).map(trade => trade.symbol.toUpperCase()));
  }
  function correctedBar(bar, correction) {
    const high = Number(correction.high), low = Number(correction.low);
    const clamp = value => Math.max(low, Math.min(high, Number(value)));
    return {...bar, high, low, open: clamp(bar.open), close: clamp(bar.close)};
  }
  function applyCorrections(payload, state, source) {
    if (!Array.isArray(payload?.bars) || !Array.isArray(state?.corrections)) throw new Error('Invalid chart correction data');
    const records = state.corrections.filter(item => item.symbol === payload.symbol && item.date === payload.date && item.source === source);
    const byTime = new Map(records.map(item => [item.time, item]));
    let applied = 0, pending = 0;
    const seen = new Set();
    const bars = payload.bars.map(bar => {
      const correction = byTime.get(bar.time);
      if (!correction) return bar;
      seen.add(bar.time);
      const high = Number(correction.high), low = Number(correction.low);
      const matches = ['open', 'high', 'low', 'close'].every(key => correction.original?.[key] === String(bar[key]));
      if (!matches || !Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || high < low) { pending++; return bar; }
      applied++;
      return correctedBar(bar, correction);
    });
    pending += records.filter(item => !seen.has(item.time)).length;
    return {payload: {...payload, bars}, applied, pending};
  }
  function adjacentTicker(sessions, current, direction) {
    if (!Array.isArray(sessions) || !sessions.length || (direction !== -1 && direction !== 1)) return null;
    const index = sessions.findIndex(session => session.ticker === current);
    const next = index < 0 ? (direction > 0 ? 0 : sessions.length - 1) : index + direction;
    return sessions[next]?.ticker || null;
  }
  function colorStops(charts) {
    const counts = new Map();
    for (const chart of charts) counts.set(chart.color, (counts.get(chart.color) || 0) + 1);
    let position = 0;
    return [...counts].map(([color, count]) => {
      const start = position * 100 / charts.length;
      position += count;
      return `${color} ${start}% ${position * 100 / charts.length}%`;
    }).join(',');
  }
  function minuteAtPosition(x, left, right, start, end) {
    if (![x, left, right, start, end].every(Number.isFinite) || right <= left || end <= start || x < left || x >= right) return null;
    return Math.floor((start + (x - left) / (right - left) * (end - start)) / 60) * 60;
  }
  function zoomRange(start, end, anchor, direction, minWidth = 1) {
    if (![start, end, anchor, direction, minWidth].every(Number.isFinite) || start < 0 || end > 1000 || end <= start || anchor < 0 || anchor > 1 || direction === 0) return null;
    const width = end - start;
    const nextWidth = Math.min(1000, Math.max(1, minWidth, width * (direction < 0 ? 0.8 : 1.25)));
    const focus = start + width * anchor;
    const nextStart = Math.max(0, Math.min(1000 - nextWidth, focus - nextWidth * anchor));
    return [nextStart, nextStart + nextWidth];
  }
  function panRange(start, end, distance, plotWidth) {
    if (![start, end, distance, plotWidth].every(Number.isFinite) || start < 0 || end > 1000 || end <= start || plotWidth <= 0) return null;
    const width = end - start;
    const nextStart = Math.max(0, Math.min(1000 - width, start - distance * width / plotWidth));
    return [nextStart, nextStart + width];
  }
  return {build, reviewStatus, selectSources, tradedTickers, correctedBar, applyCorrections, adjacentTicker, colorStops, minuteAtPosition, zoomRange, panRange};
})();

if (typeof module !== 'undefined') module.exports = SpikeReviewCalendar;
