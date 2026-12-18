const crypto = require('crypto');

// Chaves SOMENTE de variáveis de ambiente da Vercel (nunca no navegador/GitHub).
const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const PIX_PADRAO = { chave: '+5514991920991', nome: 'KAUAN F S CINTRA', cidade: 'JAU' };
const PRECO_LANCE_PADRAO = 1.0; // cada lance custa R$ 1,00 (editável no painel)

async function sb(path, opts = {}) {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    throw new Error('Supabase não configurado (SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY)');
  }
  const r = await fetch(SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/' + path, {
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(opts.timeout || 8000) : undefined,
    method: opts.method || 'GET',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: 'Bearer ' + SERVICE_KEY,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation',
      ...(opts.headers || {}),
    },
    body: opts.body,
  });
  const t = await r.text();
  let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  if (!r.ok) throw new Error((d && (d.message || d.hint)) || t || ('Supabase ' + r.status));
  return d;
}

const hash = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const secret = () => process.env.SESSION_SECRET || SERVICE_KEY || 'dev-only';

function assinar(payload, horas) {
  const p = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + horas * 3600e3 }))
    .toString('base64url');
  return p + '.' + crypto.createHmac('sha256', secret()).update(p).digest('base64url');
}
function auth(req, papel) {
  try {
    const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const [p, s] = t.split('.');
    if (!p || !s) return null;
    const esperado = crypto.createHmac('sha256', secret()).update(p).digest('base64url');
    if (s.length !== esperado.length ||
        !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(esperado))) return null;
    const u = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (u.exp <= Date.now()) return null;
    if (papel && u.papel !== papel) return null;
    return u;
  } catch { return null; }
}

function whatsappCanonico(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return d;
  if (d.length === 10 || d.length === 11) return '55' + d;
  return d;
}
const whatsappValido = v => /^55\d{10,11}$/.test(whatsappCanonico(v));
const nomeCurto = nome => {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return 'Participante';
  return partes.length > 1 ? partes[0] + ' ' + partes[1][0] + '.' : partes[0];
};
const dinheiro = v => Math.round((Number(v) || 0) * 100) / 100;

async function configChave(chave) {
  try {
    const r = await sb('configuracoes?chave=eq.' + encodeURIComponent(chave) + '&select=valor&limit=1');
    return r[0] ? r[0].valor : null;
  } catch { return null; }
}
async function salvarConfigChave(chave, valor) {
  await sb('configuracoes', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({ chave, valor, atualizado_em: new Date().toISOString() }),
  });
}
async function configuracao() {
  const [pixSalvo, precoSalvo] = await Promise.all([
    configChave('pix'), configChave('preco_lance'),
  ]);
  const pix = { ...PIX_PADRAO, ...(pixSalvo && typeof pixSalvo === 'object' ? pixSalvo : {}) };
  const precoLance = dinheiro(precoSalvo) > 0 ? dinheiro(precoSalvo) : PRECO_LANCE_PADRAO;
  return { pix, preco_lance: precoLance };
}

// PIN do organizador: hash salvo no painel tem prioridade; senão vale a
// env ORGANIZADOR_PIN da Vercel. Sem nenhum dos dois, o painel não abre.
async function pinOrganizadorValido(pin) {
  const informado = String(pin || '');
  if (!informado) return false;
  const salvo = await configChave('organizador_pin_hash');
  const esperado = salvo ? String(salvo) : (process.env.ORGANIZADOR_PIN
    ? hash(process.env.ORGANIZADOR_PIN) : '');
  if (!esperado) return false;
  const atual = hash(informado);
  return atual.length === esperado.length &&
    crypto.timingSafeEqual(Buffer.from(atual), Buffer.from(esperado));
}

// ---- Pix copia e cola (EMV/BR Code) ----
function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const campo = (id, valor) => id + String(valor.length).padStart(2, '0') + valor;
const semAcento = (v, max) => String(v || '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ]/g, '').trim().toUpperCase().slice(0, max);

function payloadPix({ chave, nome, cidade, valor, referencia }) {
  const conta = campo('00', 'br.gov.bcb.pix') + campo('01', String(chave).trim());
  const txid = String(referencia || '***').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***';
  let p = campo('00', '01') + campo('26', conta) + campo('52', '0000') +
    campo('53', '986') + campo('54', dinheiro(valor).toFixed(2)) +
    campo('58', 'BR') + campo('59', semAcento(nome, 25) || 'RECEBEDOR') +
    campo('60', semAcento(cidade, 15) || 'BRASIL') +
    campo('62', campo('05', txid)) + '6304';
  return p + crc16(p);
}

function fotoValida(v) {
  if (v == null || v === '') return '';
  const s = String(v);
  if (/^https:\/\/[^\s]{1,500}$/.test(s)) return s;
  return s.length <= 450000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s)
    ? s : null;
}

const json = (res, status, corpo) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(corpo));
};
async function corpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let texto = '';
  for await (const parte of req) texto += parte;
  try { return texto ? JSON.parse(texto) : {}; } catch { return {}; }
}

module.exports = {
  sb, hash, assinar, auth, whatsappCanonico, whatsappValido, nomeCurto,
  dinheiro, configChave, salvarConfigChave, configuracao, pinOrganizadorValido,
  payloadPix, fotoValida, json, corpo, PIX_PADRAO,
};
