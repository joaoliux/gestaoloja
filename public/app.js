(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (n) => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
const dt = (iso) => iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' às') : '—';
const N = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

let ME = null, CHANNELS = [], SETTINGS = {};
const isAdmin = () => ME && ME.role === 'admin';

async function api(url, method = 'GET', body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch { /* sem corpo */ }
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('Sessão expirada'); }
  if (!r.ok) throw new Error((data && data.error) || 'Erro ' + r.status);
  return data;
}
const safe = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, 'critical'); } };

// ---------- UI helpers ----------
function toast(msg, level = 'info', sound = false) {
  const t = document.createElement('div'); t.className = 'toast ' + level; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), level === 'critical' ? 12000 : 7000);
  if (sound) beep();
}
function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(); const g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.08; o.start(); setTimeout(() => { o.stop(); c.close(); }, 180); } catch { /* sem áudio */ } }
function modal(html, { wide = false, onMount, closable = true } = {}) {
  closeModal();
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}">${html}</div>`;
  if (closable) bg.addEventListener('mousedown', (e) => { if (e.target === bg) closeModal(); });
  $('#modalRoot').appendChild(bg); if (onMount) onMount(bg);
  return bg;
}
function closeModal() { $('#modalRoot').innerHTML = ''; }
function lightbox(src) { modal(`<img class="lightbox" src="${esc(src)}" alt="">`, {}); const m = $('.modal'); m.style.padding = '0'; m.style.background = 'transparent'; m.style.border = '0'; m.style.width = 'auto'; }

// ---------- login ----------
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); if (es) { es.close(); es = null; } }
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#loginErr').textContent = '';
  const f = new FormData(e.target);
  try { await api('/api/login', 'POST', { username: f.get('username'), password: f.get('password') }); e.target.reset(); await boot(); }
  catch (er) { $('#loginErr').textContent = er.message; }
});
$('#btnOut').onclick = async () => { await api('/api/logout', 'POST'); location.hash = ''; showLogin(); };
$('#btnPwd').onclick = () => passwordModal(false);

function passwordModal(forced) {
  modal(`<h2>${forced ? 'Defina uma nova senha para continuar' : 'Alterar senha'}</h2>
    <form id="pwdForm" class="form">
      <label class="full">Senha atual<input type="password" name="current" required autocomplete="current-password"></label>
      <label class="full">Nova senha (mín. 8 caracteres)<input type="password" name="next" minlength="8" required autocomplete="new-password"></label>
      <div class="full row"><button class="btn primary">Salvar</button>${forced ? '' : '<button type="button" class="btn" data-close>Cancelar</button>'}</div>
    </form>`, { closable: !forced, onMount: (m) => {
      $('[data-close]', m)?.addEventListener('click', closeModal);
      $('#pwdForm', m).addEventListener('submit', safe(async (e) => { e.preventDefault(); const f = new FormData(e.target); await api('/api/password', 'POST', { current: f.get('current'), next: f.get('next') }); ME.must_change = 0; closeModal(); toast('Senha alterada', 'ok'); }));
    } });
}

// ---------- tempo real ----------
let es = null;
function connectStream() {
  if (es) es.close(); es = new EventSource('/api/stream');
  es.addEventListener('toast', (e) => { const d = JSON.parse(e.data); toast(d.message, d.level, d.sound); });
  es.addEventListener('refresh', () => { refreshBadges(); const busy = $('#modalRoot').children.length || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName); if (!busy && LIVE.has(currentRoute())) render(); });
}
const LIVE = new Set(['overview', 'pedidos', 'expedicao', 'estoque', 'produtos']);

