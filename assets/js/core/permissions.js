/**
 * Farol Cordeiro Comercial — Core Permissions
 * Fonte única de regras de acesso no frontend, espelhando api/_auth.js e /gestao.
 */

const ADMIN_MASTER_EMAIL = 'weverson.feitosa@cordeiroguindastes.com.br';
const ADMIN_MASTER_EMAILS = new Set([
  'weverson.feitosa@cordeiroguindastes.com.br',
  'weverson.feitosa@grupocordeiro.com',
  'weverson.feitosa@grupocordeiro.srv.br'
]);

const RELATORIOS_CATALOGO_IDS = [
  'contratos',
  'contratos-tipos',
  'rmr',
  'inadimplencia',
  'faturamento',
  'backoffice',
  'executivos',
  'resumo-semanal',
  'ranking',
  'orcamentos'
];

const RELATORIOS_CENTRAIS_IDS = [
  'contratos',
  'contratos-tipos',
  'rmr',
  'inadimplencia',
  'faturamento',
  'backoffice'
];

const RELATORIOS_ROTULOS = {
  contratos: 'Gestão de Contratos Ativos (180 dias)',
  'contratos-tipos': 'Contratos Ativos · Valores & Tipos',
  rmr: 'RMR Comercial',
  inadimplencia: 'Inadimplência por Executivo, Margem & Cliente',
  faturamento: 'Faturamento (SD2)',
  backoffice: 'Backoffice · Propostas & AS',
  executivos: 'Painel Executivo',
  'resumo-semanal': 'Resumo Semanal',
  ranking: 'Ranking de Executivos',
  orcamentos: 'Orçamentos de Locação'
};

function parsePerfilRelatorios(raw) {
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
  return { perfil, itens: RELATORIOS_CATALOGO_IDS.filter(k => k !== 'orcamentos') };
}

function serializePerfilRelatorios(perfil, itens) {
  const cleanPerfil = String(perfil || 'Visualizador').trim() || 'Visualizador';
  const cleanItens = Array.from(new Set(
    (Array.isArray(itens) ? itens : [])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(k => RELATORIOS_CATALOGO_IDS.includes(k))
  ));
  if (cleanPerfil.toLowerCase() === 'executivo' && cleanItens.length === 0) {
    return 'Executivo|executivos';
  }
  return `${cleanPerfil}|${cleanItens.join(',')}`;
}

function isAdminMaster(email) {
  return ADMIN_MASTER_EMAILS.has(String(email || '').trim().toLowerCase());
}

function podeAcessarRelatorios(user) {
  if (!user) return false;
  return isAdminMaster(user.email) || Boolean(user.permissoes?.relatorios?.liberado);
}

function getRelatoriosPermitidos(user) {
  if (!podeAcessarRelatorios(user)) return [];
  if (isAdminMaster(user.email)) return [...RELATORIOS_CATALOGO_IDS];
  if (Array.isArray(user.permissoes?.relatorios?.itens)) {
    return user.permissoes.relatorios.itens;
  }
  return parsePerfilRelatorios(user.permissoes?.relatorios?.perfil).itens;
}

function podeAcessarRelatorio(user, reportKey) {
  const permitidos = getRelatoriosPermitidos(user);
  return permitidos.includes(reportKey);
}

function isRelatoriosPerfilExecutivo(user) {
  if (!user || isAdminMaster(user.email)) return false;
  return !podeAcessarCentralRelatorios(user) && podeAcessarRelatorio(user, 'executivos');
}

function podeAcessarCentralRelatorios(user) {
  if (!podeAcessarRelatorios(user)) return false;
  const itens = getRelatoriosPermitidos(user);
  return RELATORIOS_CENTRAIS_IDS.some(k => itens.includes(k));
}

function podeAcessarPainelExecutivos(user) {
  return podeAcessarRelatorios(user) && podeAcessarRelatorio(user, 'executivos');
}

function podeAcessarResumoSemanal(user) {
  if (!user) return false;
  return isAdminMaster(user.email) || (podeAcessarRelatorios(user) && podeAcessarRelatorio(user, 'resumo-semanal'));
}

function podeAcessarRanking(user) {
  if (!user) return false;
  return isAdminMaster(user.email) || (podeAcessarRelatorios(user) && podeAcessarRelatorio(user, 'ranking'));
}

function podeAcessarOrcamentos(user) {
  if (!user) return false;
  return isAdminMaster(user.email) || (podeAcessarRelatorios(user) && podeAcessarRelatorio(user, 'orcamentos'));
}

function podeEditarContratos(user) {
  if (!user || !podeAcessarRelatorios(user)) return false;
  if (isAdminMaster(user.email)) return true;
  if (!podeAcessarRelatorio(user, 'contratos')) return false;
  const perfil = parsePerfilRelatorios(user.permissoes?.relatorios?.perfil).perfil.toLowerCase();
  return perfil === 'editor' || perfil === 'admin';
}
