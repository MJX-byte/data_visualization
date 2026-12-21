/* ============================================================
   配色与格式化
   类别色用一个 15 色的定性色板（暖色为主，配少量冷色做区分），
   密集程度用一个由浅到深的暖色序列，避免与类别色混淆。
   ============================================================ */
window.POI = window.POI || {};

(function (POI) {
  'use strict';

  POI.palette = [
    '#2f6f8f', '#c0553c', '#5f7f45', '#c9992f', '#7a5c8c',
    '#2f7f76', '#a86428', '#96435a', '#4c6b78', '#a98a55',
    '#6b7f2f', '#a34a72', '#43689b', '#8a8b3f', '#7d6b5c'
  ];

  POI.catColor = function (index) {
    const n = POI.palette.length;
    if (index == null || index < 0) return '#9a9186';
    return POI.palette[index % n];
  };

  // 密度：米白 → 浅金 → 陶土 → 深棕
  POI.densityRamp = d3.scaleSequential()
    .domain([0, 1])
    .interpolator(d3.interpolateRgbBasis(['#ecd9b4', '#e8c884', '#dda05e', '#c06a41', '#8d3a28']));

  // 格网数量右偏（中位数 1、p90 约 5），按 10 封顶做色彩映射，
  // 否则绝大多数格子都挤在色带最浅的一端。
  POI.GRID_COLOR_CAP = 10;

  POI.fmt = d3.format(',');

  POI.pct = function (value, total) {
    return total ? (value / total * 100).toFixed(1) + '%' : '0%';
  };

  POI.hexToRgba = function (hex, alpha) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  };

  // 中文标签截断，按字符数近似
  POI.truncate = function (text, max) {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  };

  POI.debounce = function (fn, wait) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait);
    };
  };
})(window.POI);
