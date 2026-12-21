/* Endpoint de sincronização Offline-First – Orçamentos de Locação */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  return res.status(200).json({ ok: true, syncedAt: new Date().toISOString() });
}
