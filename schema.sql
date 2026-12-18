-- Leilão de Centavos — Supabase PostgreSQL
-- Cole no Supabase: SQL Editor > New query > Run (uma vez, projeto novo).
create extension if not exists pgcrypto;

create table if not exists configuracoes (
  chave text primary key,
  valor jsonb not null,
  atualizado_em timestamptz default now()
);

create table if not exists participantes (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  whatsapp text unique not null,          -- canônico: 55 + DDD + número
  codigo_hash text not null,              -- código de acesso secreto (só hash)
  saldo_lances int not null default 0 check (saldo_lances >= 0),
  ativo boolean not null default true,
  criado_em timestamptz default now()
);

create table if not exists leiloes (
  id uuid primary key default gen_random_uuid(),
  titulo text not null,
  descricao text default '',
  foto_url text default '',
  valor_mercado numeric(12,2) not null default 0,
  preco_atual numeric(12,2) not null default 0,
  incremento numeric(12,2) not null default 0.01 check (incremento > 0),
  tempo_segundos int not null default 15 check (tempo_segundos between 5 and 600),
  status text not null default 'agendado'
    check (status in ('agendado','ao_vivo','encerrado','cancelado')),
  inicia_em timestamptz,
  termina_em timestamptz,
  lider_id uuid references participantes(id) on delete set null,
  vencedor_id uuid references participantes(id) on delete set null,
  total_lances int not null default 0,
  preco_final_pago boolean not null default false,
  criado_em timestamptz default now()
);

create table if not exists lances (
  id uuid primary key default gen_random_uuid(),
  leilao_id uuid not null references leiloes(id) on delete cascade,
  participante_id uuid not null references participantes(id) on delete cascade,
  preco_apos numeric(12,2) not null,
  criado_em timestamptz default now()
);
create index if not exists lances_leilao_idx on lances (leilao_id, criado_em desc);
create index if not exists lances_participante_idx on lances (participante_id, criado_em desc);

create table if not exists pagamentos (
  id uuid primary key default gen_random_uuid(),
  participante_id uuid not null references participantes(id) on delete cascade,
  leilao_id uuid references leiloes(id) on delete set null,
  tipo text not null check (tipo in ('lances','preco_final')),
  quantidade_lances int not null default 0,
  valor numeric(12,2) not null check (valor > 0),
  status text not null default 'pendente'
    check (status in ('pendente','confirmado','recusado')),
  referencia text unique not null,
  confirmado_em timestamptz,
  criado_em timestamptz default now()
);
create index if not exists pagamentos_status_idx on pagamentos (status, criado_em desc);

-- Ativa leilões agendados cuja hora chegou e encerra os vencidos
-- (vencedor = último líder). Chamado pela API a cada leitura.
create or replace function finalizar_vencidos() returns void
language plpgsql security definer set search_path = public as $$
begin
  update leiloes
     set status = 'ao_vivo',
         termina_em = now() + make_interval(secs => tempo_segundos)
   where status = 'agendado' and inicia_em is not null and inicia_em <= now();
  update leiloes
     set status = 'encerrado', vencedor_id = lider_id
   where status = 'ao_vivo' and termina_em is not null and termina_em <= now();
end $$;

-- Lance atômico: trava leilão + participante, confere saldo/líder/prazo,
-- debita 1 lance, sobe o preço pelo incremento e reinicia o cronômetro.
create or replace function dar_lance(p_leilao uuid, p_participante uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  l leiloes%rowtype;
  p participantes%rowtype;
begin
  perform finalizar_vencidos();
  select * into l from leiloes where id = p_leilao for update;
  if not found then raise exception 'Leilão não encontrado'; end if;
  select * into p from participantes where id = p_participante for update;
  if not found or not p.ativo then raise exception 'Participante não encontrado'; end if;
  if l.status <> 'ao_vivo' then raise exception 'Este leilão não está ao vivo'; end if;
  if l.termina_em is null or l.termina_em <= now() then
    raise exception 'O tempo deste leilão acabou';
  end if;
  if l.lider_id = p_participante then
    raise exception 'Você já está ganhando este leilão';
  end if;
  if p.saldo_lances < 1 then
    raise exception 'Sem lances: compre lances no Pix para continuar';
  end if;

  update participantes set saldo_lances = saldo_lances - 1 where id = p_participante;
  update leiloes
     set preco_atual = preco_atual + incremento,
         lider_id = p_participante,
         total_lances = total_lances + 1,
         termina_em = now() + make_interval(secs => tempo_segundos)
   where id = p_leilao
   returning * into l;
  insert into lances (leilao_id, participante_id, preco_apos)
  values (p_leilao, p_participante, l.preco_atual);

  return jsonb_build_object(
    'preco_atual', l.preco_atual,
    'termina_em', l.termina_em,
    'total_lances', l.total_lances,
    'saldo_lances', p.saldo_lances - 1
  );
end $$;

-- Confirmação de Pix atômica (organizador): credita lances uma única vez
-- ou marca o preço final do vencedor como pago.
create or replace function confirmar_pagamento(p_pagamento uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pg pagamentos%rowtype;
begin
  select * into pg from pagamentos where id = p_pagamento for update;
  if not found then raise exception 'Pagamento não encontrado'; end if;
  if pg.status = 'confirmado' then
    return jsonb_build_object('ja_confirmado', true);
  end if;
  if pg.status = 'recusado' then raise exception 'Este pagamento foi recusado'; end if;

  update pagamentos set status = 'confirmado', confirmado_em = now()
   where id = p_pagamento;
  if pg.tipo = 'lances' then
    update participantes
       set saldo_lances = saldo_lances + pg.quantidade_lances
     where id = pg.participante_id;
  elsif pg.tipo = 'preco_final' and pg.leilao_id is not null then
    update leiloes set preco_final_pago = true where id = pg.leilao_id;
  end if;
  return jsonb_build_object('ja_confirmado', false);
end $$;

-- Configuração inicial (Pix do Kauan; nome/cidade/preço do lance editáveis
-- no painel do organizador). Não sobrescreve se já existir.
insert into configuracoes (chave, valor) values
  ('pix', '{"chave":"+5514991920991","nome":"KAUAN F S CINTRA","cidade":"JAU"}'::jsonb),
  ('preco_lance', '1.00'::jsonb)
on conflict (chave) do nothing;

-- Segurança: RLS ligado e sem policies públicas. Só a API (service_role,
-- chave apenas nas envs da Vercel) acessa as tabelas.
alter table configuracoes enable row level security;
alter table participantes enable row level security;
alter table leiloes enable row level security;
alter table lances enable row level security;
alter table pagamentos enable row level security;

revoke all on configuracoes, participantes, leiloes, lances, pagamentos from anon, authenticated;
grant all on configuracoes, participantes, leiloes, lances, pagamentos to service_role;
revoke all on function finalizar_vencidos(), dar_lance(uuid, uuid), confirmar_pagamento(uuid) from anon, authenticated;
grant execute on function finalizar_vencidos(), dar_lance(uuid, uuid), confirmar_pagamento(uuid) to service_role;
