/**
 * FOOD-DELEX backend (zero dependencies, Node 18+)
 *
 *  - REST API for customers, chefs and delivery partners
 *  - Menu and prices live on the server (the browser can't change a price)
 *  - Server-side rules: every state change is validated against the current order
 *  - Live updates to every screen through Server-Sent Events (/api/stream)
 *  - Orders saved to data.json (atomic write)
 *  - Also serves public/index.html, so one deployment hosts site + API
 *
 * Concurrency note: Node runs request handlers one at a time, and each state change
 * below is synchronous. That makes "check then change" atomic, so two riders can
 * never claim the same order (the same guarantee the Java version gets from a lock).
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DIR = process.env.DATA_DIR || __dirname;
const FILE = path.join(DIR, 'data.json');
const ORIGIN = process.env.ALLOWED_ORIGIN || '*';          // set to your site URL in production
const SECRET = process.env.SECRET || (() => {               // no SECRET set: create one once and keep it, so logins survive restarts
  const f = path.join(DIR, 'secret.key');
  try { return fs.readFileSync(f, 'utf8'); } catch {}
  const k = crypto.randomBytes(32).toString('hex');
  try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(f, k); } catch {}
  return k;
})();
const PASS = { chef: process.env.CHEF_PASS || 'chef123', del: process.env.RIDER_PASS || 'ride123' };
const MENU = JSON.parse(fs.readFileSync(path.join(__dirname, 'menu.json'), 'utf8'));

/* ---------- storage ---------- */
let DB = { n: 0, o: [] };
try { DB = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
let timer = null;
function persist() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try { fs.mkdirSync(DIR, { recursive: true }); const t = FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(DB)); fs.renameSync(t, FILE); }
    catch (e) { console.error('save failed', e.message); }
  }, 100);
}

/* ---------- auth: signed stateless tokens (survive server restarts) ---------- */
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const sig = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const sign = u => { const p = b64({ ...u, exp: Date.now() + 12 * 3600e3 }); return p + '.' + sig(p); };
function verify(t) {
  if (!t) return null;
  const [p, s] = String(t).split('.');
  if (!p || !s || sig(p) !== s) return null;
  try { const u = JSON.parse(Buffer.from(p, 'base64url')); return u.exp > Date.now() ? u : null; } catch { return null; }
}

/* ---------- live updates ---------- */
const clients = new Set();
const broadcast = () => clients.forEach(c => c.res.write('data: update\n\n'));
setInterval(() => clients.forEach(c => c.res.write(': ping\n\n')), 25000);

/* ---------- helpers ---------- */
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
const visible = u => DB.o.filter(o =>
  u.role === 'cust' ? o.cust === u.name :
  u.role === 'chef' ? o.rest === u.rest :
  /* rider */ o.rider === u.name || (o.mode === 'delivery' && o.st === 2 && !o.rider));

/* ---------- order state machine ---------- */
const ACTIONS = {
  cook:  { role: 'chef', ok: o => o.st === 0, go: (o, u) => { o.st = 1; o.chef = u.name; } },
  ready: { role: 'chef', ok: o => o.st === 1, go: o => { o.st = 2; } },
  serve: { role: 'chef', ok: o => o.st === 2 && o.mode === 'dine', go: o => { o.st = 4; } },
  take:  { role: 'del',  ok: o => o.st === 2 && o.mode === 'delivery' && !o.rider, go: (o, u) => { o.rider = u.name; }, busy: 'Another rider already took it.' },
  pick:  { role: 'del',  ok: (o, u) => o.rider === u.name && o.st === 2, go: o => { o.st = 3; } },
  drop:  { role: 'del',  ok: (o, u) => o.rider === u.name && o.st === 3, go: o => { o.st = 4; } }
};

