// Adaptadores dos canais de venda.
// Hoje NENHUM canal está conectado: cada envio de estoque é só registrado como "simulado" no log.
// Quando for integrar, implemente a função do canal abaixo (ela recebe o SKU e a quantidade anunciável).
//
// Exemplo (futuro):
//   adapters['Mercado Livre'] = async ({ sku, qty }) => { await fetch('https://api.mercadolibre.com/...', {...}); };

const adapters = {
  // 'Mercado Livre': async ({ sku, qty }) => {},
  // 'TikTok Shop':   async ({ sku, qty }) => {},
  // 'Site próprio':  async ({ sku, qty }) => {},
};

async function pushStock(channel, { sku, qty }) {
  const fn = adapters[channel.name];
  if (!fn) return 'simulado';
  await fn({ sku, qty });
  return 'ok';
}

module.exports = { adapters, pushStock };
