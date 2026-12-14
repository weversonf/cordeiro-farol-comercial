/**
 * Farol Cordeiro Comercial — Módulo: Gestão de Contratos Ativos (180 dias)
 */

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

// Módulo Contratos Ativos · Valores & Tipos carregado via /assets/js/modules/contratos-tipos.js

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

