/* ==========================================================================
   FAROL CORDEIRO COMERCIAL — CENTRAL BACKOFFICE (PROPOSTAS, RAIO-X & AS)
   Consome GET/POST /api/backoffice autenticados via FarolReportsCore.
   ========================================================================== */

(function initFarolBackoffice() {
  const core = () => window.FarolReportsCore;

  let boPayload = null;
  let boLoadedOnce = false;
  let boControlsBound = false;

  const state = {
    tab: 'fila',
    pill: 'all',
    search: '',
    exec: '',
    unit: '',
    status: '',
    stage: '',
    posSearch: '',
    posPendencia: '',
    selectedDealId: null
  };

  function esc(val) {
    return core()?.escaparHtml ? core().escaparHtml(val) : String(val ?? '');
  }

  function fmtMoeda(val) {
    return core()?.formatarMoedaCompleta ? core().formatarMoedaCompleta(val) : `R$ ${Number(val || 0).toLocaleString('pt-BR')}`;
  }

  function fmtData(iso) {
    return core()?.formatarDataBr ? core().formatarDataBr(iso) : (iso || '—');
  }

  function bitrixDealUrl(id) {
    return `https://grupocordeiro.bitrix24.com.br/crm/deal/details/${encodeURIComponent(String(id))}/`;
  }

  function getAllDeals() {
    if (!boPayload) return [];
    return [...(boPayload.filaPropostas || []), ...(boPayload.posFechamento || [])];
  }

  function getTempoBadge(hours) {
    if (hours > 48) return `<span class="bo-badge danger"><i class="ph ph-fire"></i> ${hours}h sem atualização</span>`;
    if (hours >= 24) return `<span class="bo-badge warn"><i class="ph ph-clock"></i> ${hours}h sem atualização</span>`;
    return `<span class="bo-badge ok"><i class="ph ph-check"></i> ${hours}h sem atualização</span>`;
  }

  function getInicioResumo(sop) {
    if (!sop?.startDate) {
      return `<div style="font-size:11px; color:#b45309; margin-top:4px;">Início previsto: não informado</div>`;
    }
    return `<div style="font-size:11px; color:var(--ink-dimmed); margin-top:4px;">Início previsto: <strong>${esc(fmtData(sop.startDate))}</strong></div>`;
  }

  function matchesFila(d) {
    if (state.exec && d.exec !== state.exec) return false;
    if (state.unit && d.unit !== state.unit) return false;
    if (state.status && d.statusBackoffice !== state.status) return false;
    if (state.stage && d.stage !== state.stage) return false;

    if (state.pill === 'karine' && !d.temTarefaKarine) return false;
    if (state.pill === 'parado' && d.hoursInQueue <= 48) return false;
    if (state.pill === 'protheus' && d.protheus.saldoVencido <= 0) return false;
    if (state.pill === 'nps' && d.nps.classificacao !== 'Detrator') return false;
    if (state.pill === 'sop' && d.sop.hasDates && d.sop.hasValue && d.sop.hasProducts) return false;

    if (state.search) {
      const q = state.search.toLowerCase();
      const hay = `${d.id} ${d.title} ${d.company} ${d.cnpj} ${d.exec} ${d.unit} ${(d.sop.products || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function matchesPos(d) {
    const pos = d.posControle || {};
    if (state.posPendencia === 'sem_as' && (pos.numeroAsUmov || pos.asUmovAbertaEm)) return false;
    if (state.posPendencia === 'sem_protheus' && (pos.contratoProtheus || pos.protheusCadastradoEm)) return false;
    if (state.posPendencia === 'sem_folha' && pos.folhaRostoEm) return false;
    if (state.posPendencia === 'sem_assinatura' && pos.contratoAssinadoEm) return false;
    if (state.posPendencia === 'atraso_origem' && !(pos.atrasoOrigemDias !== null && pos.atrasoOrigemDias < 0)) return false;

    if (state.posSearch) {
      const q = state.posSearch.toLowerCase();
      const hay = `${d.id} ${d.title} ${d.company} ${d.cnpj} ${d.exec} ${pos.contratoProtheus || ''} ${pos.numeroAsUmov || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderFila() {
    const tbody = document.getElementById('boFilaTbody');
    if (!tbody || !boPayload) return;

    const allFila = boPayload.filaPropostas || [];
    const filtered = allFila.filter(matchesFila);

    document.getElementById('boCountTabFila').textContent = String(allFila.length);
    document.getElementById('boKpiFilaTotal').textContent = String(filtered.length);
    document.getElementById('boKpiFilaValor').textContent = `Valor estimado: ${fmtMoeda(filtered.reduce((acc, x) => acc + Number(x.value || 0), 0))}`;
    document.getElementById('boKpiParado48h').textContent = String(filtered.filter(d => d.hoursInQueue > 48).length);
    document.getElementById('boKpiAlertas').textContent = String(filtered.filter(d => d.protheus.saldoVencido > 0 || d.nps.classificacao === 'Detrator').length);
    document.getElementById('boKpiSopIncompleto').textContent = String(filtered.filter(d => !d.sop.hasDates || !d.sop.hasValue || !d.sop.hasProducts).length);

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:32px; color:var(--ink-dimmed);">Nenhuma proposta encontrada com os filtros atuais.</td></tr>`;
      return;
    }

    const statuses = ['Na fila', 'Em orçamento / minuta', 'Aguardando Executivo', 'Aguardando Financeiro', 'Pronta p/ envio', 'Concluída'];

    tbody.innerHTML = filtered.slice(0, 200).map(d => {
      const govBadges = [];
      if (!d.sop.hasDates) govBadges.push(`<span class="bo-badge warn"><i class="ph ph-calendar-x"></i> Sem Data S&amp;OP</span>`);
      if (!d.sop.hasValue) govBadges.push(`<span class="bo-badge warn"><i class="ph ph-currency-circle-dollar"></i> Valor R$ 0</span>`);
      if (!d.sop.hasProducts) govBadges.push(`<span class="bo-badge warn"><i class="ph ph-crane"></i> Sem Produto</span>`);
      if (d.sop.hasDates && d.sop.hasValue && d.sop.hasProducts) {
        govBadges.push(`<span class="bo-badge ok"><i class="ph ph-check-circle"></i> S&amp;OP OK</span>`);
      }

      const protheusLabel = d.protheus.saldoVencido > 0
        ? `Vencido ${fmtMoeda(d.protheus.saldoVencido)} (${d.protheus.maxAtrasoDias}d)`
        : d.protheus.status;

      const npsBadge = d.nps.nota !== null
        ? `<span class="bo-badge ${esc(d.nps.badgeType)}"><i class="ph ph-smiley"></i> NPS ${Number(d.nps.nota).toFixed(1)} (${esc(d.nps.classificacao)})</span>`
        : `<span class="bo-badge neutral">Sem NPS</span>`;

      const contratoBadge = (d.protheus.contratosAtivosQtd > 0)
        ? `<span class="bo-badge info"><i class="ph ph-file-text"></i> ${esc(d.protheus.contratoPrincipal)}</span>`
        : '';

      const tarefaBadge = d.temTarefaKarine
        ? `<span class="bo-badge info" title="${esc(d.tarefaKarineAssunto || '')}"><i class="ph ph-user-check"></i> Tarefa #5317</span>`
        : '';

      return `
        <tr data-bo-deal="${d.id}" class="${state.selectedDealId === d.id ? 'is-selected' : ''}">
          <td>
            <div class="bo-deal-id">#${d.id} · ${esc(d.unit)}</div>
            <div class="bo-deal-title" data-bo-open="${d.id}">${esc(d.title)}</div>
            <div class="bo-deal-company">
              <strong>${esc(d.company)}</strong>
              ${d.cnpjFormatted ? `<span>· ${esc(d.cnpjFormatted)}</span>` : ''}
            </div>
          </td>
          <td>
            <div style="font-weight:700;">${esc(d.exec)}</div>
            <div style="font-size:11px; color:var(--ink-soft);">${esc(d.stage)}</div>
            <div style="font-size:11px; margin-top:2px;">${d.value > 0 ? esc(fmtMoeda(d.value)) : 'Sem valor estimado'}</div>
          </td>
          <td>
            ${getTempoBadge(d.hoursInQueue)}
            ${getInicioResumo(d.sop)}
          </td>
          <td>
            <div class="bo-signals-wrap">
              ${tarefaBadge}
              <span class="bo-badge ${esc(d.protheus.badgeType)}"><i class="ph ph-bank"></i> ${esc(protheusLabel)}</span>
              ${npsBadge}
              ${govBadges.join('')}
              ${contratoBadge}
            </div>
          </td>
          <td>
            <select class="bo-status-select" data-bo-status-id="${d.id}" aria-label="Triagem Backoffice card #${d.id}">
              ${statuses.map(s => `<option value="${esc(s)}" ${s === d.statusBackoffice ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
            <div class="bo-note-preview" title="${esc(d.notaTriagem)}">${esc(d.notaTriagem || 'Sem nota de triagem')}</div>
          </td>
          <td>
            <div class="bo-row-actions">
              <button type="button" class="bo-btn-row primary" data-bo-open="${d.id}">
                <i class="ph ph-magnifying-glass-plus"></i> Raio-X
              </button>
              <a href="${bitrixDealUrl(d.id)}" target="_blank" rel="noopener noreferrer" class="bo-btn-row" title="Abrir card no Bitrix24">
                <i class="ph ph-arrow-square-out"></i>
              </a>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderPos() {
    const tbody = document.getElementById('boPosTbody');
    if (!tbody || !boPayload) return;

    const allPos = boPayload.posFechamento || [];
    const filtered = allPos.filter(matchesPos);

    document.getElementById('boCountTabPos').textContent = String(allPos.length);
    document.getElementById('boPosKpiTotal').textContent = String(allPos.length);
    document.getElementById('boPosKpiSemAs').textContent = String(allPos.filter(d => !d.posControle?.numeroAsUmov && !d.posControle?.asUmovAbertaEm).length);
    document.getElementById('boPosKpiSla').textContent = String(allPos.filter(d => {
      const p = d.posControle || {};
      const falta = !p.numeroAsUmov || (!p.protheusCadastradoEm && !p.contratoProtheus);
      return falta && (p.diasUteisDesdeGanho ?? 0) > 2;
    }).length);
    document.getElementById('boPosKpiEficiencia').textContent = `${Number(boPayload.resumo?.eficienciaAdmMedia || 0).toFixed(1).replace('.', ',')}%`;

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--ink-dimmed);">Nenhum negócio em pós-fechamento encontrado.</td></tr>`;
      return;
    }

    const atestadoOpts = [
      { v: 'pendente', l: 'Pendente' },
      { v: 'solicitado', l: 'Solicitado' },
      { v: 'recebido', l: 'Recebido' },
      { v: 'nao_aplicavel', l: 'N/A' }
    ];

    tbody.innerHTML = filtered.slice(0, 150).map(d => {
      const p = d.posControle || {};
      const diasUteis = p.diasUteisDesdeGanho ?? 0;
      const atrasoSla = (!p.numeroAsUmov || !p.contratoProtheus) && diasUteis > 2;
      const atrasoOrigemBadge = (p.atrasoOrigemDias !== null && p.atrasoOrigemDias < 0)
        ? `<span class="bo-badge danger" title="Data prevista início já era anterior à data de ganho"><i class="ph ph-warning"></i> Atraso origem (${p.atrasoOrigemDias}d)</span>`
        : '';

      return `
        <tr>
          <td>
            <div class="bo-deal-id">#${d.id} · ${esc(d.unit)}</div>
            <div class="bo-deal-title" data-bo-open="${d.id}">${esc(d.title)}</div>
            <div class="bo-deal-company"><strong>${esc(d.company)}</strong> · ${esc(d.exec)}</div>
          </td>
          <td>
            <span class="bo-badge info">${esc(d.stage)}</span>
            <div style="font-size:11px; color:var(--ink-dimmed); margin-top:4px;">
              Ganho/Etapa: <strong>${esc(fmtData(p.ganhoEm))}</strong> (${diasUteis}d úteis)
            </div>
            ${getInicioResumo(d.sop)}
            <div style="margin-top:4px;">${atrasoOrigemBadge} ${atrasoSla ? '<span class="bo-badge danger">SLA &gt; 2d úteis</span>' : ''}</div>
          </td>
          <td>
            <div class="bo-pos-check-stack">
              <label class="bo-pos-check-label">
                <input type="checkbox" data-bo-pos-toggle="contrato_assinado_em" data-deal-id="${d.id}" ${p.contratoAssinadoEm ? 'checked' : ''}>
                <span>Contrato Assinado</span>
              </label>
              <label class="bo-pos-check-label">
                <input type="checkbox" data-bo-pos-toggle="folha_rosto_em" data-deal-id="${d.id}" ${p.folhaRostoEm ? 'checked' : ''}>
                <span>Folha de Rosto</span>
              </label>
            </div>
          </td>
          <td>
            <div class="bo-inline-group">
              <input type="text" class="bo-inline-input" placeholder="Nº Contrato" value="${esc(p.contratoProtheus || '')}" data-bo-pos-input="contrato_protheus" data-deal-id="${d.id}">
              <button type="button" class="bo-btn-row" data-bo-pos-save="protheus" data-deal-id="${d.id}" title="Salvar contrato Protheus">OK</button>
            </div>
            <div style="font-size:10px; color:var(--ink-dimmed); margin-top:4px;">
              ${p.protheusAutoDetectado ? '<span class="bo-badge ok">Auto DW</span>' : (p.protheusCadastradoEm ? `Em ${esc(fmtData(p.protheusCadastradoEm))}` : 'Pendente Protheus')}
            </div>
          </td>
          <td>
            <div class="bo-inline-group">
              <input type="text" class="bo-inline-input" placeholder="Nº AS uMov" value="${esc(p.numeroAsUmov || '')}" data-bo-pos-input="numero_as_umov" data-deal-id="${d.id}">
              <button type="button" class="bo-btn-row" data-bo-pos-save="as" data-deal-id="${d.id}" title="Registrar abertura de AS no uMov.me">OK</button>
            </div>
            <div style="font-size:10px; color:var(--ink-dimmed); margin-top:4px;">
              ${p.asUmovAbertaEm ? `Aberta em ${esc(fmtData(p.asUmovAbertaEm))}` : 'Sem AS registrada'}
            </div>
          </td>
          <td>
            <select class="bo-status-select" style="max-width:120px;" data-bo-pos-select="atestado_status" data-deal-id="${d.id}">
              ${atestadoOpts.map(o => `<option value="${o.v}" ${o.v === p.atestadoStatus ? 'selected' : ''}>${o.l}</option>`).join('')}
            </select>
          </td>
          <td>
            <div class="bo-row-actions">
              <button type="button" class="bo-btn-row primary" data-bo-open="${d.id}">Raio-X</button>
              <a href="${bitrixDealUrl(d.id)}" target="_blank" rel="noopener noreferrer" class="bo-btn-row" title="Abrir no Bitrix24">
                <i class="ph ph-arrow-square-out"></i>
              </a>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderEficiencia() {
    const marcosWrap = document.getElementById('boMarcosStats');
    const gargalosWrap = document.getElementById('boGargalosStats');
    if (!marcosWrap || !gargalosWrap || !boPayload) return;

    const pos = boPayload.posFechamento || [];
    const totalPos = pos.length || 1;
    const pct = (n) => Math.round((n / totalPos) * 100);

    const marcos = [
      { label: '1. Contrato Assinado', count: pos.filter(d => d.posControle?.contratoAssinadoEm).length, color: 'var(--blue)' },
      { label: '2. Folha de Rosto', count: pos.filter(d => d.posControle?.folhaRostoEm).length, color: 'var(--blue)' },
      { label: '3. Contrato no Protheus', count: pos.filter(d => d.posControle?.contratoProtheus || d.posControle?.protheusCadastradoEm).length, color: 'var(--green)' },
      { label: '4. AS no uMov.me', count: pos.filter(d => d.posControle?.numeroAsUmov || d.posControle?.asUmovAbertaEm).length, color: 'var(--gold)' },
      { label: '5. Atestado Recebido', count: pos.filter(d => d.posControle?.atestadoStatus === 'recebido').length, color: 'var(--green)' }
    ];

    marcosWrap.innerHTML = marcos.map(m => {
      const p = pos.length ? pct(m.count) : 0;
      return `
        <div class="bo-bar-row">
          <strong>${esc(m.label)}</strong>
          <div class="bo-bar-track"><div class="bo-bar-fill" style="width:${p}%; background:${m.color};"></div></div>
          <span><strong>${p}%</strong> (${m.count}/${pos.length})</span>
        </div>
      `;
    }).join('');

    const fila = boPayload.filaPropostas || [];
    const gargalos = [
      { label: 'Sem Datas S&OP', count: fila.filter(d => !d.sop.hasDates).length, color: 'var(--gold)' },
      { label: 'Valor Zerado (R$ 0)', count: fila.filter(d => !d.sop.hasValue).length, color: 'var(--gold)' },
      { label: 'Sem Equipamento no Card', count: fila.filter(d => !d.sop.hasProducts).length, color: 'var(--blue)' },
      { label: 'Protheus c/ Vencidos', count: fila.filter(d => d.protheus.saldoVencido > 0).length, color: 'var(--red)' },
      { label: 'Cliente NPS Detrator', count: fila.filter(d => d.nps.classificacao === 'Detrator').length, color: 'var(--red)' }
    ];
    const maxG = Math.max(1, ...gargalos.map(g => g.count));

    gargalosWrap.innerHTML = gargalos.map(g => `
      <div class="bo-bar-row">
        <span>${esc(g.label)}</span>
        <div class="bo-bar-track"><div class="bo-bar-fill" style="width:${Math.round((g.count / maxG) * 100)}%; background:${g.color};"></div></div>
        <span><strong>${g.count}</strong> cards</span>
      </div>
    `).join('');
  }

  function populateFilters() {
    const all = boPayload?.filaPropostas || [];
    const execs = [...new Set(all.map(d => d.exec).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const units = [...new Set(all.map(d => d.unit).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const stageMap = new Map();
    for (const d of all) {
      if (!d.stage) continue;
      const prev = stageMap.get(d.stage);
      const sortVal = Number.isFinite(d.stageSort) ? d.stageSort : 999;
      if (!prev || sortVal < prev.sort) {
        stageMap.set(d.stage, { stage: d.stage, sort: sortVal });
      }
    }
    const stages = Array.from(stageMap.values())
      .sort((a, b) => a.sort - b.sort || a.stage.localeCompare(b.stage, 'pt-BR'))
      .map(x => x.stage);

    core().preencherSelectFiltro('boFilterExec', execs, 'Todos os Executivos');
    core().preencherSelectFiltro('boFilterUnit', units, 'Todas as Unidades');
    core().preencherSelectFiltro('boFilterStage', stages, 'Todas Colunas do Kanban');
  }

  function openDrawer(dealId) {
    const d = getAllDeals().find(x => Number(x.id) === Number(dealId));
    if (!d) return;
    state.selectedDealId = d.id;
    renderFila();

    document.getElementById('boDrawerEyebrow').textContent = `Card Bitrix #${d.id} · ${d.unit} · ${d.exec}`;
    document.getElementById('boDrawerTitle').textContent = `${d.company} — ${d.title}`;

    const statuses = ['Na fila', 'Em orçamento / minuta', 'Aguardando Executivo', 'Aguardando Financeiro', 'Pronta p/ envio', 'Concluída'];

    document.getElementById('boDrawerBody').innerHTML = `
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <a href="${bitrixDealUrl(d.id)}" target="_blank" rel="noopener noreferrer" class="bo-btn-row primary" style="height:36px;">
          <i class="ph ph-arrow-square-out"></i> Abrir Card #${d.id} no Bitrix24
        </a>
        <span class="bo-btn-row" style="height:36px; cursor:default;">
          <i class="ph ph-file-doc"></i> Modelo sugerido: ${esc(d.sop.templateSuggested)}
        </span>
      </div>

      <div class="bo-drawer-card">
        <div class="bo-drawer-card-title">
          <span><i class="ph ph-bank"></i> Saúde Financeira · Protheus (SE1010 &amp; SD2)</span>
          <span class="bo-badge ${esc(d.protheus.badgeType)}">${esc(d.protheus.status)}</span>
        </div>
        <div class="bo-kv-grid">
          <div class="bo-kv-item"><small>Títulos Vencidos</small><strong style="color:${d.protheus.saldoVencido > 0 ? 'var(--red)' : 'var(--green)'};">${esc(fmtMoeda(d.protheus.saldoVencido))}</strong></div>
          <div class="bo-kv-item"><small>Maior Atraso</small><strong>${d.protheus.maxAtrasoDias > 0 ? `${d.protheus.maxAtrasoDias} dias (${d.protheus.qtdTitulosVencidos} tít.)` : '0 dias'}</strong></div>
          <div class="bo-kv-item"><small>Faturado 12 meses</small><strong>${esc(fmtMoeda(d.protheus.faturamento12m))}</strong></div>
          <div class="bo-kv-item"><small>Última NF Emitida</small><strong>${esc(fmtData(d.protheus.ultimaNf))}</strong></div>
        </div>
        <div style="margin-top:10px; font-size:12px;">
          <strong>Contrato / Vínculo:</strong> ${esc(d.protheus.contratoPrincipal)}
        </div>
      </div>

      <div class="bo-drawer-card">
        <div class="bo-drawer-card-title">
          <span><i class="ph ph-smiley"></i> Termômetro de Relacionamento · Pesquisa NPS</span>
          <span class="bo-badge ${esc(d.nps.badgeType)}">${d.nps.nota !== null ? `Nota ${Number(d.nps.nota).toFixed(1)} · ${esc(d.nps.classificacao)}` : 'Sem resposta'}</span>
        </div>
        <div style="font-size:12px; color:var(--ink-soft);">
          <strong>Pesquisa (${esc(d.nps.mes)}):</strong> ${esc(d.nps.feedback)}
        </div>
      </div>

      <div class="bo-drawer-card">
        <div class="bo-drawer-card-title">
          <span><i class="ph ph-crane"></i> Governança Bitrix &amp; S&amp;OP</span>
          <span class="bo-badge info">${esc(d.stage)}</span>
        </div>
        <div class="bo-check-item">
          <span>Valor estimado no Card</span>
          ${d.sop.hasValue ? `<span class="bo-badge ok">${esc(fmtMoeda(d.value))}</span>` : `<span class="bo-badge danger">Zerado / Pendente</span>`}
        </div>
        <div class="bo-check-item">
          <span>Datas Previstas Início / Fim (S&amp;OP)</span>
          ${d.sop.hasDates ? `<span class="bo-badge ok">${esc(fmtData(d.sop.startDate))} → ${esc(fmtData(d.sop.endDate))}</span>` : `<span class="bo-badge danger">Incompleto</span>`}
        </div>
        <div class="bo-check-item">
          <span>Equipamentos vinculados (${(d.sop.products || []).length})</span>
          ${d.sop.hasProducts ? `<span class="bo-badge ok">OK</span>` : `<span class="bo-badge danger">Sem produto</span>`}
        </div>
        ${(d.sop.products || []).length ? `<div style="font-size:11px; color:var(--ink-soft); margin-top:6px;"><strong>Itens:</strong> ${esc(d.sop.products.join(' · '))}</div>` : ''}
      </div>

      <div class="bo-drawer-card">
        <div class="bo-drawer-card-title">
          <span><i class="ph ph-note-pencil"></i> Triagem &amp; Nota Backoffice</span>
        </div>
        <label for="boDrawerStatus" style="font-size:11px; font-weight:700; color:var(--ink-soft);">Status na fila</label>
        <select id="boDrawerStatus" class="bo-status-select" style="max-width:100%; margin-top:4px;">
          ${statuses.map(s => `<option value="${esc(s)}" ${s === d.statusBackoffice ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
        <textarea id="boDrawerNote" class="bo-drawer-textarea" placeholder="Registrar pendência rápida (ex: falta peso da peça, aguardando financeiro)...">${esc(d.notaTriagem)}</textarea>
        <div style="margin-top:8px; display:flex; justify-content:flex-end;">
          <button type="button" id="boDrawerSaveBtn" class="bo-btn-row primary" style="height:34px;">
            <i class="ph ph-floppy-disk"></i> Salvar triagem
          </button>
        </div>
      </div>
    `;

    document.getElementById('boDrawerSaveBtn')?.addEventListener('click', async () => {
      const statusTriagem = document.getElementById('boDrawerStatus')?.value;
      const notaTriagem = document.getElementById('boDrawerNote')?.value || '';
      await saveBackofficePatch(d.id, {
        cnpj: d.cnpj,
        status_triagem: statusTriagem,
        nota_triagem: notaTriagem
      });
    });

    document.getElementById('boDrawerBackdrop').classList.add('open');
  }

  function closeDrawer() {
    document.getElementById('boDrawerBackdrop')?.classList.remove('open');
  }

  async function saveBackofficePatch(dealId, patch) {
    const deal = getAllDeals().find(x => Number(x.id) === Number(dealId));
    try {
      const resp = await core().enviarRelatorioAutenticado('/api/backoffice', {
        deal_id: Number(dealId),
        cnpj: deal?.cnpj || '',
        ...patch
      });
      const rec = resp.record || {};
      if (deal) {
        if (rec.status_triagem !== undefined) deal.statusBackoffice = rec.status_triagem;
        if (rec.nota_triagem !== undefined) deal.notaTriagem = rec.nota_triagem || '';
        if (rec.contrato_assinado_em !== undefined) deal.posControle.contratoAssinadoEm = rec.contrato_assinado_em;
        if (rec.folha_rosto_em !== undefined) deal.posControle.folhaRostoEm = rec.folha_rosto_em;
        if (rec.contrato_protheus !== undefined) deal.posControle.contratoProtheus = rec.contrato_protheus || '';
        if (rec.protheus_cadastrado_em !== undefined) deal.posControle.protheusCadastradoEm = rec.protheus_cadastrado_em;
        if (rec.numero_as_umov !== undefined) deal.posControle.numeroAsUmov = rec.numero_as_umov || '';
        if (rec.as_umov_aberta_em !== undefined) deal.posControle.asUmovAbertaEm = rec.as_umov_aberta_em;
        if (rec.atestado_status !== undefined) deal.posControle.atestadoStatus = rec.atestado_status;
      }
      renderFila();
      renderPos();
      renderEficiencia();
      core().showToast(`Controle do card #${dealId} salvo.`, 'success');
    } catch (err) {
      core().showToast(err.message || 'Não foi possível salvar no Backoffice.', 'warning');
    }
  }

  function exportXlsx() {
    if (!boPayload || !window.XLSX) {
      core()?.showToast?.('Aguarde carregar os dados para exportar.', 'warning');
      return;
    }
    const rowsFila = (boPayload.filaPropostas || []).filter(matchesFila).map(d => ({
      'Card Bitrix': d.id,
      'Título': d.title,
      'Empresa': d.company,
      'CNPJ': d.cnpjFormatted || '',
      'Unidade': d.unit,
      'Executivo': d.exec,
      'Etapa Bitrix': d.stage,
      'Valor (R$)': d.value,
      'Horas s/ Atualização': d.hoursInQueue,
      'Início Previsto': d.sop.startDate || '',
      'Protheus Vencido (R$)': d.protheus.saldoVencido,
      'NPS Nota': d.nps.nota ?? '',
      'NPS Classificação': d.nps.classificacao,
      'S&OP Completo': (d.sop.hasDates && d.sop.hasValue && d.sop.hasProducts) ? 'Sim' : 'Pendente',
      'Status Backoffice': d.statusBackoffice,
      'Nota Triagem': d.notaTriagem
    }));

    const rowsPos = (boPayload.posFechamento || []).filter(matchesPos).map(d => ({
      'Card Bitrix': d.id,
      'Empresa': d.company,
      'Executivo': d.exec,
      'Etapa Bitrix': d.stage,
      'Ganho / Entrada': d.posControle?.ganhoEm || '',
      'Dias Úteis': d.posControle?.diasUteisDesdeGanho ?? '',
      'Contrato Assinado': d.posControle?.contratoAssinadoEm ? 'Sim' : 'Não',
      'Folha de Rosto': d.posControle?.folhaRostoEm ? 'Sim' : 'Não',
      'Contrato Protheus': d.posControle?.contratoProtheus || '',
      'AS uMov.me': d.posControle?.numeroAsUmov || '',
      'Atestado': d.posControle?.atestadoStatus || 'pendente'
    }));

    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(rowsFila), 'Fila Propostas');
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(rowsPos), 'Pos-Fechamento e AS');
    const hoje = new Date().toISOString().slice(0, 10);
    window.XLSX.writeFile(wb, `Farol_Backoffice_${hoje}.xlsx`);
    core()?.showToast?.('Planilha exportada com sucesso.', 'success');
  }

  function bindControls() {
    if (boControlsBound) return;
    boControlsBound = true;

    document.getElementById('btnAtualizarBackoffice')?.addEventListener('click', () => loadBackoffice(true));
    document.getElementById('btnExportarBackofficeXlsx')?.addEventListener('click', exportXlsx);

    document.querySelectorAll('[data-bo-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.boTab;
        document.querySelectorAll('[data-bo-tab]').forEach(b => {
          const active = b.dataset.boTab === state.tab;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        document.getElementById('boPaneFila').style.display = state.tab === 'fila' ? 'block' : 'none';
        document.getElementById('boPanePos').style.display = state.tab === 'pos' ? 'block' : 'none';
        document.getElementById('boPaneEficiencia').style.display = state.tab === 'eficiencia' ? 'block' : 'none';
      });
    });

    document.querySelectorAll('#boQuickPills [data-bo-pill]').forEach(pill => {
      pill.addEventListener('click', () => {
        state.pill = pill.dataset.boPill;
        document.querySelectorAll('#boQuickPills [data-bo-pill]').forEach(p => p.classList.toggle('active', p === pill));
        renderFila();
      });
    });

    document.getElementById('boSearchInput')?.addEventListener('input', e => {
      state.search = e.target.value.trim();
      renderFila();
    });
    document.getElementById('boFilterExec')?.addEventListener('change', e => {
      state.exec = e.target.value;
      renderFila();
    });
    document.getElementById('boFilterUnit')?.addEventListener('change', e => {
      state.unit = e.target.value;
      renderFila();
    });
    document.getElementById('boFilterStatus')?.addEventListener('change', e => {
      state.status = e.target.value;
      renderFila();
    });
    document.getElementById('boFilterStage')?.addEventListener('change', e => {
      state.stage = e.target.value;
      renderFila();
    });

    document.getElementById('boPosSearchInput')?.addEventListener('input', e => {
      state.posSearch = e.target.value.trim();
      renderPos();
    });
    document.getElementById('boPosFilterPendencia')?.addEventListener('change', e => {
      state.posPendencia = e.target.value;
      renderPos();
    });

    const container = document.getElementById('relatorioBackoffice');
    container?.addEventListener('click', e => {
      const openBtn = e.target.closest('[data-bo-open]');
      if (openBtn) {
        openDrawer(Number(openBtn.dataset.boOpen));
        return;
      }

      const savePosBtn = e.target.closest('[data-bo-pos-save]');
      if (savePosBtn) {
        const dealId = Number(savePosBtn.dataset.dealId);
        const mode = savePosBtn.dataset.boPosSave;
        const nowIso = new Date().toISOString();
        if (mode === 'protheus') {
          const inp = container.querySelector(`[data-bo-pos-input="contrato_protheus"][data-deal-id="${dealId}"]`);
          const val = String(inp?.value || '').trim();
          saveBackofficePatch(dealId, {
            contrato_protheus: val,
            protheus_cadastrado_em: val ? nowIso : null
          });
        } else if (mode === 'as') {
          const inp = container.querySelector(`[data-bo-pos-input="numero_as_umov"][data-deal-id="${dealId}"]`);
          const val = String(inp?.value || '').trim();
          saveBackofficePatch(dealId, {
            numero_as_umov: val,
            as_umov_aberta_em: val ? nowIso : null
          });
        }
      }
    });

    container?.addEventListener('change', e => {
      const statusSel = e.target.closest('[data-bo-status-id]');
      if (statusSel) {
        saveBackofficePatch(Number(statusSel.dataset.boStatusId), { status_triagem: statusSel.value });
        return;
      }
      const toggleChk = e.target.closest('[data-bo-pos-toggle]');
      if (toggleChk) {
        const field = toggleChk.dataset.boPosToggle;
        const dealId = Number(toggleChk.dataset.dealId);
        saveBackofficePatch(dealId, { [field]: toggleChk.checked ? new Date().toISOString() : null });
        return;
      }
      const atestadoSel = e.target.closest('[data-bo-pos-select="atestado_status"]');
      if (atestadoSel) {
        saveBackofficePatch(Number(atestadoSel.dataset.dealId), { atestado_status: atestadoSel.value });
      }
    });

    document.getElementById('boBtnCloseDrawer')?.addEventListener('click', closeDrawer);
    document.getElementById('boDrawerBackdrop')?.addEventListener('click', e => {
      if (e.target.id === 'boDrawerBackdrop') closeDrawer();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeDrawer();
    });
  }

  async function loadBackoffice(forcar = false) {
    if (boLoadedOnce && !forcar && boPayload) return;

    const loading = document.getElementById('backofficeLoading');
    const conteudo = document.getElementById('backofficeConteudo');
    const erro = document.getElementById('backofficeErro');
    const btn = document.getElementById('btnAtualizarBackoffice');
    const banner = document.getElementById('backofficePersistenciaBanner');
    const jaVisivel = conteudo && conteudo.style.display === 'block';

    if (!jaVisivel) {
      if (loading) loading.style.display = 'flex';
      if (conteudo) conteudo.style.display = 'none';
    } else {
      conteudo.style.opacity = '0.62';
    }
    if (erro) erro.style.display = 'none';
    if (btn) btn.disabled = true;

    try {
      const dados = await core().fetchRelatorioAutenticado('/api/backoffice');
      boPayload = dados;
      boLoadedOnce = true;

      if (banner) {
        if (dados.persistencia && !dados.persistencia.disponivel) {
          banner.innerHTML = `<i class="ph ph-info"></i> <span><strong>Modo consulta (DW):</strong> ${esc(dados.persistencia.motivo)}</span>`;
          banner.style.display = 'flex';
        } else {
          banner.style.display = 'none';
        }
      }

      const atualizacaoBitrix = dados.atualizacao?.bitrixUltimaModificacao
        ? `Bitrix DW: ${dados.atualizacao.bitrixUltimaModificacao}`
        : 'Bitrix + Protheus + NPS';
      const updatedEl = document.getElementById('backofficeAtualizadoEm');
      if (updatedEl) updatedEl.textContent = atualizacaoBitrix;

      core().registrarAtualizacaoTela('relatorios:backoffice', {
        updatedAt: dados.consultadoEm || Date.now(),
        sourceInfo: atualizacaoBitrix,
        autoRefresh: true
      });

      populateFilters();
      renderFila();
      renderPos();
      renderEficiencia();
      if (conteudo) conteudo.style.display = 'block';
    } catch (ex) {
      if (conteudo) conteudo.style.display = 'none';
      if (erro) {
        erro.innerHTML = `<i class="ph ph-warning-circle"></i><span>${esc(ex.message || 'Erro ao carregar Central Backoffice.')}</span>`;
        erro.style.display = 'flex';
      }
    } finally {
      if (loading) loading.style.display = 'none';
      if (conteudo) conteudo.style.opacity = '1';
      if (btn) btn.disabled = false;
    }
  }

  window.FarolBackoffice = {
    open: () => {
      bindControls();
      return loadBackoffice(false);
    },
    refresh: () => {
      bindControls();
      return loadBackoffice(true);
    }
  };
})();
