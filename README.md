# Central de Operações — gestão do e-commerce

Sistema enxuto para a equipe: login, SKUs com foto/descrição, fornecedores, conferência de estoque, simulador de margem, pedidos com reserva atômica de estoque, tarefas do operador em tempo real e histórico de alterações.

## Rodar no seu computador

```bash
npm install
npm run seed     # opcional: cria 3 SKUs de exemplo
npm start        # abre em http://localhost:3000
```

Primeiro acesso: usuário `admin`, senha `admin12345` (o sistema obriga a trocar na hora).
Para já começar com outra senha: `ADMIN_PASSWORD=minhasenha npm start` (só vale na criação do banco).

## Colocar no ar de graça

O sistema usa um banco SQLite compatível com o **Turso** (tem plano gratuito) e roda em qualquer hospedagem Node (ex.: **Render**, Railway, Fly). Confira os limites dos planos grátis antes, pois mudam com o tempo.

1. **Banco (Turso):** crie um banco e copie a URL (`libsql://...`) e o token.
2. **Hospedagem (Render → Web Service):** suba esta pasta num repositório GitHub e crie o serviço com
   - Build: `npm install` · Start: `npm start`
   - Variáveis de ambiente:

| Variável | Para quê |
|---|---|
| `DATABASE_URL` | URL do Turso (sem ela, usa arquivo local — que some em hospedagem grátis) |
| `DATABASE_AUTH_TOKEN` | token do Turso |
| `ADMIN_PASSWORD` | senha inicial do admin |
| `JWT_SECRET` | texto longo e aleatório (opcional; se faltar, o sistema gera e guarda no banco) |
| `WEBHOOK_KEY` | chave do endpoint de pedidos dos canais (`POST /api/webhook/orders`, header `x-api-key`) |

Hospedagens grátis costumam "dormir" quando ninguém acessa; a primeira abertura do dia pode demorar alguns segundos.

## Como funciona o estoque

- **Estoque informado** = o que o fornecedor diz ter · **Comprometido** = o que ele realmente reservou para nós · **Reserva de segurança** = margem que nunca anunciamos.
- **Anunciável** = menor valor entre (informado, comprometido) − reserva de segurança − reservado em pedidos. Nunca passa de *comprometido − reserva de segurança*.
- Pedido entra → reserva **atômica** (tudo ou nada, numa transação) → saldo recalculado → estoque enviado aos canais → tarefas criadas e operador avisado na hora.
- Sem saldo → pedido registrado como "sem estoque", anúncio bloqueado, alerta crítico. A conferência de estoque desbloqueia quando houver saldo.
- Etapas do operador (em ordem): separar mercadoria → confirmar coleta/compra → emitir documentação fiscal → embalar e postar → registrar comprovante (encerra o pedido e baixa o estoque).

## Conectar os marketplaces (depois)

Nada está conectado ainda: os envios de estoque aparecem como "simulado" em *Relatórios*. Para integrar, preencha a função de cada canal em `channels.js` (Mercado Livre, TikTok Shop, site próprio) e faça os canais chamarem `POST /api/webhook/orders` quando entrar pedido.

Exemplo de corpo do webhook:

```json
{ "channel": "Mercado Livre", "external_id": "ML-123", "customer": "Fulano",
  "items": [{ "sku": "DEMO-001", "qty": 3, "price": 26.33 }] }
```

## Observações

- As taxas dos marketplaces já cadastradas (Mercado Livre, TikTok Shop, Shopee) são **valores de exemplo**: ajuste em *Precificação e margens*.
- Fotos são reduzidas no navegador (máx. 900 px) e guardadas no banco.
- Perfis: **Administrador** (edita taxas, parâmetros e usuários) e **Operador**.
