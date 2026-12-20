(function () {
  'use strict';
  var LEAN = { left: 'Left', center: 'Center', right: 'Right' };
  var LCLS = { left: 'l', center: 'c', right: 'r' };
  var LCOL = { left: 'var(--left)', center: 'var(--center)', right: 'var(--right)' };
  var $ = function (id) { return document.getElementById(id); };
  var S = { view: 'stories', lean: null, topic: null, doc: null, hist: { days: {} } };
  var P = { hidden: {}, hours: 72, snippets: true, size: 'm', theme: 'auto', paywall: 'off' };
  try { var saved = JSON.parse(localStorage.getItem('nd_prefs') || '{}'); for (var pk in saved) if (pk in P) P[pk] = saved[pk]; } catch (e) {}
  function savePrefs() { store('nd_prefs', JSON.stringify(P)); }
  function applyPrefs() {
    var r = document.documentElement;
    r.style.fontSize = { s: '14px', m: '16px', l: '19px' }[P.size] || '16px';
    if (P.theme === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', P.theme);
  }
  function base() {
    var cut = Date.now() - P.hours * 3600000;
    return S.doc.items.filter(function (i) {
      if (P.hidden[i.source] || Date.parse(i.published) < cut) return false;
      var pw = (S.src[i.source] || {}).paywall;
      if (P.paywall === 'hard' && pw === 'yes') return false;
      if (P.paywall === 'any' && (pw === 'yes' || pw === 'metered')) return false;
      return true;
    });
  }
  function snip(t) {
    t = String(t || '');
    if (t.length < 270 || /[.!?"\u201d')\]\u2026]$/.test(t)) return t;
    var cut = t.lastIndexOf(' ');
    return (cut > 150 ? t.slice(0, cut) : t).replace(/[\s,;:\-\u2013\u2014]+$/, '') + '\u2026';
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ago(iso) {
    var m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (m < 60) return m + 'm ago';
    if (m < 1440) return Math.round(m / 60) + 'h ago';
    return Math.round(m / 1440) + 'd ago';
  }
  function lock(id) { var p = (S.src[id] || {}).paywall; return p === 'yes' ? ' \uD83D\uDD12' : p === 'metered' ? ' \uD83D\uDD13' : ''; }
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
  function slug(s) { return typeof s === 'string' ? (s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || null) : null; }
  var tagging = false;
  function progress(done, total) {
    if (!total) { Gem.ui.hide(); return; }
    var batch = Math.min(TAG_BATCH, total - done);
    if (Gem.ui.running()) Gem.ui.set(done, total, batch); else Gem.ui.start('AI tagging', { total: total, done: done, batch: batch });
  }
  // Tag only the last 24h, newest first, in big batches, so the free daily limit lasts.
  var TAG_BATCH = 150, TAG_CAP = 450, TAG_HOURS = 24, TAG_DAILY_CALLS = 24;
  function untagged() {
    var cut = Date.now() - TAG_HOURS * 3600000;
    return base().filter(function (i) { return !i.tagged && Date.parse(i.published) >= cut; });
  }
  function tagLocally(pass) {
    var key = store('nd_key');
    if (!key || tagging || !S.doc || Date.now() < (S.coolUntil || 0)) return;
    if (Gem.calls() >= TAG_DAILY_CALLS && !S.forceTag) return;
    var todo = untagged().slice(0, TAG_BATCH);
    if (!todo.length) return;
    if (pass === 0 || !S.tagTotal) { S.tagStart = untagged().length; S.tagTotal = Math.min(S.tagStart, TAG_CAP); }
    tagging = true; S.status = ''; header();
    progress(Math.max(0, Math.min(S.tagTotal, S.tagStart - untagged().length)), S.tagTotal);
    var known = [], seen = {};
    S.doc.items.forEach(function (i) { if (i.story && !seen[i.story]) { seen[i.story] = 1; known.push(i.story); } });
    var topics = S.doc.topics;
    var prompt = 'Tag each news headline. Return ONLY a JSON array, one object per headline: ' +
      '{"i":number,"topic":one of ' + JSON.stringify(topics) + ',"sentiment":number from -1 (very negative event) to 1 (very positive),' +
      '"entities":up to 3 main people/orgs/places,"story":kebab-case slug of at most 5 words naming the specific event or null}.\n' +
      'Headlines about the same event from different outlets MUST get the identical story slug. Reuse a slug from this list when the event matches: ' +
      JSON.stringify(known.slice(0, 80)) + '\nSentiment is the tone of the underlying event, not the outlet\'s opinion.\n\nHEADLINES:\n' +
      todo.map(function (i, n) { return n + '. [' + i.source + '] ' + i.title; }).join('\n');
    Gem.call(key, prompt, 0.2).then(function (g) {
      var text = g.text;
      var arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)), t = localTags();
      arr.forEach(function (x) {
        var item = todo[x.i]; if (!item || topics.indexOf(x.topic) === -1) return;
        t[item.id] = { topic: x.topic, sentiment: Math.max(-1, Math.min(1, Number(x.sentiment) || 0)), entities: Array.isArray(x.entities) ? x.entities.slice(0, 3).map(String) : [], story: slug(x.story) };
      });
      store('nd_tags', JSON.stringify(t));
      applyLocalTags(); render();
      tagging = false;
      var left = untagged().length;
      progress(Math.min(S.tagTotal, S.tagStart - left), S.tagTotal);
      if (left && S.tagStart - left < S.tagTotal && pass < 5) setTimeout(function () { tagLocally(pass + 1); }, 3000);
      else Gem.ui.finish('Tagged ' + Math.min(S.tagTotal, S.tagStart - left) + ' headlines' + (left ? ' (rest next time)' : ''));
    }).catch(function (e) {
      tagging = false; S.status = ''; header(); Gem.ui.fail(e.message === 'Cancelled' ? 'Tagging cancelled' : 'AI tagging failed: ' + e.message);
      S.coolUntil = Date.now() + (/Gemini 429/.test(e.message) ? 3600000 : 300000);
      if (/Gemini 5\d\d/.test(e.message)) setTimeout(function () { tagLocally(0); }, 300000);
    });
  }

  // ---------- daily briefing + follow-ups (Gemini, cached per day on this device) ----------
  function dayStr(d) { d = d || new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function loadBriefs() {
    var out = [], i, k;
    for (i = 0; i < localStorage.length; i++) {
      k = localStorage.key(i);
      if (k && k.indexOf('nd_brief_') === 0) { try { out.push(JSON.parse(localStorage.getItem(k))); } catch (e) {} }
    }
    return out.filter(Boolean).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  }
  function indet(text) { if (text) Gem.ui.start(text.replace(/\u2026$/, '')); else Gem.ui.hide(); }
  var briefBusy = false;
  function autoBrief() { if (!S.brief && store('nd_key') && S.doc) makeBrief(); }
  function makeBrief() {
    var key = store('nd_key');
    if (!key || briefBusy || !S.doc) return;
    if (tagging) { setTimeout(makeBrief, 3000); return; }
    var cut = Date.now() - 24 * 3600000;
    var items = base().filter(function (i) { return Date.parse(i.published) >= cut; }).slice(0, 120);
    if (items.length < 10) items = base().slice(0, 120);
    if (!items.length) { S.briefError = 'No headlines in the current time range.'; render(); return; }
    var today = dayStr(), prev = loadBriefs().filter(function (b) { return b.date !== today; })[0] || null;
    var prevText = prev ? 'PREVIOUS BRIEFING (' + prev.date + '):\n' + prev.sections.map(function (x) { return '- ' + x.title + ': ' + x.summary; }).join('\n') + '\n\n' : '';
    var prompt = 'You write a neutral daily news briefing for one reader from the headlines below. Each headline is labelled with its outlet and that outlet\'s rough political lean. ' +
      'Use ONLY the headlines and snippets. Do not add facts, numbers or quotes that are not in them. If coverage is thin, say so. No hype, no opinions.\n' +
      'Return ONLY JSON: {"overview":string under 300 chars,"sections":[5 to 7 objects {"title":string,"summary":string of 2 to 3 sentences,"why":string of one sentence on why it matters,' +
      '"framing":string or null describing how left, center and right outlets differ, only if the headlines show it,"refs":[numbers of the headlines used]}],' +
      '"followups":[objects {"title":string,"update":string,"status":"developing" or "resolved" or "quiet"}],"watch":[up to 4 short strings on what to watch next]}.\n' +
      'Order sections by how many outlets cover them. "followups": for each story in the PREVIOUS BRIEFING, say what changed in today\'s headlines, or status "quiet" with update "No new coverage" if nothing; use an empty array if there is no previous briefing.\n\n' +
      prevText + 'HEADLINES:\n' + items.map(function (i, n) {
        return n + '. [' + i.source + '|' + i.lean + '] ' + i.title + (i.snippet ? ' \u2014 ' + snip(i.snippet).slice(0, 160) : '');
      }).join('\n');
    briefBusy = true; S.briefError = ''; indet('Writing your briefing\u2026'); render();
    Gem.call(key, prompt, 0.3).then(function (x) {
      var text = x.text;
      var o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      if (!o || !Array.isArray(o.sections) || !o.sections.length) throw new Error('empty briefing');
      var str = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
      var brief = {
        date: today, at: new Date().toISOString(), model: x.model, overview: str(o.overview, 400), prevDate: prev ? prev.date : null,
        sections: o.sections.slice(0, 8).map(function (sec) {
          var links = [], seenL = {};
          (Array.isArray(sec.refs) ? sec.refs : []).forEach(function (n) {
            var it = items[n]; if (!it || seenL[it.id] || links.length >= 6) return; seenL[it.id] = 1;
            links.push({ title: it.title, link: it.link, source: it.source });
          });
          return { title: str(sec.title, 120), summary: str(sec.summary, 600), why: str(sec.why, 300), framing: sec.framing ? str(sec.framing, 400) : '', links: links };
        }),
        followups: (Array.isArray(o.followups) ? o.followups : []).slice(0, 8).map(function (f) {
          return { title: str(f.title, 120), update: str(f.update, 300), status: ['developing', 'resolved', 'quiet'].indexOf(f.status) !== -1 ? f.status : 'developing' };
        }),
        watch: (Array.isArray(o.watch) ? o.watch : []).slice(0, 4).map(function (w) { return str(w, 140); })
      };
      store('nd_brief_' + today, JSON.stringify(brief));
      loadBriefs().slice(8).forEach(function (b) { store('nd_brief_' + b.date, null); });
      S.brief = brief; briefBusy = false; Gem.ui.finish('Briefing ready'); render();
    }).catch(function (e) { briefBusy = false; Gem.ui.fail(e.message === 'Cancelled' ? 'Briefing cancelled' : 'Briefing failed'); S.briefError = e.message === 'Cancelled' ? '' : 'Could not write the briefing: ' + e.message; render(); });
  }
  function renderBrief() {
    if (!store('nd_key')) return '<p class="empty">The briefing uses your Gemini key. Tap the gear to add it.</p>';
    var b = S.brief, h = S.briefError ? '<p class="empty">' + esc(S.briefError) + '</p>' : '';
    if (!b) return h + (briefBusy ? '' : '<p class="empty">No briefing yet today.<br><button id="briefbtn" style="margin-top:12px">Write today\'s briefing</button></p>');
    h += '<div class="card"><div class="meta"><span class="chip">' + esc(b.date) + '</span><span>by ' + esc(b.model) + '</span></div>' +
      '<h2 style="margin-top:8px">' + esc(b.overview) + '</h2><div class="two"><button id="briefspeak">\uD83D\uDD0A Read aloud</button><button id="briefregen">Rewrite</button></div></div>';
    if (b.followups && b.followups.length) {
      h += '<div class="card"><h2>Follow-ups from ' + esc(b.prevDate || 'before') + '</h2>' + b.followups.map(function (f) {
        return '<div class="row"><span class="dot ' + (f.status === 'resolved' ? 'c' : f.status === 'quiet' ? '' : 'r') + '"></span><div><b>' + esc(f.title) + '</b> <span class="chip">' + esc(f.status) + '</span><small>' + esc(f.update) + '</small></div></div>';
      }).join('') + '</div>';
    } else if (!b.prevDate) {
      h += '<p class="muted">Follow-ups appear from tomorrow. Open the Brief tab each day and it will compare against the last briefing saved on this device.</p>';
    }
    b.sections.forEach(function (sec) {
      h += '<div class="card"><h2>' + esc(sec.title) + '</h2><p>' + esc(sec.summary) + '</p>' + (sec.why ? '<p class="muted">Why it matters: ' + esc(sec.why) + '</p>' : '') +
        (sec.framing ? '<details><summary>How coverage differs</summary><p class="snip">' + esc(sec.framing) + '</p></details>' : '') +
        (sec.links && sec.links.length ? '<details><summary>Sources (' + sec.links.length + ')</summary>' + sec.links.map(function (l) {
          var src = S.src[l.source] || {}, ln = LCLS[src.lean] || 'c';
          return '<div class="row"><span class="dot ' + ln + '"></span><div><a href="' + esc(safeUrl(l.link)) + '" target="_blank" rel="noopener noreferrer">' + esc(l.title) + '</a><small>' + esc(src.name || l.source) + lock(l.source) + '</small></div></div>';
        }).join('') + '</details>' : '') + '</div>';
    });
    if (b.watch && b.watch.length) h += '<div class="card"><h2>Watch next</h2>' + b.watch.map(function (w) { return '<div class="row"><span class="dot c"></span><div>' + esc(w) + '</div></div>'; }).join('') + '</div>';
    return h + '<p class="muted">Written by AI from headlines and short snippets only, not the full articles. Check the sources for anything that matters.</p>';
  }
  function speakBrief() {
    if (!('speechSynthesis' in window) || !S.brief) return;
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    var b = S.brief, t = b.overview + '. ' + b.sections.map(function (x) { return x.title + '. ' + x.summary; }).join(' ');
    speechSynthesis.speak(new SpeechSynthesisUtterance(t));
  }

  // ---------- refresh feeds on demand (optional GitHub token, stays on this device) ----------
  var GH = 'https://api.github.com/repos/wayneef84/news-dash/';
  var refreshing = false, cancelRefresh = false;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function ghHead(tok, extra) {
    var h = { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    for (var k in extra) h[k] = extra[k];
    return h;
  }
  function checkCancel() { if (cancelRefresh) throw new Error('Cancelled'); }
  function pollRun(tok, since, t0) {
    return sleep(3500).then(function () {
      checkCancel();
      if (Date.now() - t0 > 300000) throw new Error('GitHub is taking too long. Try again in a few minutes.');
      return fetch(GH + 'actions/workflows/refresh.yml/runs?event=workflow_dispatch&per_page=5', { headers: ghHead(tok), cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('GitHub error ' + r.status);
        return r.json();
      }).then(function (b) {
        var run = (b.workflow_runs || []).filter(function (x) { return Date.parse(x.created_at) >= since; })[0];
        if (!run) { Gem.ui.stageText('Waiting for GitHub to queue it'); return pollRun(tok, since, t0); }
        if (run.status !== 'completed') { Gem.ui.stageText(run.status === 'queued' ? 'Queued on GitHub' : 'Fetching 40 feeds'); return pollRun(tok, since, t0); }
        if (run.conclusion !== 'success') throw new Error('The update job ended with: ' + run.conclusion);
      });
    });
  }
  function pollData(before, t0) {
    return sleep(4000).then(function () {
      checkCancel();
      Gem.ui.stageText('Publishing to the site');
      if (Date.now() - t0 > 420000) throw new Error('Updated, but the site is still publishing. Tap refresh again in a minute.');
      return fetch('data/news.json?x=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
        return d.updated !== before ? d : pollData(before, t0);
      });
    });
  }
  function refreshNow() {
    if (refreshing) return;
    var tok = store('nd_gh');
    if (!tok || !S.doc) {
      Gem.ui.start('Reloading');
      return load().then(function () { Gem.ui.finish('Reloaded. Turn on on-demand refresh in the gear menu.'); });
    }
    refreshing = true; cancelRefresh = false;
    var before = S.doc.updated, old = {}, t0 = Date.now(), since = t0 - 10000;
    S.doc.items.forEach(function (i) { old[i.id] = 1; });
    Gem.ui.start('Refreshing feeds', { onCancel: function () { cancelRefresh = true; } });
    Gem.ui.stageText('Asking GitHub to start');
    fetch(GH + 'actions/workflows/refresh.yml/dispatches', { method: 'POST', headers: ghHead(tok, { 'content-type': 'application/json' }), body: JSON.stringify({ ref: 'main' }) }).then(function (r) {
      if (r.status === 204) return;
      if (r.status === 401 || r.status === 403) throw new Error('GitHub rejected the token. It needs Actions: Read and write on news-dash.');
      if (r.status === 404) throw new Error('The token cannot see the news-dash repo.');
      throw new Error('GitHub error ' + r.status);
    }).then(function () { return pollRun(tok, since, t0); })
      .then(function () { return pollData(before, t0); })
      .then(function (d) {
        var fresh = d.items.filter(function (i) { return !old[i.id]; }).length;
        refreshing = false; Gem.ui.finish(fresh + ' new articles');
        load();
      }).catch(function (e) {
        refreshing = false;
        Gem.ui.fail(e.message === 'Cancelled' ? 'Refresh cancelled' : e.message);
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
      S.brief = loadBriefs().filter(function (b) { return b.date === dayStr(); })[0] || null;
      header();
      render();
      tagLocally(0);
    }).catch(function () {
      $('main').innerHTML = '<p class="empty">Could not load data.</p>';
    });
  }

  function filtered(ignoreLean) {
    return base().filter(function (i) {
      return (!S.topic || i.topic === S.topic) && (ignoreLean || !S.lean || i.lean === S.lean);
    });
  }

  // ---------- filters: an icon opens a menu, the header only shows what is applied ----------
  function renderFilters() {
    var f = $('fbtn'), h = '', on = S.view !== 'brief';
    f.hidden = !on;
    if (on) {
      if (S.lean && S.view !== 'charts') h += '<button class="fchip" data-clear="lean">' + LEAN[S.lean] + ' \u2715</button>';
      if (S.topic) h += '<button class="fchip" data-clear="topic">' + esc(S.topic) + ' \u2715</button>';
    }
    f.classList.toggle('on', on && !!((S.lean && S.view !== 'charts') || S.topic));
    $('filters').innerHTML = h; $('filters').hidden = !h;
  }
  function renderFMenu() {
    var h = '', k, counts = {};
    if (S.view !== 'charts') {
      h += '<h3>Lean</h3><div class="seg"><button data-lean="" class="' + (!S.lean ? 'on' : '') + '">All</button>';
      for (k in LEAN) h += '<button data-lean="' + k + '" class="' + (S.lean === k ? 'on' : '') + '">' + LEAN[k] + '</button>';
      h += '</div>';
    }
    base().forEach(function (i) { counts[i.topic] = (counts[i.topic] || 0) + 1; });
    h += '<h3>Topic</h3><div class="wrap"><button data-topic="" class="' + (!S.topic ? 'on' : '') + '">All</button>';
    S.doc.topics.filter(function (t) { return counts[t]; }).sort(function (a, b) { return counts[b] - counts[a]; }).forEach(function (t) {
      h += '<button data-topic="' + t + '" class="' + (S.topic === t ? 'on' : '') + '">' + t + ' ' + counts[t] + '</button>';
    });
    $('fmenu').innerHTML = h + '</div>';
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
      '<small>' + esc((S.src[i.source] || {}).name || i.source) + lock(i.source) + ' &middot; ' + ago(i.published) + '</small></div></div>';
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
        '<span>' + esc((S.src[i.source] || {}).name || i.source) + lock(i.source) + '</span><span class="chip">' + esc(i.topic) + '</span><span>' + ago(i.published) + '</span></div>' +
        '<h2 style="margin-top:6px"><a style="color:inherit;text-decoration:none" href="' + esc(safeUrl(i.link)) + '" target="_blank" rel="noopener noreferrer">' + esc(i.title) + '</a></h2>' +
        (P.snippets && i.snippet ? '<p class="snip">' + esc(snip(i.snippet)) + '</p>' : '') + '</div>';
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
    base().forEach(function (i) { var o = by[i.topic] = by[i.topic] || { left: 0, center: 0, right: 0, n: 0 }; o[i.lean]++; o.n++; });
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
    base().forEach(function (i) {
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
    var h = S.view === 'stories' ? renderStories() : S.view === 'latest' ? renderLatest() : S.view === 'brief' ? renderBrief() : chartVolume() + chartTopics() + chartTone();
    $('main').innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button[data-view]'), function (b) { b.classList.toggle('on', b.getAttribute('data-view') === S.view); });
  }

  $('tabs').addEventListener('click', function (e) {
    var v = e.target.getAttribute('data-view'); if (v) { S.view = v; render(); window.scrollTo(0, 0); if (v === 'brief') autoBrief(); }
  });
  $('filters').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var c = b.getAttribute('data-clear');
    if (c === 'lean') S.lean = null; else if (c === 'topic') S.topic = null;
    render();
  });
  $('fbtn').addEventListener('click', function () { renderFMenu(); $('filtersheet').hidden = false; });
  $('fmenu').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-lean')) S.lean = b.getAttribute('data-lean') || null;
    if (b.hasAttribute('data-topic')) S.topic = b.getAttribute('data-topic') || null;
    render(); renderFMenu();
  });
  $('fclear').addEventListener('click', function () { S.lean = null; S.topic = null; render(); renderFMenu(); });
  $('fclose').addEventListener('click', function () { $('filtersheet').hidden = true; });
  $('filtersheet').addEventListener('click', function (e) { if (e.target === $('filtersheet')) $('filtersheet').hidden = true; });
  $('main').addEventListener('click', function (e) {
    var t = e.target.getAttribute && e.target.getAttribute('data-topic');
    if (t) { S.topic = t; S.view = 'stories'; render(); window.scrollTo(0, 0); }
  });
  $('main').addEventListener('click', function (e) {
    var id = e.target.id;
    if (id === 'briefbtn') makeBrief();
    else if (id === 'briefregen') { S.brief = null; makeBrief(); }
    else if (id === 'briefspeak') speakBrief();
  });
  $('reload').addEventListener('click', refreshNow);
  function seg(key, opts) {
    return '<div class="seg">' + opts.map(function (o) {
      return '<button data-pref="' + key + '" data-val="' + o[0] + '" class="' + (String(P[key]) === String(o[0]) ? 'on' : '') + '">' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function renderPrefs() {
    var h = '<h3>Time range</h3>' + seg('hours', [[6, '6 hours'], [24, '24 hours'], [72, '3 days']]) +
      '<h3>Paywalls</h3>' + seg('paywall', [['off', 'Show all'], ['hard', 'Hide locked'], ['any', 'Hide all paywalls']]) + '<p class="muted">\uD83D\uDD12 locked, \uD83D\uDD13 a few free articles. Hidden sources are skipped everywhere, including AI tagging.</p>' +
      '<h3>Text size</h3>' + seg('size', [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']]) +
      '<h3>Theme</h3>' + seg('theme', [['auto', 'Auto'], ['dark', 'Dark'], ['light', 'Light']]) +
      '<label class="chk"><input type="checkbox" data-pref="snippets"' + (P.snippets ? ' checked' : '') + '> Show article summaries</label>' +
      '<h3>Sources</h3>';
    if (S.doc) {
      var n = {}; S.doc.items.forEach(function (i) { n[i.source] = (n[i.source] || 0) + 1; });
      ['left', 'center', 'right'].forEach(function (k) {
        h += '<div class="grp"><span><span class="sw2" style="background:' + LCOL[k] + '"></span> ' + LEAN[k] + '</span><span>' +
          '<button data-leanset="' + k + ':1">All</button><button data-leanset="' + k + ':0">None</button></span></div>';
        S.doc.sources.filter(function (s) { return s.lean === k; }).forEach(function (s) {
          h += '<label class="chk"><input type="checkbox" data-src="' + esc(s.id) + '"' + (P.hidden[s.id] ? '' : ' checked') + '> ' + esc(s.name) + ' <small>' + (n[s.id] || 0) + '</small></label>';
        });
      });
    }
    $('prefs').innerHTML = h;
  }
  function openSettings() {
    var has = !!store('nd_key');
    $('aistatus').textContent = (has ? 'Key saved on this device. ' : 'No key yet. ') + (S.doc && S.doc.model ? 'AI tagging is on.' : 'AI tagging is off.') + (has ? ' AI requests today: ' + Gem.calls() + ' (background tagging pauses at ' + TAG_DAILY_CALLS + ').' : '');
    $('keybox').value = ''; $('ghbox').value = '';
    $('ghstatus').textContent = store('nd_gh') ? 'On. The refresh button now pulls new articles right away (takes about a minute).' : 'Off. The refresh button only reloads. New articles still arrive every 30 minutes.';
    renderPrefs();
    $('settings').hidden = false;
  }
  $('keysave').addEventListener('click', function () {
    var k = $('keybox').value.trim();
    if (!k) return;
    store('nd_key', k); store('nd_model', null); store('nd_models', null); S.coolUntil = 0;
    $('settings').hidden = true; tagLocally(0);
  });
  $('keyclear').addEventListener('click', function () {
    store('nd_key', null); store('nd_model', null); store('nd_models', null); store('nd_tags', null);
    S.status = ''; Gem.ui.hide(); $('settings').hidden = true; load();
  });
  $('ghsave').addEventListener('click', function () { var k = $('ghbox').value.trim(); if (!k) return; store('nd_gh', k); $('settings').hidden = true; });
  $('ghclear').addEventListener('click', function () { store('nd_gh', null); $('settings').hidden = true; });
  $('prefs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-pref')) {
      var k = b.getAttribute('data-pref'), v = b.getAttribute('data-val');
      P[k] = k === 'hours' ? parseInt(v, 10) : v;
      savePrefs(); applyPrefs(); renderPrefs(); render(); tagLocally(0);
    } else if (b.hasAttribute('data-leanset')) {
      var a = b.getAttribute('data-leanset').split(':');
      S.doc.sources.forEach(function (s) { if (s.lean === a[0]) { if (a[1] === '1') delete P.hidden[s.id]; else P.hidden[s.id] = true; } });
      savePrefs(); renderPrefs(); render(); tagLocally(0);
    }
  });
  $('prefs').addEventListener('change', function (e) {
    var t = e.target;
    if (t.hasAttribute('data-pref')) P[t.getAttribute('data-pref')] = t.checked;
    else if (t.hasAttribute('data-src')) { var id = t.getAttribute('data-src'); if (t.checked) delete P.hidden[id]; else P.hidden[id] = true; }
    savePrefs(); render(); tagLocally(0);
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
  applyPrefs();
  load();
  setInterval(load, 10 * 60 * 1000);
})();
