const {
  sb, hash, assinar, auth, dinheiro, configuracao, salvarConfigChave,
  pinOrganizadorValido, fotoValida, json, corpo,
} = require('./_lib');

const CAMPOS_LEILAO = 'id,titulo,descricao,foto_url,valor_mercado,preco_atual,' +
  'incremento,tempo_segundos,status,inicia_em,termina_em,lider_id,vencedor_id,' +
  'total_lances,preco_final_pago,criado_em';

async function painel() {
  await sb('rpc/finalizar_vencidos', { method: 'POST', body: '{}' }).catch(() => {});
  const [leiloes, participantes, pagamentos, cfg] = await Promise.all([
    sb('leiloes?select=' + CAMPOS_LEILAO + '&order=criado_em.desc&limit=100'),
    sb('participantes?select=id,nome,whatsapp,saldo_lances,ativo,criado_em&order=criado_em.desc&limit=500'),
    sb('pagamentos?select=id,participante_id,leilao_id,tipo,quantidade_lances,valor,status,referencia,confirmado_em,criado_em&order=criado_em.desc&limit=200'),
    configuracao(),
  ]);
  const porId = {};
  for (const p of participantes || []) porId[p.id] = p;
  const tituloPorId = {};
  for (const l of leiloes || []) tituloPorId[l.id] = l.titulo;
  return {
    agora: new Date().toISOString(),
    configuracao: cfg,
    leiloes: (leiloes || []).map(l => ({
      ...l,
      lider_nome: porId[l.lider_id] ? porId[l.lider_id].nome : null,
      vencedor_nome: porId[l.vencedor_id] ? porId[l.vencedor_id].nome : null,
      vencedor_whatsapp: porId[l.vencedor_id] ? porId[l.vencedor_id].whatsapp : null,
    })),
    participantes: participantes || [],
    pagamentos: (pagamentos || []).map(pg => ({
      ...pg,
      participante_nome: porId[pg.participante_id] ? porId[pg.participante_id].nome : '—',
      participante_whatsapp: porId[pg.participante_id] ? porId[pg.participante_id].whatsapp : '',
      leilao_titulo: tituloPorId[pg.leilao_id] || null,
    })),
  };
}

function dadosLeilao(b, parcial) {
  const d = {};
  const titulo = String(b.titulo || '').trim().slice(0, 120);
  if (!parcial || b.titulo != null) {
    if (titulo.length < 2) throw new Error('Informe o título do produto');
    d.titulo = titulo;
  }
  if (!parcial || b.descricao != null) d.descricao = String(b.descricao || '').trim().slice(0, 1000);
  if (!parcial || b.foto_url != null) {
    const foto = fotoValida(b.foto_url);
    if (foto === null) throw new Error('Foto inválida (use imagem da galeria ou link https)');
    d.foto_url = foto;
  }
  if (!parcial || b.valor_mercado != null) d.valor_mercado = Math.max(0, dinheiro(b.valor_mercado));
  if (!parcial || b.incremento != null) {
    d.incremento = dinheiro(b.incremento) > 0 ? dinheiro(b.incremento) : 0.01;
  }
  if (!parcial || b.tempo_segundos != null) {
    const t = Math.floor(Number(b.tempo_segundos) || 15);
    d.tempo_segundos = Math.min(600, Math.max(5, t));
  }
  return d;
}

