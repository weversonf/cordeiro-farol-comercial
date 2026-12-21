/**
 * Farol Cordeiro Comercial — Módulo: Gestão de Perfis & Acessos (/gestao)
 */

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
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center; padding:30px; color:var(--text-dimmed);">Nenhum colaborador encontrado para "${termoBusca}".</td></tr>`;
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

    const relItens = isMaster ? [...RELATORIOS_CATALOGO_IDS] : getRelatoriosPermitidos(u);
    const centralItens = relItens.filter(k => RELATORIOS_CENTRAIS_IDS.includes(k));
    const centralLiberado = isMaster || (Boolean(u.permissoes.relatorios && u.permissoes.relatorios.liberado) && centralItens.length > 0);
    const parsedRelPerfil = parsePerfilRelatorios(u.permissoes.relatorios?.perfil).perfil;
    const relPerfil = isMaster ? 'Admin' : (parsedRelPerfil === 'Executivo' ? 'Visualizador' : parsedRelPerfil);
    const relNomes = centralItens.map(k => RELATORIOS_ROTULOS[k] || k).join(', ');
    const relSufixo = (!isMaster && centralLiberado && centralItens.length < RELATORIOS_CENTRAIS_IDS.length)
      ? ` (${centralItens.length}/${RELATORIOS_CENTRAIS_IDS.length})`
      : '';
    const permRelatorios = centralLiberado
      ? `<span class="badge-role-app ativo-relatorios" title="Relatórios liberados: ${relNomes || 'Nenhum'}"><i class="ph ph-check-circle"></i> ${relPerfil}${relSufixo}</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const orcamentosLiberado = isMaster || relItens.includes('orcamentos');
    const permOrcamentos = orcamentosLiberado
      ? `<span class="badge-role-app ativo-resumo"><i class="ph ph-check-circle"></i> Liberado</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const resumoLiberado = isMaster || relItens.includes('resumo-semanal');
    const permResumo = resumoLiberado
      ? `<span class="badge-role-app ativo-resumo"><i class="ph ph-check-circle"></i> Liberado</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const rankingLiberado = isMaster || relItens.includes('ranking');
    const permRanking = rankingLiberado
      ? `<span class="badge-role-app ativo-ranking"><i class="ph ph-check-circle"></i> Liberado</span>`
      : `<span class="badge-role-app bloqueado"><i class="ph ph-x"></i> Bloqueado</span>`;

    const executivosLiberado = isMaster || relItens.includes('executivos');
    const permExecutivos = executivosLiberado
      ? `<span class="badge-role-app ativo-executivos"><i class="ph ph-check-circle"></i> Liberado</span>`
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
      <td data-label="Orçamentos">${permOrcamentos}</td>
      <td data-label="Pesquisa NPS">${permNps}</td>
      <td data-label="Funil Vendas">${permFunil}</td>
      <td data-label="Resumo Semanal">${permResumo}</td>
      <td data-label="Relatórios">${permRelatorios}</td>
      <td data-label="Ranking">${permRanking}</td>
      <td data-label="Painel Executivo">${permExecutivos}</td>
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
  const mapaLiberado = Boolean(document.getElementById('novoPermMapa')?.checked);
  const mapaPerfil = document.getElementById('novoPerfilMapa')?.value || 'Operação';
  const npsLiberado = Boolean(document.getElementById('novoPermNps')?.checked);
  const npsPerfil = document.getElementById('novoPerfilNps')?.value || 'Comercial';
  const funilLiberado = Boolean(document.getElementById('novoPermFunil')?.checked);
  const funilPerfil = document.getElementById('novoPerfilFunil')?.value || 'Comercial';
  const relatoriosCentralLiberado = Boolean(document.getElementById('novoPermRelatorios')?.checked);
  const relatoriosPerfil = document.getElementById('novoPerfilRelatorios')?.value || 'Visualizador';
  const relatoriosCentralItens = relatoriosCentralLiberado
    ? getChecklistRelatorios('novoRelatorioItem').filter(k => RELATORIOS_CENTRAIS_IDS.includes(k))
    : [];
  const orcamentosLiberado = Boolean(document.getElementById('novoPermOrcamentos')?.checked);
  const resumoLiberado = Boolean(document.getElementById('novoPermResumoSemanal')?.checked);
  const rankingLiberado = Boolean(document.getElementById('novoPermRanking')?.checked);
  const executivosLiberado = Boolean(document.getElementById('novoPermExecutivos')?.checked);

  if (relatoriosCentralLiberado && relatoriosCentralItens.length === 0) {
    showToast('Selecione ao menos um relatório para liberar o acesso em Relatórios.', 'warning');
    return;
  }

  const relatoriosItens = Array.from(new Set([
    ...relatoriosCentralItens,
    ...(orcamentosLiberado ? ['orcamentos'] : []),
    ...(resumoLiberado ? ['resumo-semanal'] : []),
    ...(rankingLiberado ? ['ranking'] : []),
    ...(executivosLiberado ? ['executivos'] : [])
  ]));
  const relatoriosLiberado = relatoriosItens.length > 0;
  const perfilRelatoriosEfetivo = relatoriosCentralLiberado
    ? relatoriosPerfil
    : (executivosLiberado && relatoriosItens.length === 1 ? 'Executivo' : 'Visualizador');

  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<i class="ph ph-spinner-gap animate-spin"></i> <span>Cadastrando no Auth & Farol...</span>';
  }

  try {
    const relatoriosPerfilDb = relatoriosLiberado
      ? serializePerfilRelatorios(perfilRelatoriosEfetivo, relatoriosItens)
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
          perfil: relatoriosLiberado ? perfilRelatoriosEfetivo : 'Sem Acesso',
          itens: relatoriosItens
        }
      }
    };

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

  // Relatórios, Resumo Semanal, Ranking & Painel Executivo
  const isMasterRow = isAdminMaster(u.email);
  const relLiberadoGlobal = isMasterRow || Boolean(u.permissoes.relatorios && u.permissoes.relatorios.liberado);
  const itensPermitidos = isMasterRow
    ? [...RELATORIOS_CATALOGO_IDS]
    : (relLiberadoGlobal ? getRelatoriosPermitidos(u) : []);
  const centralItens = itensPermitidos.filter(k => RELATORIOS_CENTRAIS_IDS.includes(k));
  const hasCentral = isMasterRow || centralItens.length > 0;

  const relEl = document.getElementById('editPermRelatorios');
  if (relEl) {
    relEl.checked = hasCentral;
    relEl.disabled = isMasterRow;
    const cardRel = document.getElementById('cardEditRelatorios');
    if (cardRel) cardRel.className = relEl.checked ? 'app-permission-card ativo' : 'app-permission-card inativo';
    const selRel = document.getElementById('editPerfilRelatorios');
    const parsedPerfil = isMasterRow ? 'Admin' : parsePerfilRelatorios(u.permissoes.relatorios?.perfil).perfil;
    const selectPerfil = parsedPerfil === 'Executivo' || parsedPerfil === 'Sem Acesso' ? 'Visualizador' : parsedPerfil;
    if (selRel) {
      selRel.value = selectPerfil;
      selRel.disabled = !relEl.checked || isMasterRow;
    }
    const chkEditList = document.getElementById('editRelatoriosChecklist');
    if (chkEditList) {
      chkEditList.style.display = relEl.checked ? 'block' : 'none';
    }
    setChecklistRelatorios('editRelatorioItem', centralItens, relEl.checked && !isMasterRow);
  }

  const bindToggleCard = (switchId, cardId, checked) => {
    const sw = document.getElementById(switchId);
    const card = document.getElementById(cardId);
    if (sw) {
      sw.checked = isMasterRow || checked;
      sw.disabled = isMasterRow;
    }
    if (card) {
      card.className = (isMasterRow || checked) ? 'app-permission-card ativo' : 'app-permission-card inativo';
    }
  };

  bindToggleCard('editPermOrcamentos', 'cardEditOrcamentos', itensPermitidos.includes('orcamentos'));
  bindToggleCard('editPermResumoSemanal', 'cardEditResumoSemanal', itensPermitidos.includes('resumo-semanal'));
  bindToggleCard('editPermRanking', 'cardEditRanking', itensPermitidos.includes('ranking'));
  bindToggleCard('editPermExecutivos', 'cardEditExecutivos', itensPermitidos.includes('executivos'));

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
    const relatoriosCentralLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermRelatorios')?.checked);
    const relatoriosPerfil = isMasterTarget ? 'Admin' : (document.getElementById('editPerfilRelatorios')?.value || 'Visualizador');
    const relatoriosCentralItens = isMasterTarget
      ? [...RELATORIOS_CENTRAIS_IDS]
      : (relatoriosCentralLiberado ? getChecklistRelatorios('editRelatorioItem').filter(k => RELATORIOS_CENTRAIS_IDS.includes(k)) : []);

    if (!isMasterTarget && relatoriosCentralLiberado && relatoriosCentralItens.length === 0) {
      showToast('Selecione ao menos um relatório para liberar o acesso em Relatórios.', 'warning');
      return;
    }

    const orcamentosLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermOrcamentos')?.checked);
    const resumoLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermResumoSemanal')?.checked);
    const rankingLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermRanking')?.checked);
    const executivosLiberado = isMasterTarget ? true : Boolean(document.getElementById('editPermExecutivos')?.checked);

    const relatoriosItens = isMasterTarget
      ? [...RELATORIOS_CATALOGO_IDS]
      : Array.from(new Set([
          ...relatoriosCentralItens,
          ...(orcamentosLiberado ? ['orcamentos'] : []),
          ...(resumoLiberado ? ['resumo-semanal'] : []),
          ...(rankingLiberado ? ['ranking'] : []),
          ...(executivosLiberado ? ['executivos'] : [])
        ]));

    const relatoriosLiberado = isMasterTarget ? true : relatoriosItens.length > 0;
    const perfilRelatoriosEfetivo = isMasterTarget
      ? 'Admin'
      : (relatoriosCentralLiberado
          ? relatoriosPerfil
          : (executivosLiberado && relatoriosItens.length === 1 ? 'Executivo' : 'Visualizador'));

    const relatoriosPerfilDb = isMasterTarget
      ? 'Admin'
      : (relatoriosLiberado ? serializePerfilRelatorios(perfilRelatoriosEfetivo, relatoriosItens) : 'Sem Acesso');

    u.permissoes = {
      mapa: { liberado: mapaLiberado, perfil: mapaLiberado ? mapaPerfil : 'Sem Acesso' },
      nps: { liberado: npsLiberado, perfil: npsLiberado ? npsPerfil : 'Sem Acesso' },
      funil: { liberado: funilLiberado, perfil: funilLiberado ? funilPerfil : 'Sem Acesso' },
      relatorios: {
        liberado: relatoriosLiberado,
        perfil: relatoriosLiberado ? perfilRelatoriosEfetivo : 'Sem Acesso',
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

