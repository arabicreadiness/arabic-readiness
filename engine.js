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

module.exports = {analyze: analyze, extractCss: extractCss, ARABIC_FONTS: ARABIC_FONTS};