module.exports = async (req, res) => {
  try {
    const b = req.method === 'POST' ? await corpo(req) : {};

    if (b.acao === 'entrar') {
      if (!(await pinOrganizadorValido(b.pin))) {
        await new Promise(r => setTimeout(r, 600));
        return json(res, 401, { erro: 'PIN incorreto (ou ORGANIZADOR_PIN não configurado na Vercel)' });
      }
      return json(res, 200, { token: assinar({ papel: 'organizador' }, 12) });
    }

    if (!auth(req, 'organizador')) return json(res, 401, { erro: 'Entre com o PIN do organizador' });
    if (req.method === 'GET') return json(res, 200, await painel());
    if (req.method !== 'POST') return json(res, 405, { erro: 'Método não permitido' });

    if (b.acao === 'criar_leilao') {
      const d = dadosLeilao(b, false);
      const precoInicial = Math.max(0, dinheiro(b.preco_inicial));
      const aoVivo = b.iniciar !== 'agendar';
      let iniciaEm = null;
      if (!aoVivo) {
        iniciaEm = b.inicia_em ? new Date(b.inicia_em) : null;
        if (!iniciaEm || isNaN(iniciaEm)) return json(res, 400, { erro: 'Informe data/hora de início válida' });
      }
      const [l] = await sb('leiloes', {
        method: 'POST',
        body: JSON.stringify({
          ...d,
          preco_atual: precoInicial,
          status: aoVivo ? 'ao_vivo' : 'agendado',
          inicia_em: aoVivo ? new Date().toISOString() : iniciaEm.toISOString(),
          termina_em: aoVivo
            ? new Date(Date.now() + d.tempo_segundos * 1000).toISOString() : null,
        }),
      });
      return json(res, 200, { ok: true, leilao: l });
    }

    if (b.acao === 'editar_leilao') {
      const id = encodeURIComponent(String(b.id || ''));
      const atual = (await sb('leiloes?id=eq.' + id + '&select=*&limit=1'))[0];
      if (!atual) return json(res, 404, { erro: 'Leilão não encontrado' });
      if (atual.total_lances > 0 && b.preco_inicial != null) {
        return json(res, 400, { erro: 'Leilão já tem lances: preço não pode mudar' });
      }
      const d = dadosLeilao(b, true);
      if (b.preco_inicial != null) d.preco_atual = Math.max(0, dinheiro(b.preco_inicial));
      await sb('leiloes?id=eq.' + id, { method: 'PATCH', body: JSON.stringify(d) });
      return json(res, 200, { ok: true });
    }

    if (b.acao === 'iniciar_leilao' || b.acao === 'encerrar_leilao' || b.acao === 'cancelar_leilao') {
      const id = encodeURIComponent(String(b.id || ''));
      const atual = (await sb('leiloes?id=eq.' + id + '&select=*&limit=1'))[0];
      if (!atual) return json(res, 404, { erro: 'Leilão não encontrado' });
      let patch;
      if (b.acao === 'iniciar_leilao') {
        if (atual.status !== 'agendado') return json(res, 400, { erro: 'Só leilão agendado pode iniciar' });
        patch = {
          status: 'ao_vivo',
          inicia_em: new Date().toISOString(),
          termina_em: new Date(Date.now() + atual.tempo_segundos * 1000).toISOString(),
        };
      } else if (b.acao === 'encerrar_leilao') {
        if (atual.status !== 'ao_vivo') return json(res, 400, { erro: 'Só leilão ao vivo pode encerrar' });
        patch = { status: 'encerrado', vencedor_id: atual.lider_id, termina_em: new Date().toISOString() };
      } else {
        if (atual.status === 'encerrado') return json(res, 400, { erro: 'Leilão encerrado não pode cancelar' });
        patch = { status: 'cancelado' };
      }
      await sb('leiloes?id=eq.' + id, { method: 'PATCH', body: JSON.stringify(patch) });
      return json(res, 200, { ok: true });
    }

    if (b.acao === 'confirmar_pagamento') {
      try {
        const r = await sb('rpc/confirmar_pagamento', {
          method: 'POST',
          body: JSON.stringify({ p_pagamento: String(b.id || '') }),
        });
        return json(res, 200, { ok: true, ...(r || {}) });
      } catch (e) {
        return json(res, 400, { erro: e.message || 'Não foi possível confirmar' });
      }
    }

    if (b.acao === 'recusar_pagamento') {
      const id = encodeURIComponent(String(b.id || ''));
      const pg = (await sb('pagamentos?id=eq.' + id + '&select=status&limit=1'))[0];
      if (!pg) return json(res, 404, { erro: 'Pagamento não encontrado' });
      if (pg.status === 'confirmado') return json(res, 400, { erro: 'Pagamento já confirmado' });
      await sb('pagamentos?id=eq.' + id, {
        method: 'PATCH', body: JSON.stringify({ status: 'recusado' }),
      });
      return json(res, 200, { ok: true });
    }

    if (b.acao === 'ajustar_saldo') {
      const id = encodeURIComponent(String(b.id || ''));
      const delta = Math.floor(Number(b.delta) || 0);
      const p = (await sb('participantes?id=eq.' + id + '&select=saldo_lances&limit=1'))[0];
      if (!p) return json(res, 404, { erro: 'Participante não encontrado' });
      const novo = Math.max(0, p.saldo_lances + delta);
      await sb('participantes?id=eq.' + id, {
        method: 'PATCH', body: JSON.stringify({ saldo_lances: novo }),
      });
      return json(res, 200, { ok: true, saldo_lances: novo });
    }

    if (b.acao === 'alternar_participante') {
      const id = encodeURIComponent(String(b.id || ''));
      await sb('participantes?id=eq.' + id, {
        method: 'PATCH', body: JSON.stringify({ ativo: !!b.ativo }),
      });
      return json(res, 200, { ok: true });
    }

    if (b.acao === 'salvar_configuracao') {
      const chave = String(b.pix_chave || '').trim().slice(0, 80);
      if (!chave) return json(res, 400, { erro: 'Informe a chave Pix' });
      const preco = dinheiro(b.preco_lance);
      if (preco <= 0) return json(res, 400, { erro: 'Preço do lance inválido' });
      await salvarConfigChave('pix', {
        chave,
        nome: String(b.pix_nome || '').trim().slice(0, 60),
        cidade: String(b.pix_cidade || '').trim().slice(0, 40),
      });
      await salvarConfigChave('preco_lance', preco);
      return json(res, 200, { ok: true });
    }

    if (b.acao === 'trocar_pin') {
      if (!(await pinOrganizadorValido(b.pin_atual))) {
        return json(res, 401, { erro: 'PIN atual incorreto' });
      }
      const novo = String(b.pin_novo || '');
      if (novo.length < 6) return json(res, 400, { erro: 'Novo PIN precisa de pelo menos 6 caracteres' });
      if (novo !== String(b.pin_confirmacao || '')) {
        return json(res, 400, { erro: 'Confirmação do novo PIN não confere' });
      }
      await salvarConfigChave('organizador_pin_hash', hash(novo));
      return json(res, 200, { ok: true });
    }

    return json(res, 400, { erro: 'Ação desconhecida' });
  } catch (e) {
    return json(res, 500, { erro: e.message || 'Erro no servidor' });
  }
};
