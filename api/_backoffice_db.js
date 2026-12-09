export const BACKOFFICE_SB_URL = (
  process.env.SUPABASE_BACKOFFICE_URL ||
  'https://fqtfegkxmptdutvtmmrs.supabase.co'
).replace(/\/+$/, '');

export function getBackofficeServiceKey() {
  return process.env.SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY || '';
}

export function normText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeClientKey(raw) {
  return normText(raw)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(LTDA|S\/A|SA|S\.A\.|EIRELI|ME|EPP|FILIAL|MATRIZ|DO BRASIL|BRASIL)\b/g, ' ')
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCnpj(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length === 14 ? digits : '';
}

export function clientsMatchLoose(nameA, nameB) {
  const a = normalizeClientKey(nameA);
  const b = normalizeClientKey(nameB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 6 && b.length >= 6 && (a.includes(b) || b.includes(a))) return true;
  const tokA = a.split(' ')[0];
  const tokB = b.split(' ')[0];
  return tokA.length >= 5 && tokA === tokB;
}

export async function backofficeRestGet(table, queryString = 'select=*') {
  const key = getBackofficeServiceKey();
  if (!key) {
    return {
      disponivel: false,
      motivo: 'Variável SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY não configurada no servidor.',
      rows: []
    };
  }

  try {
    const res = await fetch(`${BACKOFFICE_SB_URL}/rest/v1/${table}?${queryString}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Accept-Profile': 'backoffice'
      }
    });

    if (!res.ok) {
      const txt = await res.text();
      return {
        disponivel: false,
        motivo: `Tabela backoffice.${table} indisponível (${res.status}): ${txt.slice(0, 140)}`,
        rows: []
      };
    }

    const rows = await res.json();
    return {
      disponivel: true,
      motivo: null,
      rows: Array.isArray(rows) ? rows : []
    };
  } catch (err) {
    return {
      disponivel: false,
      motivo: `Falha ao conectar em backoffice.${table}: ${err.message}`,
      rows: []
    };
  }
}

export async function backofficeRestUpsert(table, onConflictCol, row) {
  const key = getBackofficeServiceKey();
  if (!key) {
    return {
      ok: false,
      status: 503,
      error: 'Configure SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY no servidor (.env.local / Vercel) para gravar.'
    };
  }

  const res = await fetch(
    `${BACKOFFICE_SB_URL}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflictCol)}`,
    {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Content-Profile': 'backoffice',
        'Accept-Profile': 'backoffice',
        Prefer: 'resolution=merge-duplicates,return=representation'
      },
      body: JSON.stringify(row)
    }
  );

  if (!res.ok) {
    const errTxt = await res.text();
    return {
      ok: false,
      status: 502,
      error: `Erro ao gravar em backoffice.${table} (${res.status}): ${errTxt.slice(0, 220)}`
    };
  }

  const saved = await res.json();
  return {
    ok: true,
    status: 200,
    record: Array.isArray(saved) ? saved[0] : saved
  };
}
