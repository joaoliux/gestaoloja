// Dados de exemplo (opcional): npm run seed
const db = require('./db');
const { seedAdmin } = require('./server');

(async () => {
  await db.init(); await seedAdmin();
  const now = new Date().toISOString();
  let s = await db.one("SELECT id FROM suppliers WHERE store='Loja A' AND identification='Braz'");
  if (!s) { const r = await db.run("INSERT INTO suppliers(store,identification,contact,active,created_at) VALUES ('Loja A','Braz','',1,?)", [now]); s = { id: r.id }; }
  const demo = [
    ['DEMO-001', 'Produto de exemplo 1', 'Descrição de exemplo. Pode ter várias linhas.', 7.5, 26.33, 40, 30, 2],
    ['DEMO-002', 'Produto de exemplo 2', 'Outro produto para testar.', 12, 39.9, 10, 6, 1],
    ['DEMO-003', 'Produto com pouco saldo', 'Usado para testar o bloqueio por falta de saldo.', 5, 19.9, 3, 2, 1],
  ];
  for (const d of demo) {
    if (await db.one('SELECT id FROM products WHERE sku=?', [d[0]])) continue;
    const r = await db.run('INSERT INTO products(sku,title,description,cost,price,supplier_stock,committed_stock,safety_reserve,last_stock_check,last_stock_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], now, 'sistema', now, now]);
    await db.run('INSERT INTO product_suppliers(product_id,supplier_id,cost,last_check,responsible) VALUES (?,?,?,?,?)', [r.id, s.id, d[3], now, 'operador']);
  }
  console.log('Dados de exemplo criados.'); process.exit(0);
})();
