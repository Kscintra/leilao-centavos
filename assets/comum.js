const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => (Number(v) || 0).toLocaleString('pt-BR',
  { style: 'currency', currency: 'BRL' });
const dataHora = iso => iso ? new Date(iso).toLocaleString('pt-BR',
  { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

async function api(rota, corpo, token) {
  const r = await fetch(rota, {
    method: corpo ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  let d = {};
  try { d = await r.json(); } catch { /* resposta vazia */ }
  return [r, d];
}

function aviso(el, texto, tipo = 'erro') {
  if (!el) return;
  el.innerHTML = texto ? `<div class="aviso ${tipo}">${esc(texto)}</div>` : '';
}
function ocupado(btn, texto) {
  if (!btn) return () => {};
  const antes = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = texto || 'Carregando…';
  return () => { btn.disabled = false; btn.innerHTML = antes; };
}
async function copiar(texto, btn) {
  try {
    await navigator.clipboard.writeText(texto);
    if (btn) { const a = btn.textContent; btn.textContent = 'Copiado!'; setTimeout(() => btn.textContent = a, 1800); }
  } catch { if (btn) btn.textContent = 'Selecione e copie acima'; }
}
function pixHtml(pix, titulo) {
  return `<div class="card pix"><h3>${esc(titulo)}</h3>
    <p class="mut">Valor <b>${money(pix.valor)}</b> · Chave: ${esc(pix.pix_chave)}<br>
    Referência: ${esc(pix.referencia)}</p>
    <img alt="QR Code Pix" src="https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(pix.payload)}">
    <textarea readonly rows="3">${esc(pix.payload)}</textarea>
    <button type="button" onclick="copiar(this.previousElementSibling.value,this)">Copiar código Pix</button>
    <p class="mut peq" style="margin-top:10px">Depois de pagar, aguarde a confirmação do organizador.
    Os lances caem no seu saldo assim que o Pix for confirmado.</p></div>`;
}
function comprimirFoto(arquivo) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(arquivo);
    img.onload = () => {
      const escala = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * escala);
      c.height = Math.round(img.height * escala);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = reject;
    img.src = url;
  });
}
