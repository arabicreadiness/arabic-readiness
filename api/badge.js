// GET /api/badge?url=example.com
// Returns a small SVG badge showing the Arabic readiness score of a page.
// The badge is meant to be wrapped in a link back to the board:
//   [![Arabic readiness 79/100](https://arabic-readiness.vercel.app/api/badge?url=example.com)](https://arabic-readiness.vercel.app/check)
//
// Scores come from leaderboard.json when the domain is already on the published
// board (instant, no fetch). Anything else runs the same live check as /api/check.

const { check } = require('./check.js');
const board = require('../leaderboard.json');

const COLORS = {
  good: '#0b6b5f',
  fair: '#a15c00',
  poor: '#b42318',
  none: '#6b7684'
};

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function textWidth(s) {
  return Math.round(String(s).length * 6.2 + 10);
}

function svg(label, value, color) {
  const lw = textWidth(label);
  const vw = textWidth(value);
  const w = lw + vw;
  const mid = 14;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="20" role="img" aria-label="' + esc(label) + ': ' + esc(value) + '">' +
    '<title>' + esc(label) + ': ' + esc(value) + '</title>' +
    '<linearGradient id="g" x2="0" y2="100%">' +
      '<stop offset="0" stop-color="#fff" stop-opacity=".18"/>' +
      '<stop offset="1" stop-opacity=".12"/>' +
    '</linearGradient>' +
    '<clipPath id="r"><rect width="' + w + '" height="20" rx="3" fill="#fff"/></clipPath>' +
    '<g clip-path="url(#r)">' +
      '<rect width="' + lw + '" height="20" fill="#4a5260"/>' +
      '<rect x="' + lw + '" width="' + vw + '" height="20" fill="' + color + '"/>' +
      '<rect width="' + w + '" height="20" fill="url(#g)"/>' +
    '</g>' +
    '<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">' +
      '<text x="' + (lw / 2) + '" y="' + mid + '" fill="#010101" fill-opacity=".3">' + esc(label) + '</text>' +
      '<text x="' + (lw / 2) + '" y="' + (mid - 1) + '">' + esc(label) + '</text>' +
      '<text x="' + (lw + vw / 2) + '" y="' + mid + '" fill="#010101" fill-opacity=".3">' + esc(value) + '</text>' +
      '<text x="' + (lw + vw / 2) + '" y="' + (mid - 1) + '">' + esc(value) + '</text>' +
    '</g>' +
  '</svg>';
}

function colorFor(score) {
  if (score >= 80) return COLORS.good;
  if (score >= 60) return COLORS.fair;
  return COLORS.poor;
}

function hostOf(raw) {
  let v = String(raw || '').trim();
  if (!v) return '';
  if (!/^[a-z]+:\/\//i.test(v)) v = 'https://' + v;
  try {
    return new URL(v).hostname.toLowerCase().replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

function boardScore(host) {
  if (!host) return null;
  for (const row of board) {
    const d = String(row.domain || '').toLowerCase();
    if (!d) continue;
    if (host === d || host.endsWith('.' + d)) return row.score;
  }
  return null;
}

// The badge is embedded in READMEs, so it has to answer fast. A live check gets
// a shorter leash than the JSON API: past it, the badge says n/a instead of
// leaving a broken image in someone's repository.
const LIVE_BUDGET_MS = 6500;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(function (_, reject) { setTimeout(function () { reject(new Error('timeout')); }, ms); })
  ]);
}

module.exports = async function handler(req, res) {
  const q = new URL(req.url, 'http://x');
  const target = (q.searchParams.get('url') || q.searchParams.get('domain') || '').trim();
  const label = (q.searchParams.get('label') || 'Arabic ready').slice(0, 24);

  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('content-type', 'image/svg+xml; charset=utf-8');
  res.setHeader('cache-control', 'public, max-age=600, s-maxage=86400, stale-while-revalidate=604800');

  if (!target) {
    res.statusCode = 400;
    return res.end(svg(label, 'paste a url', COLORS.none));
  }

  const host = hostOf(target);
  const known = boardScore(host);
  if (known !== null) {
    res.statusCode = 200;
    return res.end(svg(label, known + '/100', colorFor(known)));
  }

  try {
    const out = await withTimeout(check(target), LIVE_BUDGET_MS);
    if (out && typeof out.score === 'number') {
      res.statusCode = 200;
      return res.end(svg(label, out.score + '/100', colorFor(out.score)));
    }
    res.statusCode = 200;
    return res.end(svg(label, 'n/a', COLORS.none));
  } catch (e) {
    res.statusCode = 200;
    return res.end(svg(label, 'n/a', COLORS.none));
  }
};

module.exports.svg = svg;
module.exports.hostOf = hostOf;
module.exports.boardScore = boardScore;
