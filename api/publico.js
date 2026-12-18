const {
  sb, hash, assinar, auth, whatsappCanonico, whatsappValido, nomeCurto,
  dinheiro, configuracao, payloadPix, json, corpo,
} = require('./_lib');

const CAMPOS_LEILAO = 'id,titulo,descricao,foto_url,valor_mercado,preco_atual,' +
  'incremento,tempo_segundos,status,inicia_em,termina_em,lider_id,vencedor_id,' +
  'total_lances,preco_final_pago,criado_em';

async function nomes(ids) {
  const unicos = [...new Set(ids.filter(Boolean))];
  if (!unicos.length) return {};
  const rows = await sb('participantes?id=in.(' + unicos.join(',') + ')&select=id,nome');
  const mapa = {};
  for (const r of rows || []) mapa[r.id] = nomeCurto(r.nome);
  return mapa;
}

async function estado(req) {
  await sb('rpc/finalizar_vencidos', { method: 'POST', body: '{}' }).catch(() => {});
  const [leiloes, cfg] = await Promise.all([
    sb('leiloes?select=' + CAMPOS_LEILAO + '&order=criado_em.desc&limit=60'),
    configuracao(),
  ]);
  const mapa = await nomes((leiloes || []).flatMap(l => [l.lider_id, l.vencedor_id]));
  const u = auth(req, 'participante');
  let eu = null;
  if (u) {
    const p = (await sb('participantes?id=eq.' + u.id +
      '&select=id,nome,whatsapp,saldo_lances,ativo&limit=1'))[0];
    if (p && p.ativo) {
      const [meusLances, meusPagamentos] = await Promise.all([
        sb('lances?participante_id=eq.' + p.id +
          '&select=id,leilao_id,preco_apos,criado_em&order=criado_em.desc&limit=30'),
        sb('pagamentos?participante_id=eq.' + p.id +
          '&select=id,leilao_id,tipo,quantidade_lances,valor,status,referencia,criado_em' +
          '&order=criado_em.desc&limit=30'),
      ]);
      eu = { ...p, lances: meusLances || [], pagamentos: meusPagamentos || [] };
    }
  }
  return {
    agora: new Date().toISOString(),
    preco_lance: cfg.preco_lance,
    pix_chave_exibicao: cfg.pix.chave,
    leiloes: (leiloes || []).map(l => ({
      ...l,
      lider_nome: mapa[l.lider_id] || null,
      vencedor_nome: mapa[l.vencedor_id] || null,
    })),
    eu,
  };
}

async function gerarPagamento(participante, tipo, quantidade, leilaoId, valor, cfg) {
  const referencia = 'LEILAO' + Date.now().toString(36).toUpperCase() +
    Math.random().toString(36).slice(2, 7).toUpperCase();
  const [pagamento] = await sb('pagamentos', {
    method: 'POST',
    body: JSON.stringify({
      participante_id: participante.id,
      leilao_id: leilaoId || null,
      tipo,
      quantidade_lances: quantidade || 0,
      valor: dinheiro(valor),
      referencia,
    }),
  });
  return {
    pagamento_id: pagamento.id,
    referencia,
    valor: dinheiro(valor),
    quantidade_lances: quantidade || 0,
    pix_chave: cfg.pix.chave,
    payload: payloadPix({ ...cfg.pix, valor, referencia }),
  };
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') return json(res, 200, await estado(req));
    if (req.method !== 'POST') return json(res, 405, { erro: 'Método não permitido' });
    const b = await corpo(req);

    if (b.acao === 'entrar') {
      const nome = String(b.nome || '').trim().slice(0, 80);
      const whatsapp = whatsappCanonico(b.whatsapp);
      const codigo = String(b.codigo || '');
      if (!whatsappValido(whatsapp)) return json(res, 400, { erro: 'WhatsApp inválido (DDD + número)' });
      if (codigo.length < 4) return json(res, 400, { erro: 'Crie um código de acesso com pelo menos 4 caracteres' });
      let p = (await sb('participantes?whatsapp=eq.' + whatsapp +
        '&select=id,nome,whatsapp,codigo_hash,saldo_lances,ativo&limit=1'))[0];
      if (p) {
        if (!p.ativo) return json(res, 403, { erro: 'Participante desativado pelo organizador' });
        if (p.codigo_hash !== hash(codigo)) {
          return json(res, 401, { erro: 'Código de acesso incorreto para este WhatsApp' });
        }
      } else {
        if (nome.length < 2) return json(res, 400, { erro: 'Informe seu nome para participar' });
        [p] = await sb('participantes', {
          method: 'POST',
          body: JSON.stringify({ nome, whatsapp, codigo_hash: hash(codigo) }),
        });
      }
      return json(res, 200, {
        token: assinar({ id: p.id, papel: 'participante' }, 24 * 30),
        participante: { id: p.id, nome: p.nome, whatsapp: p.whatsapp, saldo_lances: p.saldo_lances },
      });
    }

    const u = auth(req, 'participante');
    if (!u) return json(res, 401, { erro: 'Entre com nome, WhatsApp e código de acesso' });
    const p = (await sb('participantes?id=eq.' + u.id +
      '&select=id,nome,whatsapp,saldo_lances,ativo&limit=1'))[0];
    if (!p || !p.ativo) return json(res, 401, { erro: 'Participante não encontrado' });

    if (b.acao === 'comprar_lances') {
      const quantidade = Math.floor(Number(b.quantidade) || 0);
      if (quantidade < 1 || quantidade > 1000) {
        return json(res, 400, { erro: 'Quantidade de lances inválida (1 a 1000)' });
      }
      const cfg = await configuracao();
      const pix = await gerarPagamento(p, 'lances', quantidade, null,
        quantidade * cfg.preco_lance, cfg);
      return json(res, 200, { pix });
    }

    if (b.acao === 'pagar_preco_final') {
      await sb('rpc/finalizar_vencidos', { method: 'POST', body: '{}' }).catch(() => {});
      const l = (await sb('leiloes?id=eq.' + encodeURIComponent(String(b.leilao_id || '')) +
        '&select=' + CAMPOS_LEILAO + '&limit=1'))[0];
      if (!l) return json(res, 404, { erro: 'Leilão não encontrado' });
      if (l.status !== 'encerrado' || l.vencedor_id !== p.id) {
        return json(res, 403, { erro: 'Só o vencedor paga o preço final deste leilão' });
      }
      if (l.preco_final_pago) return json(res, 200, { ja_pago: true });
      const cfg = await configuracao();
      const pix = await gerarPagamento(p, 'preco_final', 0, l.id, l.preco_atual, cfg);
      return json(res, 200, { pix });
    }

    if (b.acao === 'lance') {
      try {
        const r = await sb('rpc/dar_lance', {
          method: 'POST',
          body: JSON.stringify({ p_leilao: String(b.leilao_id || ''), p_participante: p.id }),
        });
        return json(res, 200, { ok: true, ...(r || {}) });
      } catch (e) {
        return json(res, 400, { erro: e.message || 'Não foi possível dar o lance' });
      }
    }

    return json(res, 400, { erro: 'Ação desconhecida' });
  } catch (e) {
    return json(res, 500, { erro: e.message || 'Erro no servidor' });
  }
};