function route(method, url, body, user) {
  const p = url.pathname;
  if (method === 'GET' && p === '/api/health') return { ok: true, orders: DB.o.length };
  if (method === 'GET' && p === '/api/menu') return MENU;

  if (method === 'POST' && p === '/api/login') {
    const role = body.role, name = clean(body.name, 40);
    if (!['cust', 'chef', 'del'].includes(role)) fail(400, 'Unknown role.');
    if (!name) fail(400, 'Please enter your name.');
    let u = { role, name };
    if (role !== 'cust' && body.password !== PASS[role]) fail(401, 'Wrong password.');
    if (role === 'chef') { if (!MENU.some(r => r.id === body.rest)) fail(400, 'Pick a restaurant.'); u.rest = body.rest; }
    return { token: sign(u), user: u };
  }

  if (!user) fail(401, 'Please log in.');

  if (method === 'GET' && p === '/api/orders') return { o: visible(user) };

  if (method === 'POST' && p === '/api/orders') {
    if (user.role !== 'cust') fail(403, 'Only customers can order.');
    const r = MENU.find(x => x.id === body.rest); if (!r) fail(400, 'Unknown restaurant.');
    const mode = body.mode === 'dine' ? 'dine' : 'delivery';
    const table = clean(body.table, 10), addr = clean(body.addr, 200);
    if (mode === 'dine' && !table) fail(400, 'Enter your table number.');
    if (mode === 'delivery' && !addr) fail(400, 'Enter a delivery address.');
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 30) fail(400, 'Your cart is empty.');
    const items = body.items.map(x => {
      const d = r.m[x.i], q = Number(x.q);
      if (!d || !Number.isInteger(q) || q < 1 || q > 20) fail(400, 'Invalid item.');
      return { n: d.n, q, p: d.p };                         // price comes from the server's menu
    });
    const o = { id: ++DB.n, rest: r.id, mode, table, addr, cust: user.name, items,
                total: items.reduce((a, i) => a + i.p * i.q, 0), st: 0, t: Date.now() };
    DB.o.push(o); persist(); broadcast(); return o;
  }

  const m = p.match(/^\/api\/orders\/(\d+)\/(\w+)$/);
  if (method === 'POST' && m) {
    const o = DB.o.find(x => x.id === +m[1]); if (!o) fail(404, 'Order not found.');
    if (m[2] === 'rate') {
      const s = Number(body.stars);
      if (user.role !== 'cust' || o.cust !== user.name) fail(403, 'Not your order.');
      if (o.st !== 4) fail(409, 'You can rate once the meal has arrived.');
      if (o.rating) fail(409, 'Already rated.');
      if (!Number.isInteger(s) || s < 1 || s > 5) fail(400, 'Rating must be 1 to 5.');
      o.rating = s;
    } else {
      const a = ACTIONS[m[2]]; if (!a) fail(404, 'Unknown action.');
      if (user.role !== a.role) fail(403, 'Not allowed for your role.');
      if (a.role === 'chef' && o.rest !== user.rest) fail(403, 'This order belongs to another restaurant.');
      if (!a.ok(o, user)) fail(409, a.busy || 'That order has already moved on.');
      a.go(o, user);
    }
    persist(); broadcast(); return o;
  }
  fail(404, 'Not found.');
}

/* ---------- http ---------- */
const cors = { 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const send = (res, code, data, type = 'application/json') => { res.writeHead(code, { ...cors, 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(data) : data); };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

  if (url.pathname === '/api/stream') {                       // live updates
    const user = verify(url.searchParams.get('token'));
    if (!user) return send(res, 401, { error: 'Please log in.' });
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('data: hello\n\n');
    const c = { res }; clients.add(c); req.on('close', () => clients.delete(c)); return;
  }

  if (!url.pathname.startsWith('/api/')) {                    // serve the website
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' });
    return fs.readFile(path.join(__dirname, 'public', 'index.html'), (e, html) => e ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, html, 'text/html; charset=utf-8'));
  }

  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 20000) req.destroy(); });
  req.on('end', () => {
    try {
      const body = raw ? JSON.parse(raw) : {};
      const auth = (req.headers.authorization || '').replace('Bearer ', '');
      send(res, 200, route(req.method, url, body, verify(auth)));
    } catch (e) {
      if (e instanceof HttpError) send(res, e.code, { error: e.message });
      else if (e instanceof SyntaxError) send(res, 400, { error: 'Bad JSON.' });
      else { console.error(e); send(res, 500, { error: 'Server error.' }); }
    }
  });
}).listen(PORT, () => console.log(`FOOD-DELEX running on http://localhost:${PORT}`));
