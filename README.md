# Arabic readiness

Score any web page's Arabic and RTL readiness from its HTML and CSS. Ten checks, a score out of 100, and the exact declarations that cost you the points. No browser, no signup, no API key.

- Live checker: <https://arabic-readiness.vercel.app/check>
- Published board (30 Gulf brands, same tool, same rules): <https://arabic-readiness.vercel.app/check#board>

Most Arabic checkers are translation checkers. They tell you whether the words are Arabic. This one looks at the product underneath the words: whether the page can actually mirror, whether prices survive inside an Arabic sentence, whether the font can render Arabic at all.

## Why it matters

A page can be fully translated and still feel broken in Arabic:

- **Everything is pinned to the left.** `margin-left`, `left`, `text-align: right` written against a physical edge do not flip. The page does not mirror, it leans.
- **Prices and phone numbers reorder.** Arabic reads right to left, digits read left to right. Without isolation, `$1,299` and `+966 50 123 4567` come out backwards or split across lines.
- **Arrows point backwards.** "Next" still points right; breadcrumbs walk people the wrong way through the product.
- **The font has no Arabic in it.** Latin text keeps the brand face, Arabic silently falls back to whatever the device has, and the page looks like two different products.

## What it measures

Ten checks, weighted to 100. Everything is read from the served HTML and CSS, so it runs in about a second and needs no browser.

| Check | Weight | Fails when |
| --- | --- | --- |
| Reading direction is declared | 16 | `<html>` is hard-coded `dir="ltr"`, or has no `dir` at all |
| The layout is written direction-aware | 24 | Physical `left`/`right` declarations outnumber `start`/`end` ones |
| The font stack can render Arabic | 16 | No Arabic-capable family anywhere in the CSS |
| Text is aligned to the reading start | 8 | `text-align: left/right` instead of `start`/`end` |
| Arabic is not letter-spaced | 8 | Non-zero `letter-spacing` with nothing scoped away from Arabic |
| Numbers and mixed text are isolated | 8 | No `<bdi>`, `dir="ltr"` spans or bidi controls around prices and phones |
| The document says it is Arabic | 6 | No `lang="ar"` on the document |
| The markup has RTL-aware rules | 6 | No `rtl:` variant or `[dir="rtl"]` hook anywhere |
| Directional icons have a mirroring rule | 4 | No `scaleX(-1)` or RTL variant for chevrons and arrows |
| Search engines are told an Arabic version exists | 4 | No `hreflang="ar"` alternate |

The weights are opinionated on purpose. Layout mirroring is worth more than an icon rule because a page that leans is unusable, and a chevron pointing the wrong way is a wart.

## What it does not measure

Source-only scoring has a hard ceiling, and it is worth saying where it sits:

- **The rendered RTL layout.** Whether the page actually holds together at 320px in Arabic needs a real browser.
- **Text growth.** Arabic labels are shorter horizontally and taller vertically; clipped buttons only show up when rendered.
- **Computed direction per element**, after JavaScript and CSS cascade.
- **Numbers as painted**, after the browser's own bidi algorithm has run.
- **Real icon mirroring**, as opposed to the rule that is supposed to cause it.
- **Single-page apps that render entirely in JavaScript.** The fetch sees an empty shell and says so instead of guessing.

The live site runs a full audit that opens the page in a real browser and measures those. This repository is the source half of that pair.

## Run it locally

No dependencies. Node 18 or newer (it uses the built-in `fetch`).

```bash
git clone https://github.com/arabicreadiness/arabic-readiness.git
cd arabic-readiness
node server.js
# open http://localhost:3000
```

`server.js` serves the page and the API from plain Node, so there is nothing to install.

## API

```
GET /api/check?url=https://example.com
```

```json
{
  "url": "https://example.com/",
  "score": 65,
  "verdict": { "label": "Nearly there", "line": "..." },
  "checks": [
    {
      "id": "dir",
      "name": "Reading direction is declared",
      "weight": 16,
      "points": 0,
      "status": "fail",
      "finding": "The <html> tag is fixed at dir=\"ltr\".",
      "fix": "Drive dir from the active locale."
    }
  ],
  "stats": { "physical": 5228, "logical": 210, "ratio": 4 }
}
```

`status` is `pass`, `warn`, `fail` or `na`. The handler refuses private IPs, non-HTTP protocols and credential-bearing URLs, caps the page at 2.5 MB and each stylesheet at 900 KB, and rate-limits per IP.

## Badge

```
[![Arabic readiness 79/100](https://arabic-readiness.vercel.app/api/badge?url=example.com)](https://arabic-readiness.vercel.app/check)
```

```
GET /api/badge?url=example.com
```

Returns an SVG. Domains already on the published board answer instantly from `leaderboard.json`; anything else runs a live check with a short leash and shows `n/a` rather than a broken image if the site cannot be reached. Wrap the image in a link back to the board, as above: an SVG cannot carry a link on its own.

Add `&label=` to change the left-hand text.

## Contributing

Useful pull requests, in rough order of value:

- **More Arabic-capable families** in `ARABIC_FONTS` in `engine.js`. If a stack names a face that ships Arabic glyphs and the engine misses it, that is a real false negative.
- **Better heuristics for one check**, with a page that demonstrates the miss.
- **Translations of this README.** Arabic first.

Please include the URL you tested against and the score before and after.

## License

MIT. See [LICENSE](LICENSE).

---

Built and maintained by the studio behind the Arabic & RTL launch service at <https://arabic-readiness.vercel.app>. The checker is free and stays free; the paid work is the fix, not the diagnosis.

## Repository layout

This is the source of the live site at <https://arabic-readiness.vercel.app>. There is no build step: Vercel serves these files as they are and runs `api/check.js` as a serverless function.

- `index.html` - the landing page
- `check/index.html` - the checker page
- `api/check.js` - the only serverless function; the scoring engine is inlined in this file
- `leaderboard.json` - the published board
- `reports/` - the published audit pages, one HTML file per site
- `demo/broken.html`, `demo/fixed.html` - the before/after demo
- `assets/` - images used by the pages
- `sitemap.xml`, `robots.txt`, `sample-audit.html`

`README.md`, `LICENSE`, `.gitignore` and `.vercelignore` stay out of the deployment (see `.vercelignore`).

Deploying: push to `main`. Vercel builds and promotes the commit.

## Licence

MIT. See `LICENSE`.
