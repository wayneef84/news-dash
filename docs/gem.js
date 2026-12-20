// Shared Gemini helper for pages that use the key saved on this device (nd_key).
// Free-tier limits are counted per model, so we keep a short list and fall back down it.
(function (g) {
  'use strict';
  var GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
  var Gem = { onWait: null };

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
        if (Gem.onWait) Gem.onWait('Google is overloaded, retrying (' + tries + '/' + delays.length + ')\u2026');
        return new Promise(function (res) { setTimeout(res, wait); }).then(go);
      });
    }
    return go();
  }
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
  // Resolves { text, model }. Rejects with a readable message.
  Gem.call = function (key, prompt, temp) {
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
  };
  g.Gem = Gem;
})(window);
