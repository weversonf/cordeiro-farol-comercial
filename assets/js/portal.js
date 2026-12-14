/**
 * GRUPO CORDEIRO - FAROL CORDEIRO COMERCIAL
 * Sincronização em Tempo Real com Supabase (mufykevpimzgudsgzfpb)
 * Acesso Exclusivo de Gestão Geral (IAM): weverson.feitosa@cordeiroguindastes.com.br
 */

// Configuração do Supabase Oficial
const SUPABASE_URL = "https://mufykevpimzgudsgzfpb.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_KNpBaTlv2ZjAIhrJA3Ykbw_K-Lv-kNx";

// Inicializa o cliente Supabase oficial sem colidir com o escopo global window.supabase
const sbClient = (window.supabase && typeof window.supabase.createClient === 'function')
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// Chaves de armazenamento
const STORAGE_KEY_AUTH = 'cordeiro_farol_session_v1';
const STORAGE_KEY_USERS = 'cordeiro_farol_users_v1';

// E-mail do Administrador Master Exclusivo do Farol Geral
const ADMIN_MASTER_EMAIL = 'weverson.feitosa@cordeiroguindastes.com.br';
const ADMIN_MASTER_EMAILS = new Set([
  'weverson.feitosa@cordeiroguindastes.com.br'
]);

const RELATORIOS_CATALOGO_IDS = ['contratos', 'contratos-tipos', 'rmr', 'inadimplencia', 'faturamento', 'backoffice', 'executivos'];
const RELATORIOS_CENTRAIS_IDS = ['contratos', 'contratos-tipos', 'rmr', 'inadimplencia', 'faturamento', 'backoffice'];
const RELATORIOS_ROTULOS = {
  contratos: 'Gestão de Contratos Ativos (180 dias)',
  'contratos-tipos': 'Contratos Ativos · Valores & Tipos',
  rmr: 'RMR Comercial',
  inadimplencia: 'Inadimplência por Executivo, Margem & Cliente',
  faturamento: 'Faturamento (SD2)',
  backoffice: 'Backoffice · Propostas & AS',
  executivos: 'Painel Executivo'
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
  return { perfil, itens: [...RELATORIOS_CATALOGO_IDS] };
}

function serializePerfilRelatorios(perfil, itens) {
  const cleanPerfil = String(perfil || 'Visualizador').trim() || 'Visualizador';
  const cleanItens = Array.from(new Set(
    (itens || []).map(s => String(s).trim().toLowerCase()).filter(k => RELATORIOS_CATALOGO_IDS.includes(k))
  ));
  if (cleanPerfil.toLowerCase() === 'executivo' && cleanItens.length === 1 && cleanItens[0] === 'executivos') {
    return 'Executivo';
  }
  if (cleanPerfil.toLowerCase() !== 'executivo' && cleanItens.length === RELATORIOS_CATALOGO_IDS.length) {
    return cleanPerfil;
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
  if (permitidos.includes(reportKey)) return true;
  if (reportKey === 'contratos-tipos' && permitidos.includes('contratos')) return true;
  return false;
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

function podeEditarContratos(user) {
  if (!user || !podeAcessarRelatorios(user)) return false;
  if (isAdminMaster(user.email)) return true;
  if (!podeAcessarRelatorio(user, 'contratos')) return false;
  const perfil = parsePerfilRelatorios(user.permissoes?.relatorios?.perfil).perfil.toLowerCase();
  return perfil === 'editor' || perfil === 'admin';
}

// Controle padrão de atualização das telas e auto-refresh leve (30 min apenas com aba ativa)
const AUTO_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const CATALOGO_STATUS_CACHE_MS = 5 * 60 * 1000;
const farolSyncMeta = new Map();
let telaAtualKey = 'launcher';
let catalogoStatusLastFetch = 0;
let autoRefreshEmCurso = false;

function formatarDataHoraBr(valor) {
  if (!valor) return '—';
  const d = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR');
}

function registrarAtualizacaoTela(chave, { updatedAt = Date.now(), sourceInfo = '', autoRefresh = false } = {}) {
  const ts = typeof updatedAt === 'number' ? updatedAt : new Date(updatedAt).getTime();
  farolSyncMeta.set(chave, {
    updatedAt: Number.isFinite(ts) ? ts : Date.now(),
    sourceInfo: String(sourceInfo || ''),
    autoRefresh: Boolean(autoRefresh)
  });
  if (chave === telaAtualKey) {
    renderizarRodapeSync();
  }
}

function renderizarRodapeSync() {
  const textoEl = document.getElementById('farolFooterTexto');
  const fonteEl = document.getElementById('farolFooterFonte');
  const autoEl = document.getElementById('farolFooterAuto');
  if (!textoEl || !fonteEl || !autoEl) return;

  const meta = farolSyncMeta.get(telaAtualKey);
  if (!meta) {
    textoEl.textContent = `Tela atualizada em ${formatarDataHoraBr(Date.now())}`;
    fonteEl.textContent = '';
    autoEl.textContent = 'Atualização sob demanda';
    return;
  }

  textoEl.textContent = `Atualizado em ${formatarDataHoraBr(meta.updatedAt)}`;
  fonteEl.textContent = meta.sourceInfo || '';
  autoEl.textContent = meta.autoRefresh
    ? 'Auto-atualização: 30 min (aba ativa)'
    : 'Atualização sob demanda';
}

async function carregarStatusCatalogoRelatorios(forcar = false) {
  if (!podeAcessarRelatorios(currentUser)) return;
  const agora = Date.now();
  if (!forcar && catalogoStatusLastFetch && (agora - catalogoStatusLastFetch) < CATALOGO_STATUS_CACHE_MS) {
    return;
  }
  try {
    const dados = await fetchRelatorioAutenticado('/api/relatorios?modo=status');
    catalogoStatusLastFetch = Date.now();
    const at = dados.atualizacao || {};
    const partes = [];
    if (at.protheusSd2Emissao) partes.push(`Protheus SD2 até ${formatarDataBr(at.protheusSd2Emissao)}`);
    if (at.protheusSe1Emissao) partes.push(`SE1 até ${formatarDataBr(at.protheusSe1Emissao)}`);
    if (at.bitrixUltimaModificacao) partes.push(`Bitrix ${formatarDataHoraBr(at.bitrixUltimaModificacao)}`);
    registrarAtualizacaoTela('relatorios:catalogo', {
      updatedAt: dados.consultadoEm || Date.now(),
      sourceInfo: partes.join(' · ') || 'Bitrix + Protheus (DW)',
      autoRefresh: true
    });
  } catch {
    registrarAtualizacaoTela('relatorios:catalogo', {
      updatedAt: Date.now(),
      sourceInfo: 'Catálogo Central de Relatórios',
      autoRefresh: true
    });
  }
}

async function atualizarTelaAtivaSilencioso() {
  if (autoRefreshEmCurso || !currentUser || document.visibilityState !== 'visible') return;
  const meta = farolSyncMeta.get(telaAtualKey);
  if (!meta || !meta.autoRefresh) return;
  if ((Date.now() - meta.updatedAt) < AUTO_REFRESH_INTERVAL_MS) return;

  autoRefreshEmCurso = true;
  try {
    if (telaAtualKey === 'gestao') {
      await carregarUsuarios();
      renderTabelaUsuarios(document.getElementById('searchUsuario')?.value?.toLowerCase?.() || '');
    } else if (telaAtualKey === 'relatorios:catalogo') {
      await carregarStatusCatalogoRelatorios(true);
    } else if (telaAtualKey === 'relatorios:contratos') {
      await carregarContratos(true);
    } else if (telaAtualKey === 'relatorios:visao-geral') {
      await carregarRelatorios(true);
    } else if (telaAtualKey === 'relatorios:rmr') {
      await window.FarolReportsExtra?.refreshRmr?.();
    } else if (telaAtualKey === 'relatorios:faturamento') {
      await window.FarolReportsExtra?.refreshFaturamentoSd2?.();
    } else if (telaAtualKey === 'relatorios:inadimplencia') {
      await window.FarolReportsExtra?.refreshInadimplencia?.();
    } else if (telaAtualKey === 'relatorios:backoffice') {
      await window.FarolBackoffice?.refresh?.();
    } else if (telaAtualKey === 'executivos') {
      await window.FarolExecutivos?.refresh?.();
    }
  } finally {
    autoRefreshEmCurso = false;
  }
}

setInterval(atualizarTelaAtivaSilencioso, 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    atualizarTelaAtivaSilencioso();
  }
});

// Domínios válidos corporativos
const DOMINIOS_AUTORIZADOS = [
  'cordeiroguindastes.com.br',
  'cordeiroguindastes.com',
  'grupocordeiro.com',
  'grupocordeiro.srv.br'
];

function validarDominioCorporativo(email) {
  const parts = String(email || '').trim().toLowerCase().split('@');
  if (parts.length !== 2) return false;
  return DOMINIOS_AUTORIZADOS.includes(parts[1]);
}

// URLs dos sistemas em produção
const URLS_SISTEMAS = {
  mapa: 'https://cordeiro-mapa-ocupacao.vercel.app',
  nps: 'https://cordeiro-nps.vercel.app',
  funil: 'https://cordeiro-funil-vendas.vercel.app'
};

// Base inicial padrão de contingência (sem senha exposta no código cliente)
const USUARIOS_PADRAO = [
  {
    id: 'u-1',
    nome: 'Weverson Feitosa',
    email: 'weverson.feitosa@cordeiroguindastes.com.br',
    cargo: 'Administrador Master',
    status: 'ativo',
    permissoes: {
      mapa: { liberado: true, perfil: 'Admin' },
      nps: { liberado: true, perfil: 'Admin' },
      funil: { liberado: true, perfil: 'Admin' },
      relatorios: { liberado: true, perfil: 'Admin' }
    }
  }
];

// Estado
let currentUser = null;
let usersList = [];
let hasRelatoriosDbColumns = false;
let editingUserId = null;
let editingUserEmail = null;
let usuarioParaExcluir = null;
let relatoriosCarregados = false;
let relatorioAtivo = 'catalogo';
let visaoGeralFiltros = { mes: '', unidade: '', contrato: '', equipamento: '', consultor: '' };
let lastSupabaseAuthError = '';
let contratosCarregados = false;
let contratosPayload = null;
let contratosFiltroPrazo = 'todos';
const farolChildren = new Map();

let authAutoHealPromise = null;

async function sincronizarSessaoSupabaseAuth(email, senha) {
  try {
    const resp = await fetch('/api/relatorios?modo=sync-auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, senha })
    });
    if (!resp.ok) return '';
    if (sbClient && sbClient.auth) {
      const retry = await sbClient.auth.signInWithPassword({ email, password: senha });
      if (retry?.data?.session?.access_token) {
        lastSupabaseAuthError = '';
        return retry.data.session.access_token;
      }
    }
  } catch (_) {}
  return '';
}

async function obterSupabaseAccessToken(forceReauth = false) {
  let token = '';
  const targetEmail = String(currentUser?.email || '').trim().toLowerCase();
  if (sbClient && sbClient.auth) {
    try {
      if (forceReauth) {
        try { await sbClient.auth.signOut(); } catch (_) {}
      } else {
        const { data } = await sbClient.auth.getSession();
        const sessEmail = String(data?.session?.user?.email || '').trim().toLowerCase();
        if (targetEmail && sessEmail && sessEmail !== targetEmail) {
          try { await sbClient.auth.signOut(); } catch (_) {}
          token = '';
        } else {
          token = data?.session?.access_token || '';
        }
        if (!token) {
          const refreshed = await sbClient.auth.refreshSession();
          const refEmail = String(refreshed?.data?.session?.user?.email || '').trim().toLowerCase();
          if (!targetEmail || !refEmail || refEmail === targetEmail) {
            token = refreshed?.data?.session?.access_token || '';
          } else {
            try { await sbClient.auth.signOut(); } catch (_) {}
          }
        }
      }
      // Auto-recuperação: se a sessão local do Farol já tem o usuário e a senha da tabela, autentica silenciosamente no Supabase Auth
      if (!token && targetEmail && currentUser?.senha) {
        if (!authAutoHealPromise) {
          authAutoHealPromise = (async () => {
            const email = targetEmail;
            const senhaAtual = String(currentUser.senha);
            let res = await sbClient.auth.signInWithPassword({ email, password: senhaAtual });
            if (res?.data?.session?.access_token) {
              lastSupabaseAuthError = '';
              return res.data.session.access_token;
            }
            const syncedToken = await sincronizarSessaoSupabaseAuth(email, senhaAtual);
            if (syncedToken) return syncedToken;
            if (senhaAtual !== 'Cordeiro@2026') {
              const fallbackRes = await sbClient.auth.signInWithPassword({ email, password: 'Cordeiro@2026' });
              if (fallbackRes?.data?.session?.access_token) {
                try {
                  await sbClient.auth.updateUser({ password: senhaAtual });
                } catch (_) {}
                lastSupabaseAuthError = '';
                return fallbackRes.data.session.access_token;
              }
            }
            return '';
          })().finally(() => {
            authAutoHealPromise = null;
          });
        }
        token = await authAutoHealPromise;
      }
    } catch (_) {}
  }
  return token;
}

async function tratarRedirecionamentoDestino() {
  const params = new URLSearchParams(window.location.search);
  const destino = params.get('destino');
  if (destino !== 'mapa' || !currentUser) return;

  const isMaster = isAdminMaster(currentUser.email);
  if ((currentUser.senha || '') === 'Cordeiro@2026' && !isMaster) return;

  if (!currentUser.permissoes?.mapa?.liberado) {
    showToast('Seu usuário não possui permissão de acesso ao Mapa de Ocupação.', 'error');
    return;
  }

  const token = await obterSupabaseAccessToken();
  if (token) {
    window.location.replace(`${URLS_SISTEMAS.mapa}/#farol_jwt=${encodeURIComponent(token)}`);
    return;
  }

  // Sessão local antiga sem JWT do Supabase Auth: exige login único para sincronizar
  localStorage.removeItem(STORAGE_KEY_AUTH);
  currentUser = null;
  showLoginScreen();
  const erroBox = document.getElementById('loginErro');
  if (erroBox) {
    erroBox.textContent = 'Confirme seu login para sincronizar o acesso direto ao Mapa de Ocupação.';
    erroBox.style.display = 'flex';
  }
}

function loadStoredUsersSync() {
  const storedUsers = localStorage.getItem(STORAGE_KEY_USERS);
  if (storedUsers) {
    try {
      const parsed = JSON.parse(storedUsers);
      if (Array.isArray(parsed) && parsed.length > 0) {
        usersList = parsed;
      } else {
        usersList = [...USUARIOS_PADRAO];
      }
    } catch {
      usersList = [...USUARIOS_PADRAO];
    }
  } else {
    usersList = [...USUARIOS_PADRAO];
  }
  const existeMaster = usersList.some(u => u.email.toLowerCase() === ADMIN_MASTER_EMAIL.toLowerCase());
  if (!existeMaster) {
    usersList.unshift(USUARIOS_PADRAO[0]);
  }
}

function sincronizarSessaoNuvemSilenciosa() {
  if (!currentUser) return;
  const emailLow = String(currentUser.email || '').toLowerCase();
  const updatedUser = usersList.find(u => u.email.toLowerCase() === emailLow);
  if (!updatedUser) {
    if (!isAdminMaster(emailLow)) {
      localStorage.removeItem(STORAGE_KEY_AUTH);
      currentUser = null;
      showLoginScreen();
    }
    return;
  }
  if (updatedUser.status === 'inativo') {
    localStorage.removeItem(STORAGE_KEY_AUTH);
    currentUser = null;
    showLoginScreen();
    showToast('Seu acesso foi desativado pelo administrador.', 'error');
    return;
  }
  const prevPerms = JSON.stringify(currentUser.permissoes || {});
  const nextPerms = JSON.stringify(updatedUser.permissoes || {});
  const changed =
    prevPerms !== nextPerms ||
    currentUser.nome !== updatedUser.nome ||
    currentUser.cargo !== updatedUser.cargo ||
    currentUser.senha !== updatedUser.senha;

  currentUser = updatedUser;
  localStorage.setItem(STORAGE_KEY_AUTH, JSON.stringify(currentUser));
  if (changed) {
    showAppScreen();
  } else if (isAdminMaster(currentUser.email)) {
    renderTabelaUsuarios(document.getElementById('buscaUsuarios')?.value?.toLowerCase?.() || '');
  }
}

// Inicialização sem flash (restaura sessão do cache antes de consultar a nuvem)
document.addEventListener('DOMContentLoaded', () => {
  try {
    setupEventListeners();
    setupModalSwitches();
    checkPasswordRecovery();
    loadStoredUsersSync();
    checkSession();
  } finally {
    document.documentElement.classList.remove('farol-hydrating');
  }
  initStorage().then(() => sincronizarSessaoNuvemSilenciosa());
});

