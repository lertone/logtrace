/* Log Trace 官网 · 交互 */
(function () {
  'use strict';

  var $ = function (sel, ctx) { return (ctx || document).querySelector(sel); };
  var $$ = function (sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); };
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hoverable = window.matchMedia && window.matchMedia('(hover: hover)').matches;
  var icons = window.LT_ICONS || {};

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function nowHM() { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

  /* ===================== 图标 ===================== */
  function iconMarkup(id) {
    var ic = icons[id];
    if (!ic) return '';
    if (ic.img) return '<img src="' + ic.img + '" alt="" loading="lazy" decoding="async">';
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ic.body + '</svg>';
  }

  function isLightColor(hex) {
    var v = String(hex || '').replace('#', '');
    if (v.length !== 6) return false;
    var r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.72;
  }

  function fillIconChips() {
    $$('[data-icon]').forEach(function (el) {
      var id = el.getAttribute('data-icon');
      var ic = icons[id];
      if (!ic) return;
      el.style.setProperty('--c', ic.color);
      el.style.setProperty('--s', (ic.scale || 100) / 100);
      if (isLightColor(ic.color)) el.setAttribute('data-light', '1');
      el.innerHTML = iconMarkup(id);
    });
  }

  function buildMarquee(el, ids) {
    if (!el) return;
    var html = '';
    ids.concat(ids).forEach(function (id) {
      var ic = icons[id];
      if (!ic) return;
      html += '<span class="agent-chip"><span class="ai-chip"' + (isLightColor(ic.color) ? ' data-light="1"' : '') + ' style="--c:' + ic.color + ';--s:' + ((ic.scale || 100) / 100) + '">' +
        iconMarkup(id) + '</span><span class="agent-name">' + ic.name + '</span></span>';
    });
    el.innerHTML = html;
  }

  function buildHeroAgents() {
    var host = $('#fcAgents');
    if (!host) return;
    host.innerHTML = ['claudecode', 'openai', 'opencode', 'githubcopilot'].map(function (id) {
      var ic = icons[id];
      if (!ic) return '';
      return '<span class="fc-agent"' + (isLightColor(ic.color) ? ' data-light="1"' : '') + ' style="--c:' + ic.color + '">' + iconMarkup(id) + '</span>';
    }).join('');
  }

  function chipHtml(id) {
    var ic = icons[id];
    if (!ic) return '';
    return '<span class="ai-chip sm"' + (isLightColor(ic.color) ? ' data-light="1"' : '') + ' style="--c:' + ic.color + ';--s:' + ((ic.scale || 100) / 100) + '">' + iconMarkup(id) + '</span>';
  }

  /* ===================== 导航 / 进度 ===================== */
  var nav = $('#nav');
  var progress = $('#scrollProgress');
  var railFill = $('#traceRailFill');
  var railButtons = $$('#traceRail button');
  var spyLinks = $$('[data-spy]');
  var spyIds = ['ledger', 'workbench', 'mobile', 'security', 'download'];

  function syncScroll() {
    var y = window.scrollY || window.pageYOffset;
    var doc = document.documentElement;
    var max = doc.scrollHeight - window.innerHeight;
    var p = max > 0 ? clamp(y / max, 0, 1) : 0;
    if (nav) nav.classList.toggle('is-scrolled', y > 8);
    if (progress) progress.style.transform = 'scaleX(' + p + ')';
    if (railFill) railFill.style.transform = 'scaleY(' + p + ')';

    var current = '';
    spyIds.forEach(function (id) {
      var sec = document.getElementById(id);
      if (sec && sec.offsetTop - 160 <= y) current = id;
    });
    spyLinks.forEach(function (a) { a.classList.toggle('is-active', a.getAttribute('data-spy') === current); });

    var railCurrent = current || 'top';
    railButtons.forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-rail') === railCurrent); });
  }

  var scrollTick = false;
  window.addEventListener('scroll', function () {
    if (scrollTick) return;
    scrollTick = true;
    window.requestAnimationFrame(function () { syncScroll(); scrollTick = false; });
  }, { passive: true });

  railButtons.forEach(function (b) {
    b.addEventListener('click', function () {
      var id = b.getAttribute('data-rail');
      var target = id === 'top' ? document.getElementById('top') : document.getElementById(id);
      if (target) target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
  });

  /* 移动端菜单 */
  var menu = $('#mobileMenu');
  var menuToggle = $('#navToggle');
  var menuClose = $('#mobileClose');
  function setMenu(open) {
    if (!menu || !menuToggle) return;
    menu.classList.toggle('is-open', open);
    menu.setAttribute('aria-hidden', String(!open));
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) { var first = $('a', menu); if (first) first.focus({ preventScroll: true }); }
    else menuToggle.focus({ preventScroll: true });
  }
  if (menuToggle && menu) {
    menuToggle.addEventListener('click', function () { setMenu(true); });
    if (menuClose) menuClose.addEventListener('click', function () { setMenu(false); });
    $$('a', menu).forEach(function (a) { a.addEventListener('click', function () { setMenu(false); }); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && menu.classList.contains('is-open')) setMenu(false); });
  }

  /* ===================== 滚动显现 ===================== */
  var revealObserver = null;
  function initReveal() {
    var items = $$('.reveal');
    if (!('IntersectionObserver' in window) || reduceMotion) {
      items.forEach(function (el) { el.classList.add('in'); });
      return;
    }
    revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        revealObserver.unobserve(entry.target);
        if (entry.target.id === 'wbFrame') onWorkbenchVisible();
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -5% 0px' });
    items.forEach(function (el) { revealObserver.observe(el); });
  }

  /* ===================== Hero 视差 / 聚光 ===================== */
  function initHero() {
    var hero = $('.hero');
    var spot = $('#heroSpot');
    var stage = $('#heroStage');
    if (!hero || !stage || reduceMotion || !hoverable) return;

    var floats = $$('.float-card', stage);
    var island = $('.hero-island', stage);

    hero.addEventListener('pointermove', function (e) {
      var r = hero.getBoundingClientRect();
      var x = clamp((e.clientX - r.left) / r.width, 0, 1);
      var y = clamp((e.clientY - r.top) / r.height, 0, 1);
      if (spot) {
        spot.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
        spot.style.setProperty('--my', (y * 100).toFixed(1) + '%');
      }
      var sr = stage.getBoundingClientRect();
      var sx = clamp((e.clientX - sr.left) / sr.width - 0.5, -0.5, 0.5);
      var sy = clamp((e.clientY - sr.top) / sr.height - 0.5, -0.5, 0.5);
      stage.style.setProperty('--rx', (-sy * 7).toFixed(2) + 'deg');
      stage.style.setProperty('--ry', (sx * 9).toFixed(2) + 'deg');
      floats.forEach(function (el) {
        var d = parseFloat(el.getAttribute('data-depth')) || 1;
        el.style.setProperty('--px', (sx * d * 14).toFixed(1) + 'px');
        el.style.setProperty('--py', (sy * d * 10).toFixed(1) + 'px');
      });
      if (island) {
        island.style.setProperty('--px', (sx * 22).toFixed(1) + 'px');
        island.style.setProperty('--py', (sy * 14).toFixed(1) + 'px');
      }
    });

    hero.addEventListener('pointerleave', function () {
      stage.style.setProperty('--rx', '0deg');
      stage.style.setProperty('--ry', '0deg');
      floats.forEach(function (el) { el.style.setProperty('--px', '0px'); el.style.setProperty('--py', '0px'); });
      if (island) { island.style.setProperty('--px', '0px'); island.style.setProperty('--py', '0px'); }
    });
  }

  /* ===================== 实时账本流 ===================== */
  var tickerBody = $('#tickerBody');
  var ledgerCountEl = $('#ledgerCount');
  var ledgerTotal = 124;
  var ledgerEvents = [
    { ts: '20:05:12', type: 'agent_record', color: 'lime', fields: [['project', 'log-trace'], ['agent', 'claude-code'], ['files', 12], ['tokens', '18.4k / 2.3k']] },
    { ts: '20:07:44', type: 'todo_update', color: 'blue', fields: [['id', 't-0412'], ['status', 'done'], ['duration_min', 36]] },
    { ts: '20:09:03', type: 'commit_proposal', color: 'amber', fields: [['additions', 286], ['deletions', 41], ['files', 7], ['decision', 'confirm']] },
    { ts: '20:11:20', type: 'workspace_change', color: 'ink', fields: [['project', 'log-trace'], ['branch', 'main'], ['dirty', true, 'bool']] },
    { ts: '20:12:08', type: 'quick_note', color: 'blue', fields: [['text', '把灵动岛的撤销做回来']] },
    { ts: '20:13:31', type: 'commit', color: 'lime', fields: [['hash', 'a3f9c21'], ['files', 7], ['additions', 286]] }
  ];
  var ledgerIndex = 0;

  function renderTline(evt) {
    var parts = ['<span class="t-punc">{ </span>',
      '<span class="t-key">"ts"</span><span class="t-punc">: </span><span class="t-str">"' + evt.ts + '"</span>',
      '<span class="t-punc">, </span><span class="t-key">"type"</span><span class="t-punc">: </span><span class="t-type t-' + evt.color + '">"' + evt.type + '"</span>'];
    (evt.fields || []).forEach(function (f) {
      var val;
      if (f[2] === 'bool') val = '<span class="t-bool">' + f[1] + '</span>';
      else if (typeof f[1] === 'number') val = '<span class="t-num">' + f[1] + '</span>';
      else val = '<span class="t-str">"' + String(f[1]).replace(/</g, '&lt;') + '"</span>';
      parts.push('<span class="t-punc">, </span><span class="t-key">"' + f[0] + '"</span><span class="t-punc">: </span>' + val);
    });
    parts.push('<span class="t-punc"> }</span>');
    return parts.join('');
  }

  function pushLedger(evt, count) {
    if (!tickerBody) return;
    var line = document.createElement('div');
    line.className = 'tline';
    line.innerHTML = renderTline(evt);
    tickerBody.appendChild(line);
    while (tickerBody.children.length > 4) tickerBody.removeChild(tickerBody.firstElementChild);
    if (count !== false) {
      ledgerTotal += 1;
      if (ledgerCountEl) ledgerCountEl.textContent = ledgerTotal;
    }
  }

  var tickerVisible = true;
  function initLedger() {
    if (!tickerBody) return;
    // 初始 4 行
    for (var i = 0; i < 4; i++) {
      pushLedger(ledgerEvents[i % ledgerEvents.length], false);
    }
    ledgerTotal = 128;
    if (ledgerCountEl) ledgerCountEl.textContent = ledgerTotal;

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        tickerVisible = entries[0].isIntersecting;
      }, { threshold: 0.15 }).observe($('#ledgerTicker'));
    }

    window.setInterval(function () {
      if (!tickerVisible || document.hidden) return;
      pushLedger(ledgerEvents[ledgerIndex % ledgerEvents.length], true);
      ledgerIndex += 1;
    }, 2800);
  }

  window.LT = {
    ledger: function (evt) {
      evt.ts = evt.ts || nowHM();
      pushLedger(evt, true);
      if (window.LTProgress) window.LTProgress.bump();
    }
  };

  /* ===================== 账本进度折线 ===================== */
  var PROGRESS = {
    records: {
      unit: '条记录', addUnit: '条', decimals: 0, delta: '近 14 天 +87', big: 128,
      points: [
        { d: '12/02', v: 41, add: 5, agent: 'claudecode', commit: '8c1e4a2' },
        { d: '12/03', v: 48, add: 7, agent: 'openai', commit: 'b2d9f10' },
        { d: '12/04', v: 55, add: 7, agent: 'claudecode', commit: '4f7a9c3' },
        { d: '12/05', v: 59, add: 4, agent: 'opencode', commit: 'e91c2b7' },
        { d: '12/06', v: 68, add: 9, agent: 'claudecode', commit: '1a6d8e4' },
        { d: '12/07', v: 74, add: 6, agent: 'openai', commit: '7c3b5f9' },
        { d: '12/08', v: 80, add: 6, agent: 'claudecode', commit: 'd2e4a61' },
        { d: '12/09', v: 88, add: 8, agent: 'opencode', commit: '9b5f7c2' },
        { d: '12/10', v: 94, add: 6, agent: 'claudecode', commit: '3e8a1d6' },
        { d: '12/11', v: 101, add: 7, agent: 'openai', commit: 'f4c9b27' },
        { d: '12/12', v: 107, add: 6, agent: 'claudecode', commit: '6a2d8f3' },
        { d: '12/13', v: 113, add: 6, agent: 'opencode', commit: 'c7e1a94' },
        { d: '12/14', v: 120, add: 7, agent: 'claudecode', commit: '5d3f9b8' },
        { d: '12/15', v: 128, add: 8, agent: 'claudecode', commit: 'a3f9c21' }
      ]
    },
    tokens: {
      unit: 'M tok', addUnit: 'M', decimals: 1, delta: '近 14 天 +12.1', big: 14.2,
      points: [
        { d: '12/02', v: 2.1, add: 0.6, agent: 'claudecode', commit: '8c1e4a2' },
        { d: '12/03', v: 2.8, add: 0.7, agent: 'openai', commit: 'b2d9f10' },
        { d: '12/04', v: 3.5, add: 0.7, agent: 'claudecode', commit: '4f7a9c3' },
        { d: '12/05', v: 4.0, add: 0.5, agent: 'opencode', commit: 'e91c2b7' },
        { d: '12/06', v: 4.9, add: 0.9, agent: 'claudecode', commit: '1a6d8e4' },
        { d: '12/07', v: 5.6, add: 0.7, agent: 'openai', commit: '7c3b5f9' },
        { d: '12/08', v: 6.3, add: 0.7, agent: 'claudecode', commit: 'd2e4a61' },
        { d: '12/09', v: 7.4, add: 1.1, agent: 'opencode', commit: '9b5f7c2' },
        { d: '12/10', v: 8.2, add: 0.8, agent: 'claudecode', commit: '3e8a1d6' },
        { d: '12/11', v: 9.3, add: 1.1, agent: 'openai', commit: 'f4c9b27' },
        { d: '12/12', v: 10.4, add: 1.1, agent: 'claudecode', commit: '6a2d8f3' },
        { d: '12/13', v: 11.5, add: 1.1, agent: 'opencode', commit: 'c7e1a94' },
        { d: '12/14', v: 12.8, add: 1.3, agent: 'claudecode', commit: '5d3f9b8' },
        { d: '12/15', v: 14.2, add: 1.4, agent: 'claudecode', commit: 'a3f9c21' }
      ]
    },
    minutes: {
      unit: 'h 专注', addUnit: 'h', decimals: 1, delta: '近 14 天 +15.2', big: 18.4,
      points: [
        { d: '12/02', v: 3.2, add: 0.8, agent: 'claudecode', commit: '8c1e4a2' },
        { d: '12/03', v: 4.1, add: 0.9, agent: 'openai', commit: 'b2d9f10' },
        { d: '12/04', v: 5.0, add: 0.9, agent: 'claudecode', commit: '4f7a9c3' },
        { d: '12/05', v: 5.6, add: 0.6, agent: 'opencode', commit: 'e91c2b7' },
        { d: '12/06', v: 6.8, add: 1.2, agent: 'claudecode', commit: '1a6d8e4' },
        { d: '12/07', v: 7.9, add: 1.1, agent: 'openai', commit: '7c3b5f9' },
        { d: '12/08', v: 8.6, add: 0.7, agent: 'claudecode', commit: 'd2e4a61' },
        { d: '12/09', v: 10.1, add: 1.5, agent: 'opencode', commit: '9b5f7c2' },
        { d: '12/10', v: 11.4, add: 1.3, agent: 'claudecode', commit: '3e8a1d6' },
        { d: '12/11', v: 12.8, add: 1.4, agent: 'openai', commit: 'f4c9b27' },
        { d: '12/12', v: 14.0, add: 1.2, agent: 'claudecode', commit: '6a2d8f3' },
        { d: '12/13', v: 15.3, add: 1.3, agent: 'opencode', commit: 'c7e1a94' },
        { d: '12/14', v: 16.9, add: 1.6, agent: 'claudecode', commit: '5d3f9b8' },
        { d: '12/15', v: 18.4, add: 1.5, agent: 'claudecode', commit: 'a3f9c21' }
      ]
    }
  };

  function initProgress() {
    var svg = $('#lpChart');
    var wrap = $('.lp-chart-wrap');
    var tip = $('#lpTip');
    if (!svg || !wrap) return;
    var bigEl = $('#lpBigValue');
    var unitEl = $('#lpBigUnit');
    var deltaEl = $('#lpBigDelta');
    var tabs = $$('.lp-tabs button');
    var metric = 'records';
    var visible = false;
    var drawnOnce = false;
    var W = 420, H = 196, padL = 26, padR = 12, padT = 16, padB = 22;

    function fmt(v, dec) { return Number(v).toFixed(dec); }
    function smooth(pts) {
      var d = 'M' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
      for (var i = 0; i < pts.length - 1; i++) {
        var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
        var c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
        var c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
        d += ' C' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
      }
      return d;
    }
    function hideTip() {
      if (tip) tip.hidden = true;
      $$('.lp-node.is-hot', svg).forEach(function (n) { n.classList.remove('is-hot'); });
    }
    function showTip(i, node) {
      var data = PROGRESS[metric];
      var p = data.points[i];
      if (!p || !tip) return;
      var x = 26 + i * ((W - 38) / 13);
      var y = parseFloat(node.getAttribute('cy'));
      var ic = icons[p.agent] || {};
      tip.innerHTML = '<strong>' + p.d + (i === data.points.length - 1 ? ' · 今天' : '') + '</strong>' +
        '<div class="lp-tip-val">+' + fmt(p.add, data.decimals) + '<small>' + data.addUnit + '</small></div>' +
        '<div class="lp-tip-row">' + chipHtml(p.agent) + (ic.name || p.agent) + '</div>' +
        '<div class="lp-tip-row"><svg class="ic"><use href="#i-git"/></svg><span class="mono">' + p.commit + '</span></div>' +
        '<div class="lp-tip-row"><span class="mono">累计 ' + fmt(p.v, data.decimals) + ' ' + data.unit + '</span></div>';
      tip.hidden = false;
      var sr = svg.getBoundingClientRect();
      var wr = wrap.getBoundingClientRect();
      var px = (x / W) * sr.width + (sr.left - wr.left);
      var py = (y / H) * sr.height + (sr.top - wr.top);
      var half = 74;
      px = clamp(px, half, Math.max(half, wr.width - half));
      var below = py < 104;
      tip.style.left = px.toFixed(1) + 'px';
      tip.style.top = (below ? py + 16 : py - 8).toFixed(1) + 'px';
      tip.style.transform = below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)';
      $$('.lp-node.is-hot', svg).forEach(function (n) { n.classList.remove('is-hot'); });
      node.classList.add('is-hot');
    }

    function render(animate) {
      var data = PROGRESS[metric];
      var pts = data.points;
      var maxV = Math.max.apply(null, pts.map(function (p) { return p.v; }));
      var yMax = maxV * 1.08;
      var x0 = padL, x1 = W - padR, y0 = padT, y1 = H - padB;
      var n = pts.length;
      var coords = pts.map(function (p, i) {
        return {
          x: x0 + (i / (n - 1)) * (x1 - x0),
          y: y1 - (p.v / yMax) * (y1 - y0)
        };
      });
      var html = '<defs><linearGradient id="lpAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="var(--accent)" stop-opacity="0.32"/>' +
        '<stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>';

      // 网格与刻度
      for (var g = 0; g <= 3; g++) {
        var gy = y0 + (g / 3) * (y1 - y0);
        var gv = yMax * (1 - g / 3);
        html += '<line class="lp-grid-line" x1="' + x0 + '" y1="' + gy.toFixed(1) + '" x2="' + x1 + '" y2="' + gy.toFixed(1) + '"/>';
        html += '<text class="lp-axis-label" x="0" y="' + (gy + 2.5).toFixed(1) + '">' + fmt(gv, data.decimals) + '</text>';
      }
      // 面积 + 曲线
      var lineD = smooth(coords);
      var areaD = lineD + ' L' + coords[n - 1].x.toFixed(1) + ' ' + y1 + ' L' + coords[0].x.toFixed(1) + ' ' + y1 + ' Z';
      html += '<path class="lp-area" d="' + areaD + '"/>';
      html += '<path class="lp-line" d="' + lineD + '"/>';

      // X 轴日期（每 3 天一个 + 最后一天，避免与今天标签挤在一起）
      pts.forEach(function (p, i) {
        if (i !== n - 1 && (i % 3 !== 0 || i > n - 3)) return;
        html += '<text class="lp-axis-label" x="' + coords[i].x.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + (i === n - 1 ? 'end' : (i === 0 ? 'start' : 'middle')) + '">' + p.d + '</text>';
      });

      // 节点
      var lastI = n - 1;
      coords.forEach(function (c, i) {
        if (i === lastI) html += '<circle class="lp-node-pulse" cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="5"/>';
        html += '<circle class="lp-node-hit" cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="11" tabindex="0" role="button" aria-label="' + pts[i].d + ' 累计 ' + fmt(pts[i].v, data.decimals) + ' ' + data.unit + '"/>';
        html += '<circle class="lp-node" cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="' + (i === lastI ? 4.6 : 3) + '"/>';
      });
      var last = coords[lastI];
      html += '<text class="lp-today-label" x="' + (last.x - 2).toFixed(1) + '" y="' + (last.y - 11).toFixed(1) + '" text-anchor="end">' + fmt(pts[lastI].v, data.decimals) + ' · 今天</text>';

      svg.innerHTML = html;
      svg.classList.remove('is-drawn');

      if (unitEl) unitEl.textContent = data.unit;
      if (deltaEl) deltaEl.textContent = data.delta;
      if (bigEl) {
        if (animate && !reduceMotion) {
          var target = data.big;
          var dec = data.decimals;
          bigEl._lpToken = (bigEl._lpToken || 0) + 1;
          var tk = bigEl._lpToken;
          var t0 = null;
          (function step(ts) {
            if (bigEl._lpToken !== tk) return;
            if (t0 === null) t0 = ts;
            var p = Math.min(1, (ts - t0) / 760);
            var e = 1 - Math.pow(1 - p, 3);
            bigEl.textContent = fmt(target * e, dec);
            if (p < 1) window.requestAnimationFrame(step);
            else bigEl.textContent = fmt(target, dec);
          })(performance.now());
        } else {
          bigEl._lpToken = (bigEl._lpToken || 0) + 1;
          bigEl.textContent = fmt(data.big, data.decimals);
        }
      }

      var line = $('.lp-line', svg);
      if (line) {
        var len = line.getTotalLength();
        line.style.strokeDasharray = len + ' ' + len;
        if (animate && !reduceMotion && visible) {
          line.style.strokeDashoffset = len;
          window.requestAnimationFrame(function () {
            window.requestAnimationFrame(function () {
              svg.classList.add('is-drawn');
              line.style.strokeDashoffset = '0';
            });
          });
        } else {
          line.style.strokeDashoffset = '0';
          svg.classList.add('is-drawn');
        }
      }
    }

    tabs.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = btn.getAttribute('data-metric');
        if (!PROGRESS[m] || m === metric) return;
        metric = m;
        tabs.forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-selected', String(on));
        });
        hideTip();
        render(true);
      });
    });

    function bindNode(e) {
      var hit = e.target.closest ? e.target.closest('.lp-node-hit') : null;
      if (!hit || !svg.contains(hit)) return;
      var nodes = $$('.lp-node-hit', svg);
      var i = nodes.indexOf(hit);
      var node = hit.nextElementSibling;
      if (i >= 0 && node) showTip(i, node);
    }
    svg.addEventListener('pointerover', bindNode);
    svg.addEventListener('focusin', bindNode);
    svg.addEventListener('pointerout', function (e) {
      if (e.target.closest && e.target.closest('.lp-node-hit')) hideTip();
    });
    svg.addEventListener('focusout', function (e) {
      if (e.target.closest && e.target.closest('.lp-node-hit')) hideTip();
    });
    svg.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hideTip();
    });

    function bump() {
      var r = PROGRESS.records, t = PROGRESS.tokens, m = PROGRESS.minutes;
      var ri = r.points.length - 1;
      r.points[ri].v = +(r.points[ri].v + 1).toFixed(0);
      r.points[ri].add = +(r.points[ri].add + 1).toFixed(0);
      r.big = r.points[ri].v;
      r.delta = '近 14 天 +' + (r.points[ri].v - r.points[0].v);
      t.points[ri].v = +(t.points[ri].v + 0.02).toFixed(2);
      t.big = +t.points[ri].v.toFixed(1);
      m.points[ri].v = +(m.points[ri].v + 0.03).toFixed(2);
      m.big = +m.points[ri].v.toFixed(1);
      if (visible) render(false);
      else if (bigEl && metric === 'records') bigEl.textContent = fmt(r.big, 0);
    }
    window.LTProgress = { bump: bump };

    render(false);

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        if (!entries[0].isIntersecting) return;
        visible = true;
        if (!drawnOnce) {
          drawnOnce = true;
          render(true);
        }
      }, { threshold: 0.25 }).observe($('#ledgerProgress'));
    } else {
      visible = true;
    }
  }

  /* ===================== 工作台演示 ===================== */
  var wbVisible = false;
  var currentView = 'overview';
  var VIEW_META = {
    overview: ['总览', '项目、待办与今天的进展'],
    agents: ['Agent 检测', '本机 Agent、指令目标与最近会话'],
    todos: ['待办', '执行、派发与任务级人设'],
    usage: ['用量与耗时', '网关流水与原生会话 Token'],
    approvals: ['审批', '提交建议、阈值与密钥扫描'],
    personas: ['人设池', '项目人设分配与单任务绑定']
  };
  var wbTitle = $('#wbTitle');
  var wbSub = $('#wbSub');
  var wbToast = $('#wbToast');
  var wbToastTimer = null;

  function showToast(text, actionLabel, onAction) {
    if (!wbToast) return;
    wbToast.innerHTML = '<span>' + text + '</span>';
    if (actionLabel) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = actionLabel;
      b.addEventListener('click', function () { hideToast(); if (onAction) onAction(); });
      wbToast.appendChild(b);
    }
    wbToast.classList.add('is-show');
    window.clearTimeout(wbToastTimer);
    wbToastTimer = window.setTimeout(hideToast, 3400);
  }
  function hideToast() { if (wbToast) wbToast.classList.remove('is-show'); }

  function runCounters(scope) {
    if (!scope) return;
    $$('[data-count]', scope).forEach(function (el) {
      var target = parseFloat(el.getAttribute('data-count'));
      if (isNaN(target)) return;
      var dec = parseInt(el.getAttribute('data-decimals') || '0', 10);
      el._countToken = (el._countToken || 0) + 1;
      var token = el._countToken;
      if (reduceMotion) { el.textContent = target.toFixed(dec); return; }
      var start = null;
      var dur = 900;
      function step(ts) {
        if (el._countToken !== token) return;
        if (start === null) start = ts;
        var p = Math.min(1, (ts - start) / dur);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = (target * eased).toFixed(dec);
        if (p < 1) window.requestAnimationFrame(step);
        else el.textContent = target.toFixed(dec);
      }
      window.requestAnimationFrame(step);
    });
  }

  function activateView(name) {
    if (!VIEW_META[name]) return;
    currentView = name;
    $$('.wb-nav-item[data-view]').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-view') === name); });
    $$('.wb-view').forEach(function (v) {
      var on = v.getAttribute('data-view') === name;
      v.classList.toggle('is-active', on);
      v.hidden = !on;
    });
    if (wbTitle) wbTitle.textContent = VIEW_META[name][0];
    if (wbSub) wbSub.textContent = VIEW_META[name][1];
    if (wbVisible) {
      var view = $('.wb-view[data-view="' + name + '"]');
      runCounters(view);
    }
    if (name === 'agents') startChat(); else stopChat();
  }

  function onWorkbenchVisible() {
    if (wbVisible) return;
    wbVisible = true;
    var view = $('.wb-view[data-view="' + currentView + '"]');
    runCounters(view);
    if (currentView === 'agents') startChat();
  }

  function initWorkbench() {
    $$('.wb-nav-item[data-view]').forEach(function (btn) {
      btn.addEventListener('click', function () { activateView(btn.getAttribute('data-view')); });
    });

    // 速记
    var noteForm = $('#wbNoteForm');
    var noteInput = $('#wbNoteInput');
    var noteList = $('#wbNoteList');
    function updateNoteCount() {
      if (!noteList) return;
      var n = noteList.querySelectorAll('.wb-note').length;
      var c = $('#wbNoteCount');
      if (c) c.textContent = n + ' 条';
    }
    function addNote(text) {
      if (!noteList) return;
      var el = document.createElement('div');
      el.className = 'wb-note enter';
      el.setAttribute('data-note', text);
      el.innerHTML = '<button class="wb-check" aria-label="完成速记"></button><span></span><em class="mono">刚刚</em>';
      el.querySelector('span').textContent = text;
      noteList.insertBefore(el, noteList.firstChild);
      window.setTimeout(function () { el.classList.remove('enter'); }, 420);
      updateNoteCount();
      var rec = $('#wbRecordCount');
      if (rec) {
        var v = parseInt(rec.getAttribute('data-count'), 10) + 1;
        rec._countToken = (rec._countToken || 0) + 1;
        rec.setAttribute('data-count', String(v));
        rec.textContent = String(v);
      }
    }
    if (noteForm && noteInput) {
      noteForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = noteInput.value.trim();
        if (!text) { noteInput.focus(); return; }
        addNote(text);
        noteInput.value = '';
        showToast('已写入 ledger.jsonl · quick_note');
        window.LT.ledger({ type: 'quick_note', color: 'blue', fields: [['text', text], ['project', 'log-trace']] });
      });
    }

    // 勾选速记（工作台）
    document.addEventListener('click', function (e) {
      var chk = e.target.closest('.wb-check');
      if (!chk) return;
      var note = chk.closest('.wb-note');
      if (!note || !note.parentNode || note.classList.contains('is-done')) return;
      var list = note.parentNode;
      var next = note.nextElementSibling;
      var html = note.outerHTML;
      var text = note.getAttribute('data-note') || '';
      note.classList.add('is-done');
      window.setTimeout(function () {
        if (note.parentNode) note.parentNode.removeChild(note);
        updateNoteCount();
        showToast('已完成 · 已从速记中删除', '撤销', function () {
          var temp = document.createElement('div');
          temp.innerHTML = html;
          var restored = temp.firstElementChild;
          restored.classList.remove('is-done');
          if (next && next.parentNode === list) list.insertBefore(restored, next);
          else list.appendChild(restored);
          updateNoteCount();
        });
        window.LT.ledger({ type: 'note_update', color: 'ink', fields: [['text', text], ['status', 'done']] });
      }, 300);
    });

    // 待办启动
    var startBtn = $('#wbStartBtn');
    if (startBtn) {
      startBtn.addEventListener('click', function () {
        if (startBtn.disabled) return;
        var todo = $('#wbTodo2');
        var status = $('#wbTodo2Status');
        var meta = $('#wbTodo2Meta');
        var lock = $('#wbTodo2Lock');
        startBtn.disabled = true;
        startBtn.classList.add('is-loading');
        startBtn.innerHTML = '<i class="spinner"></i>启动中';
        if (status) { status.textContent = '进行中'; status.className = 'wb-pill run'; }
        if (meta) meta.textContent = '已启动 · 正在写入 ledger.jsonl';
        if (lock) lock.hidden = false;
        if (todo) todo.classList.add('is-running');
        showToast('已启动 Codex CLI · 项目锁已获取');
        window.setTimeout(function () {
          if (status) { status.textContent = '已完成'; status.className = 'wb-pill ok'; }
          if (meta) meta.textContent = '耗时 1 分钟 · 已写回 todo_update';
          if (lock) lock.hidden = true;
          if (todo) {
            todo.classList.remove('is-running');
            todo.classList.add('is-done');
            var chk = todo.querySelector('.wb-todo-check');
            if (chk) { chk.classList.add('is-done'); chk.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>'; }
          }
          startBtn.hidden = true;
          var cnt = $('#wbTodoCount');
          if (cnt) { cnt.textContent = '0'; cnt.style.display = 'none'; }
          var filters = $$('.wb-filters span');
          if (filters.length >= 3) { filters[0].textContent = '全部 4'; filters[1].textContent = '进行中 1'; filters[2].textContent = '已完成 3'; }
          showToast('Agent 已退出 · todo_update 已写回账本');
          window.LT.ledger({ type: 'todo_update', color: 'blue', fields: [['id', 't-0413'], ['status', 'done'], ['duration_min', 1]] });
        }, 2200);
      });
    }

    // 审批
    var approval = $('#wbApproval');
    var approveBtn = $('#wbApproveBtn');
    var splitBtn = $('#wbSplitBtn');
    var resetBtn = $('#wbApproveReset');
    var apprStatus = $('#wbApprovalStatus');
    var apprCommit = $('#wbApproveCommit');
    var meterPin = $('#wbMeterPin');
    var meterText = $('#wbMeterText');
    var meterPill = $('#wbMeterPill');
    var approvalBusy = false;
    var approvalDone = false;

    function resetApproval() {
      if (!approval) return;
      approvalBusy = false;
      approvalDone = false;
      approval.classList.remove('is-approved');
      if (apprStatus) { apprStatus.textContent = '待审批'; apprStatus.className = 'wb-pill warn'; }
      if (approveBtn) { approveBtn.disabled = false; approveBtn.className = 'wb-btn primary'; approveBtn.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>批准提交'; }
      if (splitBtn) { splitBtn.disabled = false; splitBtn.hidden = false; splitBtn.innerHTML = '<svg class="ic"><use href="#i-split"/></svg>强制拆分'; }
      if (resetBtn) resetBtn.hidden = true;
      if (apprCommit) apprCommit.hidden = true;
      if (meterPin) { meterPin.style.left = '58%'; meterPin.classList.remove('is-split'); }
      if (meterText) meterText.textContent = '变更规模：286 行 / 7 文件 → 落在「人工确认」区间';
      if (meterPill) { meterPill.textContent = 'confirm'; meterPill.className = 'wb-pill warn'; }
    }

    if (approveBtn) {
      approveBtn.addEventListener('click', function () {
        if (approvalBusy || approvalDone) return;
        approvalBusy = true;
        approveBtn.disabled = true;
        approveBtn.innerHTML = '<i class="spinner"></i>提交中…';
        window.setTimeout(function () {
          approvalBusy = false;
          approvalDone = true;
          if (approval) approval.classList.add('is-approved');
          if (apprStatus) { apprStatus.textContent = '已通过'; apprStatus.className = 'wb-pill ok'; }
          approveBtn.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>已提交';
          approveBtn.classList.remove('primary');
          if (splitBtn) splitBtn.hidden = true;
          if (resetBtn) resetBtn.hidden = false;
          if (apprCommit) apprCommit.hidden = false;
          showToast('commit 已写入账本 · a3f9c21');
          window.LT.ledger({ type: 'commit', color: 'lime', fields: [['hash', 'a3f9c21'], ['files', 7], ['additions', 286]] });
        }, 850);
      });
    }
    if (splitBtn) {
      splitBtn.addEventListener('click', function () {
        if (approvalBusy || approvalDone || splitBtn.disabled) return;
        if (apprStatus) { apprStatus.textContent = '需拆分'; apprStatus.className = 'wb-pill danger'; }
        if (meterPin) { meterPin.style.left = '86%'; meterPin.classList.add('is-split'); }
        if (meterText) meterText.textContent = '变更规模超出阈值 → 强制拆分后再提交';
        if (meterPill) { meterPill.textContent = 'split'; meterPill.className = 'wb-pill danger'; }
        splitBtn.disabled = true;
        splitBtn.innerHTML = '<svg class="ic"><use href="#i-check"/></svg>已标记拆分';
        showToast('已标记为强制拆分 · 请拆成更小的提交');
      });
    }
    if (resetBtn) resetBtn.addEventListener('click', resetApproval);
  }

  /* ===================== 人设池 ===================== */
  var PERSONAS = [
    { id: 'arch', name: '架构师', desc: '先画边界，再动代码', icon: 'i-branch', tone: 'accent' },
    { id: 'qa', name: '测试狂', desc: '先写复现，再谈修复', icon: 'i-check', tone: 'info' },
    { id: 'scribe', name: '文档匠', desc: '把决定写进 README', icon: 'i-note', tone: 'ok' },
    { id: 'guard', name: '安全官', desc: '密钥、权限、越界写入', icon: 'i-shield', tone: 'warn' },
    { id: 'refactor', name: '重构师', desc: '小步提交，不留大 diff', icon: 'i-code', tone: 'violet' },
    { id: 'perf', name: '性能猎手', desc: '先量再优化', icon: 'i-zap', tone: 'danger' }
  ];
  function personaById(id) {
    for (var i = 0; i < PERSONAS.length; i++) if (PERSONAS[i].id === id) return PERSONAS[i];
    return null;
  }

  function initPersonas() {
    var poolEl = $('#wbPoolCards');
    var projEl = $('#wbProjectPool');
    if (!poolEl || !projEl) return;
    var state = { pool: ['arch', 'qa'], task: null };
    var capEl = $('#wbPersonaCap');
    var countEl = $('#wbPersonaCount');
    var slotEl = $('#wbTaskSlot');

    function iconHtml(p) {
      return '<span class="wb-persona-ic' + (p.tone && p.tone !== 'accent' ? ' tone-' + p.tone : '') + '"><svg class="ic"><use href="#' + p.icon + '"/></svg></span>';
    }

    function renderPool() {
      poolEl.innerHTML = PERSONAS.map(function (p, i) {
        var assigned = state.pool.indexOf(p.id) >= 0;
        return '<button type="button" class="wb-persona' + (assigned ? ' is-assigned' : '') + '" data-persona="' + p.id + '" style="--i:' + i + '" aria-pressed="' + assigned + '" title="' + (assigned ? '点击移出项目池' : '点击加入项目池') + '">' +
          iconHtml(p) +
          '<span class="wb-persona-t"><strong>' + p.name + '</strong><em>' + p.desc + '</em></span>' +
          '<span class="wb-persona-state">' + (assigned ? '已入池' : '在池中') + '</span></button>';
      }).join('');
    }

    function renderProject() {
      var html = '';
      state.pool.forEach(function (id) {
        var p = personaById(id);
        if (!p) return;
        var bound = state.task === id;
        html += '<div class="wb-pp-card' + (bound ? ' is-bound' : '') + '" data-card="' + id + '">' +
          iconHtml(p) +
          '<div class="wb-pp-info"><strong>' + p.name + '</strong><span>' + p.desc + '</span></div>' +
          '<div class="wb-pp-actions">' +
          '<button type="button" class="wb-bind-btn" data-bind="' + id + '">' + (bound ? '已绑任务' : '绑到任务') + '</button>' +
          '<button type="button" class="wb-pp-x" data-remove="' + id + '" aria-label="把' + p.name + '移出项目池">×</button>' +
          '</div></div>';
      });
      for (var i = state.pool.length; i < 3; i++) {
        html += '<div class="wb-pp-empty">' + (i === 0 ? '空位 · 从左边点一张人设放进来' : '空位') + '</div>';
      }
      projEl.innerHTML = html;

      if (capEl) capEl.textContent = state.pool.length + ' / 3';
      if (countEl) countEl.textContent = String(state.pool.length);
      if (slotEl) {
        var tp = state.task ? personaById(state.task) : null;
        if (tp) {
          slotEl.className = 'wb-task-slot is-bound';
          slotEl.innerHTML = '<svg class="ic"><use href="#' + tp.icon + '"/></svg>' + tp.name + ' · 下一轮生效';
        } else {
          slotEl.className = 'wb-task-slot';
          slotEl.textContent = '未绑定人设';
        }
      }
    }

    function logPersona(action, p) {
      if (!window.LT || !window.LT.ledger) return;
      window.LT.ledger({ type: 'persona_update', color: 'lime', fields: [['project', 'log-trace'], ['persona', p.id], ['action', action]] });
    }

    function addPersona(id) {
      var p = personaById(id);
      if (!p) return;
      if (state.pool.indexOf(id) >= 0) {
        state.pool = state.pool.filter(function (x) { return x !== id; });
        if (state.task === id) state.task = null;
        renderPool(); renderProject();
        showToast('已移出项目池 · 可回滚到 v2 备份');
        logPersona('remove', p);
        return;
      }
      if (state.pool.length >= 3) {
        showToast('项目池已满（3 个）· 先移出一个');
        return;
      }
      state.pool.push(id);
      renderPool(); renderProject();
      var card = poolEl.querySelector('[data-persona="' + id + '"]');
      if (card) {
        card.classList.remove('pop');
        void card.offsetWidth;
        card.classList.add('pop');
      }
      showToast('已加入 log-trace 人设池 · 旧版本已备份 v3');
      logPersona('add', p);
    }

    function bindTask(id) {
      var p = personaById(id);
      if (!p) return;
      if (state.task === id) {
        state.task = null;
        renderProject();
        showToast('已取消任务绑定 · 下一轮恢复项目池默认人设');
        logPersona('unbind', p);
        return;
      }
      state.task = id;
      renderProject();
      showToast('已绑定「' + p.name + '」到 t-0412 · 下一轮生效');
      logPersona('bind', p);
    }

    poolEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.wb-persona');
      if (btn) addPersona(btn.getAttribute('data-persona'));
    });
    projEl.addEventListener('click', function (e) {
      var bind = e.target.closest('[data-bind]');
      if (bind) { bindTask(bind.getAttribute('data-bind')); return; }
      var rm = e.target.closest('[data-remove]');
      if (rm) addPersona(rm.getAttribute('data-remove'));
    });
    if (slotEl) {
      slotEl.addEventListener('click', function () {
        if (state.task) bindTask(state.task);
      });
    }

    renderPool();
    renderProject();
  }

  /* 流式续聊打字机 */
  var chatStream = $('#wbStream');
  var chatTool = $('#wbTool');
  var chatMeta = $('#wbChatMeta');
  var chatTimers = [];
  var chatRunning = false;
  var CHAT_TEXT = '先看 package.json 的 scripts：build 走 tsc + vite build，dev 走 vite。构建产物在 dist，发布由 tauri build 打出 NSIS 安装包。';

  function stopChat() {
    chatRunning = false;
    chatTimers.forEach(function (t) { window.clearTimeout(t); });
    chatTimers = [];
  }

  function startChat() {
    if (!chatStream) return;
    if (reduceMotion) {
      chatStream.textContent = CHAT_TEXT;
      if (chatTool) chatTool.hidden = false;
      return;
    }
    stopChat();
    chatRunning = true;
    (function run() {
      chatStream.textContent = '';
      if (chatTool) chatTool.hidden = true;
      var i = 0;
      function type() {
        if (!chatRunning || currentView !== 'agents') return;
        if (i <= CHAT_TEXT.length) {
          chatStream.textContent = CHAT_TEXT.slice(0, i);
          if (i >= 26 && chatTool) chatTool.hidden = false;
          if (chatMeta) chatMeta.textContent = '2.34M tok · 本次 ' + (100 + i * 0.22).toFixed(1) + 'k';
          i += 1;
          chatTimers.push(window.setTimeout(type, 24 + (i % 4) * 9));
        } else {
          chatTimers.push(window.setTimeout(function () {
            if (chatRunning && currentView === 'agents') run();
          }, 5200));
        }
      }
      chatTimers.push(window.setTimeout(type, 520));
    })();
  }

  /* ===================== 手机速记 ===================== */
  var phoneToast = $('#phoneToast');
  var phoneToastText = $('#phoneToastText');
  var phoneToastUndo = $('#phoneToastUndo');
  var phoneUndo = null;
  var phoneToastTimer = null;

  function hidePhoneToast() {
    if (phoneToast) phoneToast.classList.remove('is-show');
    phoneUndo = null;
  }
  function showPhoneToast(text, undo) {
    if (!phoneToast) return;
    if (phoneToastText) phoneToastText.textContent = text;
    if (phoneToastUndo) phoneToastUndo.hidden = !undo;
    phoneUndo = undo || null;
    phoneToast.classList.add('is-show');
    window.clearTimeout(phoneToastTimer);
    phoneToastTimer = window.setTimeout(hidePhoneToast, 4200);
  }
  if (phoneToastUndo) {
    phoneToastUndo.addEventListener('click', function () {
      if (phoneUndo && phoneUndo.restore) phoneUndo.restore();
      hidePhoneToast();
    });
  }
  var phoneNotes = $('#phoneNotes');
  if (phoneNotes) {
    phoneNotes.addEventListener('click', function (e) {
      var chk = e.target.closest('.ph-check');
      if (!chk) return;
      var note = chk.closest('.ph-note');
      if (!note || note.classList.contains('is-done')) return;
      var parent = note.parentNode;
      var next = note.nextElementSibling;
      var html = note.outerHTML;
      note.classList.add('is-done');
      window.setTimeout(function () {
        if (note.parentNode) note.parentNode.removeChild(note);
        showPhoneToast('已删除速记', {
          restore: function () {
            var temp = document.createElement('div');
            temp.innerHTML = html;
            var restored = temp.firstElementChild;
            restored.classList.remove('is-done');
            if (next && next.parentNode === parent) parent.insertBefore(restored, next);
            else parent.appendChild(restored);
          }
        });
      }, 300);
    });
  }

  /* ===================== 灵动岛 ===================== */
  function initIsland() {
    var shell = $('#island');
    var area = shell ? shell.closest('.island-area') : null;
    var strip = $('#islandStrip');
    var panel = $('#islandPanel');
    var list = $('#islandList');
    var cap = $('#islandCap');
    var input = $('#islandInput');
    var addBtn = $('#islandAdd');
    var form = $('#islandForm');
    var closeBtn = $('#islandClose');
    if (!shell || !area || !strip || !panel || !list) return;

    var isOpen = false;
    var hoverTimer = null;
    var leaveTimer = null;

    function noteCount() { return list.querySelectorAll('.island-note').length; }

    function updateState() {
      var n = noteCount();
      strip.classList.toggle('has-notes', n > 0);
      strip.title = '展开速记（' + n + ' 条未完成）';
      if (cap) {
        cap.innerHTML = '<i class="live-dot"></i>' + (n > 0 ? n + ' 条未完成' : '暂无速记') + (isOpen ? ' · 勾选即完成并删除' : ' · 悬停或点击细条展开');
      }
    }

    function openIsland() {
      if (isOpen) return;
      isOpen = true;
      area.classList.add('is-open');
      panel.hidden = false;
      updateState();
    }
    function closeIsland() {
      if (!isOpen) return;
      isOpen = false;
      area.classList.remove('is-open');
      panel.hidden = true;
      updateState();
    }

    strip.addEventListener('click', openIsland);
    if (hoverable) {
      strip.addEventListener('mouseenter', function () {
        window.clearTimeout(hoverTimer);
        hoverTimer = window.setTimeout(openIsland, 160);
      });
      area.addEventListener('mouseleave', function () {
        window.clearTimeout(leaveTimer);
        leaveTimer = window.setTimeout(function () {
          if (!isOpen) return;
          if (document.activeElement === input) return;
          if (input && input.value.trim()) return;
          closeIsland();
        }, 520);
      });
      area.addEventListener('mouseenter', function () { window.clearTimeout(leaveTimer); });
    }
    if (closeBtn) closeBtn.addEventListener('click', closeIsland);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen) closeIsland(); });

    if (input && addBtn) {
      input.addEventListener('input', function () { addBtn.disabled = !input.value.trim(); });
    }
    if (form && input) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = input.value.trim();
        if (!text) return;
        var note = document.createElement('div');
        note.className = 'island-note enter';
        note.innerHTML = '<button class="island-check" aria-label="完成速记"></button><span class="island-note-body"><span></span><em>刚刚</em></span>';
        note.querySelector('.island-note-body span').textContent = text;
        list.insertBefore(note, list.firstChild);
        window.setTimeout(function () { note.classList.remove('enter'); }, 420);
        input.value = '';
        addBtn.disabled = true;
        updateState();
      });
    }

    list.addEventListener('click', function (e) {
      var chk = e.target.closest('.island-check');
      if (!chk) return;
      var note = chk.closest('.island-note');
      if (!note || note.classList.contains('is-done')) return;
      note.classList.add('is-done');
      window.setTimeout(function () {
        if (note.parentNode) note.parentNode.removeChild(note);
        updateState();
      }, 320);
    });

    updateState();
  }

  /* ===================== 手机三屏：概览 / 待办派发 / 会话续聊 ===================== */
  function initPhone() {
    var ph = $('#ph');
    if (!ph) return;
    var pages = $$('.ph-page', ph);
    var tabs = $$('[data-screen-tab]', ph);
    var current = 'overview';

    function scrollChat() {
      var body = $('#phChatBody');
      if (body) body.scrollTop = body.scrollHeight;
    }
    function setScreen(name) {
      current = name;
      pages.forEach(function (p) {
        var on = p.getAttribute('data-screen') === name;
        p.classList.toggle('is-active', on);
        p.hidden = !on;
      });
      tabs.forEach(function (t) { t.classList.toggle('is-on', t.getAttribute('data-screen-tab') === name); });
      if (name === 'chat') scrollChat();
    }

    tabs.forEach(function (t) {
      t.addEventListener('click', function () { setScreen(t.getAttribute('data-screen-tab')); });
    });
    var agentBtn = $('#phAgentBtn');
    if (agentBtn) agentBtn.addEventListener('click', function () { setScreen('chat'); });
    var backBtn = $('#phChatBack');
    if (backBtn) backBtn.addEventListener('click', function () { setScreen('overview'); });

    /* ---- 待办派发 ---- */
    var pickWrap = $('#phAgentPick');
    var dispatchBtn = $('#phDispatch');
    var todoNext = $('#phTodoNext');
    var todoTag = $('#phTodoNextTag');
    var todoMeta = $('#phTodoNextMeta');
    var selectedAgent = { id: 'auto', name: '自动选择', icon: 'claudecode' };
    var dispatchBusy = false;

    function pickAgent(btn) {
      $$('button', pickWrap).forEach(function (b) { b.classList.toggle('is-on', b === btn); });
      var id = btn.getAttribute('data-agent');
      var name = btn.getAttribute('data-agent-name') || btn.textContent.trim();
      selectedAgent = { id: id, name: id === 'auto' ? '自动选择 → Claude Code' : name, icon: id === 'auto' ? 'claudecode' : id };
      if (todoNext && !todoNext.classList.contains('is-done')) {
        todoMeta.innerHTML = chipHtml(selectedAgent.icon) + selectedAgent.name + ' · 等待派发';
      }
    }
    if (pickWrap) {
      pickWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-agent]');
        if (btn) pickAgent(btn);
      });
    }
    if (dispatchBtn) {
      dispatchBtn.addEventListener('click', function () {
        if (dispatchBusy || dispatchBtn.classList.contains('is-done')) return;
        dispatchBusy = true;
        var agent = selectedAgent;
        dispatchBtn.disabled = true;
        dispatchBtn.innerHTML = '<i class="spinner"></i><span>派发中…</span>';
        if (todoTag) { todoTag.textContent = '派发中'; todoTag.className = 'ph-tag run'; }
        if (todoMeta) todoMeta.innerHTML = chipHtml(agent.icon) + agent.name + ' · 正在建立加密通道';
        if (todoNext) { todoNext.classList.add('is-running'); todoNext.classList.remove('is-done'); }
        window.setTimeout(function () {
          if (todoTag) { todoTag.textContent = '已完成'; todoTag.className = 'ph-tag ok'; }
          if (todoMeta) todoMeta.innerHTML = chipHtml(agent.icon) + agent.name + ' · 耗时 1 分钟 · todo_update';
          if (todoNext) { todoNext.classList.remove('is-running'); todoNext.classList.add('is-done'); }
          dispatchBtn.disabled = false;
          dispatchBtn.classList.add('is-done');
          dispatchBtn.innerHTML = '<svg class="ic"><use href="#i-check"/></svg><span>桌面端已完成</span>';
          showPhoneToast('桌面端已完成 · 已写回 todo_update', null);
          window.LT.ledger({ type: 'todo_update', color: 'blue', fields: [['id', 't-0413'], ['status', 'done'], ['agent', agent.id], ['duration_min', 1]] });
          dispatchBusy = false;
          window.setTimeout(function () {
            if (todoNext) todoNext.classList.remove('is-done', 'is-running');
            if (todoTag) { todoTag.textContent = '未开始'; todoTag.className = 'ph-tag'; }
            if (todoMeta) todoMeta.innerHTML = chipHtml(agent.icon) + agent.name + ' · 等待派发';
            dispatchBtn.classList.remove('is-done');
            dispatchBtn.innerHTML = '<svg class="ic"><use href="#i-zap"/></svg><span>再次派发到桌面</span>';
          }, 4600);
        }, 1900);
      });
    }

    /* ---- 会话续聊 ---- */
    var chatBody = $('#phChatBody');
    var chatForm = $('#phChatForm');
    var chatInput = $('#phChatInput');
    var chatMeta = $('#phChatMeta');
    var quickWrap = $('#phQuick');
    var chatTimers = [];

    function sendChat(text) {
      text = (text || '').trim();
      if (!text || !chatBody) return;
      chatTimers.forEach(function (t) { window.clearTimeout(t); });
      chatTimers = [];
      $$('.ph-msg.ai p.streaming', chatBody).forEach(function (p) { p.classList.remove('streaming'); });

      var me = document.createElement('div');
      me.className = 'ph-msg me';
      me.textContent = text;
      chatBody.appendChild(me);

      var bubble = document.createElement('div');
      bubble.className = 'ph-msg ai';
      bubble.innerHTML = '<span class="ph-msg-who mono">CLAUDE CODE</span><p class="streaming"></p><div class="ph-tool" hidden><svg class="ic"><use href="#i-terminal"/></svg><span></span></div>';
      chatBody.appendChild(bubble);
      var pEl = bubble.querySelector('p');
      var tool = bubble.querySelector('.ph-tool');
      var toolTxt = tool.querySelector('span');

      var reply, toolLabel;
      if (/测试|test|e2ee|重放|replay/i.test(text)) {
        reply = '已补上 replay 测试向量：同一 Nonce 二次提交会被拒绝，4 项断言全部通过，已写入账本。';
        toolLabel = '运行 cargo test · 4 passed';
      } else if (/产物|dist|build|构建|打包/i.test(text)) {
        reply = '构建产物在 dist/：npm run tauri build 打出 NSIS 安装包，APK 在 mobile-app/dist。';
        toolLabel = '读取 tauri.conf.json · 1 处';
      } else {
        reply = '收到。我会在这个会话里继续处理「' + (text.length > 14 ? text.slice(0, 14) + '…' : text) + '」，输出按 delta 增量回传到这里。';
        toolLabel = '检索会话上下文 · 2 处';
      }
      toolTxt.textContent = toolLabel;
      chatBody.scrollTop = chatBody.scrollHeight;

      if (reduceMotion) {
        pEl.textContent = reply;
        tool.hidden = false;
        chatBody.scrollTop = chatBody.scrollHeight;
        return;
      }
      var i = 0;
      function step() {
        if (i <= reply.length) {
          pEl.textContent = reply.slice(0, i);
          if (i >= 18 && tool.hidden) tool.hidden = false;
          if (chatMeta) chatMeta.textContent = '2.34M tok · 本次 ' + (107.3 + i * 0.08).toFixed(1) + 'k';
          i += 1;
          chatBody.scrollTop = chatBody.scrollHeight;
          chatTimers.push(window.setTimeout(step, 22 + (i % 4) * 8));
        } else {
          pEl.classList.remove('streaming');
          chatBody.scrollTop = chatBody.scrollHeight;
        }
      }
      chatTimers.push(window.setTimeout(step, 260));
    }

    if (chatForm && chatInput) {
      chatForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var v = chatInput.value.trim();
        if (!v) { chatInput.focus(); return; }
        chatInput.value = '';
        sendChat(v);
      });
    }
    if (quickWrap) {
      quickWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-say]');
        if (btn) sendChat(btn.getAttribute('data-say'));
      });
    }

    /* ---- 两个特性卡片的“在手机里试试” ---- */
    $$('.mi-feat-try[data-try]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setScreen(btn.getAttribute('data-try'));
        if (ph.scrollIntoView) {
          ph.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
        }
        ph.classList.remove('is-flash');
        void ph.offsetWidth;
        ph.classList.add('is-flash');
        window.setTimeout(function () { ph.classList.remove('is-flash'); }, 900);
      });
    });

    setScreen('overview');
  }

  /* ===================== 端到端双向线路 + 实时同步演示 ===================== */
  function initE2EE() {
    var sync = $('#e2eeSync');
    var lanes = $('#e2eeLanes');
    if (!sync || !lanes) return;
    var relay = $('#e2eeRelay');
    var relayText = $('#e2eeRelayText');
    var stateEl = $('#e2eeState');
    var phoneLog = $('#e2eePhoneLog');
    var deskLog = $('#e2eeDeskLog');
    var phoneForm = $('#e2eePhoneForm');
    var deskForm = $('#e2eeDeskForm');
    var phoneInput = $('#e2eePhoneInput');
    var deskInput = $('#e2eeDeskInput');
    var steps = $$('#e2eeSteps li');
    var busy = false;
    var relayTimer = null;
    var stateTimer = null;

    function setState(text, live) {
      if (!stateEl) return;
      stateEl.textContent = text;
      stateEl.classList.toggle('is-live', !!live);
    }
    function setStep(n) {
      steps.forEach(function (li, i) { li.classList.toggle('is-on', i < n); });
    }
    function addBubble(log, cls, text, tag) {
      if (!log) return;
      var el = document.createElement('div');
      el.className = 'e2ee-bubble ' + cls;
      el.appendChild(document.createTextNode(text));
      var tagEl = document.createElement('span');
      tagEl.className = 'mono';
      tagEl.textContent = tag;
      el.appendChild(tagEl);
      log.appendChild(el);
      while (log.children.length > 4) log.removeChild(log.firstElementChild);
      log.scrollTop = log.scrollHeight;
    }
    function cipher() {
      var s = '';
      for (var i = 0; i < 8; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)];
      return s + '••••';
    }
    function flyPacket(go, label, relayStep, done) {
      var fly = document.createElement('span');
      fly.className = 'e2ee-fly' + (go ? '' : ' back');
      fly.innerHTML = '<svg class="ic"><use href="#i-lock"/></svg>' + label;
      lanes.appendChild(fly);
      var w = lanes.clientWidth;
      var fw = fly.offsetWidth || 92;
      var from = go ? -fw * 0.4 : w - fw * 0.6;
      var to = go ? w - fw * 0.6 : -fw * 0.4;
      var dur = reduceMotion ? 240 : 1080;
      var finished = false;
      function finish() {
        if (finished) return;
        finished = true;
        if (fly.parentNode) fly.parentNode.removeChild(fly);
        done();
      }
      window.clearTimeout(relayTimer);
      relayTimer = window.setTimeout(function () {
        if (relay) relay.classList.add('is-pulse');
        if (relayText) relayText.textContent = '密文通过 · 0 可读字节';
        setStep(relayStep);
        window.setTimeout(function () {
          if (relay) relay.classList.remove('is-pulse');
          if (relayText) relayText.textContent = '中继 · 只见密文';
        }, 560);
      }, reduceMotion ? 0 : 480);
      if (fly.animate && !reduceMotion) {
        fly.animate([
          { transform: 'translateX(' + from + 'px)', opacity: 0 },
          { transform: 'translateX(' + (from + (to - from) * 0.15) + 'px)', opacity: 1, offset: 0.15 },
          { transform: 'translateX(' + (from + (to - from) * 0.85) + 'px)', opacity: 1, offset: 0.85 },
          { transform: 'translateX(' + to + 'px)', opacity: 0 }
        ], { duration: dur, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' });
      } else {
        fly.style.transform = 'translateX(' + to + 'px)';
        fly.style.opacity = '0';
      }
      window.setTimeout(finish, dur + 20);
    }
    function shorten(s) { return s.length > 12 ? s.slice(0, 12) + '…' : s; }

    function send(fromPhone, raw) {
      var text = (raw || '').trim();
      if (!text || busy) return;
      busy = true;
      window.clearTimeout(stateTimer);
      var myLog = fromPhone ? phoneLog : deskLog;
      var otherLog = fromPhone ? deskLog : phoneLog;
      var myTag = fromPhone ? '明文 · 仅本机可见' : '明文 · 桌面本机';
      setStep(1);
      setState('加密签名中 · Nonce + ts', true);
      addBubble(myLog, 'out', text, myTag);
      var c = cipher();
      window.setTimeout(function () {
        setState('密文上路 · 中继只见 ' + c, true);
        flyPacket(fromPhone, c, 2, function () {
          addBubble(otherLog, 'in', text, '已验签 · 已解密');
          setState('已验签解密 · 正在本地执行', true);
          setStep(3);
          window.setTimeout(function () {
            setStep(4);
            setState('加密响应回传…', true);
            var reply = fromPhone
              ? '已收到「' + shorten(text) + '」，桌面端开始执行。'
              : '收到，手机端已解密显示这条回复。';
            flyPacket(!fromPhone, cipher(), 4, function () {
              addBubble(myLog, 'in', reply, '已解密 · 来自' + (fromPhone ? '桌面' : '手机'));
              setState('双向同步完成 · 密文未落中继', false);
              busy = false;
              stateTimer = window.setTimeout(function () {
                if (!busy) {
                  setState('两端已配对 · 密钥就绪', false);
                  setStep(0);
                }
              }, 2600);
            });
          }, 360);
        });
      }, 240);
    }

    if (phoneForm && phoneInput) {
      phoneForm.addEventListener('submit', function (e) {
        e.preventDefault();
        if (busy) return;
        var v = phoneInput.value.trim();
        if (!v) { phoneInput.focus(); return; }
        phoneInput.value = '';
        send(true, v);
      });
    }
    if (deskForm && deskInput) {
      deskForm.addEventListener('submit', function (e) {
        e.preventDefault();
        if (busy) return;
        var v = deskInput.value.trim();
        if (!v) { deskInput.focus(); return; }
        deskInput.value = '';
        send(false, v);
      });
    }
    setStep(0);
  }

  /* ===================== 权限开关 ===================== */
  var PERM_TEXT = {
    read: ['已开启 · 允许读取', '已锁定 · 文件检索被拒绝'],
    manage: ['已开启 · 允许管理', '已锁定 · 登记与注入被拒绝'],
    execute: ['已开启 · 允许执行', '已锁定 · 启动待办被拒绝'],
    git: ['已开启 · 仍需工作台批准', '已锁定 · 提交与推送被拒绝']
  };
  function initPerms() {
    $$('.perm-tile').forEach(function (tile) {
      tile.addEventListener('click', function () {
        var on = !tile.classList.contains('is-on');
        tile.classList.toggle('is-on', on);
        tile.classList.toggle('is-off', !on);
        tile.setAttribute('aria-pressed', String(on));
        var t = PERM_TEXT[tile.getAttribute('data-perm')];
        var em = tile.querySelector('em');
        if (em && t) em.textContent = on ? t[0] : t[1];
      });
    });
  }

  /* ===================== 海报倾斜 ===================== */
  function initTilt() {
    if (reduceMotion || !hoverable) return;
    var wrap = $('#dlPoster');
    var frame = $('#dlPosterFrame');
    if (!wrap || !frame) return;
    wrap.addEventListener('pointermove', function (e) {
      var r = wrap.getBoundingClientRect();
      var x = clamp((e.clientX - r.left) / r.width - 0.5, -0.5, 0.5);
      var y = clamp((e.clientY - r.top) / r.height - 0.5, -0.5, 0.5);
      frame.style.setProperty('--tx', (-y * 8).toFixed(2) + 'deg');
      frame.style.setProperty('--ty', (x * 10).toFixed(2) + 'deg');
    });
    wrap.addEventListener('pointerleave', function () {
      frame.style.setProperty('--tx', '0deg');
      frame.style.setProperty('--ty', '0deg');
    });
  }

  /* ===================== 源码命令 tabs + 复制 ===================== */
  function initCode() {
    var tabs = $$('.code-tab');
    var show = function (btn) {
      var key = btn.getAttribute('data-code');
      tabs.forEach(function (b) {
        var on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
      });
      $$('.code-pane').forEach(function (p) {
        var on = p.getAttribute('data-code-pane') === key;
        p.classList.toggle('is-active', on);
        p.hidden = !on;
      });
    };
    tabs.forEach(function (btn, i) {
      btn.addEventListener('click', function () { show(btn); });
      btn.addEventListener('keydown', function (e) {
        var next = null;
        if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
        if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
        if (next) { e.preventDefault(); next.focus(); show(next); }
      });
    });

    function legacyCopy(text) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
    $$('.copy-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = document.getElementById(btn.getAttribute('data-copy'));
        if (!target) return;
        var text = target.innerText.split('\n').map(function (line) { return line.replace(/^\$\s?/, ''); }).join('\n').trim();
        var done = function (ok) {
          var label = btn.querySelector('span');
          if (!label) return;
          btn.classList.toggle('is-copied', !!ok);
          label.textContent = ok ? '已复制' : '复制失败';
          window.clearTimeout(btn._t);
          btn._t = window.setTimeout(function () { label.textContent = '复制'; btn.classList.remove('is-copied'); }, 1800);
        };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(function () { done(true); }).catch(function () { done(legacyCopy(text)); });
        } else {
          done(legacyCopy(text));
        }
      });
    });
  }

  /* ===================== FAQ ===================== */
  function initFaq() {
    var items = $$('.faq-item');
    items.forEach(function (item) {
      item.addEventListener('toggle', function () {
        if (!item.open) return;
        items.forEach(function (other) { if (other !== item && other.open) other.open = false; });
      });
    });
  }

  /* ===================== 启动 ===================== */
  function boot() {
    fillIconChips();
    buildHeroAgents();
    buildMarquee($('#marqueeA'), ['claudecode', 'openai', 'opencode', 'githubcopilot', 'cursor', 'trae', 'workbuddy', 'codebuddy', 'deepseek', 'googlegemini', 'qwen']);
    buildMarquee($('#marqueeB'), ['kimi', 'minimax', 'windsurf', 'cline', 'amp', 'warp', 'zedindustries', 'jetbrains', 'mistralai', 'alibabacloud', 'bytedance']);
    initHero();
    initLedger();
    initProgress();
    initWorkbench();
    initPersonas();
    initPhone();
    initIsland();
    initE2EE();
    initPerms();
    initTilt();
    initCode();
    initFaq();
    initReveal();
    syncScroll();

    // 如果工作台在首屏内（极少数宽屏），直接激活
    var frame = $('#wbFrame');
    if (frame && frame.getBoundingClientRect().top < window.innerHeight * 0.9) onWorkbenchVisible();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
