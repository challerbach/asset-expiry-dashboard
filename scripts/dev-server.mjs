// Local dev server without the Vercel CLI: serves public/ and routes /api/* to the handlers.
// Usage: npm run dev  →  http://localhost:3000
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const PORT = process.env.PORT || 3000;
// Local only: the API functions skip the EXTENSION_KEY check.
process.env.DEV_NO_AUTH = '1';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (path.startsWith('/api/')) {
      const name = path.slice(5).replace(/[^a-z0-9-]/gi, '');
      const mod = await import(`../api/${name}.js?t=${Date.now()}`);
      return await mod.default(req, res);
    }
    const file = normalize(join('public', path === '/' ? 'index.html' : path));
    if (!file.startsWith('public')) throw Object.assign(new Error('forbidden'), { code: 'ENOENT' });
    const body = await readFile(file);
    res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
    res.end(body);
  } catch (e) {
    res.statusCode = e.code === 'ENOENT' || e.code === 'ERR_MODULE_NOT_FOUND' ? 404 : 500;
    res.end(res.statusCode === 404 ? 'Not found' : e.message);
  }
}).listen(PORT, () => console.log(`Dashboard: http://localhost:${PORT}`));
