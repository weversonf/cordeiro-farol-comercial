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

// Permissões e catálogo de relatórios carregados via /assets/js/core/permissions.js

// Controle padrão de atualização das telas e auto-refresh leve (30 min apenas com aba ativa)
const AUTO_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const CATALOGO_STATUS_CACHE_MS = 5 * 60 * 1000;
const farolSyncMeta = new Map();
let telaAtualKey = 'launcher';
let catalogoStatusLastFetch = 0;
let autoRefreshEmCurso = false;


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
    } else if (telaAtualKey === 'resumo-semanal') {
      await window.FarolResumoSemanal?.refresh?.();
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

// Inicialização sem flash (carrega parciais e restaura sessão do cache antes de consultar a nuvem)
document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (window.FarolPartials?.loadAll) {
      await window.FarolPartials.loadAll();
    }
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
  const menuUserName = document.getElementById('menuUserName');
  const menuUserRole = document.getElementById('menuUserRole');
  if (menuUserName) menuUserName.textContent = currentUser.nome;
  if (menuUserRole) menuUserRole.textContent = currentUser.cargo;

  // Apenas Weverson Feitosa tem acesso à aba de Gestão de Perfis & Acessos
  const tabGestaoBtn = document.getElementById('tabGestaoBtn');
  const userProfileWrap = document.getElementById('userProfileWrap');
  const btnUserProfileMenu = document.getElementById('btnUserProfileMenu');
  const userProfileCaret = document.getElementById('userProfileCaret');
  const navRelatoriosWrap = document.getElementById('navRelatoriosWrap');
  const tabRelatoriosBtn = document.getElementById('tabRelatoriosBtn');
  const tabRankingBtn = document.getElementById('tabRankingBtn');
  const tabExecutivosBtn = document.getElementById('tabExecutivosBtn');
  const tabResumoSemanalBtn = document.getElementById('tabResumoSemanalBtn');
  const cardRelatorios = document.getElementById('cardRelatorios');
  const cardRanking = document.getElementById('cardRanking');
  const cardExecutivos = document.getElementById('cardExecutivos');
  const cardResumoSemanal = document.getElementById('cardResumoSemanal');
  const badgeExec = document.getElementById('badgeStatusExecutivos');
  const podeCentral = podeAcessarCentralRelatorios(currentUser);
  const podeExec = podeAcessarPainelExecutivos(currentUser);
  const podeResumoSemanal = podeAcessarResumoSemanal(currentUser);
  const podeRanking = podeAcessarRanking(currentUser);

  if (tabGestaoBtn) tabGestaoBtn.style.display = isMasterAdmin ? 'flex' : 'none';
  if (userProfileWrap) {
    userProfileWrap.classList.toggle('has-menu', isMasterAdmin);
    if (!isMasterAdmin) userProfileWrap.classList.remove('is-open');
  }
  if (userProfileCaret) userProfileCaret.style.display = isMasterAdmin ? 'inline-flex' : 'none';
  if (btnUserProfileMenu) btnUserProfileMenu.setAttribute('aria-expanded', 'false');
  if (navRelatoriosWrap) navRelatoriosWrap.style.display = podeCentral ? 'flex' : 'none';
  if (tabRelatoriosBtn) tabRelatoriosBtn.style.display = podeCentral ? 'flex' : 'none';
  if (cardRelatorios) cardRelatorios.style.display = podeCentral ? 'flex' : 'none';
  filtrarLinksRelatoriosNavegacao();
  if (tabRankingBtn) tabRankingBtn.style.display = podeRanking ? 'flex' : 'none';
  if (cardRanking) cardRanking.style.display = podeRanking ? 'flex' : 'none';
  if (tabExecutivosBtn) tabExecutivosBtn.style.display = podeExec ? 'flex' : 'none';
  if (cardExecutivos) cardExecutivos.style.display = podeExec ? 'flex' : 'none';
  if (tabResumoSemanalBtn) tabResumoSemanalBtn.style.display = podeResumoSemanal ? 'flex' : 'none';
  if (cardResumoSemanal) cardResumoSemanal.style.display = podeResumoSemanal ? 'flex' : 'none';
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

  // Menu dropdown do perfil (Perfis & Acessos para Admin Master)
  const userProfileWrap = document.getElementById('userProfileWrap');
  const btnUserProfileMenu = document.getElementById('btnUserProfileMenu');
  const closeUserProfileMenu = () => {
    if (!userProfileWrap) return;
    userProfileWrap.classList.remove('is-open');
    if (btnUserProfileMenu) btnUserProfileMenu.setAttribute('aria-expanded', 'false');
  };
  btnUserProfileMenu?.addEventListener('click', (e) => {
    if (!userProfileWrap?.classList.contains('has-menu')) return;
    e.stopPropagation();
    const isOpen = userProfileWrap.classList.toggle('is-open');
    btnUserProfileMenu.setAttribute('aria-expanded', String(isOpen));
  });
  document.addEventListener('click', (e) => {
    if (userProfileWrap?.classList.contains('is-open') && !userProfileWrap.contains(e.target)) {
      closeUserProfileMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeUserProfileMenu();
  });

  // Abas (links reais: clique simples navega em SPA, Ctrl/meio abre em nova guia)
  document.getElementById('tabLauncherBtn').addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    switchTab('launcher');
  });
  document.getElementById('tabGestaoBtn').addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    closeUserProfileMenu();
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
    if (podeAcessarRanking(currentUser)) {
      switchTab('ranking');
    }
  });
  document.getElementById('btnOpenRanking')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarRanking(currentUser)) {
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
  document.getElementById('tabResumoSemanalBtn')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarResumoSemanal(currentUser)) {
      switchTab('resumo-semanal');
    }
  });
  document.getElementById('btnOpenResumoSemanal')?.addEventListener('click', e => {
    if (isModifiedClick(e)) return;
    e.preventDefault();
    if (podeAcessarResumoSemanal(currentUser)) {
      switchTab('resumo-semanal');
    }
  });
  configurarControlesRelatorios();

  window.addEventListener('popstate', () => {
    if (currentUser) {
      aplicarRotaUrlAtual({ skipHistory: true });
    }
  });

  // PWA: Service Worker + prompt de instalação apenas em celular/tablet
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
  const isMobileInstallDevice = () => (
    window.matchMedia('(pointer: coarse)').matches
    || /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '')
  );
  let deferredInstallPrompt = null;
  const btnInstallPwa = document.getElementById('btnInstallPwa');
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (btnInstallPwa && isMobileInstallDevice()) {
      btnInstallPwa.style.display = 'inline-flex';
    }
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (btnInstallPwa) btnInstallPwa.style.display = 'none';
  });
  btnInstallPwa?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch {}
    deferredInstallPrompt = null;
    if (btnInstallPwa) btnInstallPwa.style.display = 'none';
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
    ['cardNovoResumoSemanal', 'cardNovoRelatorios', 'cardNovoRanking', 'cardNovoExecutivos'].forEach(id => {
      const card = document.getElementById(id);
      if (card) card.className = 'app-permission-card inativo';
    });
    const selNovoRel = document.getElementById('novoPerfilRelatorios');
    if (selNovoRel) selNovoRel.disabled = true;
    const chkNovoList = document.getElementById('novoRelatoriosChecklist');
    if (chkNovoList) chkNovoList.style.display = 'none';
    setChecklistRelatorios('novoRelatorioItem', [], false);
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
            setChecklistRelatorios(inputName, [...RELATORIOS_CENTRAIS_IDS], true);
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
  setupSwitch('editPermResumoSemanal', 'cardEditResumoSemanal');
  setupSwitch('editPermRelatorios', 'cardEditRelatorios', 'editPerfilRelatorios', 'editRelatoriosChecklist', 'editRelatorioItem');
  setupSwitch('editPermRanking', 'cardEditRanking');
  setupSwitch('editPermExecutivos', 'cardEditExecutivos');
  setupSwitch('novoPermResumoSemanal', 'cardNovoResumoSemanal');
  setupSwitch('novoPermRelatorios', 'cardNovoRelatorios', 'novoPerfilRelatorios', 'novoRelatoriosChecklist', 'novoRelatorioItem');
  setupSwitch('novoPermRanking', 'cardNovoRanking');
  setupSwitch('novoPermExecutivos', 'cardNovoExecutivos');

  const bindPerfilPreset = (selectId, inputName, switchId) => {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.addEventListener('change', () => {
      const sw = document.getElementById(switchId);
      if (sw && !sw.checked) return;
      const atual = getChecklistRelatorios(inputName);
      if (atual.length === 0) {
        setChecklistRelatorios(inputName, [...RELATORIOS_CENTRAIS_IDS], true);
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

  // 1. Autentica primeiro no Supabase Auth para obter sessão `authenticated` (anon não lê usuarios_nps)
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

  // 2. Carrega a tabela usuarios_nps (agora autenticado quando o Auth validou a senha)
  await initStorage();

  let user = usersList.find(u => u.email.toLowerCase() === email);

  // 3. Fallback: se ainda não autenticou no Auth (ex.: usuário pendente de confirmação/sync), tenta sincronizar no backend
  if (!authSessaoValida && sbClient && sbClient.auth && (!user || (user.senha && user.senha === senha))) {
    const syncedToken = await sincronizarSessaoSupabaseAuth(email, senha);
    if (syncedToken) {
      authSessaoValida = true;
      lastSupabaseAuthError = '';
      await initStorage();
      user = usersList.find(u => u.email.toLowerCase() === email);
    }
  }

  if (!user) {
    if (authSessaoValida && sbClient?.auth) {
      try { await sbClient.auth.signOut(); } catch (_) {}
    }
    erroBox.textContent = 'E-mail corporativo não cadastrado. Solicite liberação ao Weverson Feitosa.';
    erroBox.style.display = 'flex';
    return;
  }

  if (user.status !== 'ativo') {
    if (authSessaoValida && sbClient?.auth) {
      try { await sbClient.auth.signOut(); } catch (_) {}
    }
    erroBox.textContent = 'Este perfil de acesso está suspenso em todas as plataformas.';
    erroBox.style.display = 'flex';
    return;
  }

  const isMaster = isAdminMaster(email);
  const senhaCadastrada = user.senha || '';
  const senhaTabelaValida = Boolean(senhaCadastrada) && senha === senhaCadastrada;
  if (!senhaTabelaValida && !authSessaoValida) {
    erroBox.textContent = 'Senha incorreta. Verifique os dados digitados ou utilize "Esqueci minha senha".';
    erroBox.style.display = 'flex';
    return;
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
  if (path === '/ranking' && podeAcessarRanking(currentUser)) {
    switchTab('ranking', options);
    return;
  }
  if ((path === '/painel-executivo' || path === '/painel-executivos' || path === '/executivos') && podeAcessarPainelExecutivos(currentUser)) {
    switchTab('executivos', options);
    return;
  }
  if ((path === '/resumo-semanal' || path === '/relatorios/resumo-semanal') && podeAcessarResumoSemanal(currentUser)) {
    switchTab('resumo-semanal', options);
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
  document.querySelectorAll('.nav-tab-btn, .user-profile-menu-item').forEach(btn => btn.classList.remove('active'));
  document.getElementById('btnUserProfileMenu')?.classList.remove('active');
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
    document.getElementById('btnUserProfileMenu')?.classList.add('active');
    document.getElementById('viewGestao').classList.add('active');
    document.title = 'Gestão de Perfis & Acessos · Farol Cordeiro';
    renderTabelaUsuarios();
    renderizarRodapeSync();
    sincronizarUrlNavegador('/gestao', options);
  } else if (tab === 'relatorios' && podeAcessarCentralRelatorios(currentUser)) {
    document.getElementById('tabRelatoriosBtn')?.classList.add('active');
    document.getElementById('viewRelatorios').classList.add('active');
    abrirRelatorio(relatorioAtivo, options);
  } else if (tab === 'ranking' && podeAcessarRanking(currentUser)) {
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
  } else if (tab === 'resumo-semanal' && podeAcessarResumoSemanal(currentUser)) {
    telaAtualKey = 'resumo-semanal';
    document.getElementById('tabResumoSemanalBtn')?.classList.add('active');
    document.getElementById('viewResumoSemanal')?.classList.add('active');
    document.title = 'Resumo Semanal · Farol Cordeiro';
    renderizarRodapeSync();
    sincronizarUrlNavegador('/resumo-semanal', options);
    window.FarolResumoSemanal?.open?.();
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



// Módulo Gestão de Contratos carregado via /assets/js/modules/contratos.js

function renderLauncher() {
  const p = currentUser.permissoes || {};

  // 0. Orçamentos de Locação (controlado por Gestão de Perfis & Acessos)
  const orcPermitido = typeof podeAcessarOrcamentos === 'function'
    ? podeAcessarOrcamentos(currentUser)
    : Boolean(currentUser.is_admin_master);
  const orcCard = document.getElementById('cardOrcamentos');
  const orcBadge = document.getElementById('badgeStatusOrcamentos');
  const orcBtn = document.getElementById('btnLaunchOrcamentos');
  if (orcCard) orcCard.style.display = orcPermitido ? 'flex' : 'none';
  if (orcPermitido && orcBadge && orcBtn) {
    orcBadge.className = 'badge-status-app liberado';
    orcBadge.innerHTML = '<i class="ph ph-check-circle"></i> Validação interna';
    orcBtn.className = 'btn-launch-app btn-primary-launch';
    orcBtn.href = '/orcamentos';
    orcBtn.target = '_blank';
    orcBtn.innerHTML = '<span>Acessar Orçamentos</span> <i class="ph ph-arrow-square-out"></i>';
    orcBtn.onclick = (e) => {
      e.preventDefault();
      const child = window.open('/orcamentos', 'farol-orcamentos');
      if (child) farolChildren.set('orcamentos', child);
    };
  } else if (orcBtn) {
    orcBtn.removeAttribute('href');
    orcBtn.removeAttribute('target');
    orcBtn.onclick = null;
  }

  // 1. Mapa de Ocupação
  const mapaPerm = Boolean(p.mapa && p.mapa.liberado);
  const mapaCard = document.getElementById('cardMapa') || document.querySelector('.card-mapa');
  const mapaBadge = document.getElementById('badgeStatusMapa');
  const mapaBtn = document.getElementById('btnLaunchMapa');
  if (mapaCard) mapaCard.style.display = mapaPerm ? 'flex' : 'none';
  if (mapaPerm && mapaBadge && mapaBtn) {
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
  } else if (mapaBtn) {
    mapaBtn.removeAttribute('href');
    mapaBtn.removeAttribute('target');
    mapaBtn.onclick = null;
  }

  // 2. Pesquisa NPS
  const npsPerm = Boolean(p.nps && p.nps.liberado);
  const npsCard = document.getElementById('cardNps') || document.querySelector('.card-nps');
  const npsBadge = document.getElementById('badgeStatusNps');
  const npsBtn = document.getElementById('btnLaunchNps');
  if (npsCard) npsCard.style.display = npsPerm ? 'flex' : 'none';
  if (npsPerm && npsBadge && npsBtn) {
    npsBadge.className = 'badge-status-app liberado';
    npsBadge.innerHTML = `<i class="ph ph-check-circle"></i> Liberado (${p.nps.perfil})`;
    npsBtn.className = 'btn-launch-app btn-primary-launch';
    npsBtn.href = getSSORedirectUrl('nps');
    npsBtn.target = '_blank';
    npsBtn.innerHTML = '<span>Acessar Painel NPS</span> <i class="ph ph-arrow-square-out"></i>';
  } else if (npsBtn) {
    npsBtn.removeAttribute('href');
    npsBtn.removeAttribute('target');
  }

  // 3. Funil de Vendas
  const funilPerm = Boolean(p.funil && p.funil.liberado);
  const funilCard = document.getElementById('cardFunil') || document.querySelector('.card-funil');
  const funilBadge = document.getElementById('badgeStatusFunil');
  const funilBtn = document.getElementById('btnLaunchFunil');
  if (funilCard) funilCard.style.display = funilPerm ? 'flex' : 'none';
  if (funilPerm && funilBadge && funilBtn) {
    funilBadge.className = 'badge-status-app liberado';
    funilBadge.innerHTML = `<i class="ph ph-check-circle"></i> Liberado (${p.funil.perfil})`;
    funilBtn.className = 'btn-launch-app btn-primary-launch';
    funilBtn.href = getSSORedirectUrl('funil');
    funilBtn.target = '_blank';
    funilBtn.innerHTML = '<span>Acessar Funil de Vendas</span> <i class="ph ph-arrow-square-out"></i>';
  } else if (funilBtn) {
    funilBtn.removeAttribute('href');
    funilBtn.removeAttribute('target');
  }

  // 4. Resumo Semanal
  const rsCard = document.getElementById('cardResumoSemanal');
  const rsBadge = document.getElementById('badgeStatusResumoSemanal');
  const rsBtn = document.getElementById('btnOpenResumoSemanal');
  const rsIcon = rsCard?.querySelector('.app-icon-box');
  const rsPermitido = podeAcessarResumoSemanal(currentUser);
  if (rsCard) rsCard.style.display = rsPermitido ? 'flex' : 'none';
  if (rsPermitido && rsCard && rsBadge && rsBtn) {
    rsCard.classList.add('is-em-construcao');
    rsCard.classList.remove('is-locked');
    if (rsIcon) rsIcon.innerHTML = '<i class="ph ph-wrench"></i>';
    rsBadge.className = 'badge-status-app em-construcao';
    rsBadge.innerHTML = '<i class="ph ph-wrench"></i> Em construção';
    rsBtn.className = 'btn-launch-app btn-primary-launch';
    rsBtn.href = '/resumo-semanal';
    rsBtn.removeAttribute('aria-disabled');
    rsBtn.innerHTML = '<span>Abrir Resumo Semanal</span> <i class="ph ph-arrow-right"></i>';
  }

  const algumCardVisivel = [
    mapaPerm,
    npsPerm,
    funilPerm,
    rsPermitido,
    podeAcessarCentralRelatorios(currentUser),
    podeAcessarRanking(currentUser),
    podeAcessarPainelExecutivos(currentUser)
  ].some(Boolean);
  const emptyState = document.getElementById('launcherEmptyState');
  if (emptyState) emptyState.style.display = algumCardVisivel ? 'none' : 'block';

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

// Módulo Gestão de Perfis & Acessos carregado via /assets/js/modules/gestao.js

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
