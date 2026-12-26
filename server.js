const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const SYNC_KEY = String(process.env.SYNC_KEY || 'CHANGE_ME_1234');
const DATA_DIR = path.join(__dirname, 'data');
const IMG_DIR = path.join(DATA_DIR, 'images');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const PUBLIC_HTML = path.join(__dirname, 'public', 'index.html');

fs.mkdirSync(IMG_DIR, { recursive: true });

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function defaultCatalog() {
  return {
    updatedAt: Date.now(),
    shop: { name: 'اورژانس موبایل', subtitle: 'فروش، لوازم جانبی و تعمیرات تخصصی', phone: '', accent: '#E85D04' },
    categories: [],
    products: [],
  };
}

function sanitizeCatalog(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const shop = {
    name: String(src.shop?.name || 'اورژانس موبایل').slice(0, 80),
    subtitle: String(src.shop?.subtitle || 'کاتالوگ آنلاین فروشگاه').slice(0, 140),
    phone: String(src.shop?.phone || '').slice(0, 40),
    accent: /^#[0-9a-fA-F]{6}$/.test(src.shop?.accent || '') ? src.shop.accent : '#E85D04',
  };
  const categories = Array.isArray(src.categories) ? src.categories.map((c) => ({
    id: String(c.id || ''),
    name: String(c.name || ''),
    emoji: String(c.emoji || '📦'),
    color: String(c.color || ''),
  })).filter((c) => c.id && c.name) : [];

  // Strictly strip private fields (purchasePrice, profit, notes secrets, etc.)
  const products = Array.isArray(src.products) ? src.products.map((p) => {
    let img = p.image || '';
    if (typeof img === 'string' && img.startsWith('data:image/')) {
      const m = img.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
      if (m) {
        const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
        const safeId = String(p.id || 'p').replace(/[^a-zA-Z0-9_-]/g, '');
        const fname = `${safeId}.${ext}`;
        try {
          fs.writeFileSync(path.join(IMG_DIR, fname), Buffer.from(m[2], 'base64'));
          img = `/images/${fname}`;
        } catch { img = ''; }
      }
    }
    return {
      id: String(p.id || ''),
      name: String(p.name || ''),
      categoryId: String(p.categoryId || ''),
      salePrice: Number(p.salePrice) || 0,
      stock: String(p.stock || 'in_stock'),
      pinned: Boolean(p.pinned),
      notes: String(p.notes || '').slice(0, 300),
      image: (typeof img === 'string' && (img.startsWith('/images/') || img.startsWith('http'))) ? img : '',
    };
  }).filter((p) => p.id && p.name) : [];

  return { updatedAt: Date.now(), shop, categories, products };
}

function sendJson(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { reject(new Error('PAYLOAD_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function getMime(ext) {
  const map = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
  return map[ext.toLowerCase()] || 'application/octet-stream';
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = urlObj.pathname;

  if (req.method === 'OPTIONS') return sendJson(res, 200, { ok: true });

  if (p === '/health') return sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });

  if (p === '/api/catalog' && req.method === 'GET') {
    return sendJson(res, 200, readJson(CATALOG_FILE, defaultCatalog()));
  }

  if (p === '/api/sync' && req.method === 'POST') {
    const key = req.headers['x-sync-key'] || urlObj.searchParams.get('key') || '';
    if (key !== SYNC_KEY) return sendJson(res, 401, { ok: false, error: 'INVALID_SYNC_KEY' });
    try {
      const body = JSON.parse(await readBody(req));
      const clean = sanitizeCatalog(body);
      writeJsonAtomic(CATALOG_FILE, clean);
      return sendJson(res, 200, { ok: true, products: clean.products.length, categories: clean.categories.length, updatedAt: clean.updatedAt });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
  }

  if (p === '/api/order' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 512 * 1024));
      const orders = readJson(ORDERS_FILE, []);
      const ord = {
        id: 'ord_' + Date.now().toString(36),
        createdAt: Date.now(),
        customerName: String(body.customerName || 'مشتری حضوری').slice(0, 80),
        phone: String(body.phone || '').slice(0, 30),
        items: Array.isArray(body.items) ? body.items.slice(0, 50) : [],
        total: Number(body.total) || 0,
      };
      orders.unshift(ord);
      writeJsonAtomic(ORDERS_FILE, orders.slice(0, 500));
      return sendJson(res, 200, { ok: true, id: ord.id });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
  }

  if (p === '/api/orders' && req.method === 'GET') {
    const key = req.headers['x-sync-key'] || urlObj.searchParams.get('key') || '';
    if (key !== SYNC_KEY) return sendJson(res, 401, { ok: false, error: 'INVALID_SYNC_KEY' });
    return sendJson(res, 200, { ok: true, orders: readJson(ORDERS_FILE, []) });
  }

  if (p === '/api/deploy-html' && req.method === 'POST') {
    const key = req.headers['x-sync-key'] || urlObj.searchParams.get('key') || '';
    if (key !== SYNC_KEY) return sendJson(res, 401, { ok: false, error: 'INVALID_SYNC_KEY' });
    try {
      const body = JSON.parse(await readBody(req, 5 * 1024 * 1024));
      if (!body || typeof body.html !== 'string' || !body.html.includes('</html>')) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_HTML' });
      }
      fs.mkdirSync(path.dirname(PUBLIC_HTML), { recursive: true });
      fs.writeFileSync(PUBLIC_HTML, body.html, 'utf8');
      return sendJson(res, 200, { ok: true, bytes: Buffer.byteLength(body.html, 'utf8'), updatedAt: Date.now() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
  }

  if (p.startsWith('/images/')) {
    const fileName = path.basename(p);
    const full = path.join(IMG_DIR, fileName);
    if (fs.existsSync(full)) {
      res.writeHead(200, { 'Content-Type': getMime(path.extname(fileName)), 'Cache-Control': 'public, max-age=86400' });
      fs.createReadStream(full).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  if (p === '/' || p === '/index.html') {
    const html = fs.existsSync(PUBLIC_HTML) ? fs.readFileSync(PUBLIC_HTML, 'utf8') : '<h1>Cloud Server Ready</h1>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mobile Emergency Cloud running on http://0.0.0.0:${PORT}`);
});
