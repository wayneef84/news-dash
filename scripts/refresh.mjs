// Fetch RSS feeds, tag new items with Claude (or a keyword fallback), write docs/data/*.json.
// Node 18+, no dependencies. Run by .github/workflows/refresh.yml, or locally: node scripts/refresh.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const ROOT = new URL('../', import.meta.url);
const DATA = new URL('docs/data/', ROOT);
// Provider: GEMINI_API_KEY (free tier) wins, else ANTHROPIC_API_KEY, else keyword fallback.
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const KEY = GEMINI_KEY || ANTHROPIC_KEY;
let MODEL = process.env.NEWS_MODEL || (GEMINI_KEY ? '' : 'claude-haiku-5-5');
const KEEP_HOURS = 48;
const PER_FEED = 20;
const CHUNK = 100;
const TOPICS = ['politics', 'world', 'economy', 'business', 'tech', 'science', 'health', 'climate', 'crime', 'sports', 'culture', 'other'];

const readJson = async (url, fallback) => {
  try { return JSON.parse(await readFile(url, 'utf8')); } catch { return fallback; }
};

// ---------- RSS parsing (regex, good enough for well-formed feeds) ----------
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': ' ' };
const clean = (s) => {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = s.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (m) => ENT[m]);
  s = s.replace(/<[^>]*>/g, ' ');            // strip tags (also after un-escaping)
  s = s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
  return s.replace(/\s+/g, ' ').trim();
};
const trimWords = (t, n) => {
  if (t.length <= n) return t;
  const cut = t.lastIndexOf(' ', n);
  return t.slice(0, cut > n * 0.6 ? cut : n).replace(/[\s,;:\-\u2013\u2014]+$/, '') + '\u2026';
};
const tag = (block, names) => {
  for (const n of names) {
    const m = block.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>', 'i'));
    if (m) return m[1];
  }
  return '';
};
function parseFeed(xml) {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  return blocks.map((b) => {
    let link = clean(tag(b, ['link']));
    if (!link) { const h = b.match(/<link[^>]*href=["']([^"']+)["']/i); link = h ? h[1] : ''; }
    const date = new Date(clean(tag(b, ['pubDate', 'published', 'updated', 'dc:date'])));
    return {
      title: clean(tag(b, ['title'])),
      link,
      snippet: trimWords(clean(tag(b, ['description', 'summary', 'content:encoded'])), 300),
      published: isNaN(date) ? null : date.toISOString(),
    };
  }).filter((i) => i.title && /^https?:\/\//.test(i.link));
}

async function fetchFeed(f) {
  try {
    const res = await fetch(f.url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; news-dash)' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const items = parseFeed(await res.text()).slice(0, PER_FEED);
    return items.map((i) => ({ ...i, source: f.id, lean: f.lean }));
  } catch (e) {
    console.warn('feed failed:', f.id, e.message);
    return [];
  }
}

// ---------- tagging ----------
const KW = {
  politics: /\b(trump|biden|congress|senate|house|election|vote|democrat|republican|gop|white house|governor|court|supreme)\b/i,
  world: /\b(ukraine|russia|china|gaza|israel|iran|nato|un |eu |war|minister|president)\b/i,
  economy: /\b(inflation|fed |interest rate|jobs|unemployment|gdp|tariff|economy|recession|prices)\b/i,
  business: /\b(stock|shares|earnings|ceo|merger|company|market|ipo)\b/i,
  tech: /\b(ai|apple|google|microsoft|meta|openai|software|chip|cyber|tech)\b/i,
  science: /\b(nasa|space|study|researchers|scientists|fossil|species)\b/i,
  health: /\b(health|disease|virus|vaccine|hospital|fda|cancer|medicare)\b/i,
  climate: /\b(climate|storm|hurricane|wildfire|flood|emissions|heat wave)\b/i,
  crime: /\b(police|shooting|arrest|murder|trial|charged|prison|fbi)\b/i,
  sports: /\b(nfl|nba|mlb|nhl|soccer|game|season|coach|playoff|olympic)\b/i,
  culture: /\b(film|movie|music|album|celebrity|tv|book|festival|oscar)\b/i,
};
const fallbackTag = (i) => ({
  topic: Object.keys(KW).find((k) => KW[k].test(i.title)) || 'other',
  sentiment: 0, entities: [], story: null,
});

async function callClaude(prompt) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 16000, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error('API ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const body = await res.json();
  return (body.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

const GBASE = 'https://generativelanguage.googleapis.com/v1beta/';
async function pickGeminiModel() {
  const res = await fetch(GBASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': GEMINI_KEY }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('Gemini list ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const names = ((await res.json()).models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /flash-lite/i.test(m.name) && !/preview|exp|image|tts|live/i.test(m.name))
    .map((m) => m.name.replace(/^models\//, ''));
  // highest version number first (3.5 before 3.1 before 2.5)
  names.sort((a, b) => parseFloat((b.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]) - parseFloat((a.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]));
  if (!names.length) throw new Error('no flash-lite model available to this key');
  return names[0];
}
async function callGemini(prompt) {
  if (!MODEL) { MODEL = await pickGeminiModel(); console.log('using Gemini model', MODEL); }
  const res = await fetch(GBASE + 'models/' + MODEL + ':generateContent', {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error('Gemini ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const body = await res.json();
  return ((body.candidates && body.candidates[0] && body.candidates[0].content.parts) || []).map((p) => p.text || '').join('');
}

async function claudeTag(items, knownStories) {
  const list = items.map((i, n) => n + '. [' + i.source + '] ' + i.title).join('\n');
  const prompt =
    'Tag each news headline. Return ONLY a JSON array, one object per headline: ' +
    '{"i":number,"topic":one of ' + JSON.stringify(TOPICS) + ',"sentiment":number from -1 (very negative event) to 1 (very positive),' +
    '"entities":up to 3 main people/orgs/places,"story":kebab-case slug of at most 5 words naming the specific event or null}.\n' +
    'Headlines about the same event from different outlets MUST get the identical story slug. ' +
    'Reuse a slug from this list when the event matches: ' + JSON.stringify(knownStories.slice(0, 80)) + '\n' +
    'Sentiment is the tone of the underlying event, not the outlet\'s opinion. Use null story for one-off items.\n\nHEADLINES:\n' + list;
  const text = GEMINI_KEY ? await callGemini(prompt) : await callClaude(prompt);
  const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
  const out = new Map();
  for (const t of arr) if (Number.isInteger(t.i) && items[t.i]) out.set(t.i, t);
  return out;
}

const slug = (s) => (typeof s === 'string' ? s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) : null) || null;
const clamp = (n) => Math.max(-1, Math.min(1, Number(n) || 0));

async function tagAll(fresh, prev) {
  const known = [...new Set(prev.map((p) => p.story).filter(Boolean))];
  for (let s = 0; s < fresh.length; s += CHUNK) {
    const chunk = fresh.slice(s, s + CHUNK);
    let tags = new Map();
    if (KEY) {
      try { tags = await claudeTag(chunk, known); }
      catch (e) { console.warn('LLM tagging failed, using fallback:', e.message); }
    }
    chunk.forEach((item, n) => {
      const t = tags.get(n);
      const base = fallbackTag(item);
      if (t) {
        item.topic = TOPICS.includes(t.topic) ? t.topic : base.topic;
        item.sentiment = clamp(t.sentiment);
        item.entities = Array.isArray(t.entities) ? t.entities.slice(0, 3).map(String) : [];
        item.story = slug(t.story);
        item.tagged = true;
      } else Object.assign(item, base, { tagged: false });
      if (item.story && !known.includes(item.story)) known.push(item.story);
    });
  }
}

// ---------- main ----------
const { feeds } = await readJson(new URL('feeds.json', ROOT), { feeds: [] });
const prevDoc = await readJson(new URL('news.json', DATA), { items: [] });
const history = await readJson(new URL('history.json', DATA), { days: {} });
const prevById = new Map(prevDoc.items.map((i) => [i.id, i]));
const cutoff = Date.now() - KEEP_HOURS * 3600e3;

const fetched = (await Promise.all(feeds.map(fetchFeed))).flat();
const fresh = [];
const seen = new Set();
for (const i of fetched) {
  i.id = createHash('sha1').update(i.link).digest('hex').slice(0, 12);
  if (seen.has(i.id)) continue;
  seen.add(i.id);
  i.published = i.published || new Date().toISOString();
  if (Date.parse(i.published) < cutoff || Date.parse(i.published) > Date.now() + 3600e3) continue;
  if (!prevById.has(i.id)) fresh.push(i);
}

await tagAll(fresh, prevDoc.items);

// retry untagged leftovers from earlier runs when a key is available
const retry = KEY ? prevDoc.items.filter((i) => i.tagged === false && Date.parse(i.published) > cutoff).slice(0, CHUNK) : [];
if (retry.length) {
  try {
    const t = await claudeTag(retry, [...new Set(prevDoc.items.map((p) => p.story).filter(Boolean))]);
    retry.forEach((item, n) => {
      const x = t.get(n); if (!x) return;
      if (TOPICS.includes(x.topic)) item.topic = x.topic;
      item.sentiment = clamp(x.sentiment); item.entities = Array.isArray(x.entities) ? x.entities.slice(0, 3).map(String) : [];
      item.story = slug(x.story); item.tagged = true;
    });
  } catch (e) { console.warn('retry failed:', e.message); }
}

// keep previous items still inside the window, add fresh, newest first
const items = [...prevDoc.items.filter((i) => Date.parse(i.published) > cutoff), ...fresh]
  .sort((a, b) => Date.parse(b.published) - Date.parse(a.published));

// history: count each item exactly once, when it first appears
for (const i of fresh) {
  const day = i.published.slice(0, 10);
  const d = (history.days[day] = history.days[day] || {});
  const t = (d[i.topic] = d[i.topic] || { left: 0, center: 0, right: 0, tone: 0 });
  t[i.lean] += 1; t.tone = Math.round((t.tone + i.sentiment) * 100) / 100;
}
for (const day of Object.keys(history.days).sort().slice(0, -60)) delete history.days[day]; // keep 60 days

await mkdir(DATA, { recursive: true });
const out = { updated: new Date().toISOString(), model: items.some((i) => i.tagged) ? (MODEL || null) : null, topics: TOPICS, sources: feeds.map(({ id, name, lean, paywall }) => ({ id, name, lean, paywall: paywall || 'no' })), items };
await writeFile(new URL('news.json', DATA), JSON.stringify(out));
await writeFile(new URL('history.json', DATA), JSON.stringify(history));
console.log('fetched', fetched.length, 'new', fresh.length, 'kept', items.length, KEY ? 'llm' : 'fallback-tags');
