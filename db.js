// Camada de banco: libSQL (SQLite). Local = arquivo; Produção grátis = Turso (DATABASE_URL + DATABASE_AUTH_TOKEN)
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const url = process.env.DATABASE_URL || 'file:data/ecom.db';
if (url.startsWith('file:')) fs.mkdirSync(path.dirname(url.slice(5)), { recursive: true });
const client = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN });

const plain = (r) => ({ ...r });
async function all(sql, args = []) { const r = await client.execute({ sql, args }); return r.rows.map(plain); }
async function one(sql, args = []) { return (await all(sql, args))[0] || null; }
async function run(sql, args = []) {
  const r = await client.execute({ sql, args });
  return { changes: r.rowsAffected, id: Number(r.lastInsertRowid || 0) };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'operador', shift TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
  cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0,
  supplier_stock INTEGER NOT NULL DEFAULT 0, committed_stock INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0, safety_reserve INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  last_stock_check TEXT, last_stock_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store TEXT NOT NULL, identification TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS product_suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL,
  cost REAL NOT NULL DEFAULT 0, last_check TEXT, responsible TEXT, UNIQUE(product_id, supplier_id));
CREATE TABLE IF NOT EXISTS channels(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, kind TEXT NOT NULL DEFAULT 'marketplace',
  commission_pct REAL NOT NULL DEFAULT 0, fixed_fee REAL NOT NULL DEFAULT 0,
  sync_stock INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS product_channel_prices(
  product_id INTEGER NOT NULL, channel_id INTEGER NOT NULL, price REAL NOT NULL,
  PRIMARY KEY(product_id, channel_id));
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, external_id TEXT NOT NULL DEFAULT '',
  customer TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, total REAL NOT NULL DEFAULT 0,
  est_profit REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL, closed_at TEXT);
CREATE TABLE IF NOT EXISTS order_items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
  sku TEXT NOT NULL, title TEXT NOT NULL, qty INTEGER NOT NULL, price REAL NOT NULL,
  cost REAL NOT NULL, est_profit REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS tasks(
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, step INTEGER NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pendente', done_by TEXT, done_at TEXT,
  note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user TEXT NOT NULL DEFAULT 'sistema',
  type TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'critico',
  message TEXT NOT NULL, product_id INTEGER, resolved INTEGER NOT NULL DEFAULT 0, resolved_at TEXT);
CREATE TABLE IF NOT EXISTS sync_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, channel TEXT NOT NULL, sku TEXT NOT NULL,
  qty INTEGER NOT NULL, status TEXT NOT NULL, ms INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS price_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user TEXT NOT NULL, product_id INTEGER NOT NULL,
  sku TEXT NOT NULL, field TEXT NOT NULL, old_value TEXT, new_value TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_tasks_order ON tasks(order_id);
`;

const DEFAULT_SETTINGS = {
  daily_goal: '40',        // meta de pedidos por dia
  tax_pct: '6',            // imposto estimado (% do faturamento)
  packaging_cost: '1.5',   // embalagem + frete por pedido (R$)
  min_margin_pct: '15',    // alerta de preço abaixo desta margem
  low_stock: '3',          // alerta de estoque anunciável baixo
};

async function init() {
  await client.executeMultiple(SCHEMA);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await run('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)', [k, v]);
  }
}

module.exports = { client, all, one, run, init };
