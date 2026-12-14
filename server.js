// Local development server. No dependencies, no build step.
//   node server.js   ->  http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const { check } = require('./api/check.js');
const badge = require('./api/badge.js');

const PORT = process.env.PORT || 3000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

http.createServer(async function (req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/check') {
    let raw = (url.searchParams.get('url') || '').trim();
    if (!raw) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Paste a URL.' }));
    }
    if (!/^[a-z]+:\/\//i.test(raw)) raw = 'https://' + raw;
    try {
      const out = await check(raw);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/badge') {
    // The badge handler expects a Vercel-style req/res pair; hand it a shim.
    res.setHeader = function (k, v) { this.setHeaderRaw = this.setHeaderRaw || {}; this.setHeaderRaw[k] = v; };
    res.statusCode = 200;
    res.end = function (body) {
      http.ServerResponse.prototype.writeHead.call(res, res.statusCode || 200, Object.assign({ 'content-type': 'image/svg+xml; charset=utf-8' }, res.setHeaderRaw || {}));
      http.ServerResponse.prototype.end.call(res, body);
    };
    return badge(req, res);
  }

  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = path.join(__dirname, rel);
  if (!file.startsWith(__dirname)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, function (err, buf) {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}).listen(PORT, function () {
  console.log('Arabic readiness running on http://localhost:' + PORT);
});
