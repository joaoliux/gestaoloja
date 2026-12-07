const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const path = require('path');
const db = require('./db');
const { pushStock } = require('./channels');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '3mb' }));
app.use(cookieParser());

const TZ = 'America/Sao_Paulo';
const nowISO = () => new Date().toISOString();
const localDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
const httpErr = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const num = (v, d = 0) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : d; };
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

// ---------- util ----------
async function log(user, type, ref, message) {
  await db.run('INSERT INTO events(ts,user,type,ref,message) VALUES (?,?,?,?,?)', [nowISO(), user || 'sistema', type, ref || '', message]);
}
async function getSettings() {
  const rows = await db.all('SELECT key,value FROM settings');
  const s = {}; rows.forEach((r) => (s[r.key] = Number(r.value)));
  return s;
}
let _secret;
async function secret() {
  if (_secret) return _secret;
  if (process.env.JWT_SECRET) return (_secret = process.env.JWT_SECRET);
  let r = await db.one("SELECT value FROM settings WHERE key='jwt_secret'");
  if (!r) { const v = crypto.randomBytes(32).toString('hex'); await db.run("INSERT INTO settings(key,value) VALUES ('jwt_secret',?)", [v]); r = { value: v }; }
  return (_secret = r.value);
}
const withStock = (p) => {
  const available = Math.max(0, Math.min(p.committed_stock, p.supplier_stock) - p.safety_reserve - p.reserved);
  return { ...p, available, listable: p.blocked ? 0 : available };
};

// ---------- SSE (avisos em tempo real para quem está logado) ----------
const clients = new Set();
function broadcast(type, data) {
  const s = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) { try { c.res.write(s); } catch { /* ignore */ } }
}

// ---------- sincronização de estoque nos canais ----------
async function syncProduct(productId) {
  const p = await db.one('SELECT * FROM products WHERE id=?', [productId]);
  if (!p) return;
  const qty = withStock(p).listable;
  const chans = await db.all('SELECT * FROM channels WHERE active=1 AND sync_stock=1');
  await Promise.all(chans.map(async (ch) => {
    const t0 = Date.now(); let status;
    try { status = await pushStock(ch, { sku: p.sku, qty }); } catch (e) { status = 'erro: ' + e.message; }
    await db.run('INSERT INTO sync_log(ts,channel,sku,qty,status,ms) VALUES (?,?,?,?,?,?)', [nowISO(), ch.name, p.sku, qty, status, Date.now() - t0]);
  }));
  await log('sistema', 'sync', p.sku, `Estoque anunciável ${qty} enviado a ${chans.length} canal(is)`);
}
const syncAsync = (ids) => ids.forEach((id) => syncProduct(id).catch((e) => console.error('sync', e)));

async function createAlert(level, message, productId) {
  await db.run('INSERT INTO alerts(ts,level,message,product_id) VALUES (?,?,?,?)', [nowISO(), level, message, productId || null]);
}

// ---------- auth ----------
const attempts = new Map();
app.post('/api/login', wrap(async (req, res) => {
  const ip = req.ip; const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) throw httpErr(429, 'Muitas tentativas. Aguarde alguns minutos.');
  const { username, password } = req.body || {};
  const u = await db.one('SELECT * FROM users WHERE username=? AND active=1', [String(username || '').trim().toLowerCase()]);
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
    a.n++; if (a.n >= 6) { a.until = Date.now() + 5 * 60e3; a.n = 0; } attempts.set(ip, a);
    throw httpErr(401, 'Usuário ou senha inválidos');
  }
  attempts.delete(ip);
  const token = jwt.sign({ id: u.id }, await secret(), { expiresIn: '12h' });
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 12 * 3600e3 });
  await log(u.name, 'login', u.username, 'Entrou no sistema');
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ ok: true }); });

// webhook de pedidos (para quando os canais forem conectados) — protegido por chave
app.post('/api/webhook/orders', wrap(async (req, res) => {
  const key = process.env.WEBHOOK_KEY;
  if (!key || req.get('x-api-key') !== key) throw httpErr(401, 'Chave inválida');
  res.json(await receiveOrder(req.body || {}, { name: 'webhook' }));
}));

const auth = wrap(async (req, res, next) => {
  const t = req.cookies.token; if (!t) throw httpErr(401, 'Não autenticado');
  let payload; try { payload = jwt.verify(t, await secret()); } catch { throw httpErr(401, 'Sessão expirada'); }
  const u = await db.one('SELECT id,username,name,role,shift,must_change FROM users WHERE id=? AND active=1', [payload.id]);
  if (!u) throw httpErr(401, 'Usuário inativo');
  req.user = u; next();
});
const admin = (req, res, next) => (req.user.role === 'admin' ? next() : next(httpErr(403, 'Apenas administradores')));
app.use('/api', (req, res, next) => (req.path === '/login' || req.path === '/logout' || req.path.startsWith('/webhook') ? next() : auth(req, res, next)));