// Carrega usuários da nuvem (Supabase) ou fallback local
async function initStorage() {
  let loadedFromCloud = false;

  if (sbClient) {
    try {
      const { data, error } = await sbClient
        .from('usuarios_nps')
        .select('*');

      if (!error && Array.isArray(data) && data.length > 0) {
        window._supabaseDataCloud = data;
        hasRelatoriosDbColumns = Object.prototype.hasOwnProperty.call(data[0], 'permissao_relatorios');
        usersList = data
          .filter(row => {
            const e = String(row.email || '').toLowerCase();
            return e !== 'marcio.funghi@cordeiroguindastes.com' && e !== 'comercial@cordeiroguindastes.com.br';
          })
          .map(row => {
            const emailLow = String(row.email || '').toLowerCase();
            const isNpsLiberado = row.perfil && row.perfil !== 'bloqueado' && row.perfil !== 'sem_acesso';
            let npsPerfilLabel = 'Visualizador';
            if (row.perfil === 'admin' || row.perfil === 'admin_master') npsPerfilLabel = 'Admin';
            else if (row.perfil === 'comercial') npsPerfilLabel = 'Comercial';

            let defaultCargo = 'Colaborador';
            if (emailLow === ADMIN_MASTER_EMAIL) defaultCargo = 'Administrador Master';
            else if (emailLow.includes('marcio')) defaultCargo = 'Head Comercial';
            else if (emailLow.includes('erika')) defaultCargo = 'Gestão NPS & Qualidade';

            const isMasterRow = isAdminMaster(emailLow);
            const relatoriosLiberado = isMasterRow || row.permissao_relatorios === true;
            const parsedRel = isMasterRow
              ? { perfil: 'Admin', itens: [...RELATORIOS_CATALOGO_IDS] }
              : (relatoriosLiberado ? parsePerfilRelatorios(row.perfil_relatorios || 'Visualizador') : { perfil: 'Sem Acesso', itens: [] });

            return {
              id: String(row.id),
              nome: row.nome || 'Colaborador',
              email: emailLow,
              cargo: row.cargo || defaultCargo,
              status: row.ativo === false ? 'inativo' : 'ativo',
              senha: row.senha || 'Cordeiro@2026',
              permissoes: {
                mapa: {
                  liberado: row.permissao_mapa !== false,
                  perfil: row.perfil_mapa || 'Operação'
                },
                nps: {
                  liberado: isNpsLiberado,
                  perfil: isNpsLiberado ? npsPerfilLabel : 'Sem Acesso'
                },
                funil: {
                  liberado: row.permissao_funil !== false,
                  perfil: row.perfil_funil || 'Comercial'
                },
                relatorios: {
                  liberado: relatoriosLiberado,
                  perfil: parsedRel.perfil,
                  itens: parsedRel.itens
                }
              }
            };
          });

        loadedFromCloud = true;
      }
    } catch (err) {
      console.warn('Aviso: Supabase em sincronização local temporária.', err);
    }
  }

  if (!loadedFromCloud) {
    const storedUsers = localStorage.getItem(STORAGE_KEY_USERS);
    if (!storedUsers) {
      usersList = [...USUARIOS_PADRAO];
    } else {
      try {
        const parsed = JSON.parse(storedUsers);
        usersList = Array.isArray(parsed) && parsed.length > 0 ? parsed : [...USUARIOS_PADRAO];
      } catch (e) {
        usersList = [...USUARIOS_PADRAO];
      }
    }
  }

  // Garante apenas que o Administrador Master esteja sempre na lista para evitar lockout acidental
  const existeMaster = usersList.some(u => u.email.toLowerCase() === ADMIN_MASTER_EMAIL.toLowerCase());
  if (!existeMaster) {
    usersList.unshift(USUARIOS_PADRAO[0]);
  }

  // Se carregou do banco de dados na nuvem, limpa quaisquer usuários locais legados que já foram excluídos
  if (loadedFromCloud) {
    usersList = usersList.filter(u => {
      const e = u.email.toLowerCase();
      return e === ADMIN_MASTER_EMAIL.toLowerCase() || (window._supabaseDataCloud && window._supabaseDataCloud.some(row => String(row.email).toLowerCase() === e));
    });
  }

  localStorage.setItem(STORAGE_KEY_USERS, JSON.stringify(usersList));
}

function checkSession() {
  const sessionData = localStorage.getItem(STORAGE_KEY_AUTH);
  if (sessionData) {
    try {
      const cached = JSON.parse(sessionData);
      // Atualiza os dados da sessão com a versão mais recente da lista de usuários
      const updatedUser = usersList.find(u => u.email.toLowerCase() === cached.email.toLowerCase());
      currentUser = updatedUser || cached;
      localStorage.setItem(STORAGE_KEY_AUTH, JSON.stringify(currentUser));
      showAppScreen();

      // Se a senha cadastrada ainda for a padrão de contingência e não for o master, exige troca
      const isMasterAdmin = currentUser.email.toLowerCase() === ADMIN_MASTER_EMAIL.toLowerCase();
      const senhaCadastrada = currentUser.senha || 'Cordeiro@2026';
      if (senhaCadastrada === 'Cordeiro@2026' && !isMasterAdmin) {
        document.getElementById('inputPrimeiroAcessoNovaSenha').value = '';
        document.getElementById('inputPrimeiroAcessoConfirma').value = '';
        const erroPrimeiro = document.getElementById('erroPrimeiroAcesso');
        if (erroPrimeiro) erroPrimeiro.style.display = 'none';
        abrirModal('modalPrimeiroAcesso');
      }
    } catch (e) {
      showLoginScreen();
    }
  } else {
    showLoginScreen();
  }
}

function showLoginScreen() {
  const root = document.documentElement;
  root.classList.remove('farol-boot-auth', 'farol-hydrating', 'farol-is-master');
  root.classList.add('farol-boot-guest');
  document.getElementById('telaLogin').style.display = 'flex';
  document.getElementById('portalApp').style.display = 'none';
  document.title = 'Farol Cordeiro Comercial · Grupo Cordeiro';
}

function showAppScreen() {
  const root = document.documentElement;
  const isMasterAdmin = isAdminMaster(currentUser.email);
  root.classList.remove('farol-boot-guest', 'farol-hydrating');
  root.classList.add('farol-boot-auth');
  root.classList.toggle('farol-is-master', isMasterAdmin);
  document.getElementById('telaLogin').style.display = 'none';
  document.getElementById('portalApp').style.display = 'block';

  document.getElementById('headerUserName').textContent = currentUser.nome;
  document.getElementById('headerUserRole').textContent = currentUser.cargo;

  // Apenas Weverson Feitosa tem acesso à aba de Gestão de Perfis & Acessos
  const tabGestaoBtn = document.getElementById('tabGestaoBtn');
  const navRelatoriosWrap = document.getElementById('navRelatoriosWrap');
  const tabRelatoriosBtn = document.getElementById('tabRelatoriosBtn');
  const tabRankingBtn = document.getElementById('tabRankingBtn');
  const tabExecutivosBtn = document.getElementById('tabExecutivosBtn');
  const cardRelatorios = document.getElementById('cardRelatorios');
  const cardRanking = document.getElementById('cardRanking');
  const cardExecutivos = document.getElementById('cardExecutivos');
  const badgeExec = document.getElementById('badgeStatusExecutivos');
  const podeCentral = podeAcessarCentralRelatorios(currentUser);
  const podeExec = podeAcessarPainelExecutivos(currentUser);

  tabGestaoBtn.style.display = isMasterAdmin ? 'flex' : 'none';
  if (navRelatoriosWrap) navRelatoriosWrap.style.display = podeCentral ? 'flex' : 'none';
  if (tabRelatoriosBtn) tabRelatoriosBtn.style.display = podeCentral ? 'flex' : 'none';
  if (cardRelatorios) cardRelatorios.style.display = podeCentral ? 'flex' : 'none';
  filtrarLinksRelatoriosNavegacao();
  if (tabRankingBtn) tabRankingBtn.style.display = isMasterAdmin ? 'flex' : 'none';
  if (cardRanking) cardRanking.style.display = isMasterAdmin ? 'flex' : 'none';
  if (tabExecutivosBtn) tabExecutivosBtn.style.display = podeExec ? 'flex' : 'none';
  if (cardExecutivos) cardExecutivos.style.display = podeExec ? 'flex' : 'none';
  if (badgeExec) {
    badgeExec.innerHTML = isMasterAdmin
      ? '<i class="ph ph-shield-check"></i> Admin Master'
      : '<i class="ph ph-lock-key"></i> Perfil Individual';
  }

  renderLauncher();
  if (isMasterAdmin) {
    renderTabelaUsuarios();
  }

  aplicarRotaUrlAtual({ replace: true });
  tratarRedirecionamentoDestino();
}

function setupEventListeners() {
  // Handoff de sessão verificada para módulos externos (ex.: Mapa de Ocupação)
  window.addEventListener('message', async (event) => {
    if (event.data?.type !== 'farol-session-request') return;
    if (event.origin !== URLS_SISTEMAS.mapa) return;
    const expectedChild = farolChildren.get('mapa');
    if (!expectedChild || event.source !== expectedChild) return;
    const token = await obterSupabaseAccessToken();
    if (token && event.source) {
      event.source.postMessage({ type: 'farol-session', token }, event.origin);
    }
  });

  // Login
  document.getElementById('formLogin').addEventListener('submit', handleLogin);

  // Olho de mostrar/ocultar senha
  const btnToggleEye = document.getElementById('btnToggleEye');
  const inputSenha = document.getElementById('loginSenha');
  btnToggleEye.addEventListener('click', () => {
    const isPass = inputSenha.getAttribute('type') === 'password';
    inputSenha.setAttribute('type', isPass ? 'text' : 'password');
    btnToggleEye.innerHTML = isPass ? '<i class="ph ph-eye-slash"></i>' : '<i class="ph ph-eye"></i>';
  });

  // Logout
  document.getElementById('btnLogout').addEventListener('click', handleLogout);

  const isModifiedClick = e => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

  // Abas (links reais: clique simples navega em SPA, Ctrl/meio abre em nova guia)
  document.getElementById('tabLauncherBtn').addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    switchTab('launcher');
  });
  document.getElementById('tabGestaoBtn').addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (isAdminMaster(currentUser?.email)) {
      switchTab('gestao');
    }
  });
  document.getElementById('tabRelatoriosBtn')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarCentralRelatorios(currentUser)) {
      relatorioAtivo = 'catalogo';
      switchTab('relatorios');
    }
  });
  document.getElementById('btnOpenRelatorios')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarCentralRelatorios(currentUser)) {
      relatorioAtivo = 'catalogo';
      switchTab('relatorios');
    }
  });
  document.querySelectorAll('[data-launcher-report]').forEach(link => {
    link.addEventListener('click', e => {
      if (isModifiedClick(e)) return;
      e.preventDefault();
      const rep = link.dataset.launcherReport;
      if (rep && podeAcessarCentralRelatorios(currentUser)) {
        relatorioAtivo = rep;
        switchTab('relatorios');
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      }
    });
  });
  document.getElementById('tabRankingBtn')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (isAdminMaster(currentUser?.email)) {
      switchTab('ranking');
    }
  });
  document.getElementById('btnOpenRanking')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (isAdminMaster(currentUser?.email)) {
      switchTab('ranking');
    }
  });
  document.getElementById('tabExecutivosBtn')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarPainelExecutivos(currentUser)) {
      switchTab('executivos');
    }
  });
  document.getElementById('btnOpenExecutivos')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarPainelExecutivos(currentUser)) {
      switchTab('executivos');
    }
  });
  configurarControlesRelatorios();

  window.addEventListener('popstate', () => {
    if (currentUser) {
      aplicarRotaUrlAtual({ skipHistory: true });
    }
  });

  // Esqueci senha
  document.getElementById('btnAbrirEsqueci').addEventListener('click', () => abrirModal('modalEsqueci'));
  document.getElementById('btnFecharEsqueci').addEventListener('click', () => fecharModal('modalEsqueci'));
  document.getElementById('formEsqueci').addEventListener('submit', handleEnviarEsqueci);

  // Redefinir Senha (Recovery)
  const btnFecharRec = document.getElementById('btnFecharRecovery');
  if (btnFecharRec) btnFecharRec.addEventListener('click', () => fecharModal('modalNovaSenhaRecovery'));
  const formRec = document.getElementById('formNovaSenhaRecovery');
  if (formRec) formRec.addEventListener('submit', handleSalvarNovaSenhaRecovery);

  // Primeiro Acesso (Troca Obrigatória de Senha)
  const formPrimeiro = document.getElementById('formPrimeiroAcesso');
  if (formPrimeiro) formPrimeiro.addEventListener('submit', handleSalvarPrimeiroAcesso);
  const btnCancPrimeiro = document.getElementById('btnCancelarPrimeiroAcesso');
  if (btnCancPrimeiro) btnCancPrimeiro.addEventListener('click', () => {
    fecharModal('modalPrimeiroAcesso');
    handleLogout();
  });

  // Novo usuário
  document.getElementById('btnNovoColaborador').addEventListener('click', () => {
    document.getElementById('formNovoUsuario').reset();
    const cardNovoRel = document.getElementById('cardNovoRelatorios');
    if (cardNovoRel) cardNovoRel.className = 'app-permission-card inativo';
    const selNovoRel = document.getElementById('novoPerfilRelatorios');
    if (selNovoRel) selNovoRel.disabled = true;
    const chkNovoList = document.getElementById('novoRelatoriosChecklist');
    if (chkNovoList) chkNovoList.style.display = 'none';
    setChecklistRelatorios('novoRelatorioItem', ['executivos'], false);
    abrirModal('modalNovoUsuario');
  });
  document.getElementById('btnFecharNovo').addEventListener('click', () => fecharModal('modalNovoUsuario'));
  document.getElementById('btnCancelarNovo').addEventListener('click', () => fecharModal('modalNovoUsuario'));
  document.getElementById('formNovoUsuario').addEventListener('submit', handleSalvarNovoUsuario);

  // Edição
  document.getElementById('btnFecharEditar').addEventListener('click', () => fecharModal('modalEditarUsuario'));
  document.getElementById('btnCancelarEditar').addEventListener('click', () => fecharModal('modalEditarUsuario'));
  document.getElementById('formEditarUsuario').addEventListener('submit', handleSalvarEdicaoUsuario);

  // Exclusão de Colaborador
  const btnFecharExclusao = document.getElementById('btnFecharConfirmExclusao');
  if (btnFecharExclusao) btnFecharExclusao.addEventListener('click', () => fecharModal('modalConfirmExclusao'));
  const btnCancelarExclusao = document.getElementById('btnCancelarExclusao');
  if (btnCancelarExclusao) btnCancelarExclusao.addEventListener('click', () => fecharModal('modalConfirmExclusao'));
  const btnConfirmarExclusao = document.getElementById('btnConfirmarExclusaoAcao');
  if (btnConfirmarExclusao) btnConfirmarExclusao.addEventListener('click', executarExclusaoConfirmada);

  // Busca
  document.getElementById('buscaUsuarios').addEventListener('input', (e) => {
    renderTabelaUsuarios(e.target.value.toLowerCase());
  });
}

function setChecklistRelatorios(inputName, selectedItems = [], enabled = true) {
  const set = new Set((selectedItems || []).map(s => String(s).toLowerCase()));
  document.querySelectorAll(`input[name="${inputName}"]`).forEach(chk => {
    chk.checked = set.has(String(chk.value).toLowerCase());
    chk.disabled = !enabled;
  });
}

function getChecklistRelatorios(inputName) {
  return Array.from(document.querySelectorAll(`input[name="${inputName}"]:checked`))
    .map(chk => String(chk.value).trim().toLowerCase())
    .filter(k => RELATORIOS_CATALOGO_IDS.includes(k));
}

function setupModalSwitches() {
  const setupSwitch = (switchId, cardId, selectId, extraChecklistId = null, inputName = null) => {
    const el = document.getElementById(switchId);
    if (!el) return;
    el.addEventListener('change', () => {
      const card = document.getElementById(cardId);
      const sel = document.getElementById(selectId);
      if (card) card.className = el.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
      if (sel) sel.disabled = !el.checked;
      if (extraChecklistId) {
        const box = document.getElementById(extraChecklistId);
        if (box) box.style.display = el.checked ? 'block' : 'none';
        if (inputName) {
          const current = getChecklistRelatorios(inputName);
          if (el.checked && current.length === 0) {
            const isExec = String(sel?.value || '').toLowerCase() === 'executivo';
            setChecklistRelatorios(inputName, isExec ? ['executivos'] : [...RELATORIOS_CATALOGO_IDS], true);
          } else {
            document.querySelectorAll(`input[name="${inputName}"]`).forEach(chk => {
              chk.disabled = !el.checked;
            });
          }
        }
      }
    });
  };

  setupSwitch('editPermMapa', 'cardEditMapa', 'editPerfilMapa');
  setupSwitch('editPermNps', 'cardEditNps', 'editPerfilNps');
  setupSwitch('editPermFunil', 'cardEditFunil', 'editPerfilFunil');
  setupSwitch('editPermRelatorios', 'cardEditRelatorios', 'editPerfilRelatorios', 'editRelatoriosChecklist', 'editRelatorioItem');
  setupSwitch('novoPermRelatorios', 'cardNovoRelatorios', 'novoPerfilRelatorios', 'novoRelatoriosChecklist', 'novoRelatorioItem');

  const bindPerfilPreset = (selectId, inputName, switchId) => {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.addEventListener('change', () => {
      const sw = document.getElementById(switchId);
      if (sw && !sw.checked) return;
      if (String(sel.value).toLowerCase() === 'executivo') {
        setChecklistRelatorios(inputName, ['executivos'], true);
      } else {
        const atual = getChecklistRelatorios(inputName);
        if (atual.length <= 1 && (atual.length === 0 || atual[0] === 'executivos')) {
          setChecklistRelatorios(inputName, [...RELATORIOS_CATALOGO_IDS], true);
        }
      }
    });
  };

  bindPerfilPreset('novoPerfilRelatorios', 'novoRelatorioItem', 'novoPermRelatorios');
  bindPerfilPreset('editPerfilRelatorios', 'editRelatorioItem', 'editPermRelatorios');

  document.querySelectorAll('.btn-toggle-all-reports').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.target;
      const inputName = target === 'novo' ? 'novoRelatorioItem' : 'editRelatorioItem';
      const checks = Array.from(document.querySelectorAll(`input[name="${inputName}"]`));
      const allChecked = checks.length > 0 && checks.every(c => c.checked);
      checks.forEach(c => {
        if (!c.disabled) c.checked = !allChecked;
      });
    });
  });
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const senha = document.getElementById('loginSenha').value.trim();
  const erroBox = document.getElementById('loginErro');

  erroBox.style.display = 'none';

  if (!validarDominioCorporativo(email)) {
    erroBox.textContent = 'Acesso restrito. Utilize seu e-mail corporativo autorizado (@cordeiroguindastes ou @grupocordeiro).';
    erroBox.style.display = 'flex';
    return;
  }

  if (email === 'marcio.funghi@cordeiroguindastes.com' || email === 'comercial@cordeiroguindastes.com.br') {
    erroBox.textContent = 'Este e-mail corporativo não está ativo no Farol.';
    erroBox.style.display = 'flex';
    return;
  }

  // Tenta recarregar a versão mais atual do Supabase antes de validar
  await initStorage();

  const user = usersList.find(u => u.email.toLowerCase() === email);

  if (!user) {
    erroBox.textContent = 'E-mail corporativo não cadastrado. Solicite liberação ao Weverson Feitosa.';
    erroBox.style.display = 'flex';
    return;
  }

  if (user.status !== 'ativo') {
    erroBox.textContent = 'Este perfil de acesso está suspenso em todas as plataformas.';
    erroBox.style.display = 'flex';
    return;
  }

  // Validação de senha + sessão Supabase Auth
  const isMaster = isAdminMaster(email);
  const senhaCadastrada = user.senha || '';
  let authSessaoValida = false;

  if (sbClient && sbClient.auth) {
    try {
      const { data: authData, error: authErr } = await sbClient.auth.signInWithPassword({ email, password: senha });
      if (!authErr && authData?.session?.access_token) {
        authSessaoValida = true;
        lastSupabaseAuthError = '';
      } else if (authErr) {
        lastSupabaseAuthError = authErr.message || 'Falha no Supabase Auth';
      }
    } catch (authEx) {
      lastSupabaseAuthError = authEx?.message || 'Erro de rede no Supabase Auth';
      console.warn('Aviso ao autenticar no Supabase Auth:', authEx);
    }
  }

  const senhaTabelaValida = Boolean(senhaCadastrada) && senha === senhaCadastrada;
  if (!senhaTabelaValida && !authSessaoValida) {
    erroBox.textContent = 'Senha incorreta. Verifique os dados digitados ou utilize "Esqueci minha senha".';
    erroBox.style.display = 'flex';
    return;
  }

  // Se o usuário existe na tabela usuarios_nps (legado ou senha resetada), sincroniza automaticamente no Supabase Auth
  if (senhaTabelaValida && !authSessaoValida && sbClient && sbClient.auth) {
    const syncedToken = await sincronizarSessaoSupabaseAuth(email, senha);
    if (syncedToken) {
      authSessaoValida = true;
      lastSupabaseAuthError = '';
    }
  }

  currentUser = user;
  localStorage.setItem(STORAGE_KEY_AUTH, JSON.stringify(currentUser));
  showAppScreen();

  // Troca obrigatória no primeiro acesso caso ainda use a senha provisória padrão
  if (senhaCadastrada === 'Cordeiro@2026' && !isMaster) {
    document.getElementById('inputPrimeiroAcessoNovaSenha').value = '';
    document.getElementById('inputPrimeiroAcessoConfirma').value = '';
    const erroPrimeiro = document.getElementById('erroPrimeiroAcesso');
    if (erroPrimeiro) erroPrimeiro.style.display = 'none';
    abrirModal('modalPrimeiroAcesso');
    return;
  }

  if (!authSessaoValida && podeAcessarRelatorios(user)) {
    showToast('Autenticação local concluída, porém a sessão Supabase Auth não foi validada. Se Relatórios pedir login, use "Esqueci minha senha" para sincronizar.', 'warning');
  } else {
    showToast(`Autenticado com sucesso. Bem-vindo, ${user.nome}!`, 'success');
  }
}

