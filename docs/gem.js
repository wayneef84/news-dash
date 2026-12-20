// Shared Gemini helper for pages that use the key saved on this device (nd_key).
// Free-tier limits are counted per model, so we keep a short list and fall back down it.
(function (g) {
  'use strict';
  var GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
  var Gem = {};
  var ac = null;
  Gem.abort = function () { if (ac) ac.abort(); };
  // Rough daily counter of requests sent to Google, so background tagging can stop before it eats the free limit.
  function dayKey() { var d = new Date(); return 'nd_calls_' + d.getFullYear() + (d.getMonth() + 1) + d.getDate(); }
  Gem.calls = function () { return parseInt(store(dayKey()) || '0', 10) || 0; };
  function countCall() {
    var k = dayKey(), n = Gem.calls() + 1;
    for (var i = localStorage.length - 1; i >= 0; i--) { var x = localStorage.key(i); if (x && x.indexOf('nd_calls_') === 0 && x !== k) localStorage.removeItem(x); }
    store(k, String(n));
  }

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) { return null; }
  }
  Gem.store = store;

  function gfetch(url, init) {
    var tries = 0, delays = [2000, 5000];
    function go() {
      return fetch(url, init).then(function (r) {
        if ([500, 502, 503, 504].indexOf(r.status) === -1 || tries >= delays.length) return r;
        var wait = delays[tries++];
        Gem.ui.stageText('Google overloaded, retrying (' + tries + '/' + delays.length + ')');
        return new Promise(function (res) { setTimeout(res, wait); }).then(function () {
          if (init.signal && init.signal.aborted) throw new Error('Cancelled');
          return go();
        });
      });
    }
    return go();
  }
  function modelList(key) {
    var cached = null; try { cached = JSON.parse(store('nd_models') || 'null'); } catch (e) {}
    if (cached && cached.length) return Promise.resolve(cached);
    Gem.ui.stageText('Checking models');
    return fetch(GBASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: ac && ac.signal }).then(function (r) {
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
  // Resolves { text, model }. Rejects with a readable message ("Cancelled" if the user cancels).
  Gem.call = function (key, prompt, temp) {
    ac = new AbortController();
    var mine = ac, timedOut = false, tm = setTimeout(function () { timedOut = true; mine.abort(); }, 90000);
    return modelList(key).then(function (list) {
      var good = store('nd_model'), i = 0, last = '';
      if (good && list.indexOf(good) > 0) list = [good].concat(list.filter(function (m) { return m !== good; }));
      function next() {
        if (i >= list.length) throw new Error(last || 'Gemini unavailable');
        var model = list[i++];
        countCall();
        Gem.ui.stageText((i > 1 ? 'Switching to ' : 'Asking ') + model);
        return gfetch(GBASE + 'models/' + model + ':generateContent', {
          method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, signal: mine.signal,
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: temp } })
        }).then(function (r) {
          if (r.ok) {
            Gem.ui.stageText('Reading the reply');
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
    }).then(function (x) { clearTimeout(tm); return x; }, function (e) {
      clearTimeout(tm);
      if (e && (e.name === 'AbortError' || e.message === 'Cancelled')) throw new Error(timedOut ? 'Timed out after 90 seconds' : 'Cancelled');
      throw e;
    });
  };

  // ---------- one progress bar for every AI action on every page ----------
  var ui = { el: null, fill: null, txt: null, state: '', t0: 0, tb: 0, total: 0, done: 0, batch: 0, label: '', stage: '', timer: null, hideT: null };
  Gem.ui = ui;
  function ensure() {
    if (ui.el) return true;
    var el = document.getElementById('prog'); if (!el) return false;
    el.className = ''; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    el.innerHTML = '<div class="pl"><span class="pt"></span><button class="px" type="button" aria-label="Cancel" title="Cancel">\u2715</button></div><div class="track"><i></i></div>';
    ui.txt = el.querySelector('.pt'); ui.fill = el.querySelector('.track i');
    el.querySelector('.px').addEventListener('click', function () { if (ui.state === 'run') (ui.onCancel || Gem.abort)(); else ui.hide(); });
    ui.el = el; return true;
  }
  function stopTimer() { if (ui.timer) { clearInterval(ui.timer); ui.timer = null; } if (ui.hideT) { clearTimeout(ui.hideT); ui.hideT = null; } }
  function paint() {
    if (!ui.el || ui.state !== 'run') return;
    var now = Date.now(), sec = (now - ui.t0) / 1000, pct;
    if (ui.total) {
      var share = Math.min(ui.batch, ui.total - ui.done) / ui.total;
      pct = ui.done / ui.total + share * 0.9 * (1 - Math.exp(-((now - ui.tb) / 1000) / 6));
    } else pct = 0.9 * (1 - Math.exp(-sec / 8));
    pct = Math.max(Math.min(pct, 0.97), ui.last || 0); ui.last = pct;
    ui.fill.style.width = Math.round(pct * 100) + '%';
    ui.txt.textContent = ui.label + (ui.total ? ' ' + ui.done + ' / ' + ui.total : '') + (ui.stage ? ' \u00b7 ' + ui.stage : '') + ' \u00b7 ' + Math.floor(sec) + 's';
  }
  ui.running = function () { return ui.state === 'run'; };
  ui.start = function (label, opts) {
    if (!ensure()) return; opts = opts || {}; stopTimer();
    ui.onCancel = opts.onCancel || null; ui.state = 'run'; ui.label = label; ui.total = opts.total || 0; ui.done = opts.done || 0; ui.batch = opts.batch || 0; ui.stage = '';
    ui.t0 = ui.tb = Date.now(); ui.last = 0; ui.el.className = ''; ui.el.hidden = false;
    ui.timer = setInterval(paint, 250); paint();
  };
  ui.set = function (done, total, batch) { if (ui.state !== 'run') return; if (done !== ui.done) ui.tb = Date.now(); ui.done = done; ui.total = total; ui.batch = batch || 0; paint(); };
  ui.stageText = function (t) { ui.stage = t; paint(); };
  ui.finish = function (msg) {
    if (!ensure() || ui.state !== 'run') return; stopTimer(); ui.state = 'ok'; ui.el.className = 'ok';
    ui.fill.style.width = '100%'; ui.txt.textContent = '\u2713 ' + msg;
    ui.hideT = setTimeout(function () { if (ui.state === 'ok') ui.hide(); }, 2500);
  };
  ui.fail = function (msg) {
    if (!ensure()) return; stopTimer(); ui.state = 'err'; ui.el.className = 'err'; ui.el.hidden = false; ui.txt.textContent = msg;
  };
  ui.hide = function () { stopTimer(); ui.state = ''; if (ui.el) { ui.el.hidden = true; ui.el.className = ''; } };

  g.Gem = Gem;
})(window);
