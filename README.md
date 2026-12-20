# News Dash

Left, center and right news in one place, grouped by story, with charts. Static PWA on GitHub Pages. A GitHub Action refreshes the data every 30 minutes. No server, no Mac involved.

## How it works

```
GitHub Action (every 30 min) -> scripts/refresh.mjs
  fetch RSS from feeds.json
  tag NEW items with Gemini Flash-Lite (free tier) or Claude (topic, tone, entities, story slug)
  write docs/data/news.json (last 72h) and docs/data/history.json (daily counts, 60 days)
  commit to main
GitHub Pages serves docs/ -> the PWA reads the JSON
```

Every viewer sees the same JSON. Views (Stories, Latest, Charts) are just renderers over it.

## Setup

1. Settings > Pages > Deploy from branch `main`, folder `/docs`.
2. Open the Pages URL. Tap the gear, paste a free Gemini key (link inside, https://aistudio.google.com/apikey) and Save.
3. On a phone, Add to Home Screen.

The scheduled Action needs no secret. It collects headlines with keyword topic tags. The app tags new headlines in your browser with your key (stored in localStorage on that device only) and caches the results there. Devices without a key see keyword tags only.

Optional: set a `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` repo secret and the Action tags for everyone, so every device sees stories.

## Brief tab

Once a day (first time you open the Brief tab) your Gemini key writes a neutral briefing from the last 24h of headlines: overview, 5 to 7 stories with why it matters, how left/center/right framing differs, source links, and what to watch. It also reads the previous saved briefing and reports follow-ups on those stories. Briefings are cached in your browser (last 8 days), so follow-ups only work on a device that opened the tab on earlier days. Read aloud uses the phone's built-in voice.

## Refresh on demand

The refresh button in the news header reloads the latest published data. To pull new articles immediately, add a GitHub fine-grained token in the gear menu (this repo only, permission Actions: Read and write). The button then starts the refresh job, follows it, and reloads when the new data is published, about a minute. The token stays on that device.

## Jobs page

`jobs.html` scores a pasted job posting against your resume with your Gemini key: fit score, strengths, gaps, missing keywords, resume tweaks (reword existing experience only), recruiter questions, red flags, and an optional cover letter draft in plain style. Scored jobs go to a tracker with status and notes. The resume and tracker live only in your browser (localStorage). Never commit a resume to this public repo. Contact details are stripped before sending by default. Use the Copy backup button before clearing browser data.

## Stocks page

`stocks.html` shows about 55 large US stocks and index ETFs (list in `stocks.json`). The hourly Action fetches 3 months of daily prices from Yahoo (`scripts/quotes.mjs`, unofficial endpoint, so it can break). On your device, the same saved Gemini key picks 6 stocks from the price moves plus recent headlines, once a day, cached locally. Charts and the movers table need no key. Not financial advice.

## Local

```
node scripts/refresh.mjs          # refresh data (set GEMINI_API_KEY or ANTHROPIC_API_KEY for AI tags)
cd docs && python3 -m http.server # view at localhost:8000
```

## Notes

- Feeds and their lean placement are in `feeds.json`. The lean is a rough editorial call, change it as you see fit.
- Only headlines, short snippets and links are stored. Full text is not copied.
- Gemini model is auto-picked (newest Flash-Lite your key can use). Claude model is `claude-haiku-5-5`. Override either with `NEWS_MODEL`. Only new items are tagged, so cost stays small.
- iOS home screen icon uses the SVG. A PNG `apple-touch-icon` is a later nicety.
