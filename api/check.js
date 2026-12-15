// Single-file serverless function: scoring engine inlined.
// GET /api/check?url=https://example.com
// Fetches a page and its stylesheets, scores Arabic readiness from the source.
const dns = require('dns').promises;
const net = require('net');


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

  // If the checked page is not the Arabic one and declares an Arabic alternate, say so plainly.
  try {
    const langM = /<html\b[^>]*\blang=["']([^"']+)["']/i.exec(page.body);
    const pageLang = langM ? langM[1].toLowerCase() : '';
    const alts = [];
    const tagRe = /<link\b[^>]*>/gi;
    let tm;
    while ((tm = tagRe.exec(page.body))) {
      const tag = tm[0];
      if (!/rel\s*=\s*["']?alternate/i.test(tag)) continue;
      const hl = /hreflang\s*=\s*["']([^"']+)["']/i.exec(tag);
      const hr = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (!hl || !hr) continue;
      let abs;
      try { abs = new URL(hr[1], base).toString(); } catch (e) { continue; }
      if (abs.replace(/\/$/, '') === base.replace(/\/$/, '')) continue;
      alts.push({lang: hl[1].toLowerCase(), href: abs});
    }
    result.pageLang = pageLang;
    let pth = '';
    try { pth = new URL(base).pathname; } catch (e) {}
    const selfIsArabic = /^ar\b/.test(pageLang) || /^\/ar(\/|$)/.test(pth);
    const arAlt = alts.filter(function(a){ return /^ar\b/.test(a.lang); })[0];
    if (!selfIsArabic && arAlt) result.arabicAlternate = {href: arAlt.href, lang: arAlt.lang, pageLang: pageLang};
  } catch (e) { /* no alternate declared is not a finding */ }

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

// Counters that store numbers and nothing else: no URL, no IP, no cookie, no
// per-run row. One running total, and one counter per UTC hour so a check can
// be placed in time without recording anything about who ran it or what.
// If the counters are slow or down, the check still answers.
const COUNTER_BASE = 'https://abacus.jasoncameron.dev/hit/arabic-readiness-2026/';
function hourKey(){
  var iso = new Date().toISOString();          // 2026-12-15T09:...
  return 'checks-h-' + iso.slice(0, 13).replace(/[-T:]/g, '');
}
async function bumpChecks(){
  var ctl = new AbortController();
  var t = setTimeout(function(){ ctl.abort(); }, 1200);
  try {
    await Promise.allSettled([
      fetch(COUNTER_BASE + 'checks', { signal: ctl.signal, cache: 'no-store' }),
      fetch(COUNTER_BASE + hourKey(), { signal: ctl.signal, cache: 'no-store' })
    ]);
  } catch (e) {
    /* counting must never break a check */
  } finally {
    clearTimeout(t);
  }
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
    await bumpChecks();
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


// ---------- engine ----------
// Arabic readiness: source-only scoring engine.
// Ten checks measurable from HTML + CSS. The five that need a rendered
// browser (live RTL render, text growth, computed direction per element,
// un-isolated numbers as painted, real icon mirroring) are not here.

const ARABIC_FONTS = [
  'noto sans arabic','noto kufi','noto naskh','ibm plex sans arabic','ibm plex arabic',
  'cairo','tajawal','almarai','changa','el messiri','readex pro','rubik','harmattan',
  'amiri','lateef','scheherazade','lalezar','baloo bhaijaan','geeza pro','sf arabic',
  'dubai','ge ss','the sans arabic','frutiger arabic','29lt','kufam','markazi','vazirmatn',
  'vazir','yekan','sahel','shabnam','iranian sans','droid arabic','arabic typesetting'
];

function stripComments(css){ return css.replace(/\/\*[\s\S]*?\*\//g,' '); }

function textOf(html){
  return html
    .replace(/<script[\s\S]*?<\/script>/gi,' ')
    .replace(/<style[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]+>/g,' ');
}

function countArabic(s){
  const ar = (s.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g)||[]).length;
  const la = (s.match(/[A-Za-z]/g)||[]).length;
  return {ar, la};
}

function extractCss(html){
  const out = [];
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = styleRe.exec(html))) out.push(m[1]);
  const linkRe = /<link[^>]+rel=["']?stylesheet["']?[^>]*>/gi;
  const hrefs = [];
  while ((m = linkRe.exec(html))) {
    const hm = /href=["']([^"']+)["']/i.exec(m[0]);
    if (hm) hrefs.push(hm[1]);
  }
  return {inline: out.join('\n'), hrefs};
}

function countDecls(css){
  const c = stripComments(css);
  const n = (re) => (c.match(re)||[]).length;
  const physical = {
    'margin-left/right': n(/\bmargin-(left|right)\b/g),
    'padding-left/right': n(/\bpadding-(left|right)\b/g),
    'border-left/right': n(/\bborder-(left|right)\b/g),
    'left/right positioning': n(/(^|[;{\s])(left|right)\s*:/g),
    'corner radius': n(/\bborder-(top|bottom)-(left|right)-radius\b/g),
    'text-align left/right': n(/text-align\s*:\s*(left|right)\b/g),
    'float left/right': n(/float\s*:\s*(left|right)\b/g),
    'background-position': n(/background-position[^;}]*\b(left|right)\b/g)
  };
  const logical = {
    'margin/padding-inline': n(/\b(margin|padding)-inline(-(start|end))?\b/g),
    'inset-inline': n(/\binset-inline(-(start|end))?\b/g),
    'border-inline': n(/\bborder-inline(-(start|end))?\b/g),
    'start/end radius': n(/\bborder-(start|end)-(start|end)-radius\b/g),
    'text-align start/end': n(/text-align\s*:\s*(start|end)\b/g),
    'float inline': n(/float\s*:\s*(inline-start|inline-end)\b/g)
  };
  const sum = (o) => Object.values(o).reduce((a,b)=>a+b,0);
  return {physical, logical, physicalTotal: sum(physical), logicalTotal: sum(logical)};
}

function fontFamilies(css){
  const out = [];
  const re = /font-family\s*:\s*([^;}]+)/gi;
  let m;
  while ((m = re.exec(css))) out.push(m[1].trim().toLowerCase().slice(0,160));
  return out;
}

function band(v, table){ for (const [min,pts] of table) if (v >= min) return pts; return 0; }

function analyze({url, html, css, fetchedCss, notes}){
  const checks = [];
  const add = (o) => checks.push(o);

  const htmlTag = (/<html[^>]*>/i.exec(html)||[''])[0];
  const bodyTag = (/<body[^>]*>/i.exec(html)||[''])[0];
  const dirHtml = (/dir\s*=\s*["']?(\w+)/i.exec(htmlTag)||[])[1] || null;
  const dirBody = (/dir\s*=\s*["']?(\w+)/i.exec(bodyTag)||[])[1] || null;
  const langHtml = (/lang\s*=\s*["']([\w-]+)/i.exec(htmlTag)||[])[1] || null;
  const txt = textOf(html);
  const {ar, la} = countArabic(txt);
  const arabicShare = ar / Math.max(1, ar + la);
  const hasArabic = ar > 200 || arabicShare > 0.05;

  // 1. direction (16)
  if (dirHtml === 'rtl') add({id:'dir', name:'Reading direction is declared', weight:16, points:16, status:'pass',
    finding:'The document declares dir="rtl".', fix:'Nothing to do here.'});
  else if (dirHtml === 'ltr') add({id:'dir', name:'Reading direction is declared', weight:16, points:0, status:'fail',
    finding:'The <html> tag is fixed at dir="ltr". There is no Arabic mode to switch it into.',
    fix:'Drive dir from the active locale: dir="rtl" on the Arabic build, not a hard-coded ltr.'});
  else if (dirBody === 'rtl') add({id:'dir', name:'Reading direction is declared', weight:16, points:10, status:'warn',
    finding:'Direction sits on <body>, not on the document. Anything outside that wrapper keeps the English direction.',
    fix:'Move dir="rtl" up to <html> so the whole document, including scrollbars and form controls, flips.'});
  else add({id:'dir', name:'Reading direction is declared', weight:16, points:0, status:'fail',
    finding:'No dir attribute on <html>. The browser assumes left-to-right and nothing on the page can be told to flip.',
    fix:'Add dir="rtl" and lang="ar" to <html> for the Arabic version, or set them per-locale in the layout.'});

  // 2. language (6)
  if (langHtml && langHtml.toLowerCase().startsWith('ar')) add({id:'lang', name:'The document says it is Arabic', weight:6, points:6, status:'pass',
    finding:'lang="' + langHtml + '" on <html>.', fix:'Nothing to do here.'});
  else add({id:'lang', name:'The document says it is Arabic', weight:6, points:0, status:'fail',
    finding: langHtml ? 'lang="' + langHtml + '" on <html>.' : 'No lang attribute on <html>.',
    fix:'Set lang="ar" on the Arabic build. Screen readers otherwise read Arabic with an English voice, and the browser cannot pick the right Arabic font.'});

  // 3. layout mirroring (24)
  const d = countDecls(css);
  const total = d.physicalTotal + d.logicalTotal;
  const ratio = total ? d.logicalTotal / total : 0;
  const heavy = Object.entries(d.physical).filter(function(e){return e[1]>0;}).sort(function(a,b){return b[1]-a[1];}).slice(0,3)
    .map(function(e){return e[0] + ' (' + e[1] + ')';}).join(', ');
  if (total < 20){
    add({id:'mirror', name:'The layout is written direction-aware', weight:24, points:12, status:'warn',
      finding:'Too little CSS on the page to judge (under 20 layout declarations). That usually means the styles arrive later, from a framework the checker cannot read.',
      fix:'Run the full audit, which measures the rendered page instead of the source.'});
  } else {
    const pts = band(ratio, [[0.6,24],[0.4,21],[0.25,17],[0.12,12],[0.04,6],[0.0001,3]]);
    add({id:'mirror', name:'The layout is written direction-aware', weight:24, points:pts,
      status: pts===24?'pass': pts>=17?'warn':'fail',
      finding: d.physicalTotal.toLocaleString('en-US') + ' declarations pin things to a physical left or right edge, against ' + d.logicalTotal.toLocaleString('en-US') + ' that use start/end.' + (heavy ? ' Heaviest: ' + heavy + '.' : ''),
      fix:'Convert left/right declarations to logical properties (margin-inline, inset-inline, border-inline), then check at 320px, 768px and 1440px in RTL.'});
  }

  // 4. text alignment (8)
  const taP = d.physical['text-align left/right'], taL = d.logical['text-align start/end'];
  const taPts = taP === 0 ? 8 : (taL > 0 && taP < 5 ? 6 : taP <= 10 ? 5 : taP <= 50 ? 3 : 0);
  add({id:'align', name:'Text is aligned to the reading start', weight:8, points:taPts,
    status: taPts===8?'pass': taPts>=5?'warn':'fail',
    finding: taP===0 ? 'No text is aligned to a physical side.' : taP + ' text-align: left/right declaration' + (taP===1?'':'s') + (taL ? ', against ' + taL + ' that use start/end.' : '.'),
    fix:'Use text-align: start / end, or a [dir="rtl"] override, instead of left and right.'});

  const cssNoComments = stripComments(css);
  const cssNoCommentsPre = cssNoComments;
  // 5. Arabic font (16)
  const fams = fontFamilies(css);
  const arabicSubset = /@font-face[^}]*unicode-range[^}]*U\+0?6[0-9a-f]/i.test(cssNoCommentsPre);
  const hasArabicFont = arabicSubset || fams.some(function(f){ return ARABIC_FONTS.some(function(a){ return f.indexOf(a) !== -1; }); });
  const faceFamilies = [];
  const faceRe = /@font-face\s*\{[^}]*font-family\s*:\s*['"]?([^;'"}]+)/gi;
  let fm;
  while ((fm = faceRe.exec(cssNoCommentsPre))) faceFamilies.push(fm[1].trim().toLowerCase());
  const GENERIC = ['sans-serif','serif','system-ui','-apple-system','blinkmacsystemfont','segoe ui','roboto','helvetica','arial','inter','georgia','times','monospace','ui-sans-serif','ui-serif','inherit','initial'];
  const customFace = fams.map(function(f){ return f.split(',')[0].trim().replace(/^['"]|['"]$/g,''); })
    .filter(function(f){ return f && GENERIC.indexOf(f) === -1 && faceFamilies.indexOf(f) !== -1; })[0];
  if (hasArabicFont) add({id:'font', name:'The font stack can render Arabic', weight:16, points:16, status:'pass',
    finding:'The CSS names an Arabic-capable family.', fix:'Nothing to do here.'});
  else if (fams.length === 0) add({id:'font', name:'The font stack can render Arabic', weight:16, points:10, status:'warn',
    finding:'No font-family declared in the CSS we could read; the browser default decides.', fix:'Set an Arabic-capable family explicitly so the brand survives the switch.'});
  else if (customFace) add({id:'font', name:'The font stack can render Arabic', weight:16, points:10, status:'warn',
    finding:'The stack is built on a custom brand face (' + customFace + '). Whether it carries Arabic glyphs can only be seen by rendering the page; if it does not, Arabic falls back to the device font and the brand type is lost.',
    fix:'Confirm the brand face has an Arabic cut, or add one (Noto Sans Arabic, IBM Plex Sans Arabic, Cairo, Tajawal) behind it in the stack.'});
  else add({id:'font', name:'The font stack can render Arabic', weight:16, points:0, status:'fail',
    finding: fams.length + ' font stack' + (fams.length===1?'':'s') + ', none with an Arabic-capable family. Browsers substitute a system face and the brand type is lost.',
    fix:'Add an Arabic family (Noto Sans Arabic, IBM Plex Sans Arabic, Cairo, Tajawal) with the right weights and subset.'});

  // 6. letter-spacing (8)
  const lsRe = /letter-spacing\s*:\s*([^;}]+)/gi;
  const ls = [];
  let m;
  while ((m = lsRe.exec(cssNoComments))) ls.push(m[1].trim());
  const lsBad = ls.filter(function(v){ return !/^(normal|0|0px|initial|inherit|unset)$/i.test(v); });
  const lsScoped = /\[lang=["']?ar|:lang\(ar\)|\[dir=["']?rtl/i.test(cssNoComments);
  if (lsBad.length === 0) add({id:'spacing', name:'Arabic is not letter-spaced', weight:8, points:8, status:'pass',
    finding:'No non-zero letter-spacing in the CSS.', fix:'Nothing to do here.'});
  else if (lsScoped) add({id:'spacing', name:'Arabic is not letter-spaced', weight:8, points:6, status:'warn',
    finding: lsBad.length + ' letter-spacing value' + (lsBad.length===1?'':'s') + ', but the CSS also has a direction-scoped block, so part of it may already be reset for Arabic.',
    fix:'Confirm letter-spacing: normal is set on [lang="ar"] and on the Arabic type scale.'});
  else add({id:'spacing', name:'Arabic is not letter-spaced', weight:8, points:0, status:'fail',
    finding: lsBad.length + ' letter-spacing value' + (lsBad.length===1?'':'s') + ' (' + lsBad.slice(0,3).join(', ') + '), none scoped away from Arabic. Spacing Arabic letters apart breaks the joins between them.',
    fix:'Set letter-spacing: normal on [lang="ar"] and on the Arabic type scale.'});

  // 7. bidi isolation (8)
  const bidiSignals = (html.match(/unicode-bidi|<bdi[\s>]|&#x206[6-9]|\u2066|\u2069|&lrm;|&rlm;|dir=["']ltr["']/gi)||[]).length;
  if (bidiSignals >= 3) add({id:'bidi', name:'Numbers and mixed text are isolated', weight:8, points:8, status:'pass',
    finding: bidiSignals + ' bidi isolation markers in the markup.', fix:'Nothing to do here.'});
  else if (bidiSignals > 0) add({id:'bidi', name:'Numbers and mixed text are isolated', weight:8, points:5, status:'warn',
    finding: 'Only ' + bidiSignals + ' bidi isolation marker' + (bidiSignals===1?'':'s') + ' in the markup. Prices, phone numbers and Latin product names will reorder inside Arabic sentences.',
    fix:'Wrap prices, phones and Latin names in <bdi> or dir="ltr" spans, or use unicode-bidi: isolate.'});
  else if (!hasArabic) add({id:'bidi', name:'Numbers and mixed text are isolated', weight:8, points:8, status:'na',
    finding:'No Arabic on this page yet, so there are no Arabic numbers to reorder. This is the check that breaks first once the translation lands.',
    fix:'Wrap prices, phones and Latin names in <bdi> or dir="ltr" spans before the translation ships.'});
  else add({id:'bidi', name:'Numbers and mixed text are isolated', weight:8, points:0, status:'fail',
    finding:'No bidi isolation anywhere in the markup. Every price and phone number inside Arabic text is a reordering waiting to happen.',
    fix:'Wrap prices, phones and Latin names in <bdi> or dir="ltr" spans.'});

  // 8. icons (4)
  const iconSignals = (cssNoComments.match(/scaleX\(\s*-1|rtl:rotate|\[dir=["']?rtl[^\]]*\][^{]*icon|icon[^{]*\[dir=["']?rtl/gi)||[]).length
    + (html.match(/rtl:-?scale|rtl:rotate/g)||[]).length;
  const hasSvg = /<svg[\s>]/i.test(html);
  add({id:'icons', name:'Directional icons have a mirroring rule', weight:4, points: (iconSignals||!hasArabic||!hasSvg)?4:0,
    status: iconSignals?'pass':((!hasArabic||!hasSvg)?'na':'fail'),
    finding: iconSignals ? iconSignals + ' mirroring rule' + (iconSignals===1?'':'s') + ' (scaleX(-1) or an RTL variant) found.' : ((!hasArabic||!hasSvg) ? 'No icons that need flipping on this page.' : 'No mirroring rule in the CSS: chevrons, arrows and breadcrumbs will keep pointing the English way.'),
    fix:'Add a rule that flips directional icons under [dir="rtl"], and leave clocks, logos and media controls alone.'});

  // 9. hreflang (4)
  const hreflangAr = /<link[^>]+hreflang=["']ar/i.test(html);
  add({id:'hreflang', name:'Search engines are told an Arabic version exists', weight:4, points: hreflangAr?4:0,
    status: hreflangAr?'pass':'fail',
    finding: hreflangAr ? 'An Arabic hreflang alternate is declared.' : 'No hreflang="ar" link on the page, so the Arabic version is invisible to Arabic search.',
    fix:'Add <link rel="alternate" hreflang="ar" href="/ar"> plus x-default and an Arabic sitemap.'});

  // 10. RTL variants in markup (6)
  const rtlVariants = (html.match(/rtl:[\w-]+|dir=["']rtl["']|\[dir=["']?rtl/gi)||[]).length;
  const rvPts = rtlVariants >= 20 ? 6 : rtlVariants >= 5 ? 4 : rtlVariants >= 1 ? 2 : 0;
  add({id:'variants', name:'The markup has RTL-aware rules', weight:6, points:rvPts,
    status: rvPts>=4?'pass': rvPts>0?'warn':'fail',
    finding: rtlVariants ? rtlVariants + ' RTL-scoped class or attribute in the markup.' : 'Nothing in the markup is scoped to RTL: no rtl: variant, no [dir="rtl"] hook.',
    fix:'Use the framework RTL variant (rtl: in Tailwind) or a [dir="rtl"] block for the rules that cannot be logical.'});

  const score = checks.reduce(function(a,c){return a+c.points;},0);
  const lost = checks.filter(function(c){return c.points<c.weight;}).sort(function(a,b){return (b.weight-b.points)-(a.weight-a.points);});
  const verdict = score>=80 ? {label:'Solid', line:'This holds up in Arabic. What is left is polish, not breakage.'}
    : score>=60 ? {label:'Nearly there', line:'The foundation is in place. A handful of specific faults still show on the first screen.'}
    : score>=40 ? {label:'Leaning the wrong way', line:'An Arabic version of this page would lean left and read backwards in places.'}
    : {label:'Not ready', line:'Served in Arabic as it stands, this page breaks: the frame is English and stays English.'};

  return {
    url: url, score: score, verdict: verdict, checks: checks, topFaults: lost.slice(0,3),
    stats: {
      arabicShare: Math.round(arabicShare*100),
      hasArabic: hasArabic,
      physical: d.physicalTotal, logical: d.logicalTotal, ratio: Math.round(ratio*100),
      physicalByKind: d.physical, logicalByKind: d.logical,
      fontStacks: fams.length,
      stylesheetsRead: fetchedCss,
      notes: notes || []
    }
  };
}