// ---------- rotas ----------
const ROUTES = [
  ['overview', 'Visão geral', pOverview],
  ['produtos', 'Produtos e SKUs', pProdutos],
  ['fornecedores', 'Lojas e fornecedores', pFornecedores],
  ['estoque', 'Conferência de estoque', pEstoque],
  ['pedidos', 'Pedidos de todos os canais', pPedidos],
  ['precificacao', 'Precificação e margens', pPrecificacao],
  ['expedicao', 'Compras e expedição', pExpedicao],
  ['equipe', 'Equipes e turnos', pEquipe],
  ['relatorios', 'Relatórios de lucratividade e alertas', pRelatorios],
  ['historico', 'Preços e histórico de alterações', pHistorico],
];
const currentRoute = () => (location.hash.slice(1) || 'overview');
async function render() {
  const id = currentRoute(); const r = ROUTES.find((x) => x[0] === id) || ROUTES[0];
  $$('#menu a').forEach((a) => a.classList.toggle('on', a.dataset.r === r[0]));
  try { await r[2](); } catch (e) { if (e.message !== 'Sessão expirada') $('#main').innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', () => { if (ME) render(); });

async function refreshBadges() {
  try {
    const d = await api('/api/dashboard');
    setBadge('overview', d.critical); setBadge('expedicao', d.pendingTasks);
  } catch { /* ignore */ }
}
function setBadge(route, n) { const a = $(`#menu a[data-r="${route}"]`); if (!a) return; $('.badge', a)?.remove(); if (n > 0) a.insertAdjacentHTML('beforeend', `<span class="badge">${n}</span>`); }

async function boot() {
  try { ME = await api('/api/me'); } catch { return showLogin(); }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#meName').textContent = ME.name; $('#meRole').textContent = ME.role === 'admin' ? 'Administrador' : 'Operador';
  $('#menu').innerHTML = ROUTES.map(([id, label]) => `<a href="#${id}" data-r="${id}"><span>${label}</span></a>`).join('');
  CHANNELS = await api('/api/channels'); SETTINGS = await api('/api/settings');
  connectStream(); await render(); refreshBadges();
  if (ME.must_change) passwordModal(true);
}

// ---------- cálculo de margem ----------
function calc({ cost, qty, price, commPct, fixed = 0, taxPct, pack }) {
  const rev = price * qty, goods = cost * qty, comm = rev * commPct / 100, fee = fixed * qty, tax = rev * taxPct / 100;
  const profit = rev - goods - comm - fee - tax - pack;
  return { rev, goods, comm, fee, tax, pack, profit, margin: rev ? profit / rev * 100 : 0 };
}
const marginClass = (m) => (m < 0 ? 'neg' : m < (SETTINGS.min_margin_pct || 0) ? 'neg' : 'pos');

// ---------- Visão geral ----------
async function pOverview() {
  const [d, alerts] = await Promise.all([api('/api/dashboard'), api('/api/alerts')]);
  const max = Math.max(1, ...d.days.map((x) => x.n)); const prog = Math.min(100, d.goal ? d.ordersToday / d.goal * 100 : 0);
  $('#main').innerHTML = `
  <div class="head"><div><h1>Central de operações</h1><div class="muted">Resumo do dia — ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: 'long' })}</div></div></div>
  <div class="grid4">
    <div class="card kpi"><div class="l">Produtos cadastrados</div><div class="v">${d.products}</div></div>
    <div class="card kpi"><div class="l">Fornecedores ativos</div><div class="v">${d.suppliers}</div></div>
    <div class="card kpi"><div class="l">Pedidos hoje / meta</div><div class="v">${d.ordersToday} <span class="muted" style="font-size:16px">/ ${d.goal}</span></div><div class="bar"><i style="width:${prog}%"></i></div></div>
    <div class="card kpi ${d.critical ? 'bad' : 'good'}"><div class="l">Pendências críticas</div><div class="v">${d.critical}</div></div>
  </div>
  <div class="two">
    <div class="card"><h2>Menu principal</h2><div class="menu-list">${ROUTES.slice(1).map(([id, l]) => `<a href="#${id}"><span>${l}</span><span class="muted">→</span></a>`).join('')}</div></div>
    <div style="display:grid;gap:16px;align-content:start">
      <div class="card"><h2>Pendências críticas</h2>
        ${alerts.length ? alerts.map((a) => `<div class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)"><div><span class="tag bad">crítico</span> ${esc(a.message)}<div class="muted small">${dt(a.ts)}</div></div><button class="btn small" data-res="${a.id}">Resolver</button></div>`).join('') : '<div class="muted">Nada crítico no momento 🎉</div>'}
        ${d.pendingTasks ? `<p><a href="#expedicao">${d.pendingTasks} tarefa(s) de expedição aguardando o operador →</a></p>` : ''}
      </div>
      <div class="card"><h2>Pedidos — últimos 7 dias</h2><div class="chart">${d.days.map((x) => `<div><i style="height:${Math.round(x.n / max * 70)}px"></i>${x.n}<br>${x.day.slice(8)}/${x.day.slice(5, 7)}</div>`).join('')}</div></div>
    </div>
  </div>`;
  $$('[data-res]').forEach((b) => b.onclick = safe(async () => { await api(`/api/alerts/${b.dataset.res}/resolve`, 'POST'); render(); refreshBadges(); }));
}

// ---------- Produtos e SKUs ----------
let prodQuery = '';
async function pProdutos() {
  $('#main').innerHTML = `<div class="head"><h1>Produtos e SKUs</h1><div class="row"><input id="q" placeholder="Buscar SKU ou título…" value="${esc(prodQuery)}" style="width:240px"><button class="btn primary" id="newSku">+ Novo SKU</button></div></div><div id="list"></div>`;
  $('#newSku').onclick = () => openProduct();
  let t; $('#q').oninput = (e) => { prodQuery = e.target.value; clearTimeout(t); t = setTimeout(loadList, 250); };
  await loadList();
  async function loadList() {
    const rows = await api('/api/products?q=' + encodeURIComponent(prodQuery));
    $('#list').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th></th><th>Foto</th><th>SKU</th><th>Título</th><th class="num">Custo</th><th class="num">Preço</th><th class="num">Anunciável</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map((p) => `<tr data-id="${p.id}"><td><span class="chev" data-chev>▸</span></td>
      <td>${p.has_image ? `<img class="thumb" data-img="/api/products/${p.id}/image?v=${encodeURIComponent(p.updated_at)}" src="/api/products/${p.id}/image?v=${encodeURIComponent(p.updated_at)}" alt="">` : '<div class="thumb empty"></div>'}</td>
      <td><strong>${esc(p.sku)}</strong></td><td>${esc(p.title)}</td><td class="num">${brl(p.cost)}</td><td class="num">${brl(p.price)}</td>
      <td class="num">${p.listable}</td><td>${p.blocked ? '<span class="tag bad">bloqueado</span>' : p.listable <= (SETTINGS.low_stock || 0) ? '<span class="tag warn">baixo</span>' : '<span class="tag ok">ok</span>'}</td>
      <td class="num"><button class="btn small" data-edit>Editar</button></td></tr>
      <tr class="desc hidden"><td></td><td colspan="8">${esc(p.description) || '<em>Sem descrição</em>'}</td></tr>`).join('') || '<tr><td colspan="9" class="muted" style="padding:20px">Nenhum SKU. Clique em “+ Novo SKU”.</td></tr>'}
    </tbody></table></div>`;
    $$('#list tr[data-id]').forEach((tr) => {
      const next = tr.nextElementSibling;
      $('[data-chev]', tr).onclick = (e) => { next.classList.toggle('hidden'); e.target.textContent = next.classList.contains('hidden') ? '▸' : '▾'; };
      $('[data-edit]', tr).onclick = () => openProduct(tr.dataset.id);
      const im = $('[data-img]', tr); if (im) im.onclick = () => lightbox(im.dataset.img);
    });
  }
}

function resizeImage(file, max = 900) {
  return new Promise((resolve, reject) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82)); };
    img.onerror = () => reject(new Error('Não foi possível ler a imagem')); img.src = url;
  });
}

