// Fetch 3 months of daily closes per symbol from Yahoo's public chart endpoint -> docs/data/quotes.json
// Unofficial endpoint: if a symbol fails we keep its previous data so the page never goes blank.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const OUT = new URL('docs/data/quotes.json', ROOT);
const readJson = async (u, d) => { try { return JSON.parse(await readFile(u, 'utf8')); } catch { return d; } };

const { symbols } = await readJson(new URL('stocks.json', ROOT), { symbols: [] });
const prev = await readJson(OUT, { symbols: {} });
const out = {};
let ok = 0, failed = 0;

async function one(x) {
  try {
    const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(x.s) + '?range=3mo&interval=1d',
      { headers: { 'user-agent': 'Mozilla/5.0 (compatible; news-dash)' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const r = (await res.json()).chart.result[0];
    const close = r.indicators.quote[0].close;
    const d = [], c = [];
    r.timestamp.forEach((t, i) => {
      if (close[i] == null) return;
      d.push(new Date(t * 1000).toISOString().slice(0, 10));
      c.push(Math.round(close[i] * 100) / 100);
    });
    if (c.length < 6) throw new Error('too few points');
    out[x.s] = { n: x.n, sec: x.sec, d, c };
    ok++;
  } catch (e) {
    console.warn('quote failed:', x.s, e.message);
    if (prev.symbols[x.s]) out[x.s] = prev.symbols[x.s];
    failed++;
  }
}

// small pool so we stay polite
const queue = [...symbols];
await Promise.all(Array.from({ length: 5 }, async () => { while (queue.length) await one(queue.shift()); }));

if (!ok) { console.warn('no quotes fetched, keeping previous file'); process.exit(0); }
await mkdir(new URL('docs/data/', ROOT), { recursive: true });
await writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), symbols: out }));
console.log('quotes ok', ok, 'failed', failed);
