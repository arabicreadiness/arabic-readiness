// GET /api/check?url=https://example.com
// Fetches a page and its stylesheets, scores Arabic readiness from the source.
const dns = require('dns').promises;
const net = require('net');
const {analyze, extractCss} = require('../engine.js');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36 ArabicReadiness/1.0 (+https://arabic-readiness.vercel.app)';
const MAX_HTML = 2.5 * 1024 * 1024;
const MAX_CSS_EACH = 900 * 1024;
const MAX_CSS_TOTAL = 3.5 * 1024 * 1024;
const FETCH_MS = 9000;

function isPrivateIp(ip){
  if (net.isIPv4(ip)){
    const p = ip.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  const low = ip.toLowerCase();
  if (low === '::1' || low === '::') return true;
  if (low.startsWith('fc') || low.startsWith('fd')) return true;
  if (low.startsWith('fe80')) return true;
  if (low.startsWith('::ffff:')) return isPrivateIp(low.slice(7));
  return false;
}

async function guard(rawUrl){
  let u;
  try { u = new URL(rawUrl); } catch (e) { throw new Error('That is not a URL. Paste something like example.com or https://example.com/ar.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https pages can be checked.');
  if (u.username || u.password) throw new Error('Remove the credentials from the URL and try again.');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Only standard web ports can be checked.');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) throw new Error('That address is not reachable from here.');
  if (net.isIP(host)){ if (isPrivateIp(host)) throw new Error('That address is not reachable from here.'); return u; }
  let addrs = [];
  try { addrs = await dns.lookup(host, {all: true}); } catch (e) { throw new Error('That domain does not resolve. Check the spelling.'); }
  if (!addrs.length || addrs.some(function(a){ return isPrivateIp(a.address); })) throw new Error('That address is not reachable from here.');
  return u;
}

async function getText(url, cap, timeoutMs){
  const ctrl = new AbortController();
  const t = setTimeout(function(){ ctrl.abort(); }, timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {'user-agent': UA, 'accept': 'text/html,application/xhtml+xml,text/css,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9'},
      size: cap
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await res.arrayBuffer());
    return {status: res.status, ok: res.ok, url: res.url, ct: ct, body: buf.slice(0, cap).toString('utf8'), bytes: buf.length};
  } finally { clearTimeout(t); }
}

async function check(rawUrl){
  const u = await guard(rawUrl);
  let page;
  try { page = await getText(u.toString(), MAX_HTML, FETCH_MS); }
  catch (e){
    if (e.name === 'AbortError') throw new Error('The site took longer than nine seconds to answer. Slow, or blocking automated requests.');
    throw new Error('Could not reach that site: ' + (e.message || 'connection failed') + '.');
  }
  if (page.status === 403 || page.status === 429 || page.status === 503)
    throw new Error('BLOCKED');
  if (!page.ok) throw new Error('The site answered with HTTP ' + page.status + '. Nothing to check.');
  if (page.ct && page.ct.indexOf('html') === -1 && page.ct.indexOf('xml') === -1)
    throw new Error('That URL is not a web page (' + page.ct.split(';')[0] + ').');
  if (!/<html/i.test(page.body)) throw new Error('That URL did not return an HTML page. If the site is a single-page app it may render entirely in JavaScript; the full audit handles those.');

  const base = page.url || u.toString();
  const {inline, hrefs} = extractCss(page.body);
  const notes = [];
  let css = inline;
  const seen = {};
  const list = hrefs.slice(0, 8).map(function(h){ try { return new URL(h, base).toString(); } catch(e){ return null; } })
    .filter(function(h){ return h && !seen[h] && (seen[h] = 1); });
  let budget = MAX_CSS_TOTAL;
  let read = 0;
  const fetched = [];
  for (const href of list){
    if (budget <= 0) break;
    try {
      const r = await getText(href, Math.min(MAX_CSS_EACH, budget), 6000);
      if (r.ok && r.body && (r.ct.indexOf('css') !== -1 || /[{}]/.test(r.body))){
        css += '\n' + r.body;
        budget -= r.bytes;
        read++;
        fetched.push(href);
      }
    } catch (e) { /* a stylesheet that will not load is not a finding */ }
  }
  if (hrefs.length > read) notes.push(hrefs.length + ' stylesheet link' + (hrefs.length===1?'':'s') + ' on the page, ' + read + ' read.');

  const result = analyze({url: base, html: page.body, css: css, fetchedCss: read, notes: notes});
  const asked = u.toString();
  if (base && base !== asked && base.replace(/\/$/,'') !== asked.replace(/\/$/,'')){
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page.body) || [,''])[1];
    const looksLost = /\/404|not[-_]?found|error-pages|page-?not-?found/i.test(base) || /\b404\b|not found|غير موجود|الصفحة غير/i.test(title);
    result.redirect = {from: asked, to: base, errorPage: looksLost, title: title.trim().slice(0,120)};
  }
  result.checkedAt = new Date().toISOString();
  result.pageBytes = page.bytes;
  return result;
}

const buckets = new Map();
function limited(ip){
  const now = Date.now();
  const b = buckets.get(ip) || {n: 0, t: now};
  if (now - b.t > 10 * 60 * 1000){ b.n = 0; b.t = now; }
  b.n++;
  buckets.set(ip, b);
  if (buckets.size > 5000) buckets.clear();
  return b.n > 20;
}

module.exports = async function handler(req, res){
  res.setHeader('access-control-allow-origin', '*');
  const q = new URL(req.url, 'http://x');
  let raw = (q.searchParams.get('url') || '').trim();
  if (!raw) { res.statusCode = 400; return res.end(JSON.stringify({error: 'Paste a URL.'})); }
  if (!/^[a-z]+:\/\//i.test(raw)) raw = 'https://' + raw;
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'anon';
  if (limited(ip)) { res.statusCode = 429; res.setHeader('content-type','application/json'); return res.end(JSON.stringify({error: 'That is a lot of checks in ten minutes. Try again shortly.'})); }
  try {
    const out = await check(raw);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.end(JSON.stringify(out));
  } catch (e){
    const msg = e.message === 'BLOCKED'
      ? 'That site refuses automated requests (Cloudflare or similar), so it cannot be checked from here. The full audit opens it in a real browser and gets through.'
      : e.message;
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({error: msg, blocked: e.message === 'BLOCKED'}));
  }
};
module.exports.check = check;