async function openProduct(id) {
  const [suppliers, p] = await Promise.all([api('/api/suppliers'), id ? api('/api/products/' + id) : Promise.resolve(null)]);
  const prod = p || { sku: '', title: '', description: '', cost: 0, price: 0, safety_reserve: 0, suppliers: [], channel_prices: [], has_image: 0 };
  let sup = prod.suppliers.map((s) => ({ ...s })); let image; // undefined = manter
  const prices = {}; prod.channel_prices.forEach((c) => (prices[c.channel_id] = c.price));
  const activeSup = suppliers.filter((s) => s.active);

  modal(`<h2>${id ? 'Editar SKU' : 'Novo SKU'}</h2>
  <form id="pf" class="form">
    <label>SKU<input name="sku" value="${esc(prod.sku)}" required></label>
    <label class="full" style="grid-column:span 2">Título<input name="title" value="${esc(prod.title)}" required></label>
    <label class="full">Descrição<textarea name="description">${esc(prod.description)}</textarea></label>
    <div class="full row"><div><img id="pimg" class="thumb ${prod.has_image ? '' : 'empty'}" style="width:64px;height:64px" ${prod.has_image ? `src="/api/products/${prod.id}/image?v=${Date.now()}"` : ''} alt=""></div>
      <label style="flex:1">Foto<input type="file" id="pfile" accept="image/*"></label><button type="button" class="btn small" id="prem">Remover foto</button></div>
    <label>Custo (R$)<input name="cost" type="number" step="0.01" min="0" value="${prod.cost}"></label>
    <label>Preço padrão (R$)<input name="price" type="number" step="0.01" min="0" value="${prod.price}"></label>
    <label>Reserva de segurança (un.)<input name="safety_reserve" type="number" step="1" min="0" value="${prod.safety_reserve}"></label>
  </form>
  <h3>Cadastro complementar — fornecedor</h3>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Loja</th><th>Identificação</th><th class="num">Custo atualizado</th><th>Última conferência</th><th>Responsável</th><th></th></tr></thead><tbody id="suprows"></tbody></table></div>
  <div class="row" style="margin-top:8px"><select id="supsel" style="max-width:260px"><option value="">Selecione o fornecedor…</option>${activeSup.map((s) => `<option value="${s.id}">${esc(s.store)} — ${esc(s.identification)}</option>`).join('')}</select>
    <input id="supcost" type="number" step="0.01" min="0" placeholder="Custo R$" style="max-width:120px"><button type="button" class="btn" id="supadd">Adicionar</button></div>
  ${activeSup.length ? '' : '<div class="muted small">Cadastre fornecedores em “Lojas e fornecedores”.</div>'}
  <h3>Preço por canal e margem estimada</h3>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Canal</th><th class="num">Taxa</th><th class="num">Preço (R$)</th><th class="num">Lucro/un.</th><th class="num">Margem</th></tr></thead><tbody id="chrows"></tbody></table></div>
  <div class="muted small">Imposto (${pct(SETTINGS.tax_pct)}) e embalagem+frete (${brl(SETTINGS.packaging_cost)}/pedido) vêm dos parâmetros gerais. Deixe o preço vazio para usar o preço padrão.</div>
  <div class="row" style="margin-top:16px;justify-content:space-between"><div class="row"><button class="btn primary" id="psave">Salvar</button><button class="btn" id="pcancel">Cancelar</button></div>${id ? '<button class="btn danger" id="pdel">Arquivar SKU</button>' : ''}</div>`,
  { wide: true, onMount: (m) => {
    const drawSup = () => { $('#suprows', m).innerHTML = sup.map((s, i) => `<tr><td>${esc(s.store)}</td><td>${esc(s.identification)}</td><td class="num"><input type="number" step="0.01" min="0" value="${s.cost}" data-sc="${i}"></td><td>${s.last_check ? dt(s.last_check) : 'ao salvar'}</td><td>${esc(s.responsible || ME.name)}</td><td><button type="button" class="btn small danger" data-sd="${i}">✕</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhum fornecedor vinculado</td></tr>';
      $$('[data-sc]', m).forEach((i) => (i.oninput = () => (sup[i.dataset.sc].cost = N(i.value)))); $$('[data-sd]', m).forEach((b) => (b.onclick = () => { sup.splice(b.dataset.sd, 1); drawSup(); })); };
    const drawCh = () => {
      const cost = N($('[name=cost]', m).value), base = N($('[name=price]', m).value);
      $('#chrows', m).innerHTML = CHANNELS.filter((c) => c.active).map((c) => `<tr><td>${esc(c.name)}</td><td class="num muted">${pct(c.commission_pct)} + ${brl(c.fixed_fee)}</td>
        <td class="num"><input type="number" step="0.01" min="0" data-cp="${c.id}" value="${prices[c.id] ?? ''}" placeholder="${base || ''}"></td><td class="num" data-lp="${c.id}"></td><td class="num" data-mg="${c.id}"></td></tr>`).join('');
      const upd = () => CHANNELS.filter((c) => c.active).forEach((c) => { const pr = prices[c.id] || N($('[name=price]', m).value); const r = calc({ cost: N($('[name=cost]', m).value), qty: 1, price: pr, commPct: c.commission_pct, fixed: c.fixed_fee, taxPct: SETTINGS.tax_pct, pack: SETTINGS.packaging_cost });
        $(`[data-lp="${c.id}"]`, m).textContent = pr ? brl(r.profit) : '—'; const mg = $(`[data-mg="${c.id}"]`, m); mg.textContent = pr ? pct(r.margin) : '—'; mg.className = 'num ' + (pr ? marginClass(r.margin) : ''); });
      $$('[data-cp]', m).forEach((i) => (i.oninput = () => { prices[i.dataset.cp] = N(i.value); upd(); })); upd(); void cost;
      $('[name=cost]', m).oninput = $('[name=price]', m).oninput = upd;
    };
    drawSup(); drawCh();
    $('#supadd', m).onclick = () => { const sid = N($('#supsel', m).value); if (!sid) return; if (sup.some((s) => s.supplier_id === sid)) return toast('Fornecedor já vinculado', 'critical'); const s = suppliers.find((x) => x.id === sid); sup.push({ supplier_id: sid, store: s.store, identification: s.identification, cost: N($('#supcost', m).value), last_check: null, responsible: ME.name }); $('#supcost', m).value = ''; drawSup(); };
    $('#pfile', m).onchange = safe(async (e) => { const f = e.target.files[0]; if (!f) return; image = await resizeImage(f); const im = $('#pimg', m); im.src = image; im.classList.remove('empty'); });
    $('#prem', m).onclick = () => { image = ''; const im = $('#pimg', m); im.removeAttribute('src'); im.classList.add('empty'); };
    $('#pcancel', m).onclick = closeModal;
    $('#pdel', m)?.addEventListener('click', safe(async () => { if (!confirm('Arquivar este SKU?')) return; await api('/api/products/' + id, 'DELETE'); closeModal(); render(); }));
    $('#psave', m).onclick = safe(async () => {
      const f = new FormData($('#pf', m));
      if (!$('#pf', m).reportValidity()) return;
      const body = { sku: f.get('sku'), title: f.get('title'), description: f.get('description'), cost: N(f.get('cost')), price: N(f.get('price')), safety_reserve: N(f.get('safety_reserve')),
        suppliers: sup.map((s) => ({ supplier_id: s.supplier_id, cost: s.cost })), channel_prices: Object.entries(prices).filter(([, v]) => v > 0).map(([k, v]) => ({ channel_id: +k, price: v })) };
      if (image !== undefined) body.image = image;
      await api(id ? '/api/products/' + id : '/api/products', id ? 'PUT' : 'POST', body); closeModal(); toast('SKU salvo', 'ok'); render();
    });
  } });
}

// ---------- Fornecedores ----------
async function pFornecedores() {
  const [sups, costs] = await Promise.all([api('/api/suppliers'), api('/api/supplier-costs')]);
  $('#main').innerHTML = `<div class="head"><h1>Lojas e fornecedores</h1><button class="btn primary" id="newSup">+ Novo fornecedor</button></div>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Loja</th><th>Identificação</th><th>Contato</th><th class="num">SKUs</th><th>Status</th><th></th></tr></thead><tbody>
  ${sups.map((s) => `<tr><td><strong>${esc(s.store)}</strong></td><td>${esc(s.identification)}</td><td>${esc(s.contact)}</td><td class="num">${s.skus}</td><td>${s.active ? '<span class="tag ok">ativo</span>' : '<span class="tag">inativo</span>'}</td><td class="num"><button class="btn small" data-e="${s.id}">Editar</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:20px">Nenhum fornecedor cadastrado.</td></tr>'}</tbody></table></div>
  <h3>Custos por SKU (cadastro complementar)</h3>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Loja</th><th>Identificação</th><th>SKU</th><th class="num">Custo atualizado</th><th>Última conferência</th><th>Responsável</th></tr></thead><tbody>
  ${costs.map((c) => `<tr><td>${esc(c.store)}</td><td>${esc(c.identification)}</td><td>${esc(c.sku)} <span class="muted">${esc(c.title)}</span></td><td class="num">${brl(c.cost)}</td><td>${dt(c.last_check)}</td><td>${esc(c.responsible)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:14px">Vincule fornecedores aos SKUs na tela de Produtos.</td></tr>'}</tbody></table></div>`;
  const edit = (s) => modal(`<h2>${s ? 'Editar' : 'Novo'} fornecedor</h2><form id="sf" class="form">
    <label>Loja<input name="store" required value="${esc(s?.store)}"></label><label>Identificação<input name="identification" value="${esc(s?.identification)}"></label>
    <label class="full">Contato<input name="contact" value="${esc(s?.contact)}"></label>
    ${s ? `<label>Status<select name="active"><option value="1" ${s.active ? 'selected' : ''}>Ativo</option><option value="0" ${s.active ? '' : 'selected'}>Inativo</option></select></label>` : ''}
    <div class="full row"><button class="btn primary">Salvar</button><button type="button" class="btn" data-close>Cancelar</button></div></form>`,
  { onMount: (m) => { $('[data-close]', m).onclick = closeModal; $('#sf', m).onsubmit = safe(async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (f.active !== undefined) f.active = +f.active; await api(s ? '/api/suppliers/' + s.id : '/api/suppliers', s ? 'PUT' : 'POST', f); closeModal(); render(); }); } });
  $('#newSup').onclick = () => edit(); $$('[data-e]').forEach((b) => (b.onclick = () => edit(sups.find((s) => s.id == b.dataset.e))));
}

// ---------- Conferência de estoque ----------
async function pEstoque() {
  const rows = await api('/api/products');
  $('#main').innerHTML = `<div class="head"><div><h1>Conferência de estoque</h1><div class="muted">Anunciável = menor valor entre (informado pelo fornecedor, comprometido) − reserva de segurança − reservado em pedidos. Nunca passa do comprometido menos a reserva.</div></div></div>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>SKU</th><th>Título</th><th class="num">Estoque informado (fornecedor)</th><th class="num">Comprometido (reservado p/ nós)</th><th class="num">Reserva de segurança</th><th class="num">Reservado em pedidos</th><th class="num">Anunciável</th><th>Última conferência</th><th></th></tr></thead><tbody>
  ${rows.map((p) => `<tr data-id="${p.id}" data-res="${p.reserved}"><td><strong>${esc(p.sku)}</strong></td><td>${esc(p.title)}${p.blocked ? ' <span class="tag bad">bloqueado</span>' : ''}</td>
  <td class="num"><input type="number" min="0" data-f="supplier_stock" value="${p.supplier_stock}"></td><td class="num"><input type="number" min="0" data-f="committed_stock" value="${p.committed_stock}"></td>
  <td class="num"><input type="number" min="0" data-f="safety_reserve" value="${p.safety_reserve}"></td><td class="num">${p.reserved}</td><td class="num"><strong data-l>${p.listable}</strong></td>
  <td class="small muted">${p.last_stock_check ? `${dt(p.last_stock_check)}<br>${esc(p.last_stock_by)}` : '—'}</td><td class="num"><button class="btn small primary" data-s>Salvar</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted" style="padding:20px">Cadastre SKUs primeiro.</td></tr>'}</tbody></table></div>`;
  $$('tr[data-id]').forEach((tr) => {
    const v = (f) => Math.max(0, parseInt($(`[data-f=${f}]`, tr).value, 10) || 0);
    const upd = () => { $('[data-l]', tr).textContent = Math.max(0, Math.min(v('committed_stock'), v('supplier_stock')) - v('safety_reserve') - Number(tr.dataset.res)); };
    $$('input', tr).forEach((i) => i.addEventListener('input', upd));
    $('[data-s]', tr).onclick = safe(async () => { await api(`/api/products/${tr.dataset.id}/stock`, 'POST', { supplier_stock: v('supplier_stock'), committed_stock: v('committed_stock'), safety_reserve: v('safety_reserve') }); toast('Conferência registrada por ' + ME.name + ' e estoque sincronizado', 'ok'); render(); });
  });
}

// ---------- Pedidos ----------
const STATUS = { em_andamento: ['em andamento', 'warn'], concluido: ['concluído', 'ok'], sem_estoque: ['sem estoque', 'bad'], cancelado: ['cancelado', ''] };
async function pPedidos() {
  const orders = await api('/api/orders');
  $('#main').innerHTML = `<div class="head"><div><h1>Pedidos de todos os canais</h1><div class="muted">Os canais ainda não estão conectados. Use “Simular pedido” para testar a reserva, o bloqueio e as tarefas do operador.</div></div><button class="btn primary" id="sim">+ Simular pedido</button></div>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>#</th><th>Recebido</th><th>Canal</th><th>Itens</th><th class="num">Total</th><th class="num">Lucro est.</th><th>Status</th><th></th></tr></thead><tbody>
  ${orders.map((o) => `<tr><td>${o.id}</td><td>${dt(o.created_at)}</td><td>${esc(o.channel)}${o.external_id ? ` <span class="muted small">${esc(o.external_id)}</span>` : ''}</td><td>${o.items.map((i) => `${i.qty}× ${esc(i.sku)}`).join(', ')}</td><td class="num">${brl(o.total)}</td><td class="num">${o.status === 'sem_estoque' ? '—' : brl(o.est_profit)}</td>
  <td><span class="tag ${STATUS[o.status][1]}">${STATUS[o.status][0]}</span></td><td class="num">${o.status === 'em_andamento' ? `<button class="btn small danger" data-c="${o.id}">Cancelar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted" style="padding:20px">Nenhum pedido ainda.</td></tr>'}</tbody></table></div>`;
  $$('[data-c]').forEach((b) => (b.onclick = safe(async () => { if (!confirm('Cancelar pedido e liberar a reserva?')) return; await api(`/api/orders/${b.dataset.c}/cancel`, 'POST'); render(); })));
  $('#sim').onclick = safe(async () => {
    const prods = await api('/api/products'); if (!prods.length) return toast('Cadastre um SKU antes', 'critical');
    const opts = prods.map((p) => `<option value="${esc(p.sku)}">${esc(p.sku)} — ${esc(p.title)} (anunciável ${p.listable})</option>`).join('');
    modal(`<h2>Simular pedido recebido</h2><form id="of" class="form">
      <label>Canal<select name="channel">${CHANNELS.filter((c) => c.active).map((c) => `<option>${esc(c.name)}</option>`).join('')}</select></label>
      <label>Nº no canal (opcional)<input name="external_id"></label><label class="full">Cliente (opcional)<input name="customer"></label>
      <div class="full" id="lines"></div><div class="full"><button type="button" class="btn small" id="addl">+ item</button></div>
      <div class="full row"><button class="btn primary">Receber pedido</button><button type="button" class="btn" data-close>Cancelar</button></div></form>`,
    { onMount: (m) => {
      const addLine = () => $('#lines', m).insertAdjacentHTML('beforeend', `<div class="row" style="margin-bottom:6px"><select data-sku style="flex:1">${opts}</select><input data-qty type="number" min="1" value="1" style="width:80px"></div>`);
      addLine(); $('#addl', m).onclick = addLine; $('[data-close]', m).onclick = closeModal;
      $('#of', m).onsubmit = safe(async (e) => { e.preventDefault(); const f = new FormData(e.target);
        const items = $$('#lines .row', m).map((r) => ({ sku: $('[data-sku]', r).value, qty: +$('[data-qty]', r).value }));
        const r = await api('/api/orders', 'POST', { channel: f.get('channel'), external_id: f.get('external_id'), customer: f.get('customer'), items }); closeModal();
        toast(r.status === 'sem_estoque' ? 'Sem saldo: anúncio bloqueado e alerta gerado.' : `Pedido #${r.order_id} recebido e reservado em ${r.ms} ms.`, r.status === 'sem_estoque' ? 'critical' : 'ok'); render(); });
    } });
  });
}

// ---------- Precificação ----------
async function pPrecificacao() {
  [CHANNELS, SETTINGS] = await Promise.all([api('/api/channels'), api('/api/settings')]);
  const prods = await api('/api/products'); const ro = isAdmin() ? '' : 'disabled';
  $('#main').innerHTML = `<div class="head"><h1>Precificação e margens</h1></div>
  <div class="two"><div class="card"><h2>Simulador de lucratividade</h2>
    <div class="form sim">
      <label class="full">Carregar de um SKU<select id="s_sku"><option value="">— digitar manualmente —</option>${prods.map((p) => `<option value="${p.id}">${esc(p.sku)} — ${esc(p.title)}</option>`).join('')}</select></label>
      <label class="full">Marketplace (preenche comissão e taxa fixa)<select id="s_chan"><option value="">— personalizado —</option>${CHANNELS.map((c) => `<option value="${c.id}">${esc(c.name)} (${pct(c.commission_pct)} + ${brl(c.fixed_fee)})</option>`).join('')}</select></label>
      <label>Custo por unidade (R$)<input id="s_cost" type="number" step="0.01" value="7.50"></label><label>Quantidade<input id="s_qty" type="number" step="1" min="1" value="3"></label>
      <label>Preço de venda (R$/un.)<input id="s_price" type="number" step="0.01" value="26.33"></label><label>Comissão (%)<input id="s_comm" type="number" step="0.01" value="18"></label>
      <label>Taxa fixa da plataforma (R$/un.)<input id="s_fixed" type="number" step="0.01" value="0"></label><label>Imposto estimado (%)<input id="s_tax" type="number" step="0.01" value="6"></label>
      <label class="full">Embalagem + frete (R$ por pedido)<input id="s_pack" type="number" step="0.01" value="1.50"></label>
    </div>
    <h3>Resultado</h3><div class="res" id="s_res"></div></div>
  <div style="display:grid;gap:16px;align-content:start">
    <div class="card"><h2>Marketplaces e taxas por produto</h2><div class="muted small" style="margin-bottom:8px">Defina o que cada plataforma cobra: % de comissão + taxa fixa por unidade. Isso alimenta o simulador, as margens dos SKUs e os relatórios.</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Canal</th><th class="num">Comissão %</th><th class="num">Taxa fixa R$/un.</th><th>Sinc.</th><th>Ativo</th><th></th></tr></thead><tbody>
      ${CHANNELS.map((c) => `<tr data-ch="${c.id}"><td><input data-k="name" value="${esc(c.name)}" ${ro} style="max-width:140px"></td><td class="num"><input data-k="commission_pct" type="number" step="0.01" value="${c.commission_pct}" ${ro} style="max-width:80px"></td><td class="num"><input data-k="fixed_fee" type="number" step="0.01" value="${c.fixed_fee}" ${ro} style="max-width:80px"></td>
      <td><input type="checkbox" data-k="sync_stock" ${c.sync_stock ? 'checked' : ''} ${ro} style="width:auto"></td><td><input type="checkbox" data-k="active" ${c.active ? 'checked' : ''} ${ro} style="width:auto"></td><td>${isAdmin() ? '<button class="btn small primary" data-sv>Salvar</button>' : ''}</td></tr>`).join('')}</tbody></table></div>
      ${isAdmin() ? `<div class="row" style="margin-top:8px"><input id="nc_name" placeholder="Novo marketplace (ex.: Amazon)" style="max-width:200px"><input id="nc_pct" type="number" step="0.01" placeholder="Comissão %" style="max-width:110px"><input id="nc_fee" type="number" step="0.01" placeholder="Taxa R$/un." style="max-width:110px"><button class="btn" id="nc_add">Adicionar</button></div>` : '<div class="muted small">Somente administradores editam as taxas.</div>'}</div>
    <div class="card"><h2>Parâmetros gerais</h2><div class="form">
      <label>Meta de pedidos/dia<input id="g_daily" type="number" value="${SETTINGS.daily_goal}" ${ro}></label><label>Imposto estimado (%)<input id="g_tax" type="number" step="0.01" value="${SETTINGS.tax_pct}" ${ro}></label>
      <label>Embalagem + frete por pedido (R$)<input id="g_pack" type="number" step="0.01" value="${SETTINGS.packaging_cost}" ${ro}></label><label>Margem mínima (%)<input id="g_min" type="number" step="0.01" value="${SETTINGS.min_margin_pct}" ${ro}></label>
      <label>Alerta de estoque baixo (≤ un.)<input id="g_low" type="number" value="${SETTINGS.low_stock}" ${ro}></label></div>
      ${isAdmin() ? '<div style="margin-top:10px"><button class="btn primary" id="g_save">Salvar parâmetros</button></div>' : ''}</div></div></div>`;
  const g = (id) => N($('#' + id).value);
  const sim = () => {
    const r = calc({ cost: g('s_cost'), qty: g('s_qty') || 1, price: g('s_price'), commPct: g('s_comm'), fixed: g('s_fixed'), taxPct: g('s_tax'), pack: g('s_pack') });
    const line = (l, v, c = '') => `<div><span>${l}</span><span class="${c}">${v}</span></div>`;
    $('#s_res').innerHTML = line('Faturamento', brl(round2(r.rev))) + line('Mercadoria', '− ' + brl(round2(r.goods))) + line('Comissão', '− ' + brl(round2(r.comm))) + (r.fee ? line('Taxa fixa da plataforma', '− ' + brl(round2(r.fee))) : '') + line('Impostos', '− ' + brl(round2(r.tax))) + line('Embalagem + frete', '− ' + brl(round2(r.pack)))
      + `<div class="tot"><span>Resultado estimado por pedido</span><span class="${r.profit < 0 ? 'neg' : 'pos'}">${brl(round2(r.profit))}</span></div><div class="tot"><span>Margem sobre a venda</span><span class="${marginClass(r.margin)}">${pct(r.margin)}</span></div>`;
  };
  $$('#s_cost,#s_qty,#s_price,#s_comm,#s_fixed,#s_tax,#s_pack').forEach((i) => i.addEventListener('input', sim));
  $('#s_chan').onchange = (e) => { const c = CHANNELS.find((x) => x.id == e.target.value); if (c) { $('#s_comm').value = c.commission_pct; $('#s_fixed').value = c.fixed_fee; sim(); } };
  $('#s_sku').onchange = (e) => { const p = prods.find((x) => x.id == e.target.value); if (p) { $('#s_cost').value = p.cost; $('#s_price').value = p.price; sim(); } };
  $('#s_tax').value = SETTINGS.tax_pct; $('#s_pack').value = SETTINGS.packaging_cost; sim();
  $$('tr[data-ch]').forEach((tr) => { const b = $('[data-sv]', tr); if (b) b.onclick = safe(async () => { const body = {}; $$('[data-k]', tr).forEach((i) => (body[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value)); await api('/api/channels/' + tr.dataset.ch, 'PUT', body); toast('Canal salvo', 'ok'); render(); }); });
  $('#nc_add')?.addEventListener('click', safe(async () => { await api('/api/channels', 'POST', { name: $('#nc_name').value, commission_pct: g('nc_pct'), fixed_fee: g('nc_fee') }); toast('Canal adicionado', 'ok'); render(); }));
  $('#g_save')?.addEventListener('click', safe(async () => { SETTINGS = await api('/api/settings', 'PUT', { daily_goal: g('g_daily'), tax_pct: g('g_tax'), packaging_cost: g('g_pack'), min_margin_pct: g('g_min'), low_stock: g('g_low') }); toast('Parâmetros salvos', 'ok'); render(); }));
}

// ---------- Compras e expedição ----------
async function pExpedicao() {
  const { tasks, items } = await api('/api/tasks'); const orders = {};
  tasks.forEach((t) => (orders[t.order_id] ||= { id: t.order_id, channel: t.channel, ext: t.external_id, tasks: [] }).tasks.push(t));
  const list = Object.values(orders);
  $('#main').innerHTML = `<div class="head"><div><h1>Compras e expedição</h1><div class="muted">Tarefas geradas automaticamente quando um pedido reserva estoque. Siga a ordem das etapas.</div></div></div>
  <div style="display:grid;gap:12px">${list.map((o) => { const nextId = o.tasks.find((t) => t.status === 'pendente')?.id;
    return `<div class="card"><div class="row" style="justify-content:space-between"><div><strong>Pedido #${o.id}</strong> <span class="muted">· ${esc(o.channel)} ${esc(o.ext || '')}</span><div class="small muted">${items.filter((i) => i.order_id === o.id).map((i) => `${i.qty}× ${esc(i.sku)}`).join(', ')}</div></div></div>
    <div class="steps" style="margin-top:10px">${o.tasks.map((t) => `<div class="step ${t.status === 'feito' ? 'done' : t.id === nextId ? 'next' : ''}"><div>${t.status === 'feito' ? '✅' : t.id === nextId ? '👉' : '⏳'} ${t.step}. ${esc(t.title)}${t.status === 'feito' ? `<div class="small muted">${esc(t.done_by)} · ${dt(t.done_at)}${t.note ? ' · ' + esc(t.note) : ''}</div>` : ''}</div>
    ${t.id === nextId ? `<div class="row">${t.step === 5 ? '<input data-note placeholder="Comprovante / nº postagem / NF" style="width:220px">' : ''}<button class="btn primary small" data-done="${t.id}" data-last="${t.step === 5 ? 1 : 0}">Concluir</button></div>` : ''}</div>`).join('')}</div></div>`; }).join('') || '<div class="card muted">Nenhuma tarefa pendente 👍</div>'}</div>`;
  $$('[data-done]').forEach((b) => (b.onclick = safe(async () => { const note = $('[data-note]', b.parentElement)?.value || ''; await api(`/api/tasks/${b.dataset.done}/done`, 'POST', { note }); render(); refreshBadges(); })));
}

// ---------- Equipes e turnos ----------
async function pEquipe() {
  const users = await api('/api/users');
  $('#main').innerHTML = `<div class="head"><h1>Equipes e turnos</h1>${isAdmin() ? '<button class="btn primary" id="nu">+ Novo usuário</button>' : ''}</div>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Nome</th><th>Usuário</th><th>Perfil</th><th>Turno</th><th>Status</th><th></th></tr></thead><tbody>
  ${users.map((u) => `<tr><td><span class="dot ${u.online ? 'on' : ''}"></span>${esc(u.name)}</td><td>${esc(u.username)}</td><td>${u.role === 'admin' ? 'Administrador' : 'Operador'}</td><td>${esc(u.shift) || '—'}</td><td>${u.active ? '<span class="tag ok">ativo</span>' : '<span class="tag">inativo</span>'}</td><td class="num">${isAdmin() ? `<button class="btn small" data-e="${u.id}">Editar</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
  <p class="muted small">Bolinha verde = logado agora (recebe os avisos de pedido em tempo real).</p>`;
  const edit = (u) => modal(`<h2>${u ? 'Editar' : 'Novo'} usuário</h2><form id="uf" class="form">
    <label>Nome<input name="name" required value="${esc(u?.name)}"></label>${u ? `<label>Usuário<input value="${esc(u.username)}" disabled></label>` : '<label>Usuário (login)<input name="username" required></label>'}
    <label>Perfil<select name="role"><option value="operador" ${u?.role === 'operador' ? 'selected' : ''}>Operador</option><option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>Administrador</option></select></label>
    <label>Turno<input name="shift" placeholder="Ex.: Manhã 08–14h" value="${esc(u?.shift)}"></label>
    ${u ? `<label>Status<select name="active"><option value="1" ${u.active ? 'selected' : ''}>Ativo</option><option value="0" ${u.active ? '' : 'selected'}>Inativo</option></select></label>` : ''}
    <label class="full">${u ? 'Nova senha (deixe vazio para manter)' : 'Senha inicial (mín. 8)'}<input name="password" type="password" minlength="8" ${u ? '' : 'required'} autocomplete="new-password"></label>
    <div class="full row"><button class="btn primary">Salvar</button><button type="button" class="btn" data-close>Cancelar</button></div></form>`,
  { onMount: (m) => { $('[data-close]', m).onclick = closeModal; $('#uf', m).onsubmit = safe(async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (f.active !== undefined) f.active = f.active === '1'; if (!f.password) delete f.password; await api(u ? '/api/users/' + u.id : '/api/users', u ? 'PUT' : 'POST', f); closeModal(); render(); }); } });
  $('#nu')?.addEventListener('click', () => edit()); $$('[data-e]').forEach((b) => (b.onclick = () => edit(users.find((x) => x.id == b.dataset.e))));
}

// ---------- Relatórios ----------
let repDays = 30;
async function pRelatorios() {
  const r = await api('/api/reports?days=' + repDays); const sync = await api('/api/sync-log');
  const tbl = (head, rows) => `<div class="tbl-wrap"><table class="tbl"><thead><tr>${head.map((h) => `<th class="${h[1] || ''}">${h[0]}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="muted" style="padding:14px">Sem dados no período.</td></tr>`}</tbody></table></div>`;
  $('#main').innerHTML = `<div class="head"><h1>Relatórios de lucratividade e alertas</h1><label style="grid-auto-flow:column;align-items:center">Período<select id="rd" style="width:auto"><option value="7">7 dias</option><option value="30">30 dias</option><option value="90">90 dias</option></select></label></div>
  <h3>Lucro estimado por canal</h3>${tbl([['Canal'], ['Pedidos', 'num'], ['Faturamento', 'num'], ['Lucro estimado', 'num'], ['Margem', 'num']], r.byChannel.map((c) => `<tr><td>${esc(c.channel)}</td><td class="num">${c.orders}</td><td class="num">${brl(c.revenue)}</td><td class="num">${brl(c.profit)}</td><td class="num">${pct(c.revenue ? c.profit / c.revenue * 100 : 0)}</td></tr>`))}
  <h3>Lucro estimado por SKU</h3>${tbl([['SKU'], ['Título'], ['Unid.', 'num'], ['Faturamento', 'num'], ['Lucro estimado', 'num']], r.bySku.map((s) => `<tr><td>${esc(s.sku)}</td><td>${esc(s.title)}</td><td class="num">${s.units}</td><td class="num">${brl(s.revenue)}</td><td class="num">${brl(s.profit)}</td></tr>`))}
  <div class="two"><div><h3>Alertas de estoque (anunciável ≤ ${r.lowStock} ou bloqueado)</h3>${tbl([['SKU'], ['Anunciável', 'num'], ['Reservado', 'num'], ['Status']], r.stockAlerts.map((s) => `<tr><td>${esc(s.sku)} <span class="muted">${esc(s.title)}</span></td><td class="num">${s.listable}</td><td class="num">${s.reserved}</td><td>${s.blocked ? '<span class="tag bad">bloqueado</span>' : '<span class="tag warn">baixo</span>'}</td></tr>`))}</div>
  <div><h3>Alertas de preço (margem &lt; ${pct(r.minMargin)})</h3>${tbl([['SKU'], ['Canal'], ['Preço', 'num'], ['Margem', 'num']], r.priceAlerts.map((s) => `<tr><td>${esc(s.sku)}</td><td>${esc(s.channel)}</td><td class="num">${brl(s.price)}</td><td class="num neg">${pct(s.margin)}</td></tr>`))}</div></div>
  <h3>Últimas sincronizações de estoque</h3>${tbl([['Quando'], ['Canal'], ['SKU'], ['Qtd.', 'num'], ['Status'], ['ms', 'num']], sync.slice(0, 15).map((s) => `<tr><td>${dt(s.ts)}</td><td>${esc(s.channel)}</td><td>${esc(s.sku)}</td><td class="num">${s.qty}</td><td>${esc(s.status)}</td><td class="num">${s.ms}</td></tr>`))}
  <div class="muted small" style="margin-top:6px">“simulado” = canal ainda não conectado; a integração real entra em channels.js.</div>`;
  $('#rd').value = String(repDays); $('#rd').onchange = (e) => { repDays = +e.target.value; render(); };
}

// ---------- Histórico ----------
let hist = { type: '', q: '' };
async function pHistorico() {
  $('#main').innerHTML = `<div class="head"><h1>Preços e histórico de alterações</h1><div class="row"><select id="ht" style="width:auto"><option value="">Todos os tipos</option>${['preco', 'estoque', 'pedido', 'expedicao', 'sku', 'fornecedor', 'sync', 'canal', 'usuario', 'config', 'alerta', 'login'].map((t) => `<option value="${t}">${t}</option>`).join('')}</select><input id="hq" placeholder="Buscar…" style="width:200px" value="${esc(hist.q)}"></div></div><div id="hl"></div>`;
  $('#ht').value = hist.type;
  const load = async () => { const rows = await api(`/api/history?type=${hist.type}&q=${encodeURIComponent(hist.q)}`);
    $('#hl').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Quando</th><th>Usuário</th><th>Tipo</th><th>Ref.</th><th>Evento</th></tr></thead><tbody>${rows.map((e) => `<tr><td class="small">${dt(e.ts)}</td><td>${esc(e.user)}</td><td><span class="tag">${esc(e.type)}</span></td><td>${esc(e.ref)}</td><td>${esc(e.message)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted" style="padding:14px">Nada encontrado.</td></tr>'}</tbody></table></div>`; };
  $('#ht').onchange = (e) => { hist.type = e.target.value; load(); };
  let t; $('#hq').oninput = (e) => { hist.q = e.target.value; clearTimeout(t); t = setTimeout(load, 250); };
  await load();
}

boot();
})();