app.get('/api/me', (req, res) => res.json(req.user));
app.post('/api/password', wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const u = await db.one('SELECT * FROM users WHERE id=?', [req.user.id]);
  if (!bcrypt.compareSync(String(current || ''), u.password_hash)) throw httpErr(400, 'Senha atual incorreta');
  if (String(next || '').length < 8) throw httpErr(400, 'A nova senha precisa ter ao menos 8 caracteres');
  await db.run('UPDATE users SET password_hash=?, must_change=0 WHERE id=?', [bcrypt.hashSync(next, 10), u.id]);
  await log(u.name, 'usuario', u.username, 'Alterou a própria senha');
  res.json({ ok: true });
}));

app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 3000\n\n');
  const c = { res, user: req.user }; clients.add(c);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(c); });
});

// ---------- settings ----------
app.get('/api/settings', wrap(async (req, res) => res.json(await getSettings())));
app.put('/api/settings', admin, wrap(async (req, res) => {
  const allowed = ['daily_goal', 'tax_pct', 'packaging_cost', 'min_margin_pct', 'low_stock'];
  for (const k of allowed) if (req.body[k] !== undefined) await db.run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, String(num(req.body[k]))]);
  await log(req.user.name, 'config', '', 'Parâmetros gerais atualizados');
  res.json(await getSettings());
}));

// ---------- canais ----------
app.get('/api/channels', wrap(async (req, res) => res.json(await db.all('SELECT * FROM channels ORDER BY name'))));
app.post('/api/channels', admin, wrap(async (req, res) => {
  const b = req.body || {}; if (!String(b.name || '').trim()) throw httpErr(400, 'Informe o nome do canal');
  try {
    const r = await db.run('INSERT INTO channels(name,kind,commission_pct,fixed_fee,sync_stock,active) VALUES (?,?,?,?,?,?)',
      [b.name.trim(), b.kind === 'site' ? 'site' : 'marketplace', num(b.commission_pct), num(b.fixed_fee), b.sync_stock === 0 ? 0 : 1, 1]);
    await log(req.user.name, 'canal', b.name, `Canal criado (${num(b.commission_pct)}% + R$ ${num(b.fixed_fee)}/un.)`);
    res.json({ id: r.id });
  } catch (e) { throw httpErr(400, 'Já existe um canal com esse nome'); }
}));
app.put('/api/channels/:id', admin, wrap(async (req, res) => {
  const b = req.body || {}; const old = await db.one('SELECT * FROM channels WHERE id=?', [req.params.id]);
  if (!old) throw httpErr(404, 'Canal não encontrado');
  await db.run('UPDATE channels SET name=?,commission_pct=?,fixed_fee=?,sync_stock=?,active=? WHERE id=?',
    [String(b.name || old.name).trim(), num(b.commission_pct, old.commission_pct), num(b.fixed_fee, old.fixed_fee), b.sync_stock ? 1 : 0, b.active ? 1 : 0, old.id]);
  if (num(b.commission_pct, old.commission_pct) !== old.commission_pct || num(b.fixed_fee, old.fixed_fee) !== old.fixed_fee)
    await log(req.user.name, 'preco', old.name, `Taxas do canal: ${old.commission_pct}% + R$ ${old.fixed_fee} → ${num(b.commission_pct)}% + R$ ${num(b.fixed_fee)}`);
  res.json({ ok: true });
}));

