/* Proxy seguro para consulta de cards no Bitrix24 – Orçamentos de Locação */
async function bitrixCall(base, method, params = {}) {
  const url = `${base}/${method}.json`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!r.ok) throw new Error(`Bitrix HTTP ${r.status}`);
  return r.json();
}

export default async function handler(req, res) {
  if (req.method === 'POST') {
    return res.status(200).json({ ok: true, syncedAt: new Date().toISOString() });
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  const base = (process.env.BITRIX_WEBHOOK_URL || '').trim().replace(/\/+$/, '');
  if (!base) {
    return res.status(502).json({ ok: false, error: 'BITRIX_WEBHOOK_URL não configurado na Vercel.' });
  }
  const id = String(req.query?.id || '').trim();
  if (!id) {
    return res.status(400).json({ ok: false, error: 'Informe o ID do card.' });
  }
  try {
    const dealRes = await bitrixCall(base, 'crm.deal.get', { id });
    const deal = dealRes?.result;
    if (!deal) {
      return res.status(404).json({ ok: false, error: 'Card não encontrado no Bitrix24.' });
    }
    let cliente = deal.TITLE || '';
    if (deal.COMPANY_ID && String(deal.COMPANY_ID) !== '0') {
      try {
        const comp = await bitrixCall(base, 'crm.company.get', { id: deal.COMPANY_ID });
        if (comp?.result?.TITLE) cliente = comp.result.TITLE;
      } catch {}
    }
    let execNome = '';
    let execEmail = '';
    if (deal.ASSIGNED_BY_ID) {
      try {
        const u = await bitrixCall(base, 'user.get', { ID: deal.ASSIGNED_BY_ID });
        const usr = u?.result?.[0];
        if (usr) {
          execNome = `${usr.NAME || ''} ${usr.LAST_NAME || ''}`.trim();
          execEmail = usr.EMAIL || '';
        }
      } catch {}
    }
    return res.status(200).json({
      ok: true,
      id,
      cliente,
      exec: execNome,
      email: execEmail,
      titulo: deal.TITLE || ''
    });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || 'Erro ao consultar Bitrix24.' });
  }
}
