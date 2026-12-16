/* Log Trace 官网 · 主题引擎
   移植自 App 的 theme.ts：同一套 14 个色系 + 深浅模式调色算法，
   切换时同步更新全站 CSS 变量，并把浅色调色板提供给手机界面复刻。 */
(function () {
  'use strict';

  var FAMILIES = [
    { id: 'graphite', name: '石墨', hue: 220, sat: 8 },
    { id: 'midnight', name: '深海', hue: 222, sat: 46 },
    { id: 'ocean', name: '海蓝', hue: 204, sat: 55 },
    { id: 'slate', name: '青灰', hue: 210, sat: 16 },
    { id: 'pine', name: '松绿', hue: 162, sat: 38 },
    { id: 'forest', name: '森林', hue: 140, sat: 36 },
    { id: 'moss', name: '苔原', hue: 95, sat: 30 },
    { id: 'olive', name: '橄榄', hue: 68, sat: 30 },
    { id: 'amber', name: '暖砂', hue: 35, sat: 55 },
    { id: 'rust', name: '赭石', hue: 22, sat: 52 },
    { id: 'clay', name: '陶土', hue: 12, sat: 34 },
    { id: 'rose', name: '樱雾', hue: 342, sat: 44 },
    { id: 'violet', name: '紫罗兰', hue: 276, sat: 42 },
    { id: 'lilac', name: '紫丁香', hue: 264, sat: 34 }
  ];

  var STORAGE_KEY = 'logtrace.site.appearance.v1';
  var state = { color: 'graphite', mode: 'dark' };

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function hsl(h, s, l) {
    var hue = ((h % 360) + 360) % 360;
    var sat = clamp(s, 0, 100) / 100;
    var light = clamp(l, 0, 100) / 100;
    var a = sat * Math.min(light, 1 - light);
    function channel(n) {
      var k = (n + hue / 30) % 12;
      var v = light - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return ('0' + Math.round(255 * v).toString(16)).slice(-2);
    }
    return '#' + channel(0) + channel(8) + channel(4);
  }

  function rgba(hex, alpha) {
    var value = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((value >> 16) & 255) + ', ' + ((value >> 8) & 255) + ', ' + (value & 255) + ', ' + alpha + ')';
  }

  function buildPalette(family, mode) {
    var hue = family.hue;
    var sat = family.sat;
    var neutral = sat < 10;
    if (mode === 'dark') {
      var accent = neutral ? hsl(hue, 6, 90) : hsl(hue, Math.min(78, sat * 1.4), 64);
      var accent2 = neutral ? hsl(hue, 5, 74) : hsl(hue + 28, Math.min(78, sat * 1.35), 66);
      var accentContrast = neutral ? hsl(hue, 10, 7) : hsl(hue, Math.min(60, sat), 7);
      var text = hsl(hue, sat * 0.12, 93);
      return {
        bg: hsl(hue, sat * 0.42, 5.4),
        bgElev: hsl(hue, sat * 0.48, 7.6),
        bgSidebar: hsl(hue, sat * 0.55, 8.6),
        surface: hsl(hue, sat * 0.52, 11),
        surface2: hsl(hue, sat * 0.58, 13.8),
        surface3: hsl(hue, sat * 0.64, 17.4),
        border: hsl(hue, sat * 0.7, 21.5),
        borderStrong: hsl(hue, sat * 0.78, 30.5),
        text: text,
        text2: hsl(hue, sat * 0.1, 70),
        text3: hsl(hue, sat * 0.1, 48),
        accent: accent,
        accent2: accent2,
        accentContrast: accentContrast,
        accentSoft: rgba(accent, 0.16),
        accentTint: rgba(accent, 0.09),
        accentLine: rgba(accent, 0.5),
        panelTint: hsl(hue, sat * 0.6, 6.6),
        navActive: hsl(hue, sat * 0.75, 18.5),
        glow: rgba(accent, 0.2),
        halo: rgba(accent, 0.22),
        ok: '#4ade80',
        okSoft: 'rgba(74, 222, 128, 0.12)',
        warn: '#e0a33c',
        warnSoft: 'rgba(224, 163, 60, 0.13)',
        danger: '#e56a5b',
        dangerSoft: 'rgba(229, 106, 91, 0.13)',
        violet: '#a78bfa',
        violetSoft: 'rgba(167, 139, 250, 0.12)',
        info: '#7dd3fc',
        infoSoft: 'rgba(125, 211, 252, 0.11)'
      };
    }
    var lAccent = neutral ? hsl(hue, 8, 14) : hsl(hue, sat * 0.95, 38);
    var lAccent2 = neutral ? hsl(hue, 8, 24) : hsl(hue + 16, sat * 0.95, 44);
    return {
      bg: hsl(hue, sat * 0.62, 96.4),
      bgElev: '#ffffff',
      bgSidebar: hsl(hue, sat * 0.6, 93.2),
      surface: '#ffffff',
      surface2: hsl(hue, sat * 0.56, 96),
      surface3: hsl(hue, sat * 0.56, 91),
      border: hsl(hue, sat * 0.5, 85.5),
      borderStrong: hsl(hue, sat * 0.46, 71),
      text: hsl(hue, sat * 0.45, 9),
      text2: hsl(hue, sat * 0.25, 32),
      text3: hsl(hue, sat * 0.18, 50),
      accent: lAccent,
      accent2: lAccent2,
      accentContrast: '#ffffff',
      accentSoft: rgba(lAccent, 0.11),
      accentTint: rgba(lAccent, 0.07),
      accentLine: rgba(lAccent, 0.45),
      panelTint: hsl(hue, sat * 0.58, 94.8),
      navActive: hsl(hue, sat * 0.72, 89),
      glow: rgba(lAccent, 0.14),
      halo: rgba(hsl(hue, Math.min(64, sat * 1.2), 60), 0.2),
      ok: '#178a4f',
      okSoft: 'rgba(23, 138, 79, 0.1)',
      warn: '#a0660b',
      warnSoft: 'rgba(160, 102, 11, 0.1)',
      danger: '#c23f32',
      dangerSoft: 'rgba(194, 63, 50, 0.09)',
      violet: '#5b57c9',
      violetSoft: 'rgba(91, 87, 201, 0.09)',
      info: '#4c5666',
      infoSoft: 'rgba(76, 86, 102, 0.08)'
    };
  }

  function swatchColors(family) {
    return {
      dark: hsl(family.hue, Math.min(60, family.sat * 1.2), 27),
      light: hsl(family.hue, Math.min(60, family.sat * 0.95), 84)
    };
  }

  function familyById(id) {
    for (var i = 0; i < FAMILIES.length; i++) if (FAMILIES[i].id === id) return FAMILIES[i];
    return FAMILIES[0];
  }

  function cssName(key) {
    return '--' + key.replace(/([A-Z])/g, '-$1').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase();
  }

  function readState() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && FAMILIES.some(function (f) { return f.id === parsed.color; })) state.color = parsed.color;
        if (parsed && parsed.mode === 'light') state.mode = 'light';
      }
    } catch (e) { /* 存储不可用时使用默认外观 */ }
  }

  function saveState() {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function apply(animate) {
    var root = document.documentElement;
    var style = root.style;
    var family = familyById(state.color);
    var active = buildPalette(family, state.mode);
    var light = buildPalette(family, 'light');

    Object.keys(active).forEach(function (key) { style.setProperty(cssName(key), active[key]); });
    Object.keys(light).forEach(function (key) { style.setProperty('--l-' + cssName(key).slice(2), light[key]); });

    var artHue = family.id === 'graphite' ? 0 : ((family.hue - 162 + 540) % 360) - 180;
    style.setProperty('--art-hue', artHue + 'deg');

    root.setAttribute('data-theme', state.mode);
    root.setAttribute('data-color', state.color);

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', active.bg);

    if (animate) {
      root.classList.add('theming');
      window.clearTimeout(apply._timer);
      apply._timer = window.setTimeout(function () { root.classList.remove('theming'); }, 560);
    }

    syncUI();
  }

  function syncUI() {
    var family = familyById(state.color);
    var nameEl = document.getElementById('themeName');
    var swatchEl = document.getElementById('themeSwatch');
    var btn = document.getElementById('themeBtn');
    var colors = swatchColors(family);
    if (nameEl) nameEl.textContent = family.name;
    if (swatchEl) {
      swatchEl.style.setProperty('--sw-dark', colors.dark);
      swatchEl.style.setProperty('--sw-light', colors.light);
    }
    if (btn) btn.setAttribute('aria-label', '外观：' + family.name + ' · ' + (state.mode === 'dark' ? '深色' : '浅色'));
    var items = document.querySelectorAll('.theme-swatch-item');
    Array.prototype.forEach.call(items, function (item) {
      var on = item.getAttribute('data-color') === state.color;
      item.classList.toggle('is-active', on);
      item.setAttribute('aria-pressed', String(on));
    });
    var modes = document.querySelectorAll('.theme-mode button');
    Array.prototype.forEach.call(modes, function (m) {
      m.classList.toggle('is-active', m.getAttribute('data-mode') === state.mode);
      m.setAttribute('aria-pressed', String(m.getAttribute('data-mode') === state.mode));
    });
  }

  function setColor(id) {
    if (!FAMILIES.some(function (f) { return f.id === id; })) return;
    state.color = id;
    saveState();
    apply(true);
  }

  function setMode(mode) {
    state.mode = mode === 'light' ? 'light' : 'dark';
    saveState();
    apply(true);
  }

  function buildUI() {
    var wrap = document.getElementById('themeSwatches');
    if (!wrap) return;
    var html = '';
    FAMILIES.forEach(function (f) {
      var c = swatchColors(f);
      html += '<button type="button" class="theme-swatch-item" data-color="' + f.id + '" title="' + f.name + '" aria-label="' + f.name + '" aria-pressed="false">' +
        '<span class="ts-dot" style="--sw-dark:' + c.dark + ';--sw-light:' + c.light + '"></span>' +
        '<span class="ts-name">' + f.name + '</span></button>';
    });
    wrap.innerHTML = html;

    wrap.addEventListener('click', function (e) {
      var btn = e.target.closest('.theme-swatch-item');
      if (btn) setColor(btn.getAttribute('data-color'));
    });

    var modeWrap = document.querySelector('.theme-mode');
    if (modeWrap) {
      modeWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-mode]');
        if (btn) setMode(btn.getAttribute('data-mode'));
      });
    }

    var themeBtn = document.getElementById('themeBtn');
    var pop = document.getElementById('themePop');
    if (themeBtn && pop) {
      var close = function () {
        pop.hidden = true;
        themeBtn.setAttribute('aria-expanded', 'false');
      };
      var open = function () {
        pop.hidden = false;
        themeBtn.setAttribute('aria-expanded', 'true');
      };
      themeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (pop.hidden) open(); else close();
      });
      document.addEventListener('click', function (e) {
        if (!pop.hidden && !e.target.closest('.theme-wrap')) close();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !pop.hidden) { close(); themeBtn.focus(); }
      });
    }
    syncUI();
  }

  // 首屏绘制前就应用主题，避免闪烁
  readState();
  apply(false);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildUI);
  } else {
    buildUI();
  }

  window.LTTheme = {
    families: FAMILIES,
    state: state,
    setColor: setColor,
    setMode: setMode,
    apply: apply
  };
})();
