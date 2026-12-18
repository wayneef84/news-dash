(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) { return null; }
  }
  var S = { q: null, news: null, stats: [], sort: 'r1', dir: -1, sector: null, view: 'picks', picks: null, busy: false, error: '' };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // same display prefs as the news page
  try {
    var P = JSON.parse(store('nd_prefs') || '{}'), root = document.documentElement;
    root.style.fontSize = { s: '14px', m: '16px', l: '19px' }[P.size] || '16px';
    if (P.theme && P.theme !== 'auto') root.setAttribute('data-theme', P.theme);
  } catch (e) {}

  // ---------- numbers ----------
  function pct(a, b) { return b ? (a / b - 1) * 100 : null; }
  function f(v) { return v == null ? '\u2013' : (v > 0 ? '+' : '') + v.toFixed(1) + '%'; }
  function cls(v) { return v == null ? '' : v >= 0 ? 'up' : 'dn'; }
  function arrow(v) { return v == null ? '' : v >= 0 ? '\u25b2 ' : '\u25bc '; }
  function money(v) { return '$' + v.toFixed(2); }
  function dlab(s) { return MON[+s.slice(5, 7) - 1] + ' ' + (+s.slice(8, 10)); }
  function compute() {
    S.stats = Object.keys(S.q.symbols).map(function (s) {
      var o = S.q.symbols[s], c = o.c, n = c.length;
      if (n < 6) return null;
      var last = c[n - 1];
      return { s: s, n: o.n, sec: o.sec, c: c, d: o.d, px: last, r1: pct(last, c[n - 2]), r5: pct(last, c[n - 6]),
        r21: n > 22 ? pct(last, c[n - 22]) : null, hi: pct(last, Math.max.apply(null, c)) };
    }).filter(Boolean);
  }
  function stat(sym) { for (var i = 0; i < S.stats.length; i++) if (S.stats[i].s === sym) return S.stats[i]; return null; }

  // ---------- gemini (same key and model cache as the news page) ----------
  var GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
  function gfetch(url, init) {
    var tries = 0, delays = [2000, 5000];
    function go() {
      return fetch(url, init).then(function (r) {
        if ([500, 502, 503, 504].indexOf(r.status) === -1 || tries >= delays.length) return r;
        var wait = delays[tries++], el = $('progtxt');
        if (el) { $('prog').hidden = false; el.textContent = 'Google is overloaded, retrying (' + tries + '/' + delays.length + ')\u2026'; }
        return new Promise(function (res) { setTimeout(res, wait); }).then(go);
      });
    }
    return go();
  }
  // Free-tier limits are counted per model, so keep a short list and fall back down it.
  function modelList(key) {
    var cached = null; try { cached = JSON.parse(store('nd_models') || 'null'); } catch (e) {}
    if (cached && cached.length) return Promise.resolve(cached);
    return fetch(GBASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': key } }).then(function (r) {
      if (!r.ok) throw new Error('Key rejected (' + r.status + '). Check it at aistudio.google.com/apikey');
      return r.json();
    }).then(function (b) {
      var ver = function (n) { return parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]); };
      var ok = (b.models || []).filter(function (m) {
        return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1 && /flash/i.test(m.name) &&
          !/preview|exp|image|tts|live|thinking|robotics|embedding|gemma|audio/i.test(m.name);
      }).map(function (m) { return m.name.replace(/^models\//, ''); });
      var byVer = function (a, c) { return ver(c) - ver(a); };
      var list = ok.filter(function (n) { return /lite/i.test(n); }).sort(byVer).concat(ok.filter(function (n) { return !/lite/i.test(n); }).sort(byVer)).slice(0, 5);
      if (!list.length) throw new Error('No Gemini Flash model is available to this key');
      store('nd_models', JSON.stringify(list)); return list;
    });
  }
  function errMsg(r, model) {
    return r.text().then(function (t) { var m = t; try { m = JSON.parse(t).error.message; } catch (e) {} return m; }, function () { return ''; }).then(function (m) {
      return 'Gemini ' + r.status + ' on ' + model + (r.status === 429 ? ' (free limit reached)' : r.status >= 500 ? ' (Google overloaded)' : '') + ': ' + String(m).replace(/\s+/g, ' ').slice(0, 110);
    });
  }
  function gemini(key, prompt, temp) {
    return modelList(key).then(function (list) {
      var good = store('nd_model'), i = 0, last = '';
      if (good && list.indexOf(good) > 0) list = [good].concat(list.filter(function (m) { return m !== good; }));
      function next() {
        if (i >= list.length) throw new Error(last || 'Gemini unavailable');
        var model = list[i++];
        return gfetch(GBASE + 'models/' + model + ':generateContent', {
          method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: temp } })
        }).then(function (r) {
          if (r.ok) {
            return r.json().then(function (b) {
              store('nd_model', model);
              var parts = (b.candidates && b.candidates[0] && b.candidates[0].content && b.candidates[0].content.parts) || [];
              return { text: parts.map(function (p) { return p.text || ''; }).join(''), model: model };
            });
          }
          return errMsg(r, model).then(function (m) {
            last = m;
            if ([429, 500, 502, 503, 504].indexOf(r.status) !== -1) return next();
            if (r.status === 404) store('nd_models', null);
            throw new Error(m);
          });
        });
      }
      return next();
    });
  }
  function dayKey() { return 'nd_picks_' + new Date().toISOString().slice(0, 10); }
  function loadPicks() { try { return JSON.parse(store(dayKey())); } catch (e) { return null; } }
  function setBusy(on, txt) {
    S.busy = on; $('prog').hidden = !on; $('progtxt').textContent = txt || '';
  }

  function headlines() {
    if (!S.news) return [];
    var ok = { politics: 1, world: 1, economy: 1, business: 1, tech: 1, science: 1, health: 1, climate: 1, crime: 0 }, seen = {}, out = [];
    S.news.items.forEach(function (i) {
      if (out.length >= 70 || seen[i.title]) return;
      if (i.tagged && !ok[i.topic]) return;
      seen[i.title] = 1; out.push(i.title);
    });
    return out;
  }
  function makePicks() {
    var key = store('nd_key');
    if (!key || S.busy || !S.stats.length) { render(); return; }
    S.error = ''; setBusy(true, 'Asking Gemini for picks\u2026'); render();
    var rows = S.stats.filter(function (x) { return x.sec !== 'Index'; }).map(function (x) {
      return x.s + ' | ' + x.n + ' | ' + x.sec + ' | px ' + x.px.toFixed(2) + ' | 1d ' + f(x.r1) + ' | 5d ' + f(x.r5) + ' | 1m ' + f(x.r21) + ' | vs 3m high ' + f(x.hi);
    });
    var idx = S.stats.filter(function (x) { return x.sec === 'Index'; }).map(function (x) { return x.s + ' 1d ' + f(x.r1) + ' 1m ' + f(x.r21); });
    var prompt = 'You help a retail investor scan large US stocks. From the UNIVERSE below, choose exactly 6 stocks worth a closer look over the next few weeks. ' +
      'Mix styles: some strong momentum, some pullbacks near the 3 month high or low, some tied to the news. Use only the data and headlines given. ' +
      'Do not invent prices, earnings or facts. Never claim certainty. Return ONLY a JSON array of 6 objects: ' +
      '{"symbol":string from the universe,"stance":"bullish" or "watch" or "cautious","reason":string under 220 chars citing the numbers or a headline,' +
      '"risk":string under 140 chars,"confidence":"low" or "medium" or "high","horizon":"days" or "weeks" or "months"}.\n\n' +
      'MARKET (index ETFs): ' + idx.join('; ') + '\n\nUNIVERSE (symbol | name | sector | price | returns):\n' + rows.join('\n') +
      '\n\nRECENT HEADLINES:\n' + headlines().map(function (t) { return '- ' + t; }).join('\n');
    gemini(key, prompt, 0.4).then(function (x) {
      var text = x.text;
      var arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)), seen = {}, list = [];
      arr.forEach(function (p) {
        var st = p && stat(String(p.symbol).toUpperCase());
        if (!st || st.sec === 'Index' || seen[st.s] || list.length >= 8) return;
        seen[st.s] = 1;
        list.push({ symbol: st.s, stance: ['bullish', 'watch', 'cautious'].indexOf(p.stance) >= 0 ? p.stance : 'watch', reason: String(p.reason || '').slice(0, 300),
          risk: String(p.risk || '').slice(0, 200), confidence: String(p.confidence || ''), horizon: String(p.horizon || '') });
      });
      if (!list.length) throw new Error('no usable picks returned');
      S.picks = { at: new Date().toISOString(), model: x.model, list: list };
      store(dayKey(), JSON.stringify(S.picks));
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i); if (k && k.indexOf('nd_picks_') === 0 && k !== dayKey()) localStorage.removeItem(k);
      }
      setBusy(false); render();
    }).catch(function (e) { S.error = 'Could not get picks: ' + e.message; setBusy(false); render(); });
  }

  // ---------- drawing ----------
  function spark(c) {
    var min = Math.min.apply(null, c), max = Math.max.apply(null, c), span = max - min || 1;
    var pts = c.map(function (v, i) { return (i / (c.length - 1) * 100).toFixed(1) + ',' + (40 - (v - min) / span * 38).toFixed(1); }).join(' ');
    return '<svg class="spark" viewBox="0 0 100 42" preserveAspectRatio="none" aria-hidden="true"><polyline class="' + (c[c.length - 1] >= c[0] ? 'up' : 'dn') + '" points="' + pts + '"/></svg>';
  }
  function renderPicks() {
    var key = store('nd_key');
    if (!key) return '<p class="empty">AI picks use the same Gemini key as the news page.<br><a href="./" style="color:var(--accent)">Open News, tap the gear and paste your key</a>, then come back.</p>';
    var h = '';
    if (S.error) h += '<p class="empty dn">' + esc(S.error) + '</p>';
    if (!S.picks) return h + (S.busy ? '' : '<p class="empty">No picks yet today.<br><button id="pickbtn" style="margin-top:12px">Pick for me</button></p>');
    h += '<p class="muted">Picked ' + new Date(S.picks.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' by ' + esc(S.picks.model) + '. Tap a card for the chart. The refresh button re-picks.</p>';
    S.picks.list.forEach(function (p) {
      var st = stat(p.symbol); if (!st) return;
      h += '<div class="card pick" data-sym="' + esc(st.s) + '"><div class="ph"><b>' + esc(st.s) + '</b><span class="muted">' + esc(st.n) + '</span>' +
        '<span class="px">' + money(st.px) + ' <span class="' + cls(st.r1) + '">' + arrow(st.r1) + f(st.r1) + '</span></span></div>' + spark(st.c) +
        '<div class="meta"><span class="chip ' + (p.stance === 'bullish' ? 'bull' : p.stance === 'cautious' ? 'bear' : '') + '">' + esc(p.stance) + '</span>' +
        (p.confidence ? '<span class="chip">' + esc(p.confidence) + ' confidence</span>' : '') + (p.horizon ? '<span class="chip">' + esc(p.horizon) + '</span>' : '') +
        '<span>1m <span class="' + cls(st.r21) + '">' + f(st.r21) + '</span></span></div>' +
        '<p>' + esc(p.reason) + '</p><p class="muted">Risk: ' + esc(p.risk) + '</p></div>';
    });
    return h;
  }
  function renderMovers() {
    var rows = S.stats.filter(function (x) { return !S.sector || x.sec === S.sector; });
    rows.sort(function (a, b) {
      var av = a[S.sort], bv = b[S.sort];
      if (S.sort === 's') return S.dir * (a.s < b.s ? -1 : 1);
      return S.dir * ((av == null ? -1e9 : av) - (bv == null ? -1e9 : bv));
    });
    var hb = function (k, label) { return '<span><button data-sort="' + k + '" class="' + (S.sort === k ? 'on' : '') + '">' + label + (S.sort === k ? (S.dir < 0 ? ' \u25bc' : ' \u25b2') : '') + '</button></span>'; };
    var h = '<div class="tbl"><div class="r hd"><span><button data-sort="s" style="text-align:left" class="' + (S.sort === 's' ? 'on' : '') + '">Stock</button></span><span>Price</span>' +
      hb('r1', '1d') + hb('r5', '5d') + hb('r21', '1m') + '</div>';
    rows.forEach(function (x) {
      h += '<div class="r" data-sym="' + esc(x.s) + '"><span><b>' + esc(x.s) + '</b><small>' + esc(x.n) + '</small></span><span>' + x.px.toFixed(2) + '</span>' +
        '<span class="' + cls(x.r1) + '">' + f(x.r1) + '</span><span class="' + cls(x.r5) + '">' + f(x.r5) + '</span><span class="' + cls(x.r21) + '">' + f(x.r21) + '</span></div>';
    });
    return h + '</div>';
  }
  function renderFilters() {
    var on = S.view === 'movers';
    $('fbtn').hidden = !on; $('fbtn').classList.toggle('on', on && !!S.sector);
    $('filters').innerHTML = on && S.sector ? '<button class="fchip" data-clear="1">' + esc(S.sector) + ' \u2715</button>' : '';
    $('filters').hidden = !$('filters').innerHTML;
  }
  function renderFMenu() {
    var secs = [], seen = {};
    S.stats.forEach(function (x) { if (!seen[x.sec]) { seen[x.sec] = 1; secs.push(x.sec); } });
    $('fmenu').innerHTML = '<button data-sector="" class="' + (!S.sector ? 'on' : '') + '">All</button>' + secs.map(function (s) {
      return '<button data-sector="' + esc(s) + '" class="' + (S.sector === s ? 'on' : '') + '">' + esc(s) + '</button>';
    }).join('');
  }
  function render() {
    if (!S.q) return;
    renderFilters();
    $('main').innerHTML = S.view === 'picks' ? renderPicks() : renderMovers();
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button[data-view]'), function (b) { b.classList.toggle('on', b.getAttribute('data-view') === S.view); });
  }

  // ---------- interactive chart ----------
  function openChart(sym, n) {
    var st = stat(sym); if (!st) return;
    n = Math.min(n || st.c.length, st.c.length);
    var c = st.c.slice(-n), d = st.d.slice(-n), W = 360, H = 190, pl = 6, pr = 6, pt = 8, pb = 6;
    var min = Math.min.apply(null, c), max = Math.max.apply(null, c), span = max - min || 1;
    var X = function (i) { return pl + (W - pl - pr) * i / (c.length - 1); };
    var Y = function (v) { return pt + (H - pt - pb) * (1 - (v - min) / span); };
    var pts = c.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
    var up = c[c.length - 1] >= c[0] ? 'up' : 'dn', first = c[0];
    var info = function (i) {
      var ch = pct(c[i], first);
      return dlab(d[i]) + ' \u00b7 ' + money(c[i]) + ' \u00b7 <span class="' + cls(ch) + '">' + f(ch) + '</span> since ' + dlab(d[0]);
    };
    $('chartbody').innerHTML = '<h2>' + esc(st.s) + ' <span class="muted" style="font-weight:400">' + esc(st.n) + '</span></h2>' +
      '<div class="seg"><button data-range="22" class="' + (n === 22 ? 'on' : '') + '">1 month</button><button data-range="0" class="' + (n === st.c.length ? 'on' : '') + '">3 months</button></div>' +
      '<div id="cinfo">' + info(c.length - 1) + '</div>' +
      '<svg id="cv" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Price chart for ' + esc(st.s) + '">' +
      '<polygon class="area ' + up + '" points="' + X(0) + ',' + (H - pb) + ' ' + pts + ' ' + X(c.length - 1) + ',' + (H - pb) + '"/>' +
      '<polyline class="ln ' + up + '" points="' + pts + '"/>' +
      '<line id="cx" x1="0" x2="0" y1="' + pt + '" y2="' + (H - pb) + '" visibility="hidden"/><circle id="cd" r="4" visibility="hidden"/>' +
      '<rect id="cr" x="0" y="0" width="' + W + '" height="' + H + '" fill="transparent"/></svg>' +
      '<p class="muted">Low ' + money(min) + ' \u00b7 High ' + money(max) + ' \u00b7 drag across the chart to read prices.</p>';
    var svg = $('cv'), cr = $('cr');
    function move(e) {
      var r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W;
      var i = Math.max(0, Math.min(c.length - 1, Math.round((x - pl) / (W - pl - pr) * (c.length - 1))));
      $('cx').setAttribute('x1', X(i)); $('cx').setAttribute('x2', X(i)); $('cx').setAttribute('visibility', 'visible');
      $('cd').setAttribute('cx', X(i)); $('cd').setAttribute('cy', Y(c[i])); $('cd').setAttribute('visibility', 'visible');
      $('cinfo').innerHTML = info(i);
    }
    cr.addEventListener('pointermove', move); cr.addEventListener('pointerdown', move);
    $('chartsheet').hidden = false; $('chartsheet').setAttribute('data-sym', sym);
  }

  // ---------- events ----------
  $('tabs').addEventListener('click', function (e) { var v = e.target.getAttribute('data-view'); if (v) { S.view = v; render(); window.scrollTo(0, 0); } });
  $('filters').addEventListener('click', function (e) { if (e.target.closest('[data-clear]')) { S.sector = null; render(); } });
  $('fbtn').addEventListener('click', function () { renderFMenu(); $('filtersheet').hidden = false; });
  $('fmenu').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { S.sector = b.getAttribute('data-sector') || null; render(); renderFMenu(); } });
  $('fclear').addEventListener('click', function () { S.sector = null; render(); renderFMenu(); });
  $('fclose').addEventListener('click', function () { $('filtersheet').hidden = true; });
  $('filtersheet').addEventListener('click', function (e) { if (e.target === $('filtersheet')) $('filtersheet').hidden = true; });
  $('main').addEventListener('click', function (e) {
    var sb = e.target.closest('[data-sort]');
    if (sb) { var k = sb.getAttribute('data-sort'); if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === 's' ? 1 : -1; } render(); return; }
    if (e.target.id === 'pickbtn') { makePicks(); return; }
    var row = e.target.closest('[data-sym]'); if (row) openChart(row.getAttribute('data-sym'));
  });
  $('chartsheet').addEventListener('click', function (e) {
    if (e.target === $('chartsheet')) { $('chartsheet').hidden = true; return; }
    var r = e.target.closest('[data-range]'); if (r) openChart($('chartsheet').getAttribute('data-sym'), parseInt(r.getAttribute('data-range'), 10) || 0);
  });
  $('closechart').addEventListener('click', function () { $('chartsheet').hidden = true; });
  $('refresh').addEventListener('click', function () { S.picks = null; makePicks(); });

  // ---------- load ----------
  function ago(iso) {
    var m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    return m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  }
  Promise.all([
    fetch('data/quotes.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('no quotes yet'); return r.json(); }),
    fetch('data/news.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).catch(function () { return null; })
  ]).then(function (a) {
    S.q = a[0]; S.news = a[1]; compute();
    $('updated').textContent = 'prices ' + ago(S.q.updated);
    S.picks = loadPicks();
    render();
    if (!S.picks && store('nd_key')) makePicks();
  }).catch(function (e) {
    $('main').innerHTML = '<p class="empty">Prices are not available yet (' + esc(e.message) + '). They appear after the next hourly refresh.</p>';
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () {});
})();
