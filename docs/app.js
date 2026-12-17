(function () {
  'use strict';
  var LEAN = { left: 'Left', center: 'Center', right: 'Right' };
  var LCLS = { left: 'l', center: 'c', right: 'r' };
  var LCOL = { left: 'var(--left)', center: 'var(--center)', right: 'var(--right)' };
  var $ = function (id) { return document.getElementById(id); };
  var S = { view: 'stories', lean: null, topic: null, doc: null, hist: { days: {} } };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ago(iso) {
    var m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (m < 60) return m + 'm ago';
    if (m < 1440) return Math.round(m / 60) + 'h ago';
    return Math.round(m / 1440) + 'd ago';
  }
  function safeUrl(u) { return /^https?:\/\//i.test(u) ? u : '#'; }

  // ---------- local AI tagging (key never leaves this device except to Google) ----------
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) { return null; }
  }
  function header() {
    $('updated').textContent = (S.doc ? 'updated ' + ago(S.doc.updated) : '') + (S.status ? ' \u00b7 ' + S.status : '');
  }
  function localTags() { try { return JSON.parse(store('nd_tags') || '{}'); } catch (e) { return {}; } }
  function applyLocalTags() {
    var t = localTags(), ids = {}, any = false;
    S.doc.items.forEach(function (i) {
      ids[i.id] = 1;
      var x = t[i.id];
      if (!i.tagged && x) { i.topic = x.topic; i.sentiment = x.sentiment; i.entities = x.entities; i.story = x.story; i.tagged = true; any = true; }
    });
    Object.keys(t).forEach(function (k) { if (!ids[k]) delete t[k]; });
    store('nd_tags', JSON.stringify(t));
    if (any && !S.doc.model) S.doc.model = store('nd_model') || 'gemini';
  }
  var GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
  function pickModel(key) {
    var cached = store('nd_model'); if (cached) return Promise.resolve(cached);
    return fetch(GBASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': key } }).then(function (r) {
      if (!r.ok) throw new Error('key rejected (' + r.status + ')');
      return r.json();
    }).then(function (b) {
      var names = (b.models || []).filter(function (m) {
        return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1 && /flash-lite/i.test(m.name) && !/preview|exp|image|tts|live/i.test(m.name);
      }).map(function (m) { return m.name.replace(/^models\//, ''); });
      var ver = function (n) { return parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]); };
      names.sort(function (a, b) { return ver(b) - ver(a); });
      if (!names.length) throw new Error('no Flash-Lite model for this key');
      store('nd_model', names[0]); return names[0];
    });
  }
  function slug(s) { return typeof s === 'string' ? (s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || null) : null; }
  var tagging = false;
  function tagLocally(pass) {
    var key = store('nd_key');
    if (!key || tagging || !S.doc) return;
    var todo = S.doc.items.filter(function (i) { return !i.tagged; }).slice(0, 100);
    if (!todo.length) { S.status = ''; header(); return; }
    tagging = true; S.status = 'AI tagging ' + todo.length + '\u2026'; header();
    var known = [], seen = {};
    S.doc.items.forEach(function (i) { if (i.story && !seen[i.story]) { seen[i.story] = 1; known.push(i.story); } });
    var topics = S.doc.topics;
    var prompt = 'Tag each news headline. Return ONLY a JSON array, one object per headline: ' +
      '{"i":number,"topic":one of ' + JSON.stringify(topics) + ',"sentiment":number from -1 (very negative event) to 1 (very positive),' +
      '"entities":up to 3 main people/orgs/places,"story":kebab-case slug of at most 5 words naming the specific event or null}.\n' +
      'Headlines about the same event from different outlets MUST get the identical story slug. Reuse a slug from this list when the event matches: ' +
      JSON.stringify(known.slice(0, 80)) + '\nSentiment is the tone of the underlying event, not the outlet\'s opinion.\n\nHEADLINES:\n' +
      todo.map(function (i, n) { return n + '. [' + i.source + '] ' + i.title; }).join('\n');
    pickModel(key).then(function (model) {
      return fetch(GBASE + 'models/' + model + ':generateContent', {
        method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } })
      });
    }).then(function (r) {
      if (!r.ok) { if (r.status === 404) store('nd_model', null); throw new Error('Gemini ' + r.status); }
      return r.json();
    }).then(function (b) {
      var text = ((b.candidates && b.candidates[0] && b.candidates[0].content.parts) || []).map(function (p) { return p.text || ''; }).join('');
      var arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)), t = localTags();
      arr.forEach(function (x) {
        var item = todo[x.i]; if (!item || topics.indexOf(x.topic) === -1) return;
        t[item.id] = { topic: x.topic, sentiment: Math.max(-1, Math.min(1, Number(x.sentiment) || 0)), entities: Array.isArray(x.entities) ? x.entities.slice(0, 3).map(String) : [], story: slug(x.story) };
      });
      store('nd_tags', JSON.stringify(t));
      applyLocalTags(); S.status = ''; header(); render();
      tagging = false;
      if (pass < 2) setTimeout(function () { tagLocally(pass + 1); }, 4000);
    }).catch(function (e) {
      tagging = false; S.status = 'AI tagging failed: ' + e.message; header();
    });
  }

  // ---------- data ----------
  function load() {
    return Promise.all([
      fetch('data/news.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }),
      fetch('data/history.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).catch(function () { return { days: {} }; })
    ]).then(function (a) {
      S.doc = a[0]; S.hist = a[1];
      S.src = {}; S.doc.sources.forEach(function (s) { S.src[s.id] = s; });
      applyLocalTags();
      header();
      render();
      tagLocally(0);
    }).catch(function () {
      $('main').innerHTML = '<p class="empty">Could not load data.</p>';
    });
  }

  function filtered(ignoreLean) {
    return S.doc.items.filter(function (i) {
      return (!S.topic || i.topic === S.topic) && (ignoreLean || !S.lean || i.lean === S.lean);
    });
  }

  // ---------- filters ----------
  function renderFilters() {
    var h = '', k;
    var show = S.view !== 'charts';
    if (show) {
      h += '<button data-lean="" class="' + (!S.lean ? 'on' : '') + '">All</button>';
      for (k in LEAN) h += '<button data-lean="' + k + '" class="' + (S.lean === k ? 'on' : '') + '">' + LEAN[k] + '</button>';
      h += '<span class="sep"></span>';
    }
    h += '<button data-topic="" class="' + (!S.topic ? 'on' : '') + '">All topics</button>';
    var counts = {};
    S.doc.items.forEach(function (i) { counts[i.topic] = (counts[i.topic] || 0) + 1; });
    S.doc.topics.filter(function (t) { return counts[t]; }).sort(function (a, b) { return counts[b] - counts[a]; }).forEach(function (t) {
      h += '<button data-topic="' + t + '" class="' + (S.topic === t ? 'on' : '') + '">' + t + ' ' + counts[t] + '</button>';
    });
    $('filters').innerHTML = h;
  }

  // ---------- stories / latest ----------
  function leanBar(items) {
    var n = { left: 0, center: 0, right: 0 };
    items.forEach(function (i) { n[i.lean]++; });
    var t = items.length || 1, h = '<div class="bar" title="L ' + n.left + ' / C ' + n.center + ' / R ' + n.right + '">';
    ['left', 'center', 'right'].forEach(function (k) { if (n[k]) h += '<i class="' + LCLS[k] + '" style="width:' + (n[k] / t * 100) + '%"></i>'; });
    return { html: h + '</div>', n: n };
  }
  function row(i) {
    return '<div class="row"><span class="dot ' + LCLS[i.lean] + '"></span><div><a href="' + esc(safeUrl(i.link)) + '" target="_blank" rel="noopener noreferrer">' + esc(i.title) + '</a>' +
      '<small>' + esc((S.src[i.source] || {}).name || i.source) + ' &middot; ' + ago(i.published) + '</small></div></div>';
  }
  function renderStories() {
    var groups = {}, order = [];
    filtered().forEach(function (i) {
      if (!i.story) return;
      if (!groups[i.story]) { groups[i.story] = []; order.push(i.story); }
      groups[i.story].push(i);
    });
    var list = order.map(function (k) { return groups[k]; }).filter(function (g) { return g.length > 1; })
      .sort(function (a, b) { return b.length - a.length || Date.parse(b[0].published) - Date.parse(a[0].published); });
    if (!list.length) {
      return '<p class="empty">' + (S.doc.model ? 'No multi-outlet stories match these filters.' : 'Stories need AI tagging. Tap the gear and paste a free Gemini key to enable stories, or use the Latest tab.') + '</p>';
    }
    return list.map(function (g) {
      var b = leanBar(g), sides = ['left', 'center', 'right'].filter(function (k) { return b.n[k]; });
      var blind = sides.length === 1 ? '<span class="chip blind">only ' + sides[0] + ' covers this</span>' : '';
      var srcs = {}; g.forEach(function (i) { srcs[i.source] = 1; });
      return '<div class="card"><h2>' + esc(g[0].title) + '</h2>' + b.html +
        '<div class="meta"><span class="chip">' + esc(g[0].topic) + '</span><span>' + Object.keys(srcs).length + ' outlets</span>' + blind + '<span>' + ago(g[0].published) + '</span></div>' +
        '<details><summary>Compare coverage</summary>' + g.map(row).join('') + '</details></div>';
    }).join('');
  }
  function renderLatest() {
    var items = filtered().slice(0, 150);
    if (!items.length) return '<p class="empty">Nothing matches these filters.</p>';
    return items.map(function (i) {
      return '<div class="card"><div class="meta"><span class="dot ' + LCLS[i.lean] + '" style="width:10px;height:10px;border-radius:50%;display:inline-block"></span>' +
        '<span>' + esc((S.src[i.source] || {}).name || i.source) + '</span><span class="chip">' + esc(i.topic) + '</span><span>' + ago(i.published) + '</span></div>' +
        '<h2 style="margin-top:6px"><a style="color:inherit;text-decoration:none" href="' + esc(safeUrl(i.link)) + '" target="_blank" rel="noopener noreferrer">' + esc(i.title) + '</a></h2>' +
        (i.snippet ? '<p class="snip">' + esc(i.snippet) + '</p>' : '') + '</div>';
    }).join('');
  }

  // ---------- charts (hand-rolled SVG) ----------
  function legend() {
    var h = '<div class="legend">';
    ['left', 'center', 'right'].forEach(function (k) { h += '<span class="chip"><span class="sw" style="background:' + LCOL[k] + '"></span>' + LEAN[k] + '</span>'; });
    return h + '</div>';
  }
  function chartVolume() {
    var days = [], d = new Date(), i;
    for (i = 6; i >= 0; i--) { var x = new Date(d.getTime() - i * 86400000); days.push(x.toISOString().slice(0, 10)); }
    var data = days.map(function (day) {
      var o = { day: day, left: 0, center: 0, right: 0 }, topics = S.hist.days[day] || {};
      Object.keys(topics).forEach(function (t) {
        if (S.topic && t !== S.topic) return;
        ['left', 'center', 'right'].forEach(function (k) { o[k] += topics[t][k] || 0; });
      });
      o.total = o.left + o.center + o.right; return o;
    });
    var max = Math.max.apply(null, data.map(function (o) { return o.total; }).concat([1]));
    var W = 360, H = 170, pl = 28, pb = 20, pt = 8, bw = (W - pl) / 7, ph = H - pb - pt, h = '';
    [0, 0.5, 1].forEach(function (f) {
      var y = pt + ph - ph * f;
      h += '<line x1="' + pl + '" x2="' + W + '" y1="' + y + '" y2="' + y + '" stroke="var(--line)"/><text x="' + (pl - 4) + '" y="' + (y + 4) + '" text-anchor="end">' + Math.round(max * f) + '</text>';
    });
    data.forEach(function (o, n) {
      var y = pt + ph, x = pl + n * bw + bw * 0.18, w = bw * 0.64;
      ['left', 'center', 'right'].forEach(function (k) {
        var hh = o[k] / max * ph; y -= hh;
        if (hh > 0) h += '<rect class="hit" x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" fill="' + LCOL[k] + '" data-tip="' + o.day + ': ' + o[k] + ' ' + LEAN[k].toLowerCase() + ' (' + o.total + ' total)"/>';
      });
      h += '<text x="' + (x + w / 2) + '" y="' + (H - 5) + '" text-anchor="middle">' + o.day.slice(8) + '</text>';
    });
    return '<div class="chart"><h3>Coverage volume' + (S.topic ? ': ' + esc(S.topic) : '') + '</h3><p class="muted">Articles per day by outlet lean. Builds up as the daily history accumulates.</p>' + legend() +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Articles per day by lean">' + h + '</svg></div>';
  }
  function chartTopics() {
    var by = {};
    S.doc.items.forEach(function (i) { var o = by[i.topic] = by[i.topic] || { left: 0, center: 0, right: 0, n: 0 }; o[i.lean]++; o.n++; });
    var rows = Object.keys(by).sort(function (a, b) { return by[b].n - by[a].n; });
    var W = 360, rh = 24, pl = 70, pr = 30, h = '';
    rows.forEach(function (t, n) {
      var o = by[t], y = n * rh, x = pl, bw = W - pl - pr;
      h += '<text x="' + (pl - 6) + '" y="' + (y + 15) + '" text-anchor="end">' + esc(t) + '</text>';
      ['left', 'center', 'right'].forEach(function (k) {
        var w = o[k] / o.n * bw;
        if (w > 0) h += '<rect class="hit" data-topic="' + t + '" x="' + x + '" y="' + (y + 3) + '" width="' + w + '" height="16" fill="' + LCOL[k] + '" data-tip="' + esc(t) + ': ' + o[k] + ' ' + LEAN[k].toLowerCase() + ' of ' + o.n + ' (tap to filter)"/>';
        x += w;
      });
      h += '<text x="' + (W - pr + 6) + '" y="' + (y + 15) + '">' + o.n + '</text>';
    });
    return '<div class="chart"><h3>Who covers what</h3><p class="muted">Share of each topic by outlet lean, last 72h. Tap a bar to filter.</p>' + legend() +
      '<svg viewBox="0 0 ' + W + ' ' + (rows.length * rh) + '" role="img" aria-label="Topic mix by lean">' + h + '</svg></div>';
  }
  function chartTone() {
    if (!S.doc.model) return '<div class="chart"><h3>Tone by outlet</h3><p class="muted">Needs AI tagging. Tap the gear and paste a Gemini key.</p></div>';
    var agg = {};
    S.doc.items.forEach(function (i) {
      if (!i.tagged || (S.topic && i.topic !== S.topic)) return;
      var o = agg[i.source] = agg[i.source] || { s: 0, n: 0 }; o.s += i.sentiment; o.n++;
    });
    var ids = Object.keys(agg).filter(function (k) { return agg[k].n >= 3; }).sort(function (a, b) { return agg[a].s / agg[a].n - agg[b].s / agg[b].n; });
    if (!ids.length) return '<div class="chart"><h3>Tone by outlet</h3><p class="muted">Not enough tagged items yet.</p></div>';
    var W = 360, rh = 20, pl = 110, mid = pl + (W - pl) / 2, half = (W - pl) / 2 - 6, h = '';
    var maxAbs = Math.max.apply(null, ids.map(function (k) { return Math.abs(agg[k].s / agg[k].n); }).concat([0.2]));
    h += '<line x1="' + mid + '" x2="' + mid + '" y1="0" y2="' + ids.length * rh + '" stroke="var(--line)"/>';
    ids.forEach(function (k, n) {
      var v = agg[k].s / agg[k].n, w = Math.abs(v) / maxAbs * half, y = n * rh, s = S.src[k] || { name: k, lean: 'center' };
      h += '<text x="' + (pl - 6) + '" y="' + (y + 14) + '" text-anchor="end">' + esc(s.name.length > 18 ? s.name.slice(0, 17) + '…' : s.name) + '</text>' +
        '<rect class="hit" x="' + (v < 0 ? mid - w : mid) + '" y="' + (y + 3) + '" width="' + Math.max(w, 1) + '" height="13" fill="' + LCOL[s.lean] + '" data-tip="' + esc(s.name) + ': tone ' + v.toFixed(2) + ' over ' + agg[k].n + ' items"/>';
    });
    return '<div class="chart"><h3>Tone of the events each outlet covers' + (S.topic ? ': ' + esc(S.topic) : '') + '</h3><p class="muted">Left is more negative events, right is more positive. This measures the story, not the outlet\'s opinion.</p>' +
      '<svg viewBox="0 0 ' + W + ' ' + ids.length * rh + '" role="img" aria-label="Average tone by outlet">' + h + '</svg></div>';
  }

  // ---------- shell ----------
  function render() {
    if (!S.doc) return;
    renderFilters();
    var h = S.view === 'stories' ? renderStories() : S.view === 'latest' ? renderLatest() : chartVolume() + chartTopics() + chartTone();
    $('main').innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) { b.classList.toggle('on', b.getAttribute('data-view') === S.view); });
  }

  $('tabs').addEventListener('click', function (e) {
    var v = e.target.getAttribute('data-view'); if (v) { S.view = v; render(); window.scrollTo(0, 0); }
  });
  $('filters').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-lean')) S.lean = b.getAttribute('data-lean') || null;
    if (b.hasAttribute('data-topic')) S.topic = b.getAttribute('data-topic') || null;
    render();
  });
  $('main').addEventListener('click', function (e) {
    var t = e.target.getAttribute && e.target.getAttribute('data-topic');
    if (t) { S.topic = t; S.view = 'stories'; render(); window.scrollTo(0, 0); }
  });
  $('reload').addEventListener('click', load);
  function openSettings() {
    var has = !!store('nd_key');
    $('aistatus').textContent = (has ? 'Key saved on this device. ' : 'No key yet. ') + (S.doc && S.doc.model ? 'AI tagging is on.' : 'AI tagging is off.');
    $('keybox').value = '';
    $('settings').hidden = false;
  }
  $('keysave').addEventListener('click', function () {
    var k = $('keybox').value.trim();
    if (!k) return;
    store('nd_key', k); store('nd_model', null);
    $('settings').hidden = true; tagLocally(0);
  });
  $('keyclear').addEventListener('click', function () {
    store('nd_key', null); store('nd_model', null); store('nd_tags', null);
    S.status = ''; $('settings').hidden = true; load();
  });
  $('gear').addEventListener('click', openSettings);
  $('closeset').addEventListener('click', function () { $('settings').hidden = true; });
  $('settings').addEventListener('click', function (e) { if (e.target === $('settings')) $('settings').hidden = true; });

  // tooltip for chart marks (hover or tap)
  var tip = $('tip');
  function showTip(e) {
    var t = e.target.getAttribute && e.target.getAttribute('data-tip');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t; tip.hidden = false;
    var x = Math.min(e.clientX + 12, window.innerWidth - 250), y = Math.max(e.clientY - 40, 4);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  document.addEventListener('pointermove', showTip);
  document.addEventListener('pointerdown', showTip);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () {});
  load();
  setInterval(load, 10 * 60 * 1000);
})();
