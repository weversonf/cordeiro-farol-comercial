/**
 * Farol Cordeiro Comercial — Módulo: Contratos Ativos · Valores & Tipos
 * Depende de helpers globais de portal.js (contratosPayload, formatarMoeda, escaparHtml, etc.).
 */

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