async function handleLogout() {
  localStorage.removeItem(STORAGE_KEY_AUTH);
  currentUser = null;
  relatoriosCarregados = false;
  visaoGeralFiltros = { mes: '', unidade: '', contrato: '', equipamento: '', consultor: '' };
  lastSupabaseAuthError = '';
  contratosCarregados = false;
  contratosPayload = null;
  relatorioAtivo = 'catalogo';
  window.FarolReportsExtra?.reset?.();
  window.FarolExecutivos?.reset?.();
  if (sbClient && sbClient.auth) {
    try { await sbClient.auth.signOut(); } catch (_) {}
  }
  document.getElementById('loginEmail').value = '';
  document.getElementById('loginSenha').value = '';
  showLoginScreen();
  showToast('Sessão encerrada com sucesso.', 'success');
}

const RELATORIO_ROTAS = {
  catalogo: '/relatorios',
  contratos: '/relatorios/contratos',
  'contratos-tipos': '/relatorios/contratos-tipos',
  rmr: '/relatorios/rmr-comercial',
  inadimplencia: '/relatorios/inadimplencia',
  faturamento: '/relatorios/faturamento',
  backoffice: '/relatorios/backoffice'
};

const ROTA_PARA_RELATORIO = {
  '/relatorios': 'catalogo',
  '/relatorios/': 'catalogo',
  '/relatorios/contratos': 'contratos',
  '/relatorios/gestao-contratos': 'contratos',
  '/relatorios/contratos-tipos': 'contratos-tipos',
  '/relatorios/contratos-valores': 'contratos-tipos',
  '/relatorios/rmr-comercial': 'rmr',
  '/relatorios/rmr': 'rmr',
  '/relatorios/inadimplencia': 'inadimplencia',
  '/relatorios/faturamento': 'faturamento',
  '/relatorios/previa-faturamento': 'faturamento',
  '/relatorios/backoffice': 'backoffice'
};

