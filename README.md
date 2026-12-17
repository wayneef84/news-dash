# News Dash

Left, center and right news in one place, grouped by story, with charts. Static PWA on GitHub Pages. A GitHub Action refreshes the data hourly. No server, no Mac involved.

## How it works

```
GitHub Action (hourly) -> scripts/refresh.mjs
  fetch RSS from feeds.json
  tag NEW items with Gemini Flash-Lite (free tier) or Claude (topic, tone, entities, story slug)
  write docs/data/news.json (last 72h) and docs/data/history.json (daily counts, 60 days)
  commit to main
GitHub Pages serves docs/ -> the PWA reads the JSON
```

Every viewer sees the same JSON. Views (Stories, Latest, Charts) are just renderers over it.

## Setup

1. Get a free key at https://aistudio.google.com/apikey. Repo Settings > Secrets and variables > Actions > add `GEMINI_API_KEY`. (`ANTHROPIC_API_KEY` also works, paid. Gemini wins if both are set.)
2. Settings > Pages > Deploy from branch `main`, folder `/docs`.
3. Actions tab > refresh-news > Run workflow (first run).
4. On a phone, open the Pages URL and Add to Home Screen.

Without the key the script still runs with keyword topic tags. Stories and the tone chart need the key.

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
