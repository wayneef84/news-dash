(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var store = Gem.store;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var STATUS = ['saved', 'applied', 'interview', 'offer', 'rejected', 'passed'];
  var S = { view: 'score', jobs: [], cur: null, openId: null, busy: false, sort: 'score', fstat: null };

  // same display prefs as the other pages
  try {
    var P = JSON.parse(store('nd_prefs') || '{}'), root = document.documentElement;
    root.style.fontSize = { s: '14px', m: '16px', l: '19px' }[P.size] || '16px';
    if (P.theme && P.theme !== 'auto') root.setAttribute('data-theme', P.theme);
  } catch (e) {}

  function loadJobs() { try { return JSON.parse(store('nd_jobs') || '[]'); } catch (e) { return []; } }
  function saveJobs() { store('nd_jobs', JSON.stringify(S.jobs)); $('count').textContent = S.jobs.length ? S.jobs.length + ' saved' : ''; }
  function find(id) { for (var i = 0; i < S.jobs.length; i++) if (S.jobs[i].id === id) return S.jobs[i]; return null; }
  function indet(text) { if (text) Gem.ui.start(text.replace(/\u2026$/, '')); else Gem.ui.hide(); }
  function showErr(m) { $('err').hidden = !m; $('err').textContent = m || ''; }
  function arr(v, n, len) { return (Array.isArray(v) ? v : []).slice(0, n).map(function (x) { return String(x == null ? '' : x).slice(0, len || 300); }).filter(Boolean); }

  // ---------- privacy: strip contact details before anything leaves the device ----------
  function redact(t) {
    return t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
      .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g, '[phone]')
      .replace(/https?:\/\/\S+|www\.\S+|linkedin\.com\/\S+/gi, '[link]');
  }
  function resumeText() {
    var t = store('nd_resume') || '';
    return store('nd_redact') === '0' ? t : redact(t);
  }
  // Wayne's writing style for anything drafted in his voice
  function styleClean(t) {
    return String(t).replace(/\*\*|__/g, '').replace(/\s*\u2014\s*/g, ', ').replace(/\s*;\s*/g, '. ').replace(/\.\s+([a-z])/g, function (m, c) { return '. ' + c.toUpperCase(); });
  }
  function parseObj(text) {
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b < 0) throw new Error('The model did not return usable JSON. Try again.');
    return JSON.parse(text.slice(a, b + 1));
  }

  // ---------- scoring ----------
  function scoreFit() {
    var key = store('nd_key'), resume = resumeText(), posting = $('jpost').value.trim();
    showErr('');
    if (!key) return showErr('Add your Gemini key first. Open News, tap the gear and paste it.');
    if (resume.length < 200) { $('resdet').open = true; return showErr('Paste and save your resume first.'); }
    if (posting.length < 200) return showErr('Paste the whole job posting, not just the title.');
    if (S.busy) return;
    S.busy = true; indet('Scoring your fit\u2026');
    var prompt = 'You are a careful, honest career coach. Compare the JOB POSTING with the RESUME. Use only facts that appear in the resume. ' +
      'Never invent experience, tools, employers, numbers or dates. Be strict: 50 means a partial fit, 80 or more means a strong fit.\n' +
      'Return ONLY JSON: {"title":string,"company":string,"score":integer 0 to 100,"verdict":string of one sentence,"level_fit":"under" or "match" or "over",' +
      '"strengths":[3 to 5 strings, each tied to evidence in the resume],"gaps":[up to 5 real requirements the resume does not show],' +
      '"keywords":[up to 8 posting keywords missing or weak in the resume],' +
      '"tweaks":[up to 5 objects {"section":string,"change":string on how to reword or reorder EXISTING experience to match the posting, with no new claims}],' +
      '"questions":[up to 4 sharp questions to ask the recruiter],"flags":[up to 3 red flags or unclear points in the posting, empty if none]}.\n\n' +
      'RESUME:\n' + resume.slice(0, 12000) + '\n\nJOB POSTING:\n' + posting.slice(0, 9000);
    Gem.call(key, prompt, 0.2).then(function (g) {
      var o = parseObj(g.text), sc = Math.round(Number(o.score));
      if (!isFinite(sc)) throw new Error('No score came back. Try again.');
      var j = {
        id: Date.now().toString(36), at: new Date().toISOString(), model: g.model,
        title: String(o.title || $('jti').value || 'Untitled role').slice(0, 120), company: String(o.company || $('jco').value || '').slice(0, 80),
        score: Math.max(0, Math.min(100, sc)), verdict: String(o.verdict || '').slice(0, 300),
        level: ['under', 'match', 'over'].indexOf(o.level_fit) !== -1 ? o.level_fit : '',
        strengths: arr(o.strengths, 5), gaps: arr(o.gaps, 5), keywords: arr(o.keywords, 8, 60),
        tweaks: (Array.isArray(o.tweaks) ? o.tweaks : []).slice(0, 5).map(function (t) { return { section: String((t && t.section) || '').slice(0, 80), change: String((t && t.change) || '').slice(0, 400) }; }),
        questions: arr(o.questions, 4), flags: arr(o.flags, 3), status: 'saved', notes: '', letter: '', posting: posting.slice(0, 6000)
      };
      S.jobs.unshift(j); S.jobs = S.jobs.slice(0, 100); saveJobs();
      S.cur = j.id; S.busy = false; Gem.ui.finish('Scored'); render();
      $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (e) { S.busy = false; Gem.ui.fail(e.message === 'Cancelled' ? 'Cancelled' : 'Scoring failed'); if (e.message !== 'Cancelled') showErr('Could not score this job: ' + e.message); });
  }

  function makeLetter(id) {
    var j = find(id), key = store('nd_key');
    if (!j || !key || S.busy) return;
    S.busy = true; S.openId = id; showErr(''); indet('Drafting a cover letter\u2026');
    var prompt = 'Write a short cover letter draft of under 200 words for the candidate below. Use only facts from the resume. Do not invent anything. ' +
      'Style rules: plain, direct, human tone. No semicolons. No em-dashes. No bold or markdown. No Oxford commas. No cliches or filler such as "thrilled", "passionate" or "excited to apply". ' +
      'Open with why this role fits, give two concrete examples from the resume, close simply. Sign off with the name on the resume, or "[Your name]" if none is shown.\n' +
      'Return ONLY JSON: {"letter":string}.\n\nRESUME:\n' + resumeText().slice(0, 12000) + '\n\nROLE: ' + j.title + (j.company ? ' at ' + j.company : '') +
      '\nSTRENGTHS TO USE: ' + j.strengths.join(' | ') + '\n\nJOB POSTING:\n' + (j.posting || '');
    Gem.call(key, prompt, 0.5).then(function (g) {
      var o = parseObj(g.text);
      j.letter = styleClean(o.letter || ''); if (!j.letter) throw new Error('Empty letter. Try again.');
      saveJobs(); S.busy = false; Gem.ui.finish('Letter ready'); render();
    }).catch(function (e) { S.busy = false; Gem.ui.fail(e.message === 'Cancelled' ? 'Cancelled' : 'Letter failed'); if (e.message !== 'Cancelled') showErr('Could not draft the letter: ' + e.message); });
  }

  // ---------- drawing ----------
  function list(items) { return items.length ? '<ul>' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<p class="muted">None</p>'; }
  function detail(j) {
    var h = '<div class="sec">';
    h += '<h3>Strengths</h3>' + list(j.strengths);
    h += '<h3>Gaps</h3>' + list(j.gaps);
    if (j.keywords.length) h += '<h3>Keywords to work in</h3><div class="kw">' + j.keywords.map(function (k) { return '<span class="chip">' + esc(k) + '</span>'; }).join('') + '</div>';
    if (j.tweaks.length) h += '<h3>Resume tweaks</h3><ul>' + j.tweaks.map(function (t) { return '<li><b>' + esc(t.section) + ':</b> ' + esc(t.change) + '</li>'; }).join('') + '</ul>';
    if (j.questions.length) h += '<h3>Ask the recruiter</h3>' + list(j.questions);
    if (j.flags.length) h += '<h3>Watch for</h3>' + list(j.flags);
    h += '<h3>Cover letter</h3>';
    h += j.letter ? '<div class="letter">' + esc(j.letter) + '</div><div class="two"><button data-act="copy" data-id="' + j.id + '">Copy</button><button data-act="letter" data-id="' + j.id + '">Redraft</button></div>'
      : '<button data-act="letter" data-id="' + j.id + '">Draft a cover letter</button>';
    h += '<h3>Status and notes</h3><div class="row2"><select data-status="' + j.id + '">' + STATUS.map(function (s) { return '<option' + (j.status === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select>' +
      '<button data-act="del" data-id="' + j.id + '">Delete</button></div><textarea data-notes="' + j.id + '" rows="3" placeholder="Notes">' + esc(j.notes) + '</textarea>';
    return h + '</div>';
  }
  function head(j) {
    var cls = j.score >= 75 ? 's-hi' : j.score >= 50 ? 's-mid' : 's-lo';
    return '<div class="jhead"><h2 style="margin:0">' + esc(j.title) + '</h2>' + (j.company ? '<span class="muted">' + esc(j.company) + '</span>' : '') +
      '<span class="big">' + j.score + '<span class="muted" style="font-size:.9rem">/100</span></span></div>' +
      '<div class="meter" role="img" aria-label="Fit score ' + j.score + ' of 100"><i class="' + cls + '" style="width:' + j.score + '%"></i></div>' +
      '<div class="meta">' + (j.level ? '<span class="chip">level: ' + esc(j.level) + '</span>' : '') + '<span class="chip">' + esc(j.status) + '</span></div>' +
      (j.verdict ? '<p>' + esc(j.verdict) + '</p>' : '');
  }
  var RANK = { interview: 0, offer: 1, applied: 2, saved: 3, rejected: 4, passed: 5 };
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dshort(iso) { var d = new Date(iso); return MON[d.getMonth()] + ' ' + d.getDate(); }
  function tone(sc) { return sc >= 75 ? 's-hi' : sc >= 50 ? 's-mid' : 's-lo'; }
  function summary(rows) {
    if (!S.jobs.length) return '';
    var n = rows.length, avg = n ? Math.round(rows.reduce(function (a, j) { return a + j.score; }, 0) / n) : 0, best = n ? Math.max.apply(null, rows.map(function (j) { return j.score; })) : 0;
    var by = {}; S.jobs.forEach(function (j) { by[j.status] = (by[j.status] || 0) + 1; });
    var bins = [0, 0, 0, 0, 0]; rows.forEach(function (j) { bins[Math.min(4, Math.floor(j.score / 20))]++; });
    var mx = Math.max.apply(null, bins.concat([1]));
    return '<div class="sumgrid"><div><b>' + n + '</b><span class="muted">jobs</span></div><div><b>' + avg + '</b><span class="muted">avg score</span></div><div><b>' + best + '</b><span class="muted">best</span></div></div>' +
      '<div class="dist" aria-label="Score spread">' + bins.map(function (v, i) { return '<i title="' + (i * 20) + '-' + (i * 20 + 19) + ': ' + v + '" style="height:' + Math.max(4, v / mx * 100) + '%"></i>'; }).join('') + '</div>' +
      '<div class="distlbl"><span>0</span><span>score spread</span><span>100</span></div>' +
      '<div class="meta" style="margin-top:8px">' + STATUS.filter(function (s) { return by[s]; }).map(function (s) { return '<span class="chip">' + s + ' ' + by[s] + '</span>'; }).join('') + '</div>';
  }
  function renderFilters() {
    var on = S.view === 'track';
    $('fbtn').hidden = !on; $('fbtn').classList.toggle('on', on && !!S.fstat);
    $('filters').innerHTML = on && S.fstat ? '<button class="fchip" data-clear="1">' + esc(S.fstat) + ' \u2715</button>' : '';
    $('filters').hidden = !$('filters').innerHTML;
  }
  function renderFMenu() {
    var cnt = {}; S.jobs.forEach(function (j) { cnt[j.status] = (cnt[j.status] || 0) + 1; });
    $('fmenu').innerHTML = '<button data-status="" class="' + (!S.fstat ? 'on' : '') + '">All</button>' + STATUS.map(function (s) {
      return '<button data-status="' + s + '" class="' + (S.fstat === s ? 'on' : '') + '">' + s + ' ' + (cnt[s] || 0) + '</button>';
    }).join('');
  }
  function render() {
    var cur = S.cur && find(S.cur);
    $('result').innerHTML = cur ? '<div class="card">' + head(cur) + detail(cur) + '</div>' : '';
    var rows = S.jobs.filter(function (j) { return !S.fstat || j.status === S.fstat; });
    rows.sort(function (a, b) {
      if (S.sort === 'score') return b.score - a.score || (a.at < b.at ? 1 : -1);
      if (S.sort === 'status') return (RANK[a.status] - RANK[b.status]) || b.score - a.score;
      return a.at < b.at ? 1 : -1;
    });
    $('jsummary').hidden = !S.jobs.length; $('jsummary').innerHTML = summary(rows);
    $('sortseg').hidden = !S.jobs.length;
    $('sortseg').innerHTML = [['score', 'Best match'], ['date', 'Newest'], ['status', 'Status']].map(function (o) {
      return '<button data-sort="' + o[0] + '" class="' + (S.sort === o[0] ? 'on' : '') + '">' + o[1] + '</button>';
    }).join('');
    $('joblist').innerHTML = rows.length ? rows.map(function (j) {
      return '<details class="card"' + (S.openId === j.id ? ' open' : '') + '><summary><span class="jrow"><span class="sbadge ' + tone(j.score) + '">' + j.score + '</span>' +
        '<span class="jt">' + esc(j.title) + '<small>' + (j.company ? esc(j.company) + ' \u00b7 ' : '') + dshort(j.at) + '</small></span><span class="chip">' + esc(j.status) + '</span></span></summary>' +
        head(j) + detail(j) + '</details>';
    }).join('') : '<p class="empty">' + (S.jobs.length ? 'No jobs with that status.' : 'Nothing tracked yet. Score a job and it is saved here.') + '</p>';
    $('v-score').hidden = S.view !== 'score'; $('v-track').hidden = S.view !== 'track';
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button[data-view]'), function (b) { b.classList.toggle('on', b.getAttribute('data-view') === S.view); });
    renderFilters();
    var has = !!store('nd_resume');
    $('ressum').textContent = has ? 'Your resume (saved, ' + store('nd_resume').split(/\s+/).length + ' words)' : 'Your resume (paste it once)';
    if (!has && !$('resume').value) $('resdet').open = true;
  }

  // ---------- resume from a file (no upload anywhere, it is read in this browser) ----------
  function readDocx(buf) {
    var dv = new DataView(buf), u8 = new Uint8Array(buf), i, eocd = -1;
    for (i = u8.length - 22; i >= 0 && i > u8.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('That is not a .docx file');
    var n = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true), k;
    for (k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true),
        elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      var name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      if (name === 'word/document.xml') {
        var start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), data = u8.subarray(start, start + csize);
        if (method === 0) return Promise.resolve(new TextDecoder().decode(data));
        if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('This browser cannot open .docx. Use a .txt file or paste instead.'));
        return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      }
      p += 46 + nlen + elen + clen;
    }
    return Promise.reject(new Error('No text found in that file'));
  }
  function docxText(xml) {
    return xml.replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, ' ').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
  }
  $('resfile').addEventListener('change', function () {
    var f = $('resfile').files[0]; if (!f) return;
    showErr('');
    var done = function (t) { $('resume').value = t.trim(); $('resdet').open = true; showErr(t.trim().length < 200 ? 'That file has very little text. Is it a scan or a PDF? Export it as .docx or .txt.' : ''); if (t.trim().length >= 200) $('ressum').textContent = 'Loaded. Review it below, then tap Save'; };
    if (/\.docx$/i.test(f.name)) f.arrayBuffer().then(readDocx).then(function (xml) { done(docxText(xml)); }).catch(function (e) { showErr(e.message); });
    else if (/\.pdf$/i.test(f.name)) showErr('PDF cannot be read here. In Drive choose File, Download, Microsoft Word (.docx) and pick that.');
    else f.text().then(done).catch(function (e) { showErr(e.message); });
  });

  // ---------- events ----------
  $('tabs').addEventListener('click', function (e) { var v = e.target.getAttribute('data-view'); if (v) { S.view = v; showErr(''); render(); window.scrollTo(0, 0); } });
  $('ressave').addEventListener('click', function () {
    var t = $('resume').value.trim();
    if (t.length < 200) return showErr('That looks too short for a resume. Paste the full text.');
    showErr(''); store('nd_resume', t); $('resume').value = ''; $('resdet').open = false; render();
  });
  $('resclear').addEventListener('click', function () { store('nd_resume', null); $('resume').value = ''; render(); });
  $('redact').checked = store('nd_redact') !== '0';
  $('redact').addEventListener('change', function () { store('nd_redact', $('redact').checked ? '1' : '0'); });
  $('scorebtn').addEventListener('click', scoreFit);
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.getAttribute('data-act'), id = b.getAttribute('data-id'), j = find(id);
    if (act === 'letter') makeLetter(id);
    else if (act === 'copy' && j && navigator.clipboard) navigator.clipboard.writeText(j.letter).then(function () { b.textContent = 'Copied'; });
    else if (act === 'del' && j && confirm('Delete this job?')) { S.jobs = S.jobs.filter(function (x) { return x.id !== id; }); if (S.cur === id) S.cur = null; saveJobs(); render(); }
  });
  document.addEventListener('change', function (e) {
    var t = e.target, id = t.getAttribute && (t.getAttribute('data-status') || t.getAttribute('data-notes')), j = id && find(id);
    if (!j) return;
    if (t.hasAttribute('data-status')) j.status = t.value; else j.notes = t.value.slice(0, 2000);
    saveJobs();
  });
  $('sortseg').addEventListener('click', function (e) { var k = e.target.getAttribute('data-sort'); if (k) { S.sort = k; render(); } });
  $('filters').addEventListener('click', function (e) { if (e.target.closest('[data-clear]')) { S.fstat = null; render(); } });
  $('fbtn').addEventListener('click', function () { renderFMenu(); $('filtersheet').hidden = false; });
  $('fmenu').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { S.fstat = b.getAttribute('data-status') || null; render(); renderFMenu(); } });
  $('fclear').addEventListener('click', function () { S.fstat = null; render(); renderFMenu(); });
  $('fclose').addEventListener('click', function () { $('filtersheet').hidden = true; });
  $('filtersheet').addEventListener('click', function (e) { if (e.target === $('filtersheet')) $('filtersheet').hidden = true; });
  $('bkcopy').addEventListener('click', function () {
    var data = JSON.stringify(S.jobs);
    if (navigator.clipboard) navigator.clipboard.writeText(data).then(function () { $('bkcopy').textContent = 'Copied'; });
  });
  $('bkrestore').addEventListener('click', function () {
    var t = window.prompt('Paste a backup you copied earlier. This replaces the saved list.');
    if (!t) return;
    try { var a = JSON.parse(t); if (!Array.isArray(a)) throw new Error('not a list'); S.jobs = a.filter(function (x) { return x && x.id && x.title; }).slice(0, 100); saveJobs(); render(); }
    catch (err) { showErr('That backup could not be read.'); }
  });

  S.jobs = loadJobs(); saveJobs(); render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () {});
})();