function copiarLinkDireto(rotaOuUrl) {
  const destino = rotaOuUrl.startsWith('http')
    ? rotaOuUrl
    : `${window.location.origin}${rotaOuUrl.startsWith('/') ? '' : '/'}${rotaOuUrl}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(destino)
      .then(() => showToast(`Link copiado: ${destino}`, 'success'))
      .catch(() => showToast(`Link direto: ${destino}`, 'info'));
  } else {
    showToast(`Link direto: ${destino}`, 'info');
  }
}

function sincronizarUrlNavegador(caminho, { skipHistory = false, replace = false } = {}) {
  if (skipHistory || !window.history || !caminho) return;
  const atual = window.location.pathname.replace(/\/+$/, '') || '/';
  const destino = caminho === '/' ? '/' : caminho.replace(/\/+$/, '');
  if (atual === destino) return;
  if (replace) {
    window.history.replaceState({ path: destino }, '', destino);
  } else {
    window.history.pushState({ path: destino }, '', destino);
  }
}

function aplicarRotaUrlAtual(options = {}) {
  const path = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
  if (path === '/gestao' && isAdminMaster(currentUser?.email)) {
    switchTab('gestao', options);
    return;
  }
  if (path === '/ranking' && isAdminMaster(currentUser?.email)) {
    switchTab('ranking', options);
    return;
  }
  if ((path === '/painel-executivo' || path === '/painel-executivos' || path === '/executivos') && podeAcessarPainelExecutivos(currentUser)) {
    switchTab('executivos', options);
    return;
  }
  const relatorioDaRota = ROTA_PARA_RELATORIO[path];
  if (relatorioDaRota && podeAcessarCentralRelatorios(currentUser)) {
    relatorioAtivo = (relatorioDaRota === 'catalogo' || podeAcessarRelatorio(currentUser, relatorioDaRota))
      ? relatorioDaRota
      : 'catalogo';
    switchTab('relatorios', options);
    return;
  }
  if (path.startsWith('/relatorios')) {
    if (podeAcessarCentralRelatorios(currentUser)) {
      relatorioAtivo = 'catalogo';
      switchTab('relatorios', { ...options, replace: true });
      return;
    } else if (podeAcessarPainelExecutivos(currentUser)) {
      switchTab('executivos', { ...options, replace: true });
      return;
    }
  }
  switchTab('launcher', { ...options, replace: true });
}

function switchTab(tab, options = {}) {
  document.querySelectorAll('.nav-tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-view').forEach(view => view.classList.remove('active'));

  if (tab === 'launcher') {
    telaAtualKey = 'launcher';
    document.getElementById('tabLauncherBtn').classList.add('active');
    document.getElementById('viewLauncher').classList.add('active');
    document.title = 'Farol Cordeiro Comercial · Grupo Cordeiro';
    renderizarRodapeSync();
    sincronizarUrlNavegador('/', options);
  } else if (tab === 'gestao' && isAdminMaster(currentUser?.email)) {
    telaAtualKey = 'gestao';
    document.getElementById('tabGestaoBtn').classList.add('active');
    document.getElementById('viewGestao').classList.add('active');
    document.title = 'Gestão de Perfis & Acessos · Farol Cordeiro';
    renderTabelaUsuarios();
    renderizarRodapeSync();
    sincronizarUrlNavegador('/gestao', options);
  } else if (tab === 'relatorios' && podeAcessarCentralRelatorios(currentUser)) {
    document.getElementById('tabRelatoriosBtn')?.classList.add('active');
    document.getElementById('viewRelatorios').classList.add('active');
    abrirRelatorio(relatorioAtivo, options);
  } else if (tab === 'ranking' && isAdminMaster(currentUser?.email)) {
    telaAtualKey = 'ranking';
    document.getElementById('tabRankingBtn')?.classList.add('active');
    document.getElementById('viewRanking')?.classList.add('active');
    document.title = 'Ranking · Farol Cordeiro';
    renderizarRodapeSync();
    sincronizarUrlNavegador('/ranking', options);
    window.FarolRanking?.loadRanking();
  } else if (tab === 'executivos' && podeAcessarPainelExecutivos(currentUser)) {
    telaAtualKey = 'executivos';
    document.getElementById('tabExecutivosBtn')?.classList.add('active');
    document.getElementById('viewExecutivos')?.classList.add('active');
    document.title = 'Painel Executivo · Farol Cordeiro';
    renderizarRodapeSync();
    sincronizarUrlNavegador('/painel-executivo', options);
    window.FarolExecutivos?.open?.();
  } else {
    telaAtualKey = 'launcher';
    document.getElementById('tabLauncherBtn').classList.add('active');
    document.getElementById('viewLauncher').classList.add('active');
    document.title = 'Farol Cordeiro Comercial · Grupo Cordeiro';
    renderizarRodapeSync();
    sincronizarUrlNavegador('/', options);
  }
}

function filtrarLinksRelatoriosNavegacao() {
  document.querySelectorAll('[data-launcher-report]').forEach(link => {
    const key = String(link.dataset.launcherReport || '').trim().toLowerCase();
    const permitido = podeAcessarRelatorio(currentUser, key);
    const li = link.closest('li');
    if (li) {
      li.style.display = permitido ? '' : 'none';
    } else {
      link.style.display = permitido ? '' : 'none';
    }
  });
}

function filtrarCatalogoRelatorios() {
  const cards = document.querySelectorAll('#relatoriosCatalogo .report-option-card[data-report]');
  let visiveis = 0;
  cards.forEach(card => {
    const key = String(card.dataset.report || '').trim().toLowerCase();
    const permitido = podeAcessarRelatorio(currentUser, key);
    card.style.display = permitido ? '' : 'none';
    if (permitido) visiveis += 1;
  });
  const countEl = document.getElementById('relatoriosCatalogoCount');
  if (countEl) {
    countEl.textContent = visiveis === 1
      ? '1 painel disponível'
      : `${visiveis} painéis conectados ao vivo`;
  }
}

function abrirRelatorio(tipo = 'catalogo', options = {}) {
  if (!RELATORIO_ROTAS[tipo]) tipo = 'catalogo';
  if (tipo !== 'catalogo' && tipo !== 'visao-geral' && !podeAcessarRelatorio(currentUser, tipo)) {
    showToast('Você não possui permissão para acessar este relatório.', 'warning');
    tipo = 'catalogo';
  }
  filtrarCatalogoRelatorios();
  relatorioAtivo = tipo;
  telaAtualKey = `relatorios:${tipo}`;
  const catalogo = document.getElementById('relatoriosCatalogo');
  const visaoGeral = document.getElementById('relatorioVisaoGeral');
  const contratos = document.getElementById('relatorioContratos');
  const contratosTipos = document.getElementById('relatorioContratosTipos');
  const rmr = document.getElementById('relatorioRmr');
  const faturamento = document.getElementById('relatorioFaturamento');
  const faturamentoSd2 = document.getElementById('relatorioFaturamentoSd2');
  const inadimplencia = document.getElementById('relatorioInadimplencia');
  const backoffice = document.getElementById('relatorioBackoffice');
  const topBar = document.getElementById('relatoriosTopBar');
  const breadcrumbAtual = document.getElementById('relatoriosBreadcrumbAtual');
  const btnVoltar = document.getElementById('btnVoltarCatalogoRelatorios');
  const acoesVisaoGeral = document.getElementById('acoesVisaoGeral');
  const acoesContratos = document.getElementById('acoesContratos');
  const acoesContratosTipos = document.getElementById('acoesContratosTipos');
  const acoesRmr = document.getElementById('acoesRmr');
  const acoesFaturamento = document.getElementById('acoesFaturamento');
  const acoesFaturamentoSd2 = document.getElementById('acoesFaturamentoSd2');
  const acoesInadimplencia = document.getElementById('acoesInadimplencia');
  const acoesBackoffice = document.getElementById('acoesBackoffice');
  const titulo = document.getElementById('relatoriosTitulo');
  const desc = document.getElementById('relatoriosDesc');

  if (catalogo) catalogo.style.display = tipo === 'catalogo' ? 'block' : 'none';
  visaoGeral.style.display = tipo === 'visao-geral' ? 'block' : 'none';
  contratos.style.display = tipo === 'contratos' ? 'block' : 'none';
  if (contratosTipos) contratosTipos.style.display = tipo === 'contratos-tipos' ? 'block' : 'none';
  if (rmr) rmr.style.display = tipo === 'rmr' ? 'block' : 'none';
  if (faturamento) faturamento.style.display = 'none';
  if (faturamentoSd2) faturamentoSd2.style.display = tipo === 'faturamento' ? 'block' : 'none';
  if (inadimplencia) inadimplencia.style.display = tipo === 'inadimplencia' ? 'block' : 'none';
  if (backoffice) backoffice.style.display = tipo === 'backoffice' ? 'block' : 'none';

  if (topBar) topBar.style.display = tipo === 'catalogo' ? 'none' : 'flex';
  if (btnVoltar) btnVoltar.style.display = 'none';
  acoesVisaoGeral.style.display = tipo === 'visao-geral' ? 'flex' : 'none';
  acoesContratos.style.display = tipo === 'contratos' ? 'flex' : 'none';
  if (acoesContratosTipos) acoesContratosTipos.style.display = tipo === 'contratos-tipos' ? 'flex' : 'none';
  if (acoesRmr) acoesRmr.style.display = tipo === 'rmr' ? 'flex' : 'none';
  if (acoesFaturamento) acoesFaturamento.style.display = 'none';
  if (acoesFaturamentoSd2) acoesFaturamentoSd2.style.display = tipo === 'faturamento' ? 'flex' : 'none';
  if (acoesInadimplencia) acoesInadimplencia.style.display = tipo === 'inadimplencia' ? 'flex' : 'none';
  if (acoesBackoffice) acoesBackoffice.style.display = tipo === 'backoffice' ? 'flex' : 'none';

  if (tipo === 'visao-geral') {
    titulo.textContent = 'Faturamento & Pipeline Comercial';
    desc.textContent = 'Análises atualizadas do Protheus e Bitrix, reunidas em uma única visão de consulta.';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Faturamento & Pipeline Comercial';
    document.title = 'Faturamento & Pipeline · Farol Cordeiro';
    carregarRelatorios();
  } else if (tipo === 'contratos') {
    titulo.textContent = 'Gestão de Contratos Ativos (180 dias)';
    desc.textContent = 'Carteira ativa e em assinatura puxada do Bitrix em tempo real, com semáforo de vencimento e renovação.';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Gestão de Contratos Ativos (180 dias)';
    document.title = 'Gestão de Contratos Ativos (180 dias) · Farol Cordeiro';
    carregarContratos();
  } else if (tipo === 'contratos-tipos') {
    titulo.textContent = 'Contratos Ativos · Valores & Tipos';
    desc.textContent = 'Cópia analítica da Gestão de Contratos Ativos com Valor Global, Valor Previsto, Total Faturado, Saldo Contratual e classificação por tipo.';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Contratos Ativos · Valores & Tipos';
    document.title = 'Contratos Ativos · Valores & Tipos · Farol Cordeiro';
    carregarContratosTipos();
  } else if (tipo === 'rmr') {
    titulo.textContent = 'RMR Comercial';
    desc.textContent = 'Visão executiva, Metas vs Realizado, Backlog & Medições, Contratos & Clientes, Projeções e Funil/Perdas (Protheus + Bitrix24).';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'RMR Comercial';
    document.title = 'RMR Comercial · Farol Cordeiro';
    window.FarolReportsExtra?.openRmr?.();
  } else if (tipo === 'faturamento') {
    titulo.textContent = 'Faturamento (SD2)';
    desc.textContent = 'Faturamento comercial lido direto da SD2 do Protheus, com os expurgos da planilha de premiação e o impacto de cada regra.';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Faturamento (SD2)';
    document.title = 'Faturamento (SD2) · Farol Cordeiro';
    window.FarolReportsExtra?.openFaturamentoSd2?.();
  } else if (tipo === 'inadimplencia') {
    titulo.textContent = 'Inadimplência por Executivo, Margem & Cliente';
    desc.textContent = 'Carteira inadimplente (Protheus SE1010 + Margem D2_YMARGCT) com visão consolidada por Executivo, Margem A/B/C e exportação Excel.';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Inadimplência por Executivo, Margem & Cliente';
    document.title = 'Inadimplência por Executivo, Margem & Cliente · Farol Cordeiro';
    window.FarolReportsExtra?.openInadimplencia?.();
  } else if (tipo === 'backoffice') {
    titulo.textContent = 'Central Backoffice · Propostas, Contratos & AS';
    desc.textContent = 'Fila de propostas do Bitrix cruzada com inadimplência Protheus, NPS, governança S&OP e controle pós-ganho (Protheus + AS uMov.me).';
    if (breadcrumbAtual) breadcrumbAtual.textContent = 'Backoffice · Propostas & AS';
    document.title = 'Backoffice · Propostas & AS · Farol Cordeiro';
    window.FarolBackoffice?.open?.();
  } else {
    titulo.textContent = 'Central de Relatórios';
    desc.textContent = 'Escolha um painel corporativo conectado em tempo real ao Bitrix e ao Protheus.';
    document.title = 'Relatórios · Farol Cordeiro';
    if (!farolSyncMeta.has('relatorios:catalogo')) {
      registrarAtualizacaoTela('relatorios:catalogo', {
        updatedAt: Date.now(),
        sourceInfo: 'Consultando status do DW...',
        autoRefresh: true
      });
    }
    carregarStatusCatalogoRelatorios(false);
  }

  const btnNovaAbaRel = document.getElementById('btnNovaAbaRelatorio');
  if (btnNovaAbaRel) btnNovaAbaRel.href = RELATORIO_ROTAS[tipo] || '/relatorios';

  renderizarRodapeSync();
  verificarBannerAuthRelatorios();
  sincronizarUrlNavegador(RELATORIO_ROTAS[tipo], options);
}

function configurarControlesRelatorios() {
  const selectAno = document.getElementById('relatoriosAno');
  const anoAtual = new Date().getFullYear();
  for (let ano = anoAtual; ano >= 2023; ano -= 1) {
    const option = document.createElement('option');
    option.value = String(ano);
    option.textContent = String(ano);
    selectAno.appendChild(option);
  }

  document.getElementById('btnAtualizarRelatorios').addEventListener('click', () => carregarRelatorios(true));
  selectAno.addEventListener('change', () => {
    visaoGeralFiltros = { mes: '', unidade: '', contrato: '', equipamento: '', consultor: '' };
    carregarRelatorios(true);
  });

  const isModClick = e => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

  document.getElementById('btnVoltarCatalogoRelatorios').addEventListener('click', () => abrirRelatorio('catalogo'));
  document.getElementById('btnTopoVoltarCatalogo')?.addEventListener('click', e => {
    if (isModClick(e)) return;
    e.preventDefault();
    abrirRelatorio('catalogo');
  });
  document.getElementById('btnBreadcrumbCatalogo')?.addEventListener('click', e => {
    if (isModClick(e)) return;
    e.preventDefault();
    abrirRelatorio('catalogo');
  });
  document.getElementById('btnBreadcrumbRaiz')?.addEventListener('click', e => {
    if (isModClick(e)) return;
    e.preventDefault();
    switchTab('launcher');
  });
  document.getElementById('btnCopiarLinkRelatorio')?.addEventListener('click', () => {
    copiarLinkDireto(RELATORIO_ROTAS[relatorioAtivo] || '/relatorios');
  });
  document.querySelectorAll('[data-copy-report-url]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      copiarLinkDireto(btn.dataset.copyReportUrl);
    });
  });

  document.querySelectorAll('[data-report-trigger]').forEach(btn => {
    btn.addEventListener('click', event => {
      if (isModClick(event)) {
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      abrirRelatorio(btn.dataset.reportTrigger);
    });
  });

  document.querySelectorAll('.report-option-card[data-report]').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('.report-direct-link-bar')) return;
      if (isModClick(e)) return;
      abrirRelatorio(card.dataset.report);
    });
  });

  document.getElementById('btnAtualizarContratos').addEventListener('click', () => carregarContratos(true));
  document.getElementById('btnExportarContratosCsv').addEventListener('click', exportarContratosCsv);
  document.getElementById('btnAtualizarContratosTipos')?.addEventListener('click', () => carregarContratosTipos(true));
  document.getElementById('btnExportarContratosTiposCsv')?.addEventListener('click', exportarContratosTiposCsv);
  document.getElementById('contratosTiposSemaforoBar')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-tipo-ct]');
    if (!btn) return;
    filtroCtTipoSelecionado = btn.dataset.tipoCt || 'todos';
    document.querySelectorAll('#contratosTiposSemaforoBar [data-tipo-ct]').forEach(el => {
      el.classList.toggle('active', el === btn);
    });
    renderizarContratosTipos();
  });
  document.getElementById('filtroCtTiposBusca')?.addEventListener('input', renderizarContratosTipos);
  document.getElementById('filtroCtTiposUnidade')?.addEventListener('change', renderizarContratosTipos);
  document.getElementById('filtroCtTiposConsultor')?.addEventListener('change', renderizarContratosTipos);
  document.getElementById('filtroCtTipos180d')?.addEventListener('change', renderizarContratosTipos);
  document.getElementById('btnLimparFiltrosCtTipos')?.addEventListener('click', () => {
    filtroCtTipoSelecionado = 'todos';
    document.querySelectorAll('#contratosTiposSemaforoBar [data-tipo-ct]').forEach(el => {
      el.classList.toggle('active', el.dataset.tipoCt === 'todos');
    });
    const busca = document.getElementById('filtroCtTiposBusca');
    const uni = document.getElementById('filtroCtTiposUnidade');
    const cons = document.getElementById('filtroCtTiposConsultor');
    const chk180 = document.getElementById('filtroCtTipos180d');
    if (busca) busca.value = '';
    if (uni) uni.value = '';
    if (cons) cons.value = '';
    if (chk180) chk180.checked = false;
    renderizarContratosTipos();
  });
  document.getElementById('btnNovoContrato')?.addEventListener('click', () => abrirModalContrato(null));
  document.getElementById('btnFecharEditarContrato')?.addEventListener('click', () => fecharModal('modalEditarContrato'));
  document.getElementById('btnCancelarEditarContrato')?.addEventListener('click', () => fecharModal('modalEditarContrato'));
  document.getElementById('formEditarContrato')?.addEventListener('submit', handleSalvarContrato);
  document.getElementById('btnArquivarContrato')?.addEventListener('click', handleArquivarContrato);
  document.getElementById('tbodyContratos')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-edit-contrato]');
    if (!btn) return;
    const id = btn.dataset.editContrato;
    const item = (contratosPayload?.contratos || []).find(c => String(c.id) === String(id));
    if (item) abrirModalContrato(item);
  });

  document.querySelectorAll('#contratosSemaforoBar .semaphore-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#contratosSemaforoBar .semaphore-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      contratosFiltroPrazo = pill.dataset.prazo || 'todos';
      renderizarContratos();
    });
  });

  [
    'filtroContratoBusca',
    'filtroContratoUnidade',
    'filtroContratoConsultor',
    'filtroContratoEtapa',
    'filtroContratoTipo',
    'filtroContratoMes',
    'filtroAgruparMes',
    'filtroOcultarSpot'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const evt = el.tagName === 'INPUT' && el.type === 'text' ? 'input' : 'change';
    el.addEventListener(evt, renderizarContratos);
  });

  document.getElementById('btnLimparFiltrosContratos').addEventListener('click', () => {
    document.getElementById('filtroContratoBusca').value = '';
    document.getElementById('filtroContratoUnidade').value = '';
    document.getElementById('filtroContratoConsultor').value = '';
    document.getElementById('filtroContratoEtapa').value = '';
    document.getElementById('filtroContratoTipo').value = '';
    const mesEl = document.getElementById('filtroContratoMes');
    if (mesEl) mesEl.value = '';
    const agruparEl = document.getElementById('filtroAgruparMes');
    if (agruparEl) agruparEl.checked = true;
    document.getElementById('filtroOcultarSpot').checked = false;
    contratosFiltroPrazo = 'todos';
    document.querySelectorAll('#contratosSemaforoBar .semaphore-pill').forEach(p => {
      p.classList.toggle('active', p.dataset.prazo === 'todos');
    });
    renderizarContratos();
  });

  inicializarDropdownsContratos();
}

function fecharDropdownsContratos(excetoPill = null) {
  document.querySelectorAll('#relatorioContratos .contract-filter-pill.is-open').forEach(pill => {
    if (pill === excetoPill) return;
    pill.classList.remove('is-open', 'align-right');
    pill.querySelector('.contract-pill-trigger')?.setAttribute('aria-expanded', 'false');
  });
}

function sincronizarDropdownsContratos() {
  document.querySelectorAll('#relatorioContratos .contract-filter-pill').forEach(pill => {
    const sel = pill.querySelector('select');
    const trigger = pill.querySelector('.contract-pill-trigger');
    const labelEl = pill.querySelector('.contract-pill-label');
    const menu = pill.querySelector('.contract-pill-menu');
    if (!sel || !trigger || !labelEl || !menu) return;

    const selectedOpt = sel.options[sel.selectedIndex] || sel.options[0];
    labelEl.textContent = selectedOpt ? selectedOpt.textContent : '';
    trigger.title = selectedOpt ? selectedOpt.textContent : '';

    const opts = [...sel.options];
    menu.innerHTML = opts.map((opt, idx) => {
      const isAll = opt.value === '';
      const isSel = opt.value === sel.value;
      const texto = isAll ? `Todos (${opt.textContent})` : opt.textContent;
      const cls = ['contract-pill-option', isAll ? 'is-all' : '', isSel ? 'is-selected' : ''].filter(Boolean).join(' ');
      const divider = isAll && opts.length > 1 ? '<div class="contract-pill-divider"></div>' : '';
      return `
        <button type="button" class="${cls}" role="option" aria-selected="${isSel ? 'true' : 'false'}" data-opt-value="${escaparHtml(opt.value)}">
          <span>${escaparHtml(texto)}</span>
          <i class="ph ph-check"></i>
        </button>${divider}`;
    }).join('');
  });
}

let dropdownsContratosInicializados = false;
function inicializarDropdownsContratos() {
  if (dropdownsContratosInicializados) return;
  const bar = document.querySelector('#relatorioContratos .contracts-filters-bar');
  if (!bar) return;
  dropdownsContratosInicializados = true;

  bar.querySelectorAll('.contract-filter-pill').forEach(pill => {
    const sel = pill.querySelector('select');
    if (!sel) return;
    sel.classList.add('is-native-hidden');
    sel.tabIndex = -1;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'contract-pill-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = '<span class="contract-pill-label"></span><i class="ph ph-caret-down contract-pill-caret"></i>';

    const menu = document.createElement('div');
    menu.className = 'contract-pill-menu';
    menu.setAttribute('role', 'listbox');

    pill.appendChild(trigger);
    pill.appendChild(menu);

    trigger.addEventListener('click', ev => {
      ev.stopPropagation();
      const vaiAbrir = !pill.classList.contains('is-open');
      fecharDropdownsContratos(pill);
      if (!vaiAbrir) {
        pill.classList.remove('is-open', 'align-right');
        trigger.setAttribute('aria-expanded', 'false');
        return;
      }
      sincronizarDropdownsContratos();
      const rect = pill.getBoundingClientRect();
      pill.classList.toggle('align-right', rect.left + 260 > window.innerWidth - 12);
      pill.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
    });

    menu.addEventListener('click', ev => {
      const btn = ev.target.closest('.contract-pill-option');
      if (!btn) return;
      ev.stopPropagation();
      const nextVal = btn.dataset.optValue ?? '';
      const mudou = sel.value !== nextVal;
      sel.value = nextVal;
      fecharDropdownsContratos();
      sincronizarDropdownsContratos();
      if (mudou) {
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  });

  document.addEventListener('click', ev => {
    if (!ev.target.closest('#relatorioContratos .contract-filter-pill')) {
      fecharDropdownsContratos();
    }
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') fecharDropdownsContratos();
  });

  sincronizarDropdownsContratos();
}

function formatarMoeda(valor) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1
  }).format(Number(valor || 0));
}

function formatarMoedaCompleta(valor) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', maximumFractionDigits: 0
  }).format(Number(valor || 0));
}

function escaparHtml(valor) {
  return String(valor ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;'
  }[char]));
}

function toggleFiltroVisaoGeral(campo, valor) {
  if (!campo) return;
  const atual = String(visaoGeralFiltros[campo] || '');
  const proximo = String(valor || '');
  visaoGeralFiltros[campo] = atual.toLowerCase() === proximo.toLowerCase() ? '' : proximo;
  carregarRelatorios(true);
}

function limparFiltrosVisaoGeral() {
  visaoGeralFiltros = { mes: '', unidade: '', contrato: '', equipamento: '', consultor: '' };
  carregarRelatorios(true);
}

function renderizarBarraFiltrosVisaoGeral() {
  const bar = document.getElementById('visaoGeralFiltrosBar');
  if (!bar) return;

  const nomesMes = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const labels = {
    mes: 'Mês',
    unidade: 'Unidade',
    contrato: 'Contrato',
    equipamento: 'Equipamento',
    consultor: 'Consultor'
  };

  const ativos = Object.entries(visaoGeralFiltros).filter(([, val]) => Boolean(val));
  if (!ativos.length) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }

  const chips = ativos.map(([campo, val]) => {
    let display = val;
    if (campo === 'mes' && /^\d{4}-\d{2}$/.test(val)) {
      const mIdx = Number(val.slice(-2)) - 1;
      display = `${nomesMes[mIdx] || val}/${val.slice(2, 4)}`;
    }
    return `
      <button type="button" class="crossfilter-chip" data-clear-filter="${escaparHtml(campo)}" title="Clique para remover filtro">
        <span>${labels[campo]}:</span> <strong>${escaparHtml(display)}</strong> <i class="ph ph-x"></i>
      </button>`;
  }).join('');

  bar.innerHTML = `
    <span class="crossfilter-prefix"><i class="ph ph-funnel-simple"></i> Filtros ativos:</span>
    ${chips}
    <button type="button" class="crossfilter-clear-all" id="btnLimparFiltrosVisaoGeral">Limpar tudo</button>
  `;
  bar.style.display = 'flex';

  bar.querySelectorAll('[data-clear-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      visaoGeralFiltros[btn.dataset.clearFilter] = '';
      carregarRelatorios(true);
    });
  });
  document.getElementById('btnLimparFiltrosVisaoGeral')?.addEventListener('click', limparFiltrosVisaoGeral);
}

function renderizarRanking(id, itens, titulo, descricao = null, filterKey = null) {
  const container = document.getElementById(id);
  const maiorValor = Math.max(...itens.map(item => Number(item.valor || 0)), 1);

  if (!itens.length) {
    container.innerHTML = '<p class="report-empty-list">Sem dados para o filtro aplicado.</p>';
    return;
  }

  const activeVal = filterKey ? String(visaoGeralFiltros[filterKey] || '').toLowerCase() : '';

  container.innerHTML = itens.map((item, indice) => {
    const percentual = Math.max(3, (Number(item.valor || 0) / maiorValor) * 100);
    const rotulo = item[titulo] || 'Não identificado';
    const rawVal = String(item[titulo] || '');
    const complemento = descricao ? descricao(item) : '';
    const isSelected = activeVal && rawVal.toLowerCase() === activeVal;
    const isDimmed = activeVal && !isSelected;
    const cls = [
      'report-ranking-row',
      filterKey ? 'is-interactive' : '',
      isSelected ? 'is-selected' : '',
      isDimmed ? 'is-dimmed' : ''
    ].filter(Boolean).join(' ');

    return `
      <div class="${cls}" ${filterKey ? `role="button" tabindex="0" data-filter-val="${escaparHtml(rawVal)}" title="Clique para filtrar/alternar: ${escaparHtml(rotulo)}"` : ''}>
        <span class="report-ranking-position">${String(indice + 1).padStart(2, '0')}</span>
        <div class="report-ranking-main">
          <div class="report-ranking-label" title="${escaparHtml(rotulo)}">${escaparHtml(rotulo)}</div>
          ${complemento ? `<div class="report-ranking-detail">${escaparHtml(complemento)}</div>` : ''}
          <div class="report-ranking-track"><span style="width:${percentual}%"></span></div>
        </div>
        <strong>${formatarMoeda(item.valor)}</strong>
      </div>`;
  }).join('');

  if (filterKey) {
    container.querySelectorAll('.report-ranking-row[data-filter-val]').forEach(row => {
      const acionar = () => toggleFiltroVisaoGeral(filterKey, row.dataset.filterVal);
      row.addEventListener('click', acionar);
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          acionar();
        }
      });
    });
  }
}

function renderizarGraficoMensal(itens) {
  const container = document.getElementById('graficoFaturamentoMensal');
  const maiorValor = Math.max(...itens.map(item => Number(item.valor || 0)), 1);
  const nomesMes = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const activeMes = visaoGeralFiltros.mes || '';

  if (!itens.length) {
    container.innerHTML = '<p class="report-empty-list">Sem faturamento mensal para o filtro selecionado.</p>';
    return;
  }

  container.innerHTML = itens.map(item => {
    const mes = Number(String(item.mes).slice(-2));
    const altura = Math.max(5, (Number(item.valor || 0) / maiorValor) * 100);
    const isSelected = activeMes && item.mes === activeMes;
    const isDimmed = activeMes && !isSelected;
    const cls = [
      'monthly-chart-item',
      'is-interactive',
      isSelected ? 'is-selected' : '',
      isDimmed ? 'is-dimmed' : ''
    ].filter(Boolean).join(' ');

    return `<div class="${cls}" role="button" tabindex="0" data-filter-mes="${escaparHtml(item.mes)}" title="${nomesMes[mes - 1]}: ${formatarMoedaCompleta(item.valor)} (clique para filtrar)">
      <span class="monthly-chart-value">${formatarMoeda(item.valor)}</span>
      <div class="monthly-chart-bar"><span style="height:${altura}%"></span></div>
      <small>${nomesMes[mes - 1]}</small>
    </div>`;
  }).join('');

  container.querySelectorAll('.monthly-chart-item[data-filter-mes]').forEach(bar => {
    const acionar = () => toggleFiltroVisaoGeral('mes', bar.dataset.filterMes);
    bar.addEventListener('click', acionar);
    bar.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        acionar();
      }
    });
  });
}

async function verificarBannerAuthRelatorios() {
  const banner = document.getElementById('relatoriosAuthBanner');
  if (!banner) return;
  if (!currentUser || !podeAcessarRelatorios(currentUser)) {
    banner.style.display = 'none';
    return;
  }
  const token = await obterSupabaseAccessToken();
  if (token) {
    banner.style.display = 'none';
    return;
  }
  const detalhe = lastSupabaseAuthError ? ` (${escaparHtml(lastSupabaseAuthError)})` : '';
  banner.style.display = 'flex';
  banner.innerHTML = `
    <i class="ph ph-warning-circle"></i>
    <div style="flex:1;">
      <strong>Sessão do servidor não sincronizada${detalhe}:</strong>
      você entrou com a senha do cadastro local, mas os painéis de Relatórios exigem sessão válida no Supabase Auth.
      <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" id="btnSyncAuthEsqueci" class="btn-secondary-reports" style="padding:6px 12px;font-size:12px;">
          <i class="ph ph-envelope-simple"></i> Enviar link para sincronizar senha
        </button>
        <button type="button" id="btnSyncAuthSair" class="btn-secondary-reports" style="padding:6px 12px;font-size:12px;">
          <i class="ph ph-sign-out"></i> Sair e entrar novamente
        </button>
      </div>
    </div>`;
  document.getElementById('btnSyncAuthEsqueci')?.addEventListener('click', () => {
    const emailInput = document.getElementById('inputEmailEsqueci');
    if (emailInput && currentUser?.email) emailInput.value = currentUser.email;
    abrirModal('modalEsqueci');
  });
  document.getElementById('btnSyncAuthSair')?.addEventListener('click', handleLogout);
}

async function fetchRelatorioAutenticado(url) {
  let token = await obterSupabaseAccessToken();

  if (!token) {
    token = await obterSupabaseAccessToken(true);
  }

  if (!token) {
    verificarBannerAuthRelatorios();
    const detalhe = lastSupabaseAuthError ? ` (${lastSupabaseAuthError})` : '';
    throw new Error(`Sessão não autenticada no servidor${detalhe}. Clique em "Sair" e entre novamente.`);
  }

  let resposta = await fetch(url, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${token}` }
  });

  if (resposta.status === 401) {
    const freshToken = await obterSupabaseAccessToken(true);
    if (freshToken) {
      resposta = await fetch(url, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${freshToken}` }
      });
    }
  }

  const dados = await resposta.json();
  if (!resposta.ok || !dados.ok) {
    throw new Error(dados.error || 'Falha ao consultar os dados.');
  }
  return dados;
}

async function enviarRelatorioAutenticado(url, payload) {
  const token = await obterSupabaseAccessToken();

  if (!token) {
    const detalhe = lastSupabaseAuthError ? ` (${lastSupabaseAuthError})` : '';
    throw new Error(`Sessão não autenticada no servidor${detalhe}. Clique em "Sair" e entre novamente.`);
  }

  const resposta = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload || {})
  });
  const dados = await resposta.json();
  if (!resposta.ok || !dados.ok) {
    const erro = new Error(dados.error || 'Falha ao executar a operação.');
    erro.detalhe = dados;
    throw erro;
  }
  return dados;
}

async function carregarRelatorios(forcar = false) {
  if (!podeAcessarRelatorios(currentUser) || (relatoriosCarregados && !forcar)) return;

  const carregando = document.getElementById('relatoriosLoading');
  const conteudo = document.getElementById('relatoriosConteudo');
  const erro = document.getElementById('relatoriosErro');
  const botao = document.getElementById('btnAtualizarRelatorios');
  const ano = document.getElementById('relatoriosAno').value;
  const jaVisivel = conteudo.style.display === 'block';

  if (!jaVisivel) {
    carregando.style.display = 'flex';
    conteudo.style.display = 'none';
  } else {
    conteudo.classList.add('is-reloading');
  }
  erro.style.display = 'none';
  botao.disabled = true;

  try {
    const params = new URLSearchParams({ year: ano });
    Object.entries(visaoGeralFiltros).forEach(([k, v]) => {
      if (v) params.set(k, v);
    });

    const dados = await fetchRelatorioAutenticado(`/api/relatorios?${params.toString()}`);

    document.getElementById('kpiFaturamentoLiquido').textContent = formatarMoeda(dados.resumo.liquido);
    document.getElementById('kpiFaturamentoBruto').textContent = formatarMoeda(dados.resumo.bruto);
    document.getElementById('kpiPipeline').textContent = formatarMoeda(dados.resumo.pipeline);
    document.getElementById('kpiPipelineDetalhe').textContent = `${dados.resumo.negociosPipeline} negócios em aberto no Bitrix`;
    const kpiExpurgos = document.getElementById('kpiExpurgos');
    if (kpiExpurgos && dados.resumo.expurgos !== undefined) {
      kpiExpurgos.textContent = formatarMoeda(dados.resumo.expurgos);
    }

    const protheusAtualizado = dados.atualizacao?.protheus
      ? formatarDataBr(dados.atualizacao.protheus)
      : 'sem data';
    document.getElementById('relatoriosAtualizadoEm').textContent = `Protheus atualizado até ${protheusAtualizado}`;
    registrarAtualizacaoTela('relatorios:visao-geral', {
      updatedAt: dados.geradoEm || Date.now(),
      sourceInfo: `Protheus SD2 até ${protheusAtualizado} · Bitrix pipeline`,
      autoRefresh: true
    });

    renderizarBarraFiltrosVisaoGeral();
    renderizarGraficoMensal(dados.mensal);
    renderizarRanking('listaUnidades', dados.unidades, 'unidade', null, 'unidade');
    renderizarRanking('listaContratos', dados.contratos, 'contrato', item => item.cliente, 'contrato');
    renderizarRanking('listaEquipamentos', dados.equipamentos, 'equipamento', null, 'equipamento');
    renderizarRanking('listaConsultores', dados.consultores, 'consultor', null, 'consultor');
    renderizarRanking('listaPipeline', dados.pipeline, 'consultor', item => `${item.negocios} negócios em aberto`, 'consultor');

    relatoriosCarregados = true;
    conteudo.style.display = 'block';
  } catch (ex) {
    conteudo.style.display = 'none';
    erro.innerHTML = `<i class="ph ph-warning-circle"></i><span>${escaparHtml(ex.message || 'Não foi possível atualizar os relatórios.')}</span>`;
    erro.style.display = 'flex';
  } finally {
    carregando.style.display = 'none';
    conteudo.classList.remove('is-reloading');
    botao.disabled = false;
  }
}

function formatarDataBr(isoDate) {
  if (!isoDate) return '—';
  const [ano, mes, dia] = String(isoDate).slice(0, 10).split('-');
  if (!ano || !mes || !dia) return '—';
  return `${dia}/${mes}/${ano}`;
}

function preencherSelectFiltro(selectId, opcoes, rotuloPadrao) {
  const select = document.getElementById(selectId);
  const valorAtual = select.value;
  select.innerHTML = `<option value="">${escaparHtml(rotuloPadrao)}</option>` +
    opcoes.map(op => `<option value="${escaparHtml(op)}">${escaparHtml(op)}</option>`).join('');
  if (opcoes.includes(valorAtual)) select.value = valorAtual;
}

const MESES_CONTRATO_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

function obterMesAtualBrIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit'
  }).format(new Date()).slice(0, 7);
}

function chaveMesContrato(item) {
  const df = String(item?.dataFim || '').trim();
  return /^\d{4}-\d{2}/.test(df) ? df.slice(0, 7) : 'sem_data';
}

function grupoMesPesoContrato(mesKey, mesAtual) {
  if (mesKey === 'sem_data') return 3;
  if (mesKey === mesAtual) return 0; // 1º Mês atual
  if (mesKey > mesAtual) return 1; // 2º A vencer
  return 2; // 3º Meses passados
}

function compararMesesContrato(aKey, bKey, mesAtual) {
  if (aKey === bKey) return 0;
  const gA = grupoMesPesoContrato(aKey, mesAtual);
  const gB = grupoMesPesoContrato(bKey, mesAtual);
  if (gA !== gB) return gA - gB;
  // A vencer em ordem cronológica (próximo primeiro); vencidos mais recentes primeiro
  return gA === 1 ? aKey.localeCompare(bKey) : bKey.localeCompare(aKey);
}

function infoMesContrato(mesKey, mesAtual) {
  if (mesKey === 'sem_data') {
    return { titulo: 'Sem data fim', pillLabel: 'Sem data na planilha', pillClass: 'is-nodate' };
  }
  const [ano, mes] = mesKey.split('-');
  const nomeMes = MESES_CONTRATO_PT[Number(mes) - 1] || mes;
  const titulo = `${nomeMes} / ${ano}`;
  if (mesKey < mesAtual) {
    return { titulo, pillLabel: 'Vencido', pillClass: 'is-expired' };
  }
  if (mesKey === mesAtual) {
    return { titulo, pillLabel: 'Mês atual', pillClass: 'is-current' };
  }
  return { titulo, pillLabel: 'A vencer', pillClass: 'is-upcoming' };
}

function preencherSelectMesContratos(contratos) {
  const select = document.getElementById('filtroContratoMes');
  if (!select) return;
  const valorAtual = select.value;
  const mesAtual = obterMesAtualBrIso();
  const contagens = new Map();
  for (const item of contratos || []) {
    const k = chaveMesContrato(item);
    contagens.set(k, (contagens.get(k) || 0) + 1);
  }
  const chaves = [...contagens.keys()].sort((a, b) => compararMesesContrato(a, b, mesAtual));
  select.innerHTML = '<option value="">Mês</option>' + chaves.map(k => {
    const info = infoMesContrato(k, mesAtual);
    const prefix = k !== 'sem_data' && k < mesAtual ? 'Vencido · ' : '';
    return `<option value="${escaparHtml(k)}">${escaparHtml(`${prefix}${info.titulo} (${contagens.get(k)})`)}</option>`;
  }).join('');
  if (contagens.has(valorAtual)) select.value = valorAtual;
}

function atualizarEstadoVisualFiltrosContratos() {
  sincronizarDropdownsContratos();
  const bar = document.querySelector('#relatorioContratos .contracts-filters-bar');
  if (!bar) return;
  let temFiltroAtivo = Boolean(document.getElementById('filtroContratoBusca')?.value.trim());
  bar.querySelectorAll('.contract-filter-pill select').forEach(sel => {
    const ativo = Boolean(sel.value);
    sel.closest('.contract-filter-pill')?.classList.toggle('is-active', ativo);
    if (ativo) temFiltroAtivo = true;
  });
  bar.querySelectorAll('.contract-toggle-chip input[type="checkbox"]').forEach(chk => {
    chk.closest('.contract-toggle-chip')?.classList.toggle('is-checked', chk.checked);
    if (chk.id === 'filtroOcultarSpot' && chk.checked) temFiltroAtivo = true;
    if (chk.id === 'filtroAgruparMes' && !chk.checked) temFiltroAtivo = true;
  });
  if (contratosFiltroPrazo !== 'todos') temFiltroAtivo = true;
  document.getElementById('btnLimparFiltrosContratos')?.classList.toggle('has-filters', temFiltroAtivo);
}

function obterContratosFiltrados(ignorarPrazo = false) {
  const lista = contratosPayload?.contratos || [];
  const busca = document.getElementById('filtroContratoBusca').value.trim().toLowerCase();
  const unidade = document.getElementById('filtroContratoUnidade').value;
  const consultor = document.getElementById('filtroContratoConsultor').value;
  const etapa = document.getElementById('filtroContratoEtapa').value;
  const tipo = document.getElementById('filtroContratoTipo').value;
  const mes = document.getElementById('filtroContratoMes')?.value || '';
  const ocultarSpot = document.getElementById('filtroOcultarSpot').checked;

  return lista.filter(item => {
    if (ocultarSpot && /\bspot\b/i.test(String(item.tipoContrato || ''))) return false;
    if (mes && chaveMesContrato(item) !== mes) return false;
    if (unidade) {
      const unidadesItem = String(item.unidade || '').split(',').map(u => u.trim());
      if (!unidadesItem.includes(unidade)) return false;
    }
    if (consultor && item.consultor !== consultor) return false;
    if (etapa && item.etapa !== etapa) return false;
    if (tipo && item.tipoContrato !== tipo) return false;

    if (busca) {
      const texto = `${item.id} ${item.cliente} ${item.titulo} ${item.equipamentos} ${item.consultor} ${item.unidade} ${item.indiceReajuste || ''} ${item.dataReajuste || ''}`.toLowerCase();
      if (!texto.includes(busca)) return false;
    }

    if (!ignorarPrazo && contratosFiltroPrazo !== 'todos') {
      if (contratosFiltroPrazo === '180d') {
        return ['critico_30', 'alerta_90', 'atencao_180'].includes(item.statusPrazo);
      }
      return item.statusPrazo === contratosFiltroPrazo;
    }
    return true;
  });
}

function badgeFaltamContrato(item) {
  const d = item.faltamDias;
  if (item.statusPrazo === 'sem_data' || d === null) {
    return '<span class="contract-badge badge-semdata">Sem data fim</span>';
  }
  if (item.statusPrazo === 'vencido') {
    return `<span class="contract-badge badge-vencido">Vencido há ${Math.abs(d)}d</span>`;
  }
  if (item.statusPrazo === 'critico_30') {
    return `<span class="contract-badge badge-critico">${d === 0 ? 'Vence hoje' : `Faltam ${d}d`}</span>`;
  }
  if (item.statusPrazo === 'alerta_90') {
    return `<span class="contract-badge badge-alerta">Faltam ${d}d</span>`;
  }
  if (item.statusPrazo === 'atencao_180') {
    return `<span class="contract-badge badge-atencao">Faltam ${d}d</span>`;
  }
  return `<span class="contract-badge badge-vigente">Faltam ${d}d</span>`;
}

function renderizarContratos() {
  atualizarEstadoVisualFiltrosContratos();
  if (!contratosPayload) return;

  const baseSemPrazo = obterContratosFiltrados(true);
  const filtrados = obterContratosFiltrados(false);

  const contadores = {
    todos: baseSemPrazo.length,
    em180: 0,
    critico_30: 0,
    alerta_90: 0,
    atencao_180: 0,
    vigente: 0,
    vencido: 0,
    sem_data: 0
  };

  for (const item of baseSemPrazo) {
    contadores[item.statusPrazo] = (contadores[item.statusPrazo] || 0) + 1;
    if (['critico_30', 'alerta_90', 'atencao_180'].includes(item.statusPrazo)) contadores.em180 += 1;
  }

  document.getElementById('pillCountTodos').textContent = contadores.todos;
  document.getElementById('pillCount180').textContent = contadores.em180;
  document.getElementById('pillCountCritico').textContent = contadores.critico_30;
  document.getElementById('pillCountAlerta').textContent = contadores.alerta_90;
  document.getElementById('pillCountAtencao').textContent = contadores.atencao_180;
  document.getElementById('pillCountVigente').textContent = contadores.vigente;
  document.getElementById('pillCountVencido').textContent = contadores.vencido;
  document.getElementById('pillCountSemData').textContent = contadores.sem_data;

  const valorFiltro = filtrados.reduce((acc, item) => acc + Number(item.valor || 0), 0);
  const em180Filtrados = filtrados.filter(i => ['critico_30', 'alerta_90', 'atencao_180'].includes(i.statusPrazo));
  const valor180 = em180Filtrados.reduce((acc, item) => acc + Number(item.valor || 0), 0);
  const criticoCount = filtrados.filter(i => i.statusPrazo === 'critico_30').length;
  const alertaCount = filtrados.filter(i => i.statusPrazo === 'alerta_90').length;
  const atencaoCount = filtrados.filter(i => i.statusPrazo === 'atencao_180').length;
  const assinaturaCount = filtrados.filter(i => i.assinaturaPendente).length;
  const semDataCount = filtrados.filter(i => i.statusPrazo === 'sem_data').length;
  const vencidoCount = filtrados.filter(i => i.statusPrazo === 'vencido').length;

  document.getElementById('kpiContratosTotal').textContent = String(filtrados.length);
  document.getElementById('kpiContratosValorTotal').textContent = `Valor total: ${formatarMoeda(valorFiltro)}`;
  document.getElementById('kpiContratos180').textContent = String(em180Filtrados.length);
  document.getElementById('kpiContratosValor180').textContent = `Exposição: ${formatarMoeda(valor180)}`;
  document.getElementById('kpiContratosCritico').textContent = String(criticoCount);
  document.getElementById('kpiContratosAlertaDetalhe').textContent = `Alerta 31–90d: ${alertaCount} · Atenção 91–180d: ${atencaoCount}`;
  document.getElementById('kpiContratosAssinatura').textContent = String(assinaturaCount);
  document.getElementById('kpiContratosSemData').textContent = String(semDataCount);
  document.getElementById('kpiContratosVencidosDetalhe').textContent = `Vencidos (sem baixa/aditivo): ${vencidoCount}`;

  document.getElementById('contratosResumoTabela').textContent =
    `Exibindo ${filtrados.length} de ${contratosPayload.contratos.length} contratos`;

  const podeEditar = Boolean(contratosPayload?.canEdit || podeEditarContratos(currentUser));
  const thAcoes = document.getElementById('thContratosAcoes');
  if (thAcoes) thAcoes.style.display = podeEditar ? '' : 'none';
  const tableEl = thAcoes?.closest('table');
  if (tableEl) tableEl.classList.toggle('has-actions', podeEditar);
  const btnNovo = document.getElementById('btnNovoContrato');
  if (btnNovo) btnNovo.style.display = podeEditar ? 'inline-flex' : 'none';
  const totalCols = podeEditar ? 9 : 8;

  const tbody = document.getElementById('tbodyContratos');
  if (!filtrados.length) {
    tbody.innerHTML = `<tr><td colspan="${totalCols}" class="contracts-empty-row">Nenhum contrato encontrado com os filtros aplicados.</td></tr>`;
    return;
  }

  const agruparPorMes = document.getElementById('filtroAgruparMes')?.checked !== false;
  const hintEl = document.getElementById('contratosHintTabela');
  if (hintEl) {
    hintEl.textContent = agruparPorMes
      ? 'Separado por mês de vencimento (mês atual, a vencer e vencidos)'
      : 'Ordenado por urgência de renovação (0–180 dias primeiro)';
  }
  const mesAtual = obterMesAtualBrIso();
  const listaRender = agruparPorMes
    ? [...filtrados].sort((a, b) => {
        const cmpMes = compararMesesContrato(chaveMesContrato(a), chaveMesContrato(b), mesAtual);
        if (cmpMes !== 0) return cmpMes;
        if (a.dataFim && b.dataFim && a.dataFim !== b.dataFim) return a.dataFim.localeCompare(b.dataFim);
        return String(a.cliente || '').localeCompare(String(b.cliente || ''), 'pt-BR');
      })
    : filtrados;

  const contagensMes = new Map();
  if (agruparPorMes) {
    for (const item of listaRender) {
      const k = chaveMesContrato(item);
      contagensMes.set(k, (contagensMes.get(k) || 0) + 1);
    }
  }

  const renderContratoRow = item => {
    const cardTitle = item.bitrixDealId
      ? `Abrir card #${escaparHtml(item.bitrixDealId)} no Bitrix24`
      : 'Abrir card no Bitrix24';
    const cardCell = item.bitrixUrl
      ? `<a href="${escaparHtml(item.bitrixUrl)}" target="_blank" rel="noopener" class="contract-card-link" title="${cardTitle}">${escaparHtml(item.id)} <i class="ph ph-arrow-square-out"></i></a>`
      : `<span class="contract-card-id">${escaparHtml(item.id)}</span>`;

    const etapaClass = item.assinaturaPendente ? 'stage-pending' : 'stage-active';
    const vigenciaTexto = (item.dataInicio || item.dataFim)
      ? `${formatarDataBr(item.dataInicio)} → ${formatarDataBr(item.dataFim)}`
      : '—';
    const extrasContrato = [
      item.contratoAssinado ? `Assinado: ${item.contratoAssinado}` : '',
      item.aditivoPdf ? 'Aditivo PDF' : ''
    ].filter(Boolean);
    const tipoReajusteTexto = item.indiceReajuste || '—';
    const naoPreveReajuste = /^n[aã]o\s+(prev[eê]|se\s+aplica)/i.test(tipoReajusteTexto);
    const dataReajusteFmt = item.dataReajuste
      ? (/^\d{4}-\d{2}-\d{2}/.test(item.dataReajuste) ? formatarDataBr(item.dataReajuste) : item.dataReajuste)
      : '';
    const dataReajusteHtml = dataReajusteFmt
      ? `<span class="contract-reajuste-date">${escaparHtml(dataReajusteFmt)}</span>`
      : `<span class="contract-reajuste-muted">${naoPreveReajuste ? 'Não prevê' : '—'}</span>`;

    const fat12Html = Number(item.faturamento12m || 0) > 0
      ? `<div class="contract-dw-fat">Fat. 12m Protheus: <strong>${escaparHtml(formatarMoeda(item.faturamento12m))}</strong>${item.ultimaNf ? ` · Últ. NF ${escaparHtml(formatarDataBr(item.ultimaNf))}` : ''}</div>`
      : '';
    const acaoTd = podeEditar
      ? `<td data-label="Ações"><button type="button" class="btn-edit-contract" data-edit-contrato="${escaparHtml(item.id)}" title="Editar contrato"><i class="ph ph-pencil-simple"></i> Editar</button></td>`
      : '';

    return `
      <tr>
        <td class="contract-cell-card" data-label="Contrato">${cardCell}</td>
        <td class="contract-cell-main" data-label="Cliente / Negócio">
          <div class="contract-client">${escaparHtml(item.cliente)}</div>
          <div class="contract-title" title="${escaparHtml(item.titulo)}">${escaparHtml(item.titulo)}</div>
          ${fat12Html}
        </td>
        <td data-label="Unidade"><span class="contract-unit-tag">${escaparHtml(item.unidade)}</span></td>
        <td data-label="Executivo">${escaparHtml(item.consultor)}</td>
        <td data-label="Etapa &amp; Tipo">
          <span class="contract-stage-pill ${etapaClass}">${escaparHtml(item.etapa)}</span>
          <div class="contract-type-sub">${escaparHtml(item.tipoContrato)}</div>
          ${extrasContrato.length ? `<div class="contract-type-sub">${escaparHtml(extrasContrato.join(' · '))}</div>` : ''}
        </td>
        <td data-label="Vigência" class="contract-dates">
          <div>${escaparHtml(vigenciaTexto)}</div>
          <div class="contract-vigencia-badge">${badgeFaltamContrato(item)}</div>
        </td>
        <td data-label="Data do Índice de Reajuste" class="contract-cell-reajuste-data">${dataReajusteHtml}</td>
        <td data-label="Tipo do Reajuste" class="contract-cell-reajuste-tipo" title="${escaparHtml(tipoReajusteTexto)}">${escaparHtml(tipoReajusteTexto)}</td>
        ${acaoTd}
      </tr>
    `;
  };

  let ultimoMesKey = null;
  const htmlRows = [];
  for (const item of listaRender) {
    if (agruparPorMes) {
      const mesKey = chaveMesContrato(item);
      if (mesKey !== ultimoMesKey) {
        ultimoMesKey = mesKey;
        const info = infoMesContrato(mesKey, mesAtual);
        const qtd = contagensMes.get(mesKey) || 0;
        htmlRows.push(`
          <tr class="contract-month-divider">
            <td colspan="${totalCols}">
              <div class="contract-month-divider-inner">
                <span class="contract-month-divider-title">
                  <i class="ph ph-calendar-blank"></i>
                  <span>${escaparHtml(info.titulo)}</span>
                  <span class="contract-month-pill ${info.pillClass}">${escaparHtml(info.pillLabel)}</span>
                </span>
                <span class="contract-month-divider-meta">${qtd} ${qtd === 1 ? 'contrato' : 'contratos'}</span>
              </div>
            </td>
          </tr>
        `);
      }
    }
    htmlRows.push(renderContratoRow(item));
  }
  tbody.innerHTML = htmlRows.join('');
}

async function carregarContratos(forcar = false) {
  if (!podeAcessarRelatorios(currentUser) || (contratosCarregados && !forcar)) return;

  const carregando = document.getElementById('contratosLoading');
  const conteudo = document.getElementById('contratosConteudo');
  const erro = document.getElementById('contratosErro');
  const botao = document.getElementById('btnAtualizarContratos');

  carregando.style.display = 'flex';
  conteudo.style.display = 'none';
  erro.style.display = 'none';
  botao.disabled = true;

  try {
    const dados = await fetchRelatorioAutenticado(`/api/contratos${forcar ? '?refresh=1' : ''}`);

    contratosPayload = dados;
    contratosCarregados = true;

    const fonteEl = document.getElementById('contratosFonteLabel');
    if (fonteEl) {
      fonteEl.innerHTML = dados.fonte === 'supabase_backoffice_contratos'
        ? '<i class="ph ph-database"></i> Cadastro Mestre <code>backoffice.contratos</code> (Supabase) + Protheus SD2'
        : '<i class="ph ph-file-xls"></i> Planilha Gestão de Contratos · Aba PGC-CONSOLIDADA';
    }
    const importadoTexto = dados.atualizacao?.importadoEm
      ? new Date(dados.atualizacao.importadoEm).toLocaleString('pt-BR')
      : 'sem data';
    const refTexto = dados.atualizacao?.planilha
      ? ` · ref. planilha ${formatarDataBr(dados.atualizacao.planilha)}`
      : '';
    document.getElementById('contratosAtualizadoEm').textContent = `Atualizado em: ${importadoTexto}${refTexto}`;
    registrarAtualizacaoTela('relatorios:contratos', {
      updatedAt: dados.geradoEm || Date.now(),
      sourceInfo: dados.fonte === 'supabase_backoffice_contratos'
        ? `backoffice.contratos + Protheus SD2 (${importadoTexto})`
        : `Planilha PGC-CONSOLIDADA (${importadoTexto})`,
      autoRefresh: true
    });

    const syncAlert = document.getElementById('contratosSyncAlert');
    if (syncAlert) {
      syncAlert.style.display = 'none';
      syncAlert.innerHTML = '';
    }

    preencherSelectFiltro('filtroContratoUnidade', dados.filtros?.unidades || [], 'Unidade');
    preencherSelectFiltro('filtroContratoConsultor', dados.filtros?.consultores || [], 'Executivo');
    preencherSelectFiltro('filtroContratoEtapa', dados.filtros?.etapas || [], 'Etapa');
    preencherSelectFiltro('filtroContratoTipo', dados.filtros?.tipos || [], 'Tipo');
    preencherSelectMesContratos(dados.contratos || []);

    renderizarContratos();
    conteudo.style.display = 'block';
  } catch (ex) {
    erro.innerHTML = `<i class="ph ph-warning-circle"></i><span>${escaparHtml(ex.message || 'Não foi possível carregar os contratos da planilha.')}</span>`;
    erro.style.display = 'flex';
  } finally {
    carregando.style.display = 'none';
    botao.disabled = false;
  }
}

let filtroCtTipoSelecionado = 'todos';

function normalizarTipoContrato(raw) {
  const txt = String(raw || '').trim().toUpperCase();
  if (!txt || txt === 'NÃO INFORMADO' || txt === 'NAO INFORMADO') return 'OUTROS';
  if (txt.includes('DEDIC')) return 'DEDICADO';
  if (txt.includes('SPOT')) return 'SPOT';
  if (txt.includes('CHAMADO')) return 'CHAMADO';
  if (txt.includes('MENSAL')) return 'MENSAL';
  return 'OUTROS';
}

function obterBadgeTipoContrato(tipoNorm, tipoOriginal) {
  const label = tipoNorm === 'OUTROS' ? (tipoOriginal || 'Não informado') : tipoNorm;
  const clsMap = {
    DEDICADO: 'badge-vigente',
    MENSAL: 'badge-atencao',
    SPOT: 'badge-alerta',
    CHAMADO: 'badge-critico',
    OUTROS: 'badge-semdata'
  };
  return `<span class="contract-badge ${clsMap[tipoNorm] || 'badge-semdata'}">${escaparHtml(label)}</span>`;
}

function obterContratosTiposFiltrados(ignorarTipo = false) {
  if (!contratosPayload?.contratos) return [];
  const busca = String(document.getElementById('filtroCtTiposBusca')?.value || '').trim().toLowerCase();
  const unidade = String(document.getElementById('filtroCtTiposUnidade')?.value || '').trim();
  const consultor = String(document.getElementById('filtroCtTiposConsultor')?.value || '').trim();
  const apenas180d = Boolean(document.getElementById('filtroCtTipos180d')?.checked);

  return contratosPayload.contratos.filter(item => {
    if (unidade && item.unidade !== unidade) return false;
    if (consultor && item.consultor !== consultor) return false;
    if (apenas180d && !['critico_30', 'alerta_90', 'atencao_180'].includes(item.statusPrazo)) return false;
    if (busca) {
      const alvo = `${item.id || ''} ${item.cliente || ''} ${item.tipoContrato || ''}`.toLowerCase();
      if (!alvo.includes(busca)) return false;
    }
    if (!ignorarTipo && filtroCtTipoSelecionado !== 'todos') {
      if (normalizarTipoContrato(item.tipoContrato) !== filtroCtTipoSelecionado) return false;
    }
    return true;
  });
}

function renderizarContratosTipos() {
  if (!contratosPayload) return;

  const baseSemTipo = obterContratosTiposFiltrados(true);
  const filtrados = obterContratosTiposFiltrados(false);

  const counts = { todos: baseSemTipo.length, DEDICADO: 0, MENSAL: 0, SPOT: 0, CHAMADO: 0, OUTROS: 0 };
  for (const item of baseSemTipo) {
    const t = normalizarTipoContrato(item.tipoContrato);
    counts[t] = (counts[t] || 0) + 1;
  }

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
  setTxt('pillCtTipoTodos', counts.todos);
  setTxt('pillCtTipoDedicado', counts.DEDICADO);
  setTxt('pillCtTipoMensal', counts.MENSAL);
  setTxt('pillCtTipoSpot', counts.SPOT);
  setTxt('pillCtTipoChamado', counts.CHAMADO);
  setTxt('pillCtTipoOutros', counts.OUTROS);

  const somaGlobal = filtrados.reduce((acc, i) => acc + Number(i.valorGlobal ?? i.valor ?? 0), 0);
  const somaPrev = filtrados.reduce((acc, i) => acc + Number(i.valorPrevFat ?? 0), 0);
  const somaFat = filtrados.reduce((acc, i) => acc + Number(i.valorTotalFat ?? i.faturamento12m ?? 0), 0);
  const somaSaldo = filtrados.reduce((acc, i) => {
    const g = Number(i.valorGlobal ?? i.valor ?? 0);
    const f = Number(i.valorTotalFat ?? i.faturamento12m ?? 0);
    return acc + Number(i.saldoContratual ?? Math.max(g - f, 0));
  }, 0);

  setTxt('kpiCtTiposTotal', filtrados.length);
  setTxt('kpiCtTiposValorGlobal', formatarMoeda(somaGlobal));
  setTxt('kpiCtTiposPrevFat', formatarMoeda(somaPrev));
  setTxt('kpiCtTiposTotalFat', formatarMoeda(somaFat));
  setTxt('kpiCtTiposSaldo', formatarMoeda(somaSaldo));
  setTxt('ctTiposResumoTabela', `Exibindo ${filtrados.length} contrato${filtrados.length === 1 ? '' : 's'}`);

  const tbody = document.getElementById('tbodyContratosTipos');
  if (!tbody) return;
  if (!filtrados.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="contracts-empty">Nenhum contrato encontrado para os filtros aplicados.</td></tr>';
    return;
  }

  tbody.innerHTML = filtrados.map(item => {
    const vGlobal = Number(item.valorGlobal ?? item.valor ?? 0);
    const vPrev = Number(item.valorPrevFat ?? 0);
    const vFat = Number(item.valorTotalFat ?? item.faturamento12m ?? 0);
    const vSaldo = Number(item.saldoContratual ?? Math.max(vGlobal - vFat, 0));
    const tipoNorm = normalizarTipoContrato(item.tipoContrato);
    const numHtml = item.bitrixUrl
      ? `<a href="${escaparHtml(item.bitrixUrl)}" target="_blank" rel="noopener noreferrer" class="contract-link"><strong>${escaparHtml(item.id || '—')}</strong></a>`
      : `<strong>${escaparHtml(item.id || '—')}</strong>`;

    return `
      <tr>
        <td>${numHtml}</td>
        <td>${escaparHtml(item.cliente || '—')}</td>
        <td class="num">${formatarMoeda(vGlobal)}</td>
        <td class="num">${formatarMoeda(vPrev)}</td>
        <td class="num">${formatarMoeda(vFat)}</td>
        <td class="num"><strong>${formatarMoeda(vSaldo)}</strong></td>
        <td>${obterBadgeTipoContrato(tipoNorm, item.tipoContrato)}</td>
      </tr>
    `;
  }).join('');
}

async function carregarContratosTipos(forcar = false) {
  if (!podeAcessarRelatorios(currentUser)) return;
  const carregando = document.getElementById('contratosTiposLoading');
  const conteudo = document.getElementById('contratosTiposConteudo');
  const erro = document.getElementById('contratosTiposErro');
  const botao = document.getElementById('btnAtualizarContratosTipos');

  if (contratosCarregados && contratosPayload && !forcar) {
    preencherSelectFiltro('filtroCtTiposUnidade', contratosPayload.filtros?.unidades || [], 'Unidade');
    preencherSelectFiltro('filtroCtTiposConsultor', contratosPayload.filtros?.consultores || [], 'Executivo');
    renderizarContratosTipos();
    if (carregando) carregando.style.display = 'none';
    if (erro) erro.style.display = 'none';
    if (conteudo) conteudo.style.display = 'block';
    return;
  }

  if (carregando) carregando.style.display = 'flex';
  if (conteudo) conteudo.style.display = 'none';
  if (erro) erro.style.display = 'none';
  if (botao) botao.disabled = true;

  try {
    const dados = await fetchRelatorioAutenticado(`/api/contratos${forcar ? '?refresh=1' : ''}`);
    contratosPayload = dados;
    contratosCarregados = true;

    const importadoTexto = dados.atualizacao?.importadoEm
      ? new Date(dados.atualizacao.importadoEm).toLocaleString('pt-BR')
      : 'sem data';
    const attEl = document.getElementById('contratosTiposAtualizadoEm');
    if (attEl) attEl.textContent = `Atualizado em: ${importadoTexto}`;

    preencherSelectFiltro('filtroCtTiposUnidade', dados.filtros?.unidades || [], 'Unidade');
    preencherSelectFiltro('filtroCtTiposConsultor', dados.filtros?.consultores || [], 'Executivo');
    renderizarContratosTipos();
    if (conteudo) conteudo.style.display = 'block';
  } catch (ex) {
    if (erro) {
      erro.innerHTML = `<i class="ph ph-warning-circle"></i><span>${escaparHtml(ex.message || 'Não foi possível carregar os contratos.')}</span>`;
      erro.style.display = 'flex';
    }
  } finally {
    if (carregando) carregando.style.display = 'none';
    if (botao) botao.disabled = false;
  }
}

function exportarContratosTiposCsv() {
  const linhas = obterContratosTiposFiltrados(false);
  if (!linhas.length) {
    showToast('Nenhum contrato no filtro atual para exportar.', 'warning');
    return;
  }
  const cabecalho = ['Nº CONT.', 'CLIENTE', 'VALOR GLOBAL', 'VALOR PREV. FAT.', 'VALOR TOTAL FAT.', 'SALDO CONTRATUAL', 'TIPO CONTRATO'];
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [
    cabecalho.map(escCsv).join(';'),
    ...linhas.map(item => {
      const vGlobal = Number(item.valorGlobal ?? item.valor ?? 0);
      const vPrev = Number(item.valorPrevFat ?? 0);
      const vFat = Number(item.valorTotalFat ?? item.faturamento12m ?? 0);
      const vSaldo = Number(item.saldoContratual ?? Math.max(vGlobal - vFat, 0));
      return [
        item.id || '',
        item.cliente || '',
        vGlobal.toFixed(2).replace('.', ','),
        vPrev.toFixed(2).replace('.', ','),
        vFat.toFixed(2).replace('.', ','),
        vSaldo.toFixed(2).replace('.', ','),
        item.tipoContrato || ''
      ].map(escCsv).join(';');
    })
  ].join('\r\n');

  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `contratos-ativos-valores-tipos-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

let contratoEmEdicao = null;

function abrirModalContrato(item = null) {
  contratoEmEdicao = item;
  const isNew = !item;
  document.getElementById('modalContratoTitulo').innerHTML = isNew
    ? '<i class="ph ph-plus-circle"></i> Novo Contrato'
    : `<i class="ph ph-pencil-simple"></i> Editar Contrato ${escaparHtml(item.id)}`;

  const numEl = document.getElementById('ctrNumero');
  numEl.value = item?.id || '';
  numEl.readOnly = !isNew;
  document.getElementById('ctrDealId').value = item?.bitrixDealId || '';
  document.getElementById('ctrCnpj').value = item?.cnpj || '';
  document.getElementById('ctrCliente').value = item?.cliente || '';
  document.getElementById('ctrUnidade').value = item?.unidade || 'Centro Logístico';
  document.getElementById('ctrTitulo').value = item?.titulo || '';
  document.getElementById('ctrConsultor').value = item?.consultor || '';
  document.getElementById('ctrTipo').value = item?.tipoContrato || 'Dedicado';
  document.getElementById('ctrEtapa').value = item?.etapa || 'Em andamento';
  document.getElementById('ctrInicio').value = item?.dataInicio ? String(item.dataInicio).slice(0, 10) : '';
  document.getElementById('ctrFim').value = item?.dataFim ? String(item.dataFim).slice(0, 10) : '';
  document.getElementById('ctrAssinado').value = item?.contratoAssinado || '';
  document.getElementById('ctrValor').value = item?.valor ? String(item.valor) : '';
  document.getElementById('ctrIndiceReajuste').value = item?.indiceReajuste || '';
  document.getElementById('ctrDataReajuste').value = item?.dataReajuste || '';
  document.getElementById('ctrObservacao').value = item?.observacao || '';

  const btnArq = document.getElementById('btnArquivarContrato');
  if (btnArq) btnArq.style.display = isNew ? 'none' : 'inline-flex';
  abrirModal('modalEditarContrato');
}

async function handleSalvarContrato(e) {
  e.preventDefault();
  const btn = document.getElementById('btnSalvarContrato');
  if (btn) btn.disabled = true;
  try {
    const payload = {
      numero_contrato: document.getElementById('ctrNumero').value.trim(),
      deal_id: document.getElementById('ctrDealId').value.trim() || null,
      cnpj: document.getElementById('ctrCnpj').value.trim() || null,
      cliente: document.getElementById('ctrCliente').value.trim(),
      unidade: document.getElementById('ctrUnidade').value,
      titulo: document.getElementById('ctrTitulo').value.trim(),
      consultor: document.getElementById('ctrConsultor').value.trim(),
      tipo_contrato: document.getElementById('ctrTipo').value.trim(),
      etapa: document.getElementById('ctrEtapa').value,
      data_inicio: document.getElementById('ctrInicio').value || null,
      data_fim: document.getElementById('ctrFim').value || null,
      contrato_assinado: document.getElementById('ctrAssinado').value || null,
      valor: Number(document.getElementById('ctrValor').value || 0),
      indice_reajuste: document.getElementById('ctrIndiceReajuste').value.trim() || null,
      data_reajuste: document.getElementById('ctrDataReajuste').value.trim() || null,
      observacao: document.getElementById('ctrObservacao').value.trim() || null,
      ativo: true
    };
    await enviarRelatorioAutenticado('/api/contratos', payload);
    fecharModal('modalEditarContrato');
    showToast(`Contrato ${payload.numero_contrato} salvo com sucesso.`, 'success');
    await carregarContratos(true);
  } catch (err) {
    showToast(err.message || 'Erro ao salvar contrato.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleArquivarContrato() {
  if (!contratoEmEdicao) return;
  const btn = document.getElementById('btnArquivarContrato');
  if (btn) btn.disabled = true;
  try {
    await enviarRelatorioAutenticado('/api/contratos', {
      numero_contrato: contratoEmEdicao.id,
      deal_id: contratoEmEdicao.bitrixDealId || null,
      cnpj: contratoEmEdicao.cnpj || null,
      cliente: contratoEmEdicao.cliente,
      unidade: contratoEmEdicao.unidade || 'Não informado',
      titulo: contratoEmEdicao.titulo,
      consultor: contratoEmEdicao.consultor || 'Sem consultor',
      tipo_contrato: contratoEmEdicao.tipoContrato || 'Não informado',
      etapa: 'Encerrado',
      data_inicio: contratoEmEdicao.dataInicio ? String(contratoEmEdicao.dataInicio).slice(0, 10) : null,
      data_fim: contratoEmEdicao.dataFim ? String(contratoEmEdicao.dataFim).slice(0, 10) : null,
      contrato_assinado: contratoEmEdicao.contratoAssinado || null,
      valor: Number(contratoEmEdicao.valor || 0),
      indice_reajuste: contratoEmEdicao.indiceReajuste || null,
      data_reajuste: contratoEmEdicao.dataReajuste || null,
      observacao: contratoEmEdicao.observacao || null,
      ativo: false
    });
    fecharModal('modalEditarContrato');
    showToast(`Contrato ${contratoEmEdicao.id} arquivado.`, 'success');
    await carregarContratos(true);
  } catch (err) {
    showToast(err.message || 'Erro ao arquivar contrato.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function exportarContratosCsv() {
  if (!contratosPayload) {
    showToast('Carregue os contratos antes de exportar.', 'warning');
    return;
  }
  const filtrados = obterContratosFiltrados(false);
  if (!filtrados.length) {
    showToast('Nenhum contrato visível no filtro para exportar.', 'warning');
    return;
  }

  const cabecalho = [
    'Contrato', 'Bitrix Deal ID', 'Cliente', 'Negocio', 'Unidade', 'Executivo',
    'Etapa', 'Tipo Contrato', 'Contrato Assinado', 'Data Reajuste', 'Indice Reajuste',
    'Equipamentos', 'Inicio', 'Fim', 'Faltam (dias)', 'Status Prazo'
  ];

  const escaparCsv = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const linhas = filtrados.map(item => [
    item.id,
    item.bitrixDealId || '',
    item.cliente,
    item.titulo,
    item.unidade,
    item.consultor,
    item.etapa,
    item.tipoContrato,
    item.contratoAssinado || '',
    item.dataReajuste || '',
    item.indiceReajuste || '',
    item.equipamentos,
    formatarDataBr(item.dataInicio),
    formatarDataBr(item.dataFim),
    item.faltamDias === null ? '' : item.faltamDias,
    item.statusPrazo
  ].map(escaparCsv).join(';'));

  const csv = '\uFEFF' + [cabecalho.map(escaparCsv).join(';'), ...linhas].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `Contratos_Ativos_Planilha_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function renderLauncher() {
  const p = currentUser.permissoes || {};

  // 1. Mapa de Ocupação
  const mapaPerm = p.mapa && p.mapa.liberado;
  const mapaBadge = document.getElementById('badgeStatusMapa');
  const mapaBtn = document.getElementById('btnLaunchMapa');
  if (mapaPerm) {
    mapaBadge.className = 'badge-status-app liberado';
    mapaBadge.innerHTML = `<i class="ph ph-check-circle"></i> Liberado (${p.mapa.perfil})`;
    mapaBtn.className = 'btn-launch-app btn-primary-launch';
    mapaBtn.href = URLS_SISTEMAS.mapa;
    mapaBtn.target = '_blank';
    mapaBtn.innerHTML = '<span>Acessar Mapa de Ocupação</span> <i class="ph ph-arrow-square-out"></i>';
    mapaBtn.onclick = (e) => {
      e.preventDefault();
      const child = window.open(URLS_SISTEMAS.mapa, 'farol-mapa');
      if (child) farolChildren.set('mapa', child);
    };
  } else {
    mapaBadge.className = 'badge-status-app bloqueado';
    mapaBadge.innerHTML = '<i class="ph ph-lock-key"></i> Sem Acesso';
    mapaBtn.className = 'btn-launch-app btn-disabled-launch';
    mapaBtn.removeAttribute('href');
    mapaBtn.removeAttribute('target');
    mapaBtn.onclick = null;
    mapaBtn.innerHTML = '<span>Acesso Bloqueado</span> <i class="ph ph-lock"></i>';
  }

  // 2. Pesquisa NPS
  const npsPerm = p.nps && p.nps.liberado;
  const npsBadge = document.getElementById('badgeStatusNps');
  const npsBtn = document.getElementById('btnLaunchNps');
  if (npsPerm) {
    npsBadge.className = 'badge-status-app liberado';
    npsBadge.innerHTML = `<i class="ph ph-check-circle"></i> Liberado (${p.nps.perfil})`;
    npsBtn.className = 'btn-launch-app btn-primary-launch';
    npsBtn.href = getSSORedirectUrl('nps');
    npsBtn.target = '_blank';
    npsBtn.innerHTML = '<span>Acessar Painel NPS</span> <i class="ph ph-arrow-square-out"></i>';
  } else {
    npsBadge.className = 'badge-status-app bloqueado';
    npsBadge.innerHTML = '<i class="ph ph-lock-key"></i> Sem Acesso';
    npsBtn.className = 'btn-launch-app btn-disabled-launch';
    npsBtn.removeAttribute('href');
    npsBtn.removeAttribute('target');
    npsBtn.innerHTML = '<span>Acesso Bloqueado</span> <i class="ph ph-lock"></i>';
  }

  // 3. Funil de Vendas
  const funilPerm = p.funil && p.funil.liberado;
  const funilBadge = document.getElementById('badgeStatusFunil');
  const funilBtn = document.getElementById('btnLaunchFunil');
  if (funilPerm) {
    funilBadge.className = 'badge-status-app liberado';
    funilBadge.innerHTML = `<i class="ph ph-check-circle"></i> Liberado (${p.funil.perfil})`;
    funilBtn.className = 'btn-launch-app btn-primary-launch';
    funilBtn.href = getSSORedirectUrl('funil');
    funilBtn.target = '_blank';
    funilBtn.innerHTML = '<span>Acessar Funil de Vendas</span> <i class="ph ph-arrow-square-out"></i>';
  } else {
    funilBadge.className = 'badge-status-app bloqueado';
    funilBadge.innerHTML = '<i class="ph ph-lock-key"></i> Sem Acesso';
    funilBtn.className = 'btn-launch-app btn-disabled-launch';
    funilBtn.removeAttribute('href');
    funilBtn.removeAttribute('target');
    funilBtn.innerHTML = '<span>Acesso Bloqueado</span> <i class="ph ph-lock"></i>';
  }

  registrarAtualizacaoTela('launcher', {
    updatedAt: Date.now(),
    sourceInfo: 'Painel Farol · Sessão corporativa',
    autoRefresh: false
  });
}

function getSSORedirectUrl(appKey) {
  const baseUrl = URLS_SISTEMAS[appKey];
  const payload = {
    userId: currentUser.id,
    email: currentUser.email,
    nome: currentUser.nome,
    cargo: currentUser.cargo,
    perfil: currentUser.permissoes[appKey].perfil,
    issuedAt: Date.now()
  };
  const token = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  return `${baseUrl}#sso_token=${token}`;
}

function renderTabelaUsuarios(termoBusca = '') {
  if (currentUser.email.toLowerCase() !== ADMIN_MASTER_EMAIL) return;

  const tbody = document.getElementById('tbodyUsuarios');
  tbody.innerHTML = '';

  const filtrados = usersList.filter(u => {
    return u.nome.toLowerCase().includes(termoBusca) || 
           u.email.toLowerCase().includes(termoBusca) ||
           u.cargo.toLowerCase().includes(termoBusca);
  });

  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:30px; color:var(--text-dimmed);">Nenhum colaborador encontrado para "${termoBusca}".</td></tr>`;
    return;
  }

  filtrados.forEach(u => {
    const tr = document.createElement('tr');
    const isMaster = isAdminMaster(u.email);

    const permMapa = u.permissoes.mapa && u.permissoes.mapa.liberado 
      ? `<span class="badge-role-app ativo-mapa"><i class="ph ph-check-circle"></i> ${u.permissoes.mapa.perfil}</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const permNps = u.permissoes.nps && u.permissoes.nps.liberado 
      ? `<span class="badge-role-app ativo-nps"><i class="ph ph-check-circle"></i> ${u.permissoes.nps.perfil}</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const permFunil = u.permissoes.funil && u.permissoes.funil.liberado 
      ? `<span class="badge-role-app ativo-funil"><i class="ph ph-check-circle"></i> ${u.permissoes.funil.perfil}</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const relLiberado = isMaster || Boolean(u.permissoes.relatorios && u.permissoes.relatorios.liberado);
    const relPerfil = isMaster ? 'Admin' : (u.permissoes.relatorios?.perfil || 'Visualizador');
    const relItens = isMaster ? [...RELATORIOS_CATALOGO_IDS] : getRelatoriosPermitidos(u);
    const relNomes = relItens.map(k => RELATORIOS_ROTULOS[k] || k).join(', ');
    const relSufixo = (!isMaster && relLiberado && relItens.length < RELATORIOS_CATALOGO_IDS.length)
      ? ` (${relItens.length}/${RELATORIOS_CATALOGO_IDS.length})`
      : '';
    const permRelatorios = relLiberado
      ? `<span class="badge-role-app ativo-relatorios" title="Relatórios liberados: ${relNomes || 'Nenhum'}"><i class="ph ph-check-circle"></i> ${relPerfil}${relSufixo}</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const statusPill = u.status === 'ativo' 
      ? `<span class="status-pill ativo"><i class="ph ph-circle-fill" style="font-size:8px;"></i> Ativo</span>`
      : `<span class="status-pill inativo"><i class="ph ph-circle-fill" style="font-size:8px;"></i> Inativo</span>`;

    tr.innerHTML = `
      <td class="iam-cell-user" data-label="Colaborador">
        <div class="colaborador-cell">
          <div class="colaborador-avatar">
            <i class="ph ph-user" style="font-size:18px; color:var(--accent-gold);"></i>
          </div>
          <div>
            <div class="colaborador-nome">${u.nome}</div>
            <div class="colaborador-email">${u.email}</div>
          </div>
        </div>
      </td>
      <td data-label="Cargo / Área">${u.cargo}</td>
      <td data-label="Status">${statusPill}</td>
      <td data-label="Mapa Ocupação">${permMapa}</td>
      <td data-label="Pesquisa NPS">${permNps}</td>
      <td data-label="Funil Vendas">${permFunil}</td>
      <td data-label="Relatórios">${permRelatorios}</td>
      <td class="iam-cell-actions" data-label="Ações">
        <div class="actions-cell">
          <!-- 1. Editar Permissões -->
          <button class="btn-table-action" title="Editar Permissões" onclick="abrirEdicaoUsuario('${u.id}')">
            <i class="ph ph-sliders"></i>
          </button>

          <!-- 2. Ativar / Desativar -->
          <button class="btn-table-action ${u.status === 'ativo' ? 'warning' : 'success'}" 
                  title="${isMaster ? 'Conta Master Imutável' : (u.status === 'ativo' ? 'Suspender / Desativar Colaborador' : 'Reativar Colaborador')}" 
                  onclick="${isMaster ? '' : `toggleStatusUsuario('${u.id}')`}"
                  ${isMaster ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : ''}>
            <i class="ph ${u.status === 'ativo' ? 'ph-user-minus' : 'ph-user-check'}"></i>
          </button>

          <!-- 3. Excluir Colaborador -->
          <button class="btn-table-action danger" 
                  title="${isMaster ? 'Não é possível excluir o Administrador Master' : 'Excluir Colaborador Definitivamente'}" 
                  onclick="${isMaster ? '' : `solicitarExclusaoUsuario('${u.id}')`}"
                  ${isMaster ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : ''}>
            <i class="ph ph-trash"></i>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  registrarAtualizacaoTela('gestao', {
    updatedAt: Date.now(),
    sourceInfo: `Supabase IAM · ${usersList.length} colaboradores`,
    autoRefresh: true
  });
}

async function handleSalvarNovoUsuario(e) {
  e.preventDefault();
  const nome = document.getElementById('novoNome').value.trim();
  const email = document.getElementById('novoEmail').value.trim().toLowerCase();
  const cargo = document.getElementById('novoCargo').value.trim();

  if (!validarDominioCorporativo(email)) {
    showToast('O e-mail precisa pertencer a um dos domínios corporativos autorizados (@cordeiroguindastes ou @grupocordeiro).', 'error');
    return;
  }

  if (usersList.some(u => u.email.toLowerCase() === email)) {
    showToast('Já existe um usuário cadastrado com este e-mail.', 'error');
    return;
  }

  const btnSubmit = document.getElementById('btnSalvarNovoUsuario');
  const relatoriosLiberado = document.getElementById('novoPermRelatorios').checked;
  const relatoriosPerfil = document.getElementById('novoPerfilRelatorios').value;
  const relatoriosItens = relatoriosLiberado ? getChecklistRelatorios('novoRelatorioItem') : [];

  if (relatoriosLiberado && relatoriosItens.length === 0) {
    showToast('Selecione ao menos um relatório para liberar o acesso.', 'warning');
    return;
  }

  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<i class="ph ph-spinner-gap animate-spin"></i> <span>Cadastrando no Auth & Farol...</span>';
  }

  const relatoriosPerfilDb = relatoriosLiberado
    ? serializePerfilRelatorios(relatoriosPerfil, relatoriosItens)
    : 'Sem Acesso';

  const novoUsuario = {
    id: 'usr_' + Date.now(),
    nome,
    email,
    cargo,
    status: 'ativo',
    permissoes: {
      mapa: { liberado: mapaLiberado, perfil: mapaLiberado ? mapaPerfil : 'Sem Acesso' },
      nps: { liberado: npsLiberado, perfil: npsLiberado ? npsPerfil : 'Sem Acesso' },
      funil: { liberado: funilLiberado, perfil: funilLiberado ? funilPerfil : 'Sem Acesso' },
      relatorios: {
        liberado: relatoriosLiberado,
        perfil: relatoriosLiberado ? relatoriosPerfil : 'Sem Acesso',
        itens: relatoriosItens
      }
    }
  };

  try {
    // 1. Cria automaticamente a conta no Supabase Auth usando cliente secundário isolado (sem afetar a sessão atual)
    const secondaryAuth = (window.supabase && typeof window.supabase.createClient === 'function')
      ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        })
      : null;

    if (secondaryAuth) {
      try {
        const { error: authErr } = await secondaryAuth.auth.signUp({
          email: email,
          password: 'Cordeiro@2026',
          options: {
            emailRedirectTo: window.location.origin,
            data: {
              nome: nome,
              cargo: cargo,
              precisaTrocarSenha: true
            }
          }
        });
        if (authErr && !authErr.message?.toLowerCase().includes('already')) {
          console.warn('Aviso ao registrar no Supabase Auth:', authErr);
        }
      } catch (authEx) {
        console.warn('Exceção ao criar no Supabase Auth:', authEx);
      }
    }

    // 2. Salva na tabela oficial de permissões (usuarios_nps)
    if (sbClient) {
      try {
        const nextNumericId = Math.max(0, ...usersList.map(u => parseInt(u.id) || 0)) + 1;
        novoUsuario.id = String(nextNumericId);

        const perfilNpsDb = !npsLiberado ? 'bloqueado' : (npsPerfil === 'Admin' ? 'admin' : (npsPerfil === 'Comercial' ? 'comercial' : 'visualizador'));
        const payloadNovoUsuario = {
          id: nextNumericId,
          nome,
          email,
          senha: 'Cordeiro@2026',
          ativo: true,
          perfil: perfilNpsDb,
          permissao_mapa: mapaLiberado,
          perfil_mapa: mapaPerfil,
          permissao_funil: funilLiberado,
          perfil_funil: funilPerfil
        };
        if (hasRelatoriosDbColumns) {
          payloadNovoUsuario.permissao_relatorios = relatoriosLiberado;
          payloadNovoUsuario.perfil_relatorios = relatoriosPerfilDb;
        }
        const { data: insertedData, error: dbErr } = await sbClient
          .from('usuarios_nps')
          .insert([payloadNovoUsuario])
          .select();

        if (dbErr) {
          console.warn('Aviso Supabase ao inserir na tabela:', dbErr);
        } else if (Array.isArray(insertedData) && insertedData.length > 0) {
          novoUsuario.id = String(insertedData[0].id);
        }
      } catch (err) {
        console.warn('Erro ao inserir no Supabase, mantendo local.', err);
      }
    }

    usersList.push(novoUsuario);
    salvarUsuariosStorage();
    fecharModal('modalNovoUsuario');
    renderTabelaUsuarios();
    showToast(`Colaborador ${nome} criado com sucesso no Auth e no Farol!`, 'success');
  } catch (errGeral) {
    console.error('Erro ao cadastrar novo usuário:', errGeral);
    showToast('Falha ao cadastrar: ' + errGeral.message, 'error');
  } finally {
    if (btnSubmit) {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = '<i class="ph ph-plus-circle"></i> <span>Cadastrar Colaborador</span>';
    }
  }
}

window.abrirEdicaoUsuario = function(id) {
  const u = usersList.find(x => String(x.id) === String(id) || String(x.email).toLowerCase() === String(id).toLowerCase());
  if (!u) {
    console.error('Usuário não encontrado para edição:', id);
    return;
  }

  editingUserId = String(u.id);
  editingUserEmail = String(u.email).toLowerCase();

  const nomeDisplay = document.getElementById('editNomeDisplay');
  const emailDisplay = document.getElementById('editEmailDisplay');
  if (nomeDisplay) nomeDisplay.textContent = u.nome;
  if (emailDisplay) emailDisplay.innerHTML = `<i class="ph ph-envelope-simple"></i> <span>${u.email}</span>`;

  document.getElementById('editNome').value = u.nome;
  document.getElementById('editEmail').value = u.email;
  document.getElementById('editCargo').value = u.cargo;

  // Mapa
  const mapaEl = document.getElementById('editPermMapa');
  mapaEl.checked = !!(u.permissoes.mapa && u.permissoes.mapa.liberado);
  const cardMapa = document.getElementById('cardEditMapa');
  if (cardMapa) cardMapa.className = mapaEl.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
  const selMapa = document.getElementById('editPerfilMapa');
  if (selMapa) {
    selMapa.value = mapaEl.checked ? u.permissoes.mapa.perfil : 'Operação / CCO';
    selMapa.disabled = !mapaEl.checked;
  }

  // NPS
  const npsEl = document.getElementById('editPermNps');
  npsEl.checked = !!(u.permissoes.nps && u.permissoes.nps.liberado);
  const cardNps = document.getElementById('cardEditNps');
  if (cardNps) cardNps.className = npsEl.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
  const selNps = document.getElementById('editPerfilNps');
  if (selNps) {
    selNps.value = npsEl.checked ? u.permissoes.nps.perfil : 'Visualizador de Relatórios';
    selNps.disabled = !npsEl.checked;
  }

  // Funil
  const funilEl = document.getElementById('editPermFunil');
  funilEl.checked = !!(u.permissoes.funil && u.permissoes.funil.liberado);
  const cardFunil = document.getElementById('cardEditFunil');
  if (cardFunil) cardFunil.className = funilEl.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
  const selFunil = document.getElementById('editPerfilFunil');
  if (selFunil) {
    selFunil.value = funilEl.checked ? u.permissoes.funil.perfil : 'Executivo Comercial';
    selFunil.disabled = !funilEl.checked;
  }

  // Relatórios
  const relEl = document.getElementById('editPermRelatorios');
  if (relEl) {
    const isMasterRow = isAdminMaster(u.email);
    relEl.checked = isMasterRow || Boolean(u.permissoes.relatorios && u.permissoes.relatorios.liberado);
    relEl.disabled = isMasterRow;
    const cardRel = document.getElementById('cardEditRelatorios');
    if (cardRel) cardRel.className = relEl.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
    const selRel = document.getElementById('editPerfilRelatorios');
    const parsedRel = isMasterRow
      ? { perfil: 'Admin', itens: [...RELATORIOS_CATALOGO_IDS] }
      : (relEl.checked
          ? {
              perfil: parsePerfilRelatorios(u.permissoes.relatorios?.perfil).perfil,
              itens: getRelatoriosPermitidos(u)
            }
          : { perfil: 'Visualizador', itens: [] });
    if (selRel) {
      selRel.value = parsedRel.perfil;
      selRel.disabled = !relEl.checked || isMasterRow;
    }
    const chkEditList = document.getElementById('editRelatoriosChecklist');
    if (chkEditList) {
      chkEditList.style.display = relEl.checked ? 'block' : 'none';
    }
    setChecklistRelatorios('editRelatorioItem', parsedRel.itens, relEl.checked && !isMasterRow);
  }

  abrirModal('modalEditarUsuario');
};

async function handleSalvarEdicaoUsuario(e) {
  e.preventDefault();
  const btnSubmit = document.getElementById('btnSalvarEdicaoUsuario');
  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<i class="ph ph-spinner-gap animate-spin"></i> <span>Salvando...</span>';
  }

  try {
    const emailAlvo = (document.getElementById('editEmail').value || editingUserEmail || '').trim().toLowerCase();
    const u = usersList.find(x => String(x.id) === String(editingUserId) || String(x.email).toLowerCase() === emailAlvo);
    if (!u) {
      showToast('Erro: Colaborador não encontrado para salvar.', 'error');
      return;
    }

    const novoCargo = (document.getElementById('editCargo').value || '').trim();
    if (novoCargo) u.cargo = novoCargo;

    const mapaLiberado = document.getElementById('editPermMapa').checked;
    const mapaPerfil = document.getElementById('editPerfilMapa').value;

    const npsLiberado = document.getElementById('editPermNps').checked;
    const npsPerfil = document.getElementById('editPerfilNps').value;

    const funilLiberado = document.getElementById('editPermFunil').checked;
    const funilPerfil = document.getElementById('editPerfilFunil').value;

    const isMasterTarget = isAdminMaster(u.email);
    const relatoriosLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermRelatorios')?.checked);
    const relatoriosPerfil = isMasterTarget ? 'Admin' : (document.getElementById('editPerfilRelatorios')?.value || 'Visualizador');
    const relatoriosItens = isMasterTarget
      ? [...RELATORIOS_CATALOGO_IDS]
      : (relatoriosLiberado ? getChecklistRelatorios('editRelatorioItem') : []);

    if (!isMasterTarget && relatoriosLiberado && relatoriosItens.length === 0) {
      showToast('Selecione ao menos um relatório para liberar o acesso.', 'warning');
      return;
    }

    const relatoriosPerfilDb = isMasterTarget
      ? 'Admin'
      : (relatoriosLiberado ? serializePerfilRelatorios(relatoriosPerfil, relatoriosItens) : 'Sem Acesso');

    u.permissoes = {
      mapa: { liberado: mapaLiberado, perfil: mapaLiberado ? mapaPerfil : 'Sem Acesso' },
      nps: { liberado: npsLiberado, perfil: npsLiberado ? npsPerfil : 'Sem Acesso' },
      funil: { liberado: funilLiberado, perfil: funilLiberado ? funilPerfil : 'Sem Acesso' },
      relatorios: {
        liberado: relatoriosLiberado,
        perfil: relatoriosLiberado ? relatoriosPerfil : 'Sem Acesso',
        itens: relatoriosItens
      }
    };

    // Salva no Supabase se conectado (usando colunas válidas)
    if (sbClient) {
      try {
        const perfilNpsDb = !npsLiberado ? 'bloqueado' : (npsPerfil === 'Admin' ? 'admin' : (npsPerfil === 'Comercial' ? 'comercial' : 'visualizador'));
        const updatePayload = {
          perfil: perfilNpsDb,
          permissao_mapa: mapaLiberado,
          perfil_mapa: mapaPerfil,
          permissao_funil: funilLiberado,
          perfil_funil: funilPerfil
        };
        if (hasRelatoriosDbColumns) {
          updatePayload.permissao_relatorios = relatoriosLiberado;
          updatePayload.perfil_relatorios = relatoriosPerfilDb;
        }
        const { error: dbError } = await sbClient
          .from('usuarios_nps')
          .update(updatePayload)
          .ilike('email', u.email);

        if (dbError) {
          console.warn('Aviso Supabase ao sincronizar:', dbError);
        }
      } catch (err) {
        console.warn('Erro ao atualizar Supabase, mantendo sincronização local.', err);
      }
    }

    salvarUsuariosStorage();
    fecharModal('modalEditarUsuario');
    renderTabelaUsuarios();

    if (currentUser && (String(currentUser.id) === String(u.id) || currentUser.email.toLowerCase() === u.email.toLowerCase())) {
      currentUser = u;
      localStorage.setItem(STORAGE_KEY_AUTH, JSON.stringify(currentUser));
      renderLauncher();
    }

    if (!hasRelatoriosDbColumns && relatoriosLiberado && !isMasterTarget) {
      showToast('Mapa/NPS/Funil salvos. Para liberar Relatórios no banco para terceiros, crie as colunas permissao_relatorios e perfil_relatorios em usuarios_nps.', 'warning');
    } else {
      showToast(`Permissões de ${u.nome} sincronizadas com sucesso!`, 'success');
    }
  } catch (errGeral) {
    console.error('Erro ao salvar permissões:', errGeral);
    showToast('Falha ao salvar: ' + errGeral.message, 'error');
  } finally {
    if (btnSubmit) {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = '<i class="ph ph-check-bold"></i> <span>Salvar Alterações</span>';
    }
  }
}

async function toggleStatusUsuario(id) {
  const u = usersList.find(x => x.id === id);
  if (!u) return;

  if (u.id === currentUser.id || u.email.toLowerCase() === ADMIN_MASTER_EMAIL) {
    showToast('Você não pode desativar seu próprio usuário administrador.', 'error');
    return;
  }

  u.status = u.status === 'ativo' ? 'inativo' : 'ativo';

  if (sbClient) {
    try {
      await sbClient
        .from('usuarios_nps')
        .update({ ativo: u.status === 'ativo' })
        .ilike('email', u.email);
    } catch (err) {
      console.warn('Erro ao atualizar status no Supabase.', err);
    }
  }

  salvarUsuariosStorage();
  renderTabelaUsuarios();

  const msg = u.status === 'ativo' 
    ? `Acesso de ${u.nome} reativado em todas as ferramentas.` 
    : `Acesso de ${u.nome} suspenso no Farol!`;
  showToast(msg, u.status === 'ativo' ? 'success' : 'error');
}

window.toggleStatusUsuario = toggleStatusUsuario;

// Exclusão com Confirmação
window.solicitarExclusaoUsuario = function(id) {
  const u = usersList.find(x => String(x.id) === String(id) || x.email.toLowerCase() === String(id).toLowerCase());
  if (!u) return;

  if (String(u.id) === String(currentUser.id) || u.email.toLowerCase() === ADMIN_MASTER_EMAIL.toLowerCase()) {
    showToast('Você não pode excluir o Administrador Master.', 'error');
    return;
  }

  usuarioParaExcluir = u;
  document.getElementById('nomeExcluirDisplay').textContent = u.nome;
  abrirModal('modalConfirmExclusao');
};

async function executarExclusaoConfirmada() {
  if (!usuarioParaExcluir) return;

  const nome = usuarioParaExcluir.nome;
  const email = usuarioParaExcluir.email;
  const id = usuarioParaExcluir.id;

  const btnConfirmar = document.getElementById('btnConfirmarExclusaoAcao');
  if (btnConfirmar) {
    btnConfirmar.disabled = true;
    btnConfirmar.innerHTML = '<i class="ph ph-spinner-gap animate-spin"></i> <span>Excluindo...</span>';
  }

  try {
    if (sbClient) {
      try {
        await sbClient
          .from('usuarios_nps')
          .delete()
          .ilike('email', email);
      } catch (err) {
        console.warn('Erro ao deletar no Supabase.', err);
      }
    }

    usersList = usersList.filter(x => String(x.id) !== String(id) && x.email.toLowerCase() !== email.toLowerCase());
    salvarUsuariosStorage();
    fecharModal('modalConfirmExclusao');
    renderTabelaUsuarios();

    showToast(`Colaborador ${nome} excluído permanentemente do Farol.`, 'success');
  } finally {
    if (btnConfirmar) {
      btnConfirmar.disabled = false;
      btnConfirmar.innerHTML = '<i class="ph ph-trash"></i> <span>Excluir Permanentemente</span>';
    }
    usuarioParaExcluir = null;
  }
}

function salvarUsuariosStorage() {
  localStorage.setItem(STORAGE_KEY_USERS, JSON.stringify(usersList));
}

async function handleEnviarEsqueci(e) {
  e.preventDefault();
  const email = document.getElementById('inputEmailEsqueci').value.trim().toLowerCase();
  
  if (!validarDominioCorporativo(email)) {
    showToast('Informe um e-mail oficial corporativo autorizado (@cordeiroguindastes ou @grupocordeiro).', 'error');
    return;
  }

  if (sbClient) {
    try {
      const { error } = await sbClient.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin
      });
      if (error) {
        showToast('Erro ao solicitar redefinição: ' + error.message, 'error');
        return;
      }
    } catch (err) {
      console.warn('Erro ao chamar resetPasswordForEmail:', err);
    }
  }

  fecharModal('modalEsqueci');
  showToast(`Instruções de redefinição enviadas para ${email}! Verifique sua caixa de entrada.`, 'success');
}

if (sbClient && sbClient.auth) {
  sbClient.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      setTimeout(() => abrirModal('modalNovaSenhaRecovery'), 150);
    }
  });
}

function checkPasswordRecovery() {
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  if (hash.includes('type=recovery') || hash.includes('access_token=') || search.includes('type=recovery')) {
    setTimeout(() => {
      abrirModal('modalNovaSenhaRecovery');
    }, 400);
  }
}

async function handleSalvarNovaSenhaRecovery(e) {
  e.preventDefault();
  const novaSenha = document.getElementById('inputNovaSenha').value;
  const confirmaSenha = document.getElementById('inputConfirmaNovaSenha').value;
  const erroBox = document.getElementById('erroRecovery');

  erroBox.style.display = 'none';

  if (novaSenha.length < 6) {
    erroBox.textContent = 'A nova senha deve ter no mínimo 6 caracteres.';
    erroBox.style.display = 'block';
    return;
  }

  if (novaSenha !== confirmaSenha) {
    erroBox.textContent = 'As senhas digitadas não coincidem.';
    erroBox.style.display = 'block';
    return;
  }

  const btn = document.getElementById('btnSalvarNovaSenha');
  btn.disabled = true;
  btn.textContent = 'Salvando...';

  try {
    if (sbClient) {
      const { data: updatedAuthUser, error } = await sbClient.auth.updateUser({ password: novaSenha });
      if (error) {
        erroBox.textContent = 'Falha ao atualizar senha: ' + error.message;
        erroBox.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Salvar Nova Senha';
        return;
      }
      if (updatedAuthUser && updatedAuthUser.user && updatedAuthUser.user.email) {
        await sbClient
          .from('usuarios_nps')
          .update({ senha: novaSenha })
          .ilike('email', updatedAuthUser.user.email);
      }
    }
    fecharModal('modalNovaSenhaRecovery');
    // Limpa o hash de recuperação da URL
    window.history.replaceState(null, '', window.location.pathname);
    showToast('Senha redefinida com sucesso! Você já pode entrar.', 'success');
  } catch (err) {
    erroBox.textContent = 'Erro inesperado: ' + err.message;
    erroBox.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salvar Nova Senha';
  }
}

async function handleSalvarPrimeiroAcesso(e) {
  e.preventDefault();
  const novaSenha = document.getElementById('inputPrimeiroAcessoNovaSenha').value.trim();
  const confirmaSenha = document.getElementById('inputPrimeiroAcessoConfirma').value.trim();
  const erroBox = document.getElementById('erroPrimeiroAcesso');
  const btn = document.getElementById('btnSalvarPrimeiroAcesso');

  if (erroBox) erroBox.style.display = 'none';

  if (!novaSenha || novaSenha.length < 6) {
    if (erroBox) {
      erroBox.textContent = 'A nova senha deve ter no mínimo 6 caracteres.';
      erroBox.style.display = 'block';
    }
    return;
  }

  if (novaSenha === 'Cordeiro@2026') {
    if (erroBox) {
      erroBox.textContent = 'A nova senha deve ser diferente da senha provisória padrão (Cordeiro@2026).';
      erroBox.style.display = 'block';
    }
    return;
  }

  if (novaSenha !== confirmaSenha) {
    if (erroBox) {
      erroBox.textContent = 'As senhas digitadas não coincidem. Digite com atenção.';
      erroBox.style.display = 'block';
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ph ph-spinner-gap animate-spin"></i> <span>Salvando no banco...</span>';
  }

  try {
    if (!currentUser || !currentUser.email) {
      throw new Error('Sessão expirada. Faça login novamente.');
    }

    // 1. Atualiza na tabela oficial de usuários no Supabase (usuarios_nps)
    if (sbClient) {
      const { error: dbError } = await sbClient
        .from('usuarios_nps')
        .update({ senha: novaSenha })
        .ilike('email', currentUser.email);

      if (dbError) {
        throw new Error('Falha ao atualizar no banco: ' + dbError.message);
      }
    }

    // 2. Atualiza no Supabase Auth (garantindo sessão ativa e sincronizada com a nova senha)
    if (sbClient && sbClient.auth) {
      try {
        const { data: sessData } = await sbClient.auth.getSession();
        if (!sessData?.session?.access_token) {
          await sbClient.auth.signInWithPassword({
            email: currentUser.email.toLowerCase(),
            password: currentUser.senha || 'Cordeiro@2026'
          });
        }
        const { error: updErr } = await sbClient.auth.updateUser({ password: novaSenha });
        if (updErr) {
          await sincronizarSessaoSupabaseAuth(currentUser.email.toLowerCase(), novaSenha);
        }
        lastSupabaseAuthError = '';
      } catch (authEx) {
        await sincronizarSessaoSupabaseAuth(currentUser.email.toLowerCase(), novaSenha);
        console.warn('Aviso ao sincronizar Auth:', authEx);
      }
    }

    // 3. Atualiza os dados locais de sessão e da lista
    currentUser.senha = novaSenha;
    const uIdx = usersList.findIndex(u => u.email.toLowerCase() === currentUser.email.toLowerCase());
    if (uIdx !== -1) {
      usersList[uIdx].senha = novaSenha;
    }
    salvarUsuariosStorage();
    localStorage.setItem(STORAGE_KEY_AUTH, JSON.stringify(currentUser));

    fecharModal('modalPrimeiroAcesso');
    showToast('Senha pessoal cadastrada com sucesso! Bem-vindo ao Farol Comercial.', 'success');
    showAppScreen();
  } catch (err) {
    console.error('Erro ao salvar nova senha de primeiro acesso:', err);
    if (erroBox) {
      erroBox.textContent = err.message || 'Erro ao salvar nova senha. Tente novamente.';
      erroBox.style.display = 'block';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = 'Salvar e Acessar';
    }
  }
}

function abrirModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('open');
}

function fecharModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

function showToast(mensagem, tipo = 'success') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast-item ${tipo}`;
  toast.innerHTML = `
    <i class="ph ${tipo === 'success' ? 'ph-check-circle' : 'ph-warning-circle'}" style="font-size:18px;"></i>
    <span>${mensagem}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 250);
  }, 4000);
}

window.FarolReportsCore = {
  podeAcessarRelatorios: () => podeAcessarRelatorios(currentUser),
  isAdminMaster: () => isAdminMaster(currentUser?.email),
  getCurrentUser: () => currentUser,
  fetchRelatorioAutenticado,
  enviarRelatorioAutenticado,
  formatarMoeda,
  formatarMoedaCompleta,
  formatarDataBr,
  escaparHtml,
  preencherSelectFiltro,
  showToast,
  registrarAtualizacaoTela
};