// ---------- produtos ----------
app.get('/api/products', wrap(async (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  const rows = await db.all(`SELECT id,sku,title,description,cost,price,supplier_stock,committed_stock,reserved,safety_reserve,blocked,active,updated_at,last_stock_check,last_stock_by,
      (image<>'') AS has_image FROM products WHERE active=1 AND (sku LIKE ? OR title LIKE ?) ORDER BY sku`, [q, q]);
  res.json(rows.map(withStock));
}));
app.get('/api/products/:id/image', wrap(async (req, res) => {
  const p = await db.one('SELECT image FROM products WHERE id=?', [req.params.id]);
  if (!p || !p.image) return res.status(404).end();
  if (/^https?:\/\//.test(p.image)) return res.redirect(p.image);
  const m = /^data:(.+?);base64,(.*)$/.exec(p.image); if (!m) return res.status(404).end();
  res.set({ 'Content-Type': m[1], 'Cache-Control': 'private, max-age=3600' }); res.send(Buffer.from(m[2], 'base64'));
}));
app.get('/api/products/:id', wrap(async (req, res) => {
  const p = await db.one('SELECT id,sku,title,description,cost,price,supplier_stock,committed_stock,reserved,safety_reserve,blocked,active,updated_at,(image<>\'\') AS has_image FROM products WHERE id=?', [req.params.id]);
  if (!p) throw httpErr(404, 'SKU não encontrado');
  p.suppliers = await db.all(`SELECT ps.supplier_id,ps.cost,ps.last_check,ps.responsible,s.store,s.identification FROM product_suppliers ps JOIN suppliers s ON s.id=ps.supplier_id WHERE ps.product_id=?`, [p.id]);
  p.channel_prices = await db.all('SELECT channel_id,price FROM product_channel_prices WHERE product_id=?', [p.id]);
  res.json(withStock(p));
}));

async function saveProduct(id, b, user) {
  const sku = String(b.sku || '').trim().toUpperCase(); const title = String(b.title || '').trim();
  if (!sku || !title) throw httpErr(400, 'SKU e título são obrigatórios');
  const old = id ? await db.one('SELECT * FROM products WHERE id=?', [id]) : null;
  if (id && !old) throw httpErr(404, 'SKU não encontrado');
  const cost = num(b.cost), price = num(b.price), safety = Math.max(0, int(b.safety_reserve));
  let image = old ? old.image : '';
  if (typeof b.image === 'string') {
    if (b.image && !/^data:image\/(jpeg|png|webp);base64,/.test(b.image) && !/^https?:\/\//.test(b.image)) throw httpErr(400, 'Imagem inválida');
    image = b.image;
  }
  const now = nowISO();
  try {
    if (old) {
      await db.run('UPDATE products SET sku=?,title=?,description=?,image=?,cost=?,price=?,safety_reserve=?,updated_at=? WHERE id=?',
        [sku, title, String(b.description || ''), image, cost, price, safety, now, id]);
    } else {
      const r = await db.run('INSERT INTO products(sku,title,description,image,cost,price,safety_reserve,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [sku, title, String(b.description || ''), image, cost, price, safety, now, now]);
      id = r.id;
    }
  } catch (e) { if (String(e.message).includes('UNIQUE')) throw httpErr(400, 'Já existe um SKU com esse código'); throw e; }

  if (old) {
    for (const [f, o, n] of [['custo', old.cost, cost], ['preço padrão', old.price, price]])
      if (o !== n) {
        await db.run('INSERT INTO price_history(ts,user,product_id,sku,field,old_value,new_value) VALUES (?,?,?,?,?,?,?)', [now, user.name, id, sku, f, String(o), String(n)]);
        await log(user.name, 'preco', sku, `${f}: R$ ${o} → R$ ${n}`);
      }
    if (old.title !== title || old.description !== String(b.description || '') || old.sku !== sku) await log(user.name, 'sku', sku, 'Dados do SKU editados');
  } else await log(user.name, 'sku', sku, `SKU criado: ${title}`);

  // fornecedores (cadastro complementar)
  if (Array.isArray(b.suppliers)) {
    const keep = [];
    for (const s of b.suppliers) {
      const sid = int(s.supplier_id); if (!sid) continue; keep.push(sid); const c = num(s.cost);
      const ex = await db.one('SELECT * FROM product_suppliers WHERE product_id=? AND supplier_id=?', [id, sid]);
      if (!ex) await db.run('INSERT INTO product_suppliers(product_id,supplier_id,cost,last_check,responsible) VALUES (?,?,?,?,?)', [id, sid, c, now, user.name]);
      else if (ex.cost !== c) await db.run('UPDATE product_suppliers SET cost=?,last_check=?,responsible=? WHERE id=?', [c, now, user.name, ex.id]);
      if (!ex || ex.cost !== c) await log(user.name, 'fornecedor', sku, `Custo do fornecedor #${sid}: R$ ${ex ? ex.cost : '—'} → R$ ${c}`);
    }
    const links = await db.all('SELECT supplier_id FROM product_suppliers WHERE product_id=?', [id]);
    for (const l of links) if (!keep.includes(l.supplier_id)) await db.run('DELETE FROM product_suppliers WHERE product_id=? AND supplier_id=?', [id, l.supplier_id]);
  }
  // preços por canal
  if (Array.isArray(b.channel_prices)) {
    const before = await db.all('SELECT channel_id,price FROM product_channel_prices WHERE product_id=?', [id]);
    await db.run('DELETE FROM product_channel_prices WHERE product_id=?', [id]);
    for (const cp of b.channel_prices) {
      const pr = num(cp.price); if (!(pr > 0)) continue;
      await db.run('INSERT INTO product_channel_prices(product_id,channel_id,price) VALUES (?,?,?)', [id, int(cp.channel_id), pr]);
      const o = before.find((x) => x.channel_id === int(cp.channel_id));
      if (!o || o.price !== pr) {
        const ch = await db.one('SELECT name FROM channels WHERE id=?', [int(cp.channel_id)]);
        await db.run('INSERT INTO price_history(ts,user,product_id,sku,field,old_value,new_value) VALUES (?,?,?,?,?,?,?)', [now, user.name, id, sku, `preço ${ch ? ch.name : ''}`, o ? String(o.price) : '', String(pr)]);
        await log(user.name, 'preco', sku, `Preço em ${ch ? ch.name : 'canal'}: ${o ? 'R$ ' + o.price : '—'} → R$ ${pr}`);
      }
    }
  }
  return id;
}
app.post('/api/products', wrap(async (req, res) => { const id = await saveProduct(null, req.body || {}, req.user); broadcast('refresh', { what: 'products' }); res.json({ id }); }));
app.put('/api/products/:id', wrap(async (req, res) => { const id = await saveProduct(int(req.params.id), req.body || {}, req.user); syncAsync([id]); broadcast('refresh', { what: 'products' }); res.json({ id }); }));
app.delete('/api/products/:id', wrap(async (req, res) => {
  const p = await db.one('SELECT * FROM products WHERE id=?', [req.params.id]); if (!p) throw httpErr(404, 'SKU não encontrado');
  if (p.reserved > 0) throw httpErr(400, 'Há unidades reservadas em pedidos abertos');
  await db.run('UPDATE products SET active=0, sku=sku||?, updated_at=? WHERE id=?', ['#del' + Date.now(), nowISO(), p.id]);
  await log(req.user.name, 'sku', p.sku, 'SKU arquivado'); res.json({ ok: true });
}));

// ---------- conferência de estoque ----------
app.post('/api/products/:id/stock', wrap(async (req, res) => {
  const p = await db.one('SELECT * FROM products WHERE id=?', [req.params.id]); if (!p) throw httpErr(404, 'SKU não encontrado');
  const b = req.body || {};
  const sup = Math.max(0, int(b.supplier_stock, p.supplier_stock)), com = Math.max(0, int(b.committed_stock, p.committed_stock)), saf = Math.max(0, int(b.safety_reserve, p.safety_reserve));
  const now = nowISO();
  await db.run('UPDATE products SET supplier_stock=?,committed_stock=?,safety_reserve=?,last_stock_check=?,last_stock_by=?,updated_at=? WHERE id=?', [sup, com, saf, now, req.user.name, now, p.id]);
  const np = withStock({ ...p, supplier_stock: sup, committed_stock: com, safety_reserve: saf });
  if (p.blocked && np.available > 0) {
    await db.run('UPDATE products SET blocked=0 WHERE id=?', [p.id]);
    await db.run('UPDATE alerts SET resolved=1,resolved_at=? WHERE product_id=? AND resolved=0', [now, p.id]);
    await log(req.user.name, 'estoque', p.sku, 'Anúncio desbloqueado após conferência');
  }
  await log(req.user.name, 'estoque', p.sku, `Conferência: fornecedor ${sup} · comprometido ${com} · segurança ${saf} · reservado ${p.reserved}`);
  syncAsync([p.id]); broadcast('refresh', { what: 'stock' });
  const { image, ...pub } = p; void image;
  res.json(withStock({ ...pub, supplier_stock: sup, committed_stock: com, safety_reserve: saf, blocked: p.blocked && np.available <= 0 ? 1 : 0 }));
}));

// ---------- fornecedores ----------
app.get('/api/suppliers', wrap(async (req, res) => {
  const rows = await db.all('SELECT s.*, (SELECT COUNT(*) FROM product_suppliers ps WHERE ps.supplier_id=s.id) AS skus FROM suppliers s ORDER BY s.store, s.identification');
  res.json(rows);
}));
app.get('/api/supplier-costs', wrap(async (req, res) => res.json(await db.all(
  `SELECT ps.cost,ps.last_check,ps.responsible,s.store,s.identification,p.sku,p.title FROM product_suppliers ps
   JOIN suppliers s ON s.id=ps.supplier_id JOIN products p ON p.id=ps.product_id WHERE p.active=1 ORDER BY s.store,p.sku`))));
app.post('/api/suppliers', wrap(async (req, res) => {
  const b = req.body || {}; if (!String(b.store || '').trim()) throw httpErr(400, 'Informe a loja');
  const r = await db.run('INSERT INTO suppliers(store,identification,contact,active,created_at) VALUES (?,?,?,1,?)', [b.store.trim(), String(b.identification || '').trim(), String(b.contact || ''), nowISO()]);
  await log(req.user.name, 'fornecedor', b.store, 'Fornecedor cadastrado'); res.json({ id: r.id });
}));
app.put('/api/suppliers/:id', wrap(async (req, res) => {
  const b = req.body || {}; const s = await db.one('SELECT * FROM suppliers WHERE id=?', [req.params.id]); if (!s) throw httpErr(404, 'Fornecedor não encontrado');
  await db.run('UPDATE suppliers SET store=?,identification=?,contact=?,active=? WHERE id=?', [String(b.store || s.store).trim(), String(b.identification ?? s.identification).trim(), String(b.contact ?? s.contact), b.active === 0 || b.active === false ? 0 : 1, s.id]);
  await log(req.user.name, 'fornecedor', s.store, 'Fornecedor editado'); res.json({ ok: true });
}));

// ---------- pedidos ----------
const STEPS = [
  ['separar', 'Separar / colocar a mercadoria'],
  ['compra', 'Confirmar coleta e compra com o fornecedor'],
  ['fiscal', 'Emitir documentação fiscal'],
  ['postagem', 'Embalar e postar'],
  ['comprovante', 'Registrar o comprovante e encerrar o pedido'],
];

function lineProfit(l, ch, st, totalQty) {
  const rev = l.price * l.qty;
  const commission = rev * (ch.commission_pct || 0) / 100 + (ch.fixed_fee || 0) * l.qty;
  const tax = rev * (st.tax_pct || 0) / 100;
  const pack = (st.packaging_cost || 0) * (l.qty / totalQty);
  return rev - l.p.cost * l.qty - commission - tax - pack;
}

async function receiveOrder(body, actor) {
  const t0 = Date.now();
  const ch = await db.one('SELECT * FROM channels WHERE name=? AND active=1', [String(body.channel || '')]);
  if (!ch) throw httpErr(400, 'Canal inexistente ou inativo');
  if (!Array.isArray(body.items) || !body.items.length) throw httpErr(400, 'Pedido sem itens');
  const st = await getSettings(); const lines = [];
  for (const it of body.items) {
    const p = await db.one('SELECT * FROM products WHERE sku=? AND active=1', [String(it.sku || '').toUpperCase()]);
    if (!p) throw httpErr(400, `SKU ${it.sku} não encontrado`);
    const qty = int(it.qty); if (!(qty > 0 && qty < 10000)) throw httpErr(400, 'Quantidade inválida');
    let price = num(it.price);
    if (!(price > 0)) { const cp = await db.one('SELECT price FROM product_channel_prices WHERE product_id=? AND channel_id=?', [p.id, ch.id]); price = cp ? cp.price : p.price; }
    lines.push({ p, qty, price });
  }
  const totalQty = lines.reduce((a, l) => a + l.qty, 0);
  const total = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const profits = lines.map((l) => lineProfit(l, ch, st, totalQty));
  const estProfit = profits.reduce((a, b) => a + b, 0);
  const ext = String(body.external_id || '').trim(), cust = String(body.customer || '').trim();
  const now = nowISO();

  // Reserva ATÔMICA: tudo ou nada, numa única transação.
  const tx = await db.client.transaction('write');
  let failed = null, orderId = null;
  try {
    const o = await tx.execute({ sql: 'INSERT INTO orders(channel,external_id,customer,status,total,est_profit,created_at) VALUES (?,?,?,?,?,?,?)', args: [ch.name, ext, cust, 'em_andamento', total, estProfit, now] });
    orderId = Number(o.lastInsertRowid);
    for (const l of lines) {
      const r = await tx.execute({
        sql: 'UPDATE products SET reserved=reserved+? WHERE id=? AND blocked=0 AND (MIN(committed_stock,supplier_stock)-safety_reserve-reserved)>=?',
        args: [l.qty, l.p.id, l.qty],
      });
      if (!r.rowsAffected) { failed = l; break; }
    }
    if (failed) await tx.rollback();
    else {
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        await tx.execute({ sql: 'INSERT INTO order_items(order_id,product_id,sku,title,qty,price,cost,est_profit) VALUES (?,?,?,?,?,?,?,?)', args: [orderId, l.p.id, l.p.sku, l.p.title, l.qty, l.price, l.p.cost, profits[i]] });
      }
      for (let i = 0; i < STEPS.length; i++)
        await tx.execute({ sql: 'INSERT INTO tasks(order_id,step,kind,title,created_at) VALUES (?,?,?,?,?)', args: [orderId, i + 1, STEPS[i][0], STEPS[i][1], now] });
      await tx.commit();
    }
  } catch (e) { try { await tx.rollback(); } catch { /* ignore */ } throw e; } finally { tx.close(); }

  const itemsTxt = lines.map((l) => `${l.qty}× ${l.p.sku}`).join(', ');
  if (failed) {
    // saldo insuficiente: registra o pedido, bloqueia o anúncio e gera alerta
    const o = await db.run('INSERT INTO orders(channel,external_id,customer,status,total,est_profit,created_at) VALUES (?,?,?,?,?,?,?)', [ch.name, ext, cust, 'sem_estoque', total, 0, now]);
    for (const l of lines) await db.run('INSERT INTO order_items(order_id,product_id,sku,title,qty,price,cost,est_profit) VALUES (?,?,?,?,?,?,?,0)', [o.id, l.p.id, l.p.sku, l.p.title, l.qty, l.price, l.p.cost]);
    await db.run('UPDATE products SET blocked=1 WHERE id=?', [failed.p.id]);
    const msg = `Pedido #${o.id} (${ch.name}) sem saldo para ${failed.p.sku}: anúncio bloqueado nos canais`;
    await createAlert('critico', msg, failed.p.id);
    await log(actor.name, 'pedido', `#${o.id}`, msg);
    broadcast('toast', { level: 'critical', message: msg }); broadcast('refresh', { what: 'orders' });
    syncAsync([failed.p.id]);
    return { order_id: o.id, status: 'sem_estoque', ms: Date.now() - t0 };
  }
  await log(actor.name, 'pedido', `#${orderId}`, `Pedido recebido em ${ch.name}: ${itemsTxt} — reserva feita e saldo recalculado`);
  broadcast('toast', { level: 'info', sound: true, message: `Novo pedido #${orderId} (${ch.name}): ${itemsTxt}. Separar a mercadoria.` });
  broadcast('refresh', { what: 'orders' });
  syncAsync(lines.map((l) => l.p.id)); // não bloqueia a resposta
  return { order_id: orderId, status: 'em_andamento', ms: Date.now() - t0 };
}

async function releaseReservation(orderId, consume) {
  const items = await db.all('SELECT * FROM order_items WHERE order_id=?', [orderId]);
  const tx = await db.client.transaction('write');
  try {
    for (const it of items) {
      await tx.execute({ sql: consume
        ? 'UPDATE products SET reserved=MAX(reserved-?,0), committed_stock=MAX(committed_stock-?,0), supplier_stock=MAX(supplier_stock-?,0) WHERE id=?'
        : 'UPDATE products SET reserved=MAX(reserved-?,0) WHERE id=?',
        args: consume ? [it.qty, it.qty, it.qty, it.product_id] : [it.qty, it.product_id] });
    }
    await tx.execute({ sql: 'UPDATE orders SET status=?, closed_at=? WHERE id=?', args: [consume ? 'concluido' : 'cancelado', nowISO(), orderId] });
    if (!consume) await tx.execute({ sql: "UPDATE tasks SET status='cancelado' WHERE order_id=? AND status='pendente'", args: [orderId] });
    await tx.commit();
  } catch (e) { try { await tx.rollback(); } catch { /* */ } throw e; } finally { tx.close(); }
  syncAsync(items.map((i) => i.product_id));
}

app.get('/api/orders', wrap(async (req, res) => {
  const orders = await db.all('SELECT * FROM orders ORDER BY id DESC LIMIT 200');
  const items = await db.all('SELECT order_id,sku,title,qty,price FROM order_items WHERE order_id IN (SELECT id FROM orders ORDER BY id DESC LIMIT 200)');
  orders.forEach((o) => (o.items = items.filter((i) => i.order_id === o.id)));
  res.json(orders);
}));
app.post('/api/orders', wrap(async (req, res) => res.json(await receiveOrder(req.body || {}, req.user))));
app.post('/api/orders/:id/cancel', wrap(async (req, res) => {
  const o = await db.one('SELECT * FROM orders WHERE id=?', [req.params.id]);
  if (!o || o.status !== 'em_andamento') throw httpErr(400, 'Só é possível cancelar pedidos em andamento');
  await releaseReservation(o.id, false);
  await log(req.user.name, 'pedido', `#${o.id}`, 'Pedido cancelado — reserva liberada');
  broadcast('refresh', { what: 'orders' }); res.json({ ok: true });
}));

// ---------- tarefas do operador (compras e expedição) ----------
app.get('/api/tasks', wrap(async (req, res) => {
  const rows = await db.all(`SELECT t.*, o.channel, o.external_id FROM tasks t JOIN orders o ON o.id=t.order_id
    WHERE o.status='em_andamento' ORDER BY t.order_id, t.step`);
  const items = await db.all(`SELECT order_id, sku, qty FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE status='em_andamento')`);
  res.json({ tasks: rows, items });
}));
app.post('/api/tasks/:id/done', wrap(async (req, res) => {
  const t = await db.one('SELECT * FROM tasks WHERE id=?', [req.params.id]);
  if (!t || t.status !== 'pendente') throw httpErr(409, 'Tarefa não está pendente');
  const prev = await db.one("SELECT COUNT(*) n FROM tasks WHERE order_id=? AND step<? AND status<>'feito'", [t.order_id, t.step]);
  if (prev.n) throw httpErr(409, 'Conclua as etapas anteriores primeiro');
  const note = String(req.body.note || '').trim();
  if (t.step === STEPS.length && !note) throw httpErr(400, 'Informe o comprovante (código de postagem, nº da nota, etc.)');
  await db.run("UPDATE tasks SET status='feito', done_by=?, done_at=?, note=? WHERE id=?", [req.user.name, nowISO(), note, t.id]);
  await log(req.user.name, 'expedicao', `#${t.order_id}`, `${t.title}${note ? ' — ' + note : ''}`);
  const left = await db.one("SELECT COUNT(*) n FROM tasks WHERE order_id=? AND status='pendente'", [t.order_id]);
  if (!left.n) {
    await releaseReservation(t.order_id, true);
    await log(req.user.name, 'pedido', `#${t.order_id}`, 'Pedido encerrado — estoque baixado');
    broadcast('toast', { level: 'ok', message: `Pedido #${t.order_id} encerrado.` });
  } else {
    const next = await db.one("SELECT title FROM tasks WHERE order_id=? AND status='pendente' ORDER BY step LIMIT 1", [t.order_id]);
    broadcast('toast', { level: 'info', sound: true, message: `Pedido #${t.order_id}: próxima etapa — ${next.title}` });
  }
  broadcast('refresh', { what: 'orders' }); res.json({ ok: true });
}));

// ---------- alertas ----------
app.get('/api/alerts', wrap(async (req, res) => res.json(await db.all('SELECT * FROM alerts WHERE resolved=0 ORDER BY id DESC LIMIT 100'))));
app.post('/api/alerts/:id/resolve', wrap(async (req, res) => {
  await db.run('UPDATE alerts SET resolved=1,resolved_at=? WHERE id=?', [nowISO(), req.params.id]);
  await log(req.user.name, 'alerta', '#' + req.params.id, 'Alerta resolvido'); res.json({ ok: true });
}));

// ---------- painel ----------
app.get('/api/dashboard', wrap(async (req, res) => {
  const st = await getSettings();
  const products = (await db.one('SELECT COUNT(*) n FROM products WHERE active=1')).n;
  const suppliers = (await db.one('SELECT COUNT(*) n FROM suppliers WHERE active=1')).n;
  const since = new Date(Date.now() - 8 * 86400e3).toISOString();
  const recent = await db.all("SELECT created_at FROM orders WHERE created_at>=? AND status<>'cancelado'", [since]);
  const byDay = {}; recent.forEach((o) => { const d = localDay(o.created_at); byDay[d] = (byDay[d] || 0) + 1; });
  const days = []; for (let i = 6; i >= 0; i--) { const d = localDay(Date.now() - i * 86400e3); days.push({ day: d, n: byDay[d] || 0 }); }
  const critical = (await db.one("SELECT COUNT(*) n FROM alerts WHERE resolved=0 AND level='critico'")).n;
  const pendingTasks = (await db.one("SELECT COUNT(*) n FROM tasks t JOIN orders o ON o.id=t.order_id WHERE t.status='pendente' AND o.status='em_andamento' AND t.step=(SELECT MIN(step) FROM tasks WHERE order_id=t.order_id AND status='pendente')")).n;
  res.json({ products, suppliers, ordersToday: days[6].n, goal: st.daily_goal, critical, pendingTasks, days });
}));

// ---------- relatórios ----------
app.get('/api/reports', wrap(async (req, res) => {
  const st = await getSettings(); const days = Math.min(365, Math.max(1, int(req.query.days, 30)));
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const byChannel = await db.all(`SELECT channel, COUNT(*) orders, SUM(total) revenue, SUM(est_profit) profit FROM orders WHERE status IN ('em_andamento','concluido') AND created_at>=? GROUP BY channel ORDER BY profit DESC`, [since]);
  const bySku = await db.all(`SELECT i.sku, i.title, SUM(i.qty) units, SUM(i.price*i.qty) revenue, SUM(i.est_profit) profit FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status IN ('em_andamento','concluido') AND o.created_at>=? GROUP BY i.sku, i.title ORDER BY profit DESC`, [since]);
  const prods = (await db.all('SELECT * FROM products WHERE active=1')).map(withStock);
  const stockAlerts = prods.filter((p) => p.blocked || p.listable <= st.low_stock).map((p) => ({ sku: p.sku, title: p.title, listable: p.listable, blocked: p.blocked, reserved: p.reserved, committed: p.committed_stock, safety: p.safety_reserve }));
  const chans = await db.all('SELECT * FROM channels WHERE active=1');
  const cps = await db.all('SELECT * FROM product_channel_prices');
  const priceAlerts = [];
  for (const p of prods) for (const ch of chans) {
    const cp = cps.find((x) => x.product_id === p.id && x.channel_id === ch.id);
    const price = cp ? cp.price : p.price; if (!(price > 0)) continue;
    const profit = price - p.cost - price * ch.commission_pct / 100 - ch.fixed_fee - price * st.tax_pct / 100 - st.packaging_cost;
    const margin = profit / price * 100;
    if (margin < st.min_margin_pct) priceAlerts.push({ sku: p.sku, title: p.title, channel: ch.name, price, profit, margin });
  }
  res.json({ days, byChannel, bySku, stockAlerts, priceAlerts, minMargin: st.min_margin_pct, lowStock: st.low_stock });
}));

app.get('/api/sync-log', wrap(async (req, res) => res.json(await db.all('SELECT * FROM sync_log ORDER BY id DESC LIMIT 100'))));

// ---------- histórico ----------
app.get('/api/history', wrap(async (req, res) => {
  const type = String(req.query.type || ''); const q = `%${String(req.query.q || '').trim()}%`;
  const rows = await db.all(`SELECT * FROM events WHERE (?='' OR type=?) AND (message LIKE ? OR ref LIKE ? OR user LIKE ?) ORDER BY id DESC LIMIT 300`, [type, type, q, q, q]);
  res.json(rows);
}));

// ---------- equipe ----------
app.get('/api/users', wrap(async (req, res) => {
  const rows = await db.all('SELECT id,username,name,role,shift,active FROM users ORDER BY name');
  const online = new Set([...clients].map((c) => c.user.id));
  res.json(rows.map((u) => ({ ...u, online: online.has(u.id) })));
}));
app.post('/api/users', admin, wrap(async (req, res) => {
  const b = req.body || {}; const username = String(b.username || '').trim().toLowerCase();
  if (!username || !String(b.name || '').trim()) throw httpErr(400, 'Usuário e nome são obrigatórios');
  if (String(b.password || '').length < 8) throw httpErr(400, 'Senha com ao menos 8 caracteres');
  try {
    await db.run('INSERT INTO users(username,name,password_hash,role,shift,must_change,created_at) VALUES (?,?,?,?,?,1,?)', [username, b.name.trim(), bcrypt.hashSync(b.password, 10), b.role === 'admin' ? 'admin' : 'operador', String(b.shift || ''), nowISO()]);
  } catch { throw httpErr(400, 'Esse usuário já existe'); }
  await log(req.user.name, 'usuario', username, 'Usuário criado'); res.json({ ok: true });
}));
app.put('/api/users/:id', admin, wrap(async (req, res) => {
  const b = req.body || {}; const u = await db.one('SELECT * FROM users WHERE id=?', [req.params.id]); if (!u) throw httpErr(404, 'Usuário não encontrado');
  const active = b.active === undefined ? u.active : b.active ? 1 : 0;
  if (u.id === req.user.id && !active) throw httpErr(400, 'Você não pode desativar a si mesmo');
  await db.run('UPDATE users SET name=?,role=?,shift=?,active=? WHERE id=?', [String(b.name || u.name).trim(), b.role === 'admin' ? 'admin' : b.role === 'operador' ? 'operador' : u.role, String(b.shift ?? u.shift), active, u.id]);
  if (b.password) { if (String(b.password).length < 8) throw httpErr(400, 'Senha com ao menos 8 caracteres'); await db.run('UPDATE users SET password_hash=?, must_change=1 WHERE id=?', [bcrypt.hashSync(b.password, 10), u.id]); }
  await log(req.user.name, 'usuario', u.username, 'Usuário editado'); res.json({ ok: true });
}));

// ---------- front-end ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => { // eslint-disable-line
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(err); res.status(500).json({ error: 'Erro interno' });
});

async function seedAdmin() {
  const n = (await db.one('SELECT COUNT(*) n FROM users')).n; if (n) return;
  const pwd = process.env.ADMIN_PASSWORD || 'admin12345';
  await db.run("INSERT INTO users(username,name,password_hash,role,must_change,created_at) VALUES ('admin','Administrador',?,'admin',1,?)", [bcrypt.hashSync(pwd, 10), nowISO()]);
  const defs = [['Mercado Livre', 'marketplace', 18, 0, 1], ['TikTok Shop', 'marketplace', 6, 2, 1], ['Shopee', 'marketplace', 20, 4, 0], ['Site próprio', 'site', 0, 0, 1]];
  for (const d of defs) await db.run('INSERT OR IGNORE INTO channels(name,kind,commission_pct,fixed_fee,sync_stock) VALUES (?,?,?,?,?)', d);
  console.log('Usuário inicial criado: admin /', process.env.ADMIN_PASSWORD ? '(senha de ADMIN_PASSWORD)' : 'admin12345 (será pedido para trocar no 1º acesso)');
}

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  db.init().then(seedAdmin).then(() => app.listen(PORT, () => console.log(`Sistema rodando em http://localhost:${PORT}`)))
    .catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { app, seedAdmin };
