const SUPABASE_URL = process.env.SUPABASE_URL || 'https://mufykevpimzgudsgzfpb.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_KNpBaTlv2ZjAIhrJA3Ykbw_K-Lv-kNx';

const ALLOWED_MASTER_EMAILS = new Set([
  'weverson.feitosa@cordeiroguindastes.com.br',
  'weverson.feitosa@grupocordeiro.com',
  'weverson.feitosa@grupocordeiro.srv.br',
  'erika.santos@cordeiroguindastes.com.br',
  'erika.santos@grupocordeiro.com',
  'erika.santos@grupocordeiro.srv.br',
  'marcio.funghi@cordeiroguindastes.com.br',
  'marcio.funghi@grupocordeiro.com',
  'marcio.funghi@grupocordeiro.srv.br'
]);

const RELATORIOS_CATALOGO_IDS = ['contratos', 'contratos-tipos', 'rmr', 'inadimplencia', 'faturamento', 'backoffice', 'executivos'];

export function userCanWrite(user) {
  if (!user) return false;
  if (user.farolIsMaster) return true;
  const perfil = String(user.farolPerfilRelatorios || '').trim().toLowerCase();
  return perfil === 'editor' || perfil === 'admin';
}

export function parsePerfilRelatorios(raw) {
  const txt = String(raw || '').trim();
  if (!txt || txt.toLowerCase() === 'sem acesso') {
    return { perfil: 'Sem Acesso', itens: [] };
  }
  const [perfilPart, itensPart] = txt.split('|');
  const perfil = String(perfilPart || 'Visualizador').trim() || 'Visualizador';
  if (itensPart !== undefined) {
    const itens = Array.from(new Set(
      itensPart
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(k => RELATORIOS_CATALOGO_IDS.includes(k))
    ));
    return { perfil, itens };
  }
  if (perfil.toLowerCase() === 'executivo') {
    return { perfil, itens: ['executivos'] };
  }
  return { perfil, itens: [...RELATORIOS_CATALOGO_IDS] };
}

export function isAdminMasterEmail(email) {
  return ALLOWED_MASTER_EMAILS.has(String(email || '').trim().toLowerCase());
}

async function hasDelegatedReportsPermission(email, bearerToken) {
  const endpoint = `${SUPABASE_URL}/rest/v1/usuarios_nps?email=ilike.${encodeURIComponent(email)}&select=ativo,permissao_relatorios,perfil_relatorios&limit=1`;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const authTokens = [serviceKey, bearerToken, SUPABASE_ANON_KEY].filter(Boolean);

  for (const token of authTokens) {
    try {
      const res = await fetch(endpoint, {
        headers: {
          apikey: serviceKey && token === serviceKey ? serviceKey : SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`
        }
      });
      if (!res.ok) continue;
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) continue;
      const row = rows[0];
      const parsed = parsePerfilRelatorios(row?.perfil_relatorios || 'Visualizador');
      return {
        checked: true,
        allowed: Boolean(row && row.ativo !== false && row.permissao_relatorios === true),
        ativo: row?.ativo !== false,
        perfil: parsed.perfil,
        itens: parsed.itens
      };
    } catch {
      // Tenta próximo token de leitura autorizado
    }
  }
  return { checked: false, allowed: false, ativo: false, perfil: '', itens: [] };
}

export async function requireAdminMaster(req, res, { allowExecutivo = false, reportKey = null, requireMaster = false, requireEditor = false } = {}) {
  res.setHeader('Cache-Control', 'no-store');

  const authHeader = String(req.headers?.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    res.status(401).json({
      ok: false,
      error: 'Sessão não autenticada. Faça login novamente no Farol para acessar Relatórios.'
    });
    return null;
  }

  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`
      }
    });

    if (!response.ok) {
      res.status(401).json({
        ok: false,
        error: 'Sessão expirada ou inválida no Supabase Auth. Faça login novamente ou use "Esqueci minha senha".'
      });
      return null;
    }

    const user = await response.json();
    const email = String(user?.email || '').trim().toLowerCase();

    if (ALLOWED_MASTER_EMAILS.has(email)) {
      user.farolIsMaster = true;
      user.farolPerfilRelatorios = 'Admin';
      return user;
    }

    if (requireMaster) {
      res.status(403).json({
        ok: false,
        error: 'Acesso exclusivo do Administrador Master.'
      });
      return null;
    }

    const delegated = await hasDelegatedReportsPermission(email, token);
    if (!delegated.allowed) {
      res.status(403).json({
        ok: false,
        error: delegated.checked
          ? (!delegated.ativo
              ? 'Seu usuário está inativo no Farol Comercial.'
              : 'Seu usuário não possui permissão de Relatórios liberada no banco.')
          : 'Não foi possível confirmar sua permissão de Relatórios no Supabase.'
      });
      return null;
    }

    const hasReportAccess = !reportKey
      || delegated.itens.includes(reportKey)
      || (reportKey === 'contratos-tipos' && delegated.itens.includes('contratos'));

    if (!hasReportAccess) {
      res.status(403).json({
        ok: false,
        error: 'Seu usuário não possui permissão para acessar este relatório específico.'
      });
      return null;
    }

    if (!allowExecutivo && delegated.perfil.toLowerCase() === 'executivo' && delegated.itens.every(k => k === 'executivos')) {
      res.status(403).json({
        ok: false,
        error: 'Seu perfil possui acesso exclusivo ao Painel Executivos.'
      });
      return null;
    }

    user.farolIsMaster = false;
    user.farolPerfilRelatorios = delegated.perfil || 'Visualizador';
    if (requireEditor && !userCanWrite(user)) {
      res.status(403).json({
        ok: false,
        error: 'Seu perfil é somente leitura (Visualizador). Ação permitida apenas para Editor ou Admin.'
      });
      return null;
    }
    return user;
  } catch (error) {
    console.error('Falha ao validar sessão no Supabase Auth:', error);
    res.status(500).json({ ok: false, error: 'Não foi possível validar sua permissão agora.' });
    return null;
  }
}
