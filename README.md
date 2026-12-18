# Leilão de Centavos na Vercel + Supabase

Sistema igual ao vídeo de referência: cada lance custa **R$ 1,00** (comprado
só no **Pix**), sobe o preço do produto em **R$ 0,01**, reinicia o
cronômetro e o último lance leva, pagando o preço final também no Pix.
Chave Pix inicial: **(14) 99192-0991** (`+5514991920991`, editável no painel).

## Estrutura
- `index.html` — site do cliente: leilões ao vivo/agendados/encerrados com
  cronômetro, entrada com nome + WhatsApp + código de acesso secreto
  (protege o saldo), compra de lances no Pix (QR Code + copia e cola),
  botão de lance, saldo, meus lances/pagamentos e Pix do preço final
  para o vencedor. Atualiza sozinho a cada 2,5s.
- `organizador/index.html` — painel separado em `/organizador/`, entrada
  por **PIN**: criar leilão (modelos rápidos, foto da galeria/câmera ou
  link, valor de mercado, preço inicial, incremento, cronômetro, ao vivo
  agora ou agendado), iniciar/encerrar/cancelar, confirmar/recusar Pix
  recebidos (lances caem no saldo na confirmação), participantes
  (saldo, ajuste manual, ativar/desativar, WhatsApp), configurações de
  Pix/preço do lance e troca do PIN.
- `api/publico.js`, `api/organizador.js`, `api/_lib.js` — APIs Node sem
  dependências, usando só envs do servidor. Lance e confirmação de Pix
  são atômicos no banco (RPCs `dar_lance`/`confirmar_pagamento`).
- `schema.sql` — tabelas `configuracoes`, `participantes`, `leiloes`,
  `lances`, `pagamentos`, RPCs, RLS ligado sem policies públicas e
  configuração inicial do Pix. Produção começa vazia, sem leilão.
- `assets/estilo.css`, `assets/comum.js` — visual navy/azul/ciano/ouro,
  responsivo para celular, e utilidades (Pix copia e cola, foto).

## Regras
- Lance só com saldo: participante compra pacotes de lances no Pix; o
  crédito entra quando o organizador confirma o Pix no painel (Pix manual,
  sem provedor — o banco não avisa o site sozinho). Preço final do
  vencedor segue o mesmo fluxo.
- Quem já está liderando não dá outro lance no mesmo leilão.
- Leilão agendado entra ao vivo sozinho na hora marcada; vencido encerra
  sozinho e o vencedor é o último líder (a API chama
  `finalizar_vencidos()` a cada leitura).
- Código de acesso do participante e PIN do organizador ficam só em hash
  no banco; nenhum dos dois aparece em tela/API.
- PIN do organizador configurável: começa valendo a env
  `ORGANIZADOR_PIN` da Vercel; ao trocar no painel
  (Configurações → Trocar PIN), o hash salvo no banco passa a valer e a
  env é ignorada.

## Deploy (igual ao NexAgenda)
1. **Supabase**: criar projeto novo (ex.: `leilao-de-centavos`, região
   São Paulo `sa-east-1`, Free). Em **SQL Editor > New query**, colar o
   conteúdo de `schema.sql` e **Run**. Conferir as 5 tabelas criadas.
2. **GitHub**: criar repositório (ex.: `leilao-de-centavos`) e subir esta
   pasta inteira na branch `main`.
3. **Vercel**: **Add New > Project**, importar o repositório, framework
   **Other**, sem build command, output na raiz. Antes do deploy (ou logo
   depois, com redeploy), cadastrar em **Settings > Environment Variables**
   (Production e Preview):
   - `SUPABASE_URL` — URL do projeto Supabase (Settings > API).
   - `SUPABASE_SERVICE_ROLE_KEY` — chave `service_role` do Supabase
     (Settings > API). **Secreta: só na Vercel, nunca no GitHub/chat.**
   - `SESSION_SECRET` — texto aleatório longo (assina os tokens).
   - `ORGANIZADOR_PIN` — PIN inicial do painel do organizador
     (o mesmo PIN inicial já passado ao Kauan, ou um novo à escolha dele;
     dá para trocar depois dentro do painel).
4. **Deploy** e testar no celular:
   - Abrir `/organizador/`, entrar com o PIN, criar um leilão de teste
     ao vivo.
   - Abrir `/`, entrar como participante, comprar 10 lances, gerar o Pix
     e conferir chave/valor no app do banco (não precisa pagar no teste).
   - No painel, confirmar o pagamento de teste e dar um lance no site:
     preço sobe R$ 0,01, cronômetro reinicia e saldo cai 1.
   - Apagar/cancelar o leilão de teste antes de divulgar o link.
5. Divulgar só o link da raiz (`/`) para os clientes; `/organizador/`
   fica só com o organizador.

## Observações
- QR Code do Pix é gerado a partir do código copia e cola (EMV/BR Code
  montado no servidor, com valor e referência únicos por pagamento).
- Sem provedor/PSP de Pix, a confirmação é manual no painel — igual ao
  fluxo atual do NexAgenda. Para confirmação automática futura, ligar um
  provedor com webhook e reaproveitar `confirmar_pagamento`.
- Antes de operar leilões valendo dinheiro de verdade, conferir as regras
  aplicáveis a leilões/promoções e deixar claro aos participantes que
  lances dados não são reembolsados.
