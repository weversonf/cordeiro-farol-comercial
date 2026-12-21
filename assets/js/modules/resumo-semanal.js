/**
 * Farol Cordeiro Comercial — Resumo Semanal (Oportunidades Perdidas Reais)
 * Fonte: /api/resumo-semanal (Bitrix24 C4:LOSE + dim_motivo_perda, sem cancelados pelo cliente).
 */
(() => {
  const core = () => window.FarolReportsCore || {};

  const MESES_PT = {
    '01': 'Jan', '02': 'Fev', '03': 'Mar', '04': 'Abr',
    '05': 'Mai', '06': 'Jun', '07': 'Jul', '08': 'Ago',
    '09': 'Set', '10': 'Out', '11': 'Nov', '12': 'Dez'
  };

  const MACRO_BADGE_MAP = {
    'Preço / Comercial': 'is-preco',
    'Frota / Disponibilidade': 'is-frota',
    'Técnico / Escopo': 'is-tecnico',
    'Declínio / Não Ofertado': 'is-declinio'
  };

  const EXEC_COLORS = [
    '#0e2942', '#1d4ed8', '#0f766e', '#b45309',
    '#7c3aed', '#b91c1c', '#0369a1', '#4338ca'
  ];

  const state = {
    inicio: '2026-06',
    fim: '2026-12',
    view: 'matriz_exec_motivo', // default direto na matriz ou executivo? Vamos manter 'executivo' ou 'matriz_exec_motivo' — usuario elogiou matriz, vamos deixar todas prontas e iniciar em 'matriz_exec_motivo' para impacto imediato!
    metrica: 'valor',             // valor | qtd
    nivelMotivo: 'oficial',       // oficial | macro
    filtros: {
      executivo: 'ALL',
      unidade: 'ALL',
      motivo: 'ALL',
      mes: 'ALL',
      busca: ''
    },
    drill: null,                  // { label, executivo?, unidade?, motivo?, mes? }
    drawerOpen: false,
    drawerBusca: '',
    detalheSort: 'valor_desc',
    excluidosAberto: false,
    mobileMode: 'cards',          // cards | table (somente mobile <= 720px)
    mobileFiltersOpen: false,
    mobileExpandedRows: new Set(),
    payload: null,
    loadedKey: '',
    cache: new Map(),
    wired: false
  };

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtInt(n) {
    return Math.round(Number(n || 0)).toLocaleString('pt-BR');
  }

  function fmtMoeda(v) {
    const num = Number(v || 0);
    return 'R$ ' + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCompacto(v) {
    const num = Number(v || 0);
    const abs = Math.abs(num);
    if (abs >= 1e9) return `R$ ${(num / 1e9).toFixed(2).replace('.', ',')} bi`;
    if (abs >= 1e6) return `R$ ${(num / 1e6).toFixed(2).replace('.', ',')} mi`;
    if (abs >= 1e3) return `R$ ${(num / 1e3).toFixed(1).replace('.', ',')} mil`;
    return fmtMoeda(num);
  }

  function fmtCompactoMatriz(v) {
    const num = Number(v || 0);
    const abs = Math.abs(num);
    if (abs >= 1e9) return `R$ ${(num / 1e9).toFixed(1).replace('.', ',')}B`;
    if (abs >= 1e6) return `R$ ${(num / 1e6).toFixed(1).replace('.', ',')}M`;
    if (abs >= 1e3) return `R$ ${Math.round(num / 1e3)}k`;
    return `R$ ${Math.round(num)}`;
  }

  function fmtPct(val, total) {
    if (!total) return '0,0%';
    return `${((val / total) * 100).toFixed(1).replace('.', ',')}%`;
  }

  function fmtPctCell(val, total) {
    if (!total) return '0%';
    const pct = (val / total) * 100;
    if (pct >= 10) return `${Math.round(pct)}%`;
    if (pct >= 0.1) return `${pct.toFixed(1).replace('.', ',')}%`;
    return pct > 0 ? '<0,1%' : '0%';
  }

  function fmtMesLabel(mesIso) {
    const [y, m] = String(mesIso || '').split('-');
    if (!y || !m) return mesIso || '—';
    return `${MESES_PT[m] || m}/${y.slice(2)}`;
  }

  function fmtDataBr(iso) {
    if (!iso) return '—';
    const [y, m, d] = String(iso).slice(0, 10).split('-');
    if (!y || !m || !d) return iso;
    return `${d}/${m}/${y}`;
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  function getColorForName(name) {
    let hash = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    return EXEC_COLORS[Math.abs(hash) % EXEC_COLORS.length];
  }

  function renderExecAvatar(name, extraCls = '') {
    const fotos = state.payload?.dimensoes?.executivoFotos || {};
    const fotoUrl = fotos[name] || '';
    const initials = esc(getInitials(name));
    const bg = getColorForName(name);
    const cls = ['rs-avatar', extraCls].filter(Boolean).join(' ');
    if (fotoUrl) {
      return `
        <span class="rs-avatar-wrap ${extraCls}">
          <img class="rs-avatar-img ${extraCls}" src="${esc(fotoUrl)}" alt="${esc(name)}" loading="lazy" referrerpolicy="no-referrer"
               onerror="this.style.display='none';this.nextElementSibling.style.display='inline-flex';">
          <span class="${cls}" style="background:${bg};display:none;">${initials}</span>
        </span>
      `;
    }
    return `<span class="${cls}" style="background:${bg}">${initials}</span>`;
  }

  function getMotivoKey(deal) {
    return state.nivelMotivo === 'macro' ? deal.macroMotivo : deal.motivo;
  }

  function getHeatLevelByValor(val, maxValor) {
    if (!val || val <= 0 || !maxValor || maxValor <= 0) return 1;
    const logMin = Math.log10(50000);
    const logMax = Math.log10(Math.max(maxValor, 1000000));
    if (logMax <= logMin) return 5;
    const ratio = Math.max(0, Math.min(1, (Math.log10(val) - logMin) / (logMax - logMin)));
    if (ratio >= 0.80) return 5;
    if (ratio >= 0.60) return 4;
    if (ratio >= 0.40) return 3;
    if (ratio >= 0.20) return 2;
    return 1;
  }

  function getFilteredDeals() {
    const all = state.payload?.deals || [];
    const { executivo, unidade, motivo, mes, busca } = state.filtros;
    const q = String(busca || '').trim().toLowerCase();

    return all.filter(d => {
      if (executivo !== 'ALL' && d.executivo !== executivo) return false;
      if (unidade !== 'ALL' && d.unidade !== unidade) return false;
      if (motivo !== 'ALL' && getMotivoKey(d) !== motivo) return false;
      if (mes !== 'ALL' && d.mesIso !== mes) return false;
      if (q) {
        const hay = `${d.id} ${d.negocio} ${d.cliente} ${d.executivo} ${d.unidade} ${d.motivo} ${d.justificativa}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getDrillDeals(filteredDeals) {
    const dr = state.drill;
    let base = filteredDeals;
    if (dr) {
      base = filteredDeals.filter(d => {
        if (dr.executivo && d.executivo !== dr.executivo) return false;
        if (dr.unidade && d.unidade !== dr.unidade) return false;
        if (dr.motivo && getMotivoKey(d) !== dr.motivo) return false;
        if (dr.mes && d.mesIso !== dr.mes) return false;
        return true;
      });
    }
    const q = String(state.drawerBusca || '').trim().toLowerCase();
    if (!q) return base;
    return base.filter(d =>
      `${d.id} ${d.negocio} ${d.cliente} ${d.executivo} ${d.unidade} ${d.motivo} ${d.justificativa}`
        .toLowerCase()
        .includes(q)
    );
  }

  function aggregateBy(deals, keyFn, labelSecondaryFn) {
    const map = new Map();
    for (const d of deals) {
      const k = keyFn(d) || 'Não informado';
      if (!map.has(k)) {
        map.set(k, {
          key: k,
          qtd: 0,
          valor: 0,
          subCounts: new Map(),
          subValues: new Map()
        });
      }
      const item = map.get(k);
      item.qtd += 1;
      item.valor += Number(d.valor || 0);
      if (labelSecondaryFn) {
        const sub = labelSecondaryFn(d) || '—';
        item.subCounts.set(sub, (item.subCounts.get(sub) || 0) + 1);
        item.subValues.set(sub, (item.subValues.get(sub) || 0) + Number(d.valor || 0));
      }
    }
    const list = Array.from(map.values()).map(item => {
      let topSub = '—';
      if (item.subCounts.size > 0) {
        const sourceMap = state.metrica === 'valor' ? item.subValues : item.subCounts;
        const sortedSub = Array.from(sourceMap.entries()).sort((a, b) => b[1] - a[1]);
        const [subName] = sortedSub[0];
        const subQtd = item.subCounts.get(subName) || 0;
        topSub = `${subName} (${subQtd})`;
      }
      return {
        key: item.key,
        qtd: item.qtd,
        valor: item.valor,
        ticket: item.qtd > 0 ? item.valor / item.qtd : 0,
        topSub
      };
    });

    if (state.view === 'mes') {
      return list.sort((a, b) => a.key.localeCompare(b.key));
    }
    return list.sort((a, b) => (
      state.metrica === 'qtd'
        ? (b.qtd - a.qtd || b.valor - a.valor)
        : (b.valor - a.valor || b.qtd - a.qtd)
    ));
  }

  function populateFilterSelects() {
    const deals = state.payload?.deals || [];
    const execOpts = Array.from(new Set(deals.map(d => d.executivo))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const unidOpts = Array.from(new Set(deals.map(d => d.unidade))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const motOpts = Array.from(new Set(deals.map(d => getMotivoKey(d)))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const mesOpts = Array.from(new Set(deals.map(d => d.mesIso).filter(Boolean))).sort();

    const fill = (id, items, defaultLabel, formatLabel = x => x) => {
      const sel = document.getElementById(id);
      if (!sel) return 'ALL';
      const prev = sel.value || 'ALL';
      sel.innerHTML = `<option value="ALL">${esc(defaultLabel)}</option>` +
        items.map(v => `<option value="${esc(v)}">${esc(formatLabel(v))}</option>`).join('');
      sel.value = items.includes(prev) ? prev : 'ALL';
      return sel.value;
    };

    state.filtros.executivo = fill('rsFiltroExecutivo', execOpts, 'Executivo: Todos');
    state.filtros.unidade = fill('rsFiltroUnidade', unidOpts, 'Unidade: Todas');
    state.filtros.motivo = fill('rsFiltroMotivo', motOpts, state.nivelMotivo === 'macro' ? 'Grupo: Todos' : 'Motivo: Todos');
    state.filtros.mes = fill('rsFiltroMes', mesOpts, 'Mês: Todos', fmtMesLabel);
  }

  function renderExcluidos() {
    const res = state.payload?.resumo || {};
    const btnText = document.getElementById('rsExcluidosText');
    const drawer = document.getElementById('rsExcluidosDrawer');
    if (btnText) {
      btnText.textContent = `${fmtInt(res.excluidosQtd)} cancelados/limpeza deixados de fora (${fmtCompacto(res.excluidosValor)})`;
    }
    if (!drawer) return;
    drawer.style.display = state.excluidosAberto ? 'block' : 'none';
    if (!state.excluidosAberto) return;

    const itens = res.excluidosDetalhe || [];
    drawer.innerHTML = `
      <div class="rs-excluded-drawer-head">
        <strong><i class="ph ph-info"></i> Itens deixados de fora (não ofendem taxa de perda real)</strong>
        <span>Total excluído: ${fmtInt(res.excluidosQtd)} cards · ${fmtMoeda(res.excluidosValor)}</span>
      </div>
      <div class="rs-excluded-pills-grid">
        ${itens.map(i => `
          <div class="rs-excluded-item">
            <span class="rs-excluded-name">${esc(i.motivo)}</span>
            <span class="rs-excluded-val">${fmtInt(i.qtd)} · ${fmtCompacto(i.valor)}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderKpis(deals) {
    const totalAll = state.payload?.resumo?.totalQtd || 0;
    const totalValorAll = state.payload?.resumo?.totalValor || 0;
    const qtd = deals.length;
    const valor = deals.reduce((s, d) => s + Number(d.valor || 0), 0);
    const ticket = qtd > 0 ? valor / qtd : 0;

    const byMot = aggregateBy(deals, d => getMotivoKey(d));
    const topMot = byMot[0];
    const byUnid = aggregateBy(deals, d => d.unidade);
    const topUnid = byUnid[0];
    const byExec = aggregateBy(deals, d => d.executivo);
    const topExec = byExec[0];

    document.getElementById('rsKpiValor').textContent = fmtCompacto(valor);
    document.getElementById('rsKpiQtdPill').textContent = `${fmtInt(qtd)} ${qtd === 1 ? 'negócio' : 'negócios'}`;
    document.getElementById('rsKpiPerdasSub').textContent = qtd === totalAll
      ? `Ticket médio: ${fmtCompacto(ticket)} · ${byExec.length} executivos · ${byUnid.length} unidades`
      : `${fmtPct(qtd, totalAll)} dos negócios · ${fmtPct(valor, totalValorAll)} do valor · Ticket: ${fmtCompacto(ticket)}`;

    document.getElementById('rsKpiMotivo').textContent = topMot ? topMot.key : '—';
    document.getElementById('rsKpiMotivoSub').textContent = topMot
      ? `${fmtInt(topMot.qtd)} perdas (${fmtPct(topMot.qtd, qtd)}) · ${fmtCompacto(topMot.valor)}`
      : 'Sem ocorrências no recorte';

    document.getElementById('rsKpiFoco').textContent = topUnid ? `${topUnid.key}` : '—';
    document.getElementById('rsKpiFocoSub').textContent = topUnid && topExec
      ? `Unid. líder (${fmtInt(topUnid.qtd)}) · Exec. líder: ${topExec.key} (${fmtInt(topExec.qtd)})`
      : '—';

    const btnListTxt = document.getElementById('rsBtnAbrirListaTexto');
    if (btnListTxt) {
      btnListTxt.textContent = `Ver negócios (${fmtInt(qtd)})`;
    }
  }

  function renderActiveChips() {
    const wrap = document.getElementById('rsActiveChips');
    const clearBtn = document.getElementById('rsBtnLimparFiltros');
    if (!wrap) return;

    const chips = [];
    if (state.filtros.executivo !== 'ALL') chips.push({ key: 'executivo', label: `Executivo: ${state.filtros.executivo}` });
    if (state.filtros.unidade !== 'ALL') chips.push({ key: 'unidade', label: `Unidade: ${state.filtros.unidade}` });
    if (state.filtros.motivo !== 'ALL') chips.push({ key: 'motivo', label: `Motivo: ${state.filtros.motivo}` });
    if (state.filtros.mes !== 'ALL') chips.push({ key: 'mes', label: `Mês: ${fmtMesLabel(state.filtros.mes)}` });
    if (state.filtros.busca.trim()) chips.push({ key: 'busca', label: `Busca: "${state.filtros.busca.trim()}"` });

    if (clearBtn) clearBtn.style.display = chips.length ? 'inline-flex' : 'none';

    const filterCount = ['executivo', 'unidade', 'motivo', 'mes'].filter(k => state.filtros[k] !== 'ALL').length;
    const badgeEl = document.getElementById('rsMobileFilterBadge');
    const toggleBtn = document.getElementById('rsBtnMobileFilters');
    if (badgeEl) {
      badgeEl.textContent = String(filterCount);
      badgeEl.style.display = filterCount > 0 ? 'inline-flex' : 'none';
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle('has-active', filterCount > 0);
    }

    if (!chips.length) {
      wrap.style.display = 'none';
      wrap.innerHTML = '';
      return;
    }

    wrap.style.display = 'flex';
    wrap.innerHTML = chips.map(c => `
      <button type="button" class="rs-chip" data-clear-filter="${esc(c.key)}">
        <span>${esc(c.label)}</span>
        <i class="ph ph-x"></i>
      </button>
    `).join('');

    wrap.querySelectorAll('[data-clear-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.clearFilter;
        if (k === 'busca') {
          state.filtros.busca = '';
          const inp = document.getElementById('rsFiltroBusca');
          if (inp) inp.value = '';
        } else if (k in state.filtros) {
          state.filtros[k] = 'ALL';
          const mapId = {
            executivo: 'rsFiltroExecutivo',
            unidade: 'rsFiltroUnidade',
            motivo: 'rsFiltroMotivo',
            mes: 'rsFiltroMes'
          };
          const sel = document.getElementById(mapId[k]);
          if (sel) sel.value = 'ALL';
        }
        state.drill = null;
        renderWorkspace();
      });
    });
  }

  function openDrawer(drillObj = null) {
    state.drill = drillObj;
    state.drawerBusca = '';
    const dSearch = document.getElementById('rsDrawerSearch');
    if (dSearch) dSearch.value = '';
    state.drawerOpen = true;
    renderWorkspace();
  }

  function closeDrawer() {
    state.drawerOpen = false;
    state.drill = null;
    renderWorkspace();
  }

  function renderStratifiedTable(deals) {
    const wrap = document.getElementById('rsQuadroWrap');
    const legend = document.getElementById('rsMatrixLegend');
    if (legend) legend.style.display = 'none';
    if (!wrap) return;

    const totalQtd = deals.length;
    const totalValor = deals.reduce((s, d) => s + Number(d.valor || 0), 0);

    let dimLabel = 'Executivo';
    let subLabel = 'Principal Motivo';
    let keyFn = d => d.executivo;
    let subFn = d => getMotivoKey(d);
    let drillKey = 'executivo';
    let formatKey = x => x;

    if (state.view === 'unidade') {
      dimLabel = 'Unidade';
      subLabel = 'Principal Motivo';
      keyFn = d => d.unidade;
      subFn = d => getMotivoKey(d);
      drillKey = 'unidade';
    } else if (state.view === 'motivo') {
      dimLabel = state.nivelMotivo === 'macro' ? 'Motivo (Resumido)' : 'Motivo da Perda';
      subLabel = 'Unidade Líder';
      keyFn = d => getMotivoKey(d);
      subFn = d => d.unidade;
      drillKey = 'motivo';
    } else if (state.view === 'mes') {
      dimLabel = 'Mês (2026)';
      subLabel = 'Principal Motivo';
      keyFn = d => d.mesIso;
      subFn = d => getMotivoKey(d);
      drillKey = 'mes';
      formatKey = fmtMesLabel;
    }

    const rows = aggregateBy(deals, keyFn, subFn);
    if (!rows.length) {
      wrap.innerHTML = '<div class="contracts-empty">Nenhuma oportunidade perdida encontrada com os filtros selecionados.</div>';
      return;
    }

    const maxMetric = Math.max(...rows.map(r => (state.metrica === 'qtd' ? r.qtd : r.valor)), 1);
    const totalMetricRef = state.metrica === 'qtd' ? totalQtd : totalValor;
    wrap.dataset.mobileMode = state.mobileMode;

    const mobileCardsHtml = `
      <div class="rs-mobile-cards">
        <button type="button" class="rs-m-total-banner" data-mobile-open-all="1">
          <div class="rs-m-total-left">
            <span class="rs-m-total-eyebrow">Total do recorte</span>
            <strong>${fmtInt(totalQtd)} ${totalQtd === 1 ? 'negócio' : 'negócios'} · 100%</strong>
          </div>
          <div class="rs-m-total-right">
            <span class="rs-m-total-val">${fmtCompactoMatriz(totalValor)}</span>
            <i class="ph ph-caret-right"></i>
          </div>
        </button>
        ${rows.map((r, idx) => {
          const metricVal = state.metrica === 'qtd' ? r.qtd : r.valor;
          const pctBar = Math.max(4, Math.round((metricVal / maxMetric) * 100));
          const isSelected = Boolean(state.drawerOpen && state.drill && state.drill[drillKey] === r.key);
          const labelTxt = formatKey(r.key);
          const leadVisual = state.view === 'executivo'
            ? renderExecAvatar(labelTxt, 'is-sm')
            : `<span class="rs-m-dim-icon"><i class="ph ${state.view === 'unidade' ? 'ph-buildings' : (state.view === 'mes' ? 'ph-calendar' : 'ph-tag')}"></i></span>`;
          return `
            <button type="button" class="rs-m-card rs-m-strat-card ${isSelected ? 'is-selected' : ''}" data-drill-dim="${esc(drillKey)}" data-drill-val="${esc(r.key)}">
              <div class="rs-m-card-top">
                <div class="rs-m-card-identity">
                  <span class="rs-m-rank">#${idx + 1}</span>
                  ${leadVisual}
                  <div class="rs-m-card-titles">
                    <strong>${esc(labelTxt)}</strong>
                    <span>${fmtInt(r.qtd)} ${r.qtd === 1 ? 'perda' : 'perdas'} · ${fmtPctCell(metricVal, totalMetricRef)}</span>
                  </div>
                </div>
                <div class="rs-m-card-amount">
                  <strong>${fmtCompactoMatriz(r.valor)}</strong>
                  <i class="ph ph-caret-right"></i>
                </div>
              </div>
              <div class="rs-m-bar-track">
                <div class="rs-m-bar-fill" style="width:${pctBar}%"></div>
              </div>
              <div class="rs-m-strat-meta">
                <span class="rs-m-sub-chip" title="${esc(r.topSub)}">
                  <span class="rs-m-sub-k">${esc(subLabel)}:</span> ${esc(r.topSub)}
                </span>
                <span class="rs-m-ticket">Ticket ${fmtCompactoMatriz(r.ticket)}</span>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    `;

    wrap.innerHTML = `
      <div class="rs-desktop-table-wrap">
      <table class="contracts-table rs-summary-table">
        <thead>
          <tr>
            <th style="width: 44px;">#</th>
            <th>${esc(dimLabel)}</th>
            <th class="num" style="width: 82px;">Qtd</th>
            <th class="num" style="width: 78px;">% Qtd</th>
            <th class="num" style="width: 158px;">Valor Perdido</th>
            <th class="num" style="width: 78px;">% Valor</th>
            <th class="num" style="width: 132px;">Ticket Médio</th>
            <th>${esc(subLabel)}</th>
            <th style="width: 170px;">Participação</th>
            <th style="width: 108px;"></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r, idx) => {
            const metricVal = state.metrica === 'qtd' ? r.qtd : r.valor;
            const pctBar = Math.max(4, Math.round((metricVal / maxMetric) * 100));
            const isSelected = Boolean(state.drawerOpen && state.drill && state.drill[drillKey] === r.key);
            const labelTxt = formatKey(r.key);
            const dimCellHtml = state.view === 'executivo'
              ? `<div class="rs-exec-cell">${renderExecAvatar(labelTxt)}<strong>${esc(labelTxt)}</strong></div>`
              : `<strong>${esc(labelTxt)}</strong>`;
            return `
              <tr class="rs-row-clickable ${isSelected ? 'is-selected' : ''}" data-drill-dim="${esc(drillKey)}" data-drill-val="${esc(r.key)}">
                <td class="rs-rank-cell">${idx + 1}</td>
                <td>${dimCellHtml}</td>
                <td class="num"><strong>${fmtInt(r.qtd)}</strong></td>
                <td class="num rs-muted-num">${fmtPct(r.qtd, totalQtd)}</td>
                <td class="num"><strong>${fmtMoeda(r.valor)}</strong></td>
                <td class="num rs-muted-num">${fmtPct(r.valor, totalValor)}</td>
                <td class="num rs-muted-num">${fmtCompacto(r.ticket)}</td>
                <td><span class="rs-sub-pill" title="${esc(r.topSub)}">${esc(r.topSub)}</span></td>
                <td>
                  <div class="rs-bar-track" title="${esc(labelTxt)}: ${fmtPct(metricVal, state.metrica === 'qtd' ? totalQtd : totalValor)}">
                    <div class="rs-bar-fill" style="width:${pctBar}%"></div>
                  </div>
                </td>
                <td class="num">
                  <span class="rs-btn-drill">${isSelected ? 'Aberto' : 'Ver cards'} <i class="ph ph-arrow-right"></i></span>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rs-total-row">
            <td></td>
            <td><strong>Total do Recorte</strong></td>
            <td class="num"><strong>${fmtInt(totalQtd)}</strong></td>
            <td class="num"><strong>100,0%</strong></td>
            <td class="num"><strong>${fmtMoeda(totalValor)}</strong></td>
            <td class="num"><strong>100,0%</strong></td>
            <td class="num"><strong>${fmtCompacto(totalQtd ? totalValor / totalQtd : 0)}</strong></td>
            <td colspan="3"></td>
          </tr>
        </tfoot>
      </table>
      </div>
      ${mobileCardsHtml}
    `;

    wrap.querySelectorAll('.rs-row-clickable, .rs-m-strat-card').forEach(el => {
      el.addEventListener('click', () => {
        const dim = el.dataset.drillDim;
        const val = el.dataset.drillVal;
        openDrawer({
          label: `${dimLabel}: ${formatKey(val)}`,
          [dim]: val
        });
      });
    });
    wrap.querySelector('[data-mobile-open-all]')?.addEventListener('click', () => openDrawer(null));
  }

  function renderCrossMatrix(deals, rowDim) {
    const wrap = document.getElementById('rsQuadroWrap');
    const legend = document.getElementById('rsMatrixLegend');
    if (!wrap) return;
    if (!deals.length) {
      if (legend) legend.style.display = 'none';
      wrap.innerHTML = '<div class="contracts-empty">Nenhuma oportunidade perdida encontrada com os filtros selecionados.</div>';
      return;
    }
    if (legend) legend.style.display = 'flex';

    const rowLabel = rowDim === 'executivo' ? 'Executivo' : 'Unidade';
    const rowsList = aggregateBy(deals, d => d[rowDim]);
    const colsList = aggregateBy(deals, d => getMotivoKey(d));

    const cellMap = new Map();
    for (const d of deals) {
      const rKey = d[rowDim];
      const cKey = getMotivoKey(d);
      const mk = `${rKey}|||${cKey}`;
      if (!cellMap.has(mk)) cellMap.set(mk, { qtd: 0, valor: 0 });
      const cell = cellMap.get(mk);
      cell.qtd += 1;
      cell.valor += Number(d.valor || 0);
    }

    let maxCellValor = 0;
    for (const c of cellMap.values()) {
      if (c.valor > maxCellValor) maxCellValor = c.valor;
    }

    const totalQtd = deals.length;
    const totalValor = deals.reduce((s, d) => s + Number(d.valor || 0), 0);
    const totalMetricRef = state.metrica === 'qtd' ? totalQtd : totalValor;
    const maxRowMetric = Math.max(...rowsList.map(r => (state.metrica === 'qtd' ? r.qtd : r.valor)), 1);
    wrap.dataset.mobileMode = state.mobileMode;

    const mobileCardsHtml = `
      <div class="rs-mobile-cards">
        <button type="button" class="rs-m-total-banner" data-mobile-open-all="1">
          <div class="rs-m-total-left">
            <span class="rs-m-total-eyebrow">Total do recorte</span>
            <strong>${fmtInt(totalQtd)} ${totalQtd === 1 ? 'negócio' : 'negócios'} · 100%</strong>
          </div>
          <div class="rs-m-total-right">
            <span class="rs-m-total-val">${fmtCompactoMatriz(totalValor)}</span>
            <i class="ph ph-caret-right"></i>
          </div>
        </button>
        ${rowsList.map((r, idx) => {
          const rowMetric = state.metrica === 'qtd' ? r.qtd : r.valor;
          const pctBar = Math.max(4, Math.round((rowMetric / maxRowMetric) * 100));
          const rowShare = fmtPctCell(rowMetric, totalMetricRef);
          const leadVisual = rowDim === 'executivo'
            ? renderExecAvatar(r.key, 'is-sm')
            : `<span class="rs-m-dim-icon"><i class="ph ph-buildings"></i></span>`;
          const rowCells = colsList
            .map(c => {
              const cell = cellMap.get(`${r.key}|||${c.key}`);
              return cell ? { motivo: c.key, qtd: cell.qtd, valor: cell.valor } : null;
            })
            .filter(Boolean)
            .sort((a, b) => (
              state.metrica === 'qtd'
                ? (b.qtd - a.qtd || b.valor - a.valor)
                : (b.valor - a.valor || b.qtd - a.qtd)
            ));
          const isExpanded = state.mobileExpandedRows.has(r.key);
          const visibleCells = isExpanded ? rowCells : rowCells.slice(0, 4);
          const hiddenCount = Math.max(0, rowCells.length - 4);
          return `
            <article class="rs-m-card">
              <button type="button" class="rs-m-card-head" data-drill-row="${esc(r.key)}">
                <div class="rs-m-card-identity">
                  <span class="rs-m-rank">#${idx + 1}</span>
                  ${leadVisual}
                  <div class="rs-m-card-titles">
                    <strong>${esc(r.key)}</strong>
                    <span>${fmtInt(r.qtd)} ${r.qtd === 1 ? 'perda' : 'perdas'} · ${rowShare}</span>
                  </div>
                </div>
                <div class="rs-m-card-amount">
                  <strong>${fmtCompactoMatriz(r.valor)}</strong>
                  <i class="ph ph-caret-right"></i>
                </div>
              </button>
              <div class="rs-m-bar-track">
                <div class="rs-m-bar-fill" style="width:${pctBar}%"></div>
              </div>
              <div class="rs-m-motivos-grid">
                ${visibleCells.map(mc => {
                  const mVal = state.metrica === 'qtd' ? mc.qtd : mc.valor;
                  const heatLvl = getHeatLevelByValor(mc.valor, maxCellValor);
                  const shareStr = fmtPctCell(mVal, totalMetricRef);
                  const isActiveCell = Boolean(
                    state.drawerOpen &&
                    state.drill &&
                    state.drill[rowDim] === r.key &&
                    state.drill.motivo === mc.motivo
                  );
                  return `
                    <button type="button"
                            class="rs-m-motivo-chip rs-heat-${heatLvl} ${isActiveCell ? 'is-selected' : ''}"
                            data-row-val="${esc(r.key)}"
                            data-col-val="${esc(mc.motivo)}">
                      <span class="rs-m-motivo-name">${esc(mc.motivo)}</span>
                      <span class="rs-m-motivo-nums">
                        <strong>${fmtCompactoMatriz(mc.valor)}</strong>
                        <span>${fmtInt(mc.qtd)} (${shareStr})</span>
                      </span>
                    </button>
                  `;
                }).join('')}
              </div>
              ${hiddenCount > 0 ? `
                <button type="button" class="rs-m-expand-btn" data-expand-row="${esc(r.key)}">
                  <i class="ph ${isExpanded ? 'ph-caret-up' : 'ph-plus'}"></i>
                  <span>${isExpanded ? 'Mostrar menos motivos' : `Ver +${hiddenCount} ${hiddenCount === 1 ? 'motivo' : 'motivos'}`}</span>
                </button>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
    `;

    wrap.innerHTML = `
      <div class="rs-desktop-table-wrap">
      <table class="contracts-table rs-matrix-table">
        <thead>
          <tr>
            <th class="rs-matrix-sticky">${esc(rowLabel)} <span class="rs-matrix-slash">/</span> ${state.nivelMotivo === 'macro' ? 'Motivo (Resumido)' : 'Motivo'}</th>
            ${colsList.map(c => `<th class="num rs-matrix-colhead" title="${esc(c.key)}">${esc(c.key)}</th>`).join('')}
            <th class="num rs-matrix-totalhead">Total</th>
          </tr>
        </thead>
        <tbody>
          ${rowsList.map(r => {
            const rowLeadHtml = rowDim === 'executivo'
              ? `<div class="rs-exec-cell">${renderExecAvatar(r.key, 'is-sm')}<strong>${esc(r.key)}</strong></div>`
              : `<strong>${esc(r.key)}</strong>`;
            return `
              <tr>
                <td class="rs-matrix-sticky rs-matrix-rowhead" data-drill-row="${esc(r.key)}" title="Ver todos os negócios perdidos de ${esc(r.key)}">
                  ${rowLeadHtml}
                </td>
                ${colsList.map(c => {
                  const cell = cellMap.get(`${r.key}|||${c.key}`);
                  if (!cell) {
                    return '<td class="num rs-matrix-empty">·</td>';
                  }
                  const metricVal = state.metrica === 'qtd' ? cell.qtd : cell.valor;
                  const heatLvl = getHeatLevelByValor(cell.valor, maxCellValor);
                  const shareStr = fmtPctCell(metricVal, totalMetricRef);
                  const isActiveCell = Boolean(
                    state.drawerOpen &&
                    state.drill &&
                    state.drill[rowDim] === r.key &&
                    state.drill.motivo === c.key
                  );
                  return `
                    <td class="num rs-matrix-cell rs-heat-${heatLvl} ${isActiveCell ? 'is-selected' : ''}"
                        data-row-val="${esc(r.key)}"
                        data-col-val="${esc(c.key)}"
                        title="${esc(r.key)} × ${esc(c.key)}: ${fmtMoeda(cell.valor)} · ${fmtInt(cell.qtd)} perdas (${shareStr})">
                      <div class="rs-cell-val-main">${fmtCompactoMatriz(cell.valor)}</div>
                      <div class="rs-cell-sub-right">${fmtInt(cell.qtd)} (${shareStr})</div>
                    </td>
                  `;
                }).join('')}
                <td class="num rs-matrix-totalcell" data-drill-row="${esc(r.key)}" title="Ver todos de ${esc(r.key)}">
                  <div class="rs-cell-val-main">${fmtCompactoMatriz(r.valor)}</div>
                  <div class="rs-cell-sub-right">${fmtInt(r.qtd)} (${fmtPctCell(state.metrica === 'qtd' ? r.qtd : r.valor, totalMetricRef)})</div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr class="rs-matrix-tfoot-row">
            <td class="rs-matrix-sticky rs-matrix-tfoot-label"><strong>Total Geral</strong></td>
            ${colsList.map(c => `
              <td class="num rs-matrix-tfoot-cell" data-drill-col="${esc(c.key)}" title="Ver todos por ${esc(c.key)}">
                <div class="rs-cell-val-main">${fmtCompactoMatriz(c.valor)}</div>
                <div class="rs-cell-sub-right">${fmtInt(c.qtd)} (${fmtPctCell(state.metrica === 'qtd' ? c.qtd : c.valor, totalMetricRef)})</div>
              </td>
            `).join('')}
            <td class="num rs-matrix-tfoot-grand">
              <div class="rs-cell-val-main">${fmtCompactoMatriz(totalValor)}</div>
              <div class="rs-cell-sub-right">${fmtInt(totalQtd)} (100%)</div>
            </td>
          </tr>
        </tfoot>
      </table>
      </div>
      ${mobileCardsHtml}
    `;

    wrap.querySelector('[data-mobile-open-all]')?.addEventListener('click', () => openDrawer(null));
    wrap.querySelectorAll('[data-expand-row]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.expandRow;
        if (state.mobileExpandedRows.has(key)) {
          state.mobileExpandedRows.delete(key);
        } else {
          state.mobileExpandedRows.add(key);
        }
        renderWorkspace();
      });
    });

    wrap.querySelectorAll('.rs-matrix-cell, .rs-m-motivo-chip').forEach(el => {
      el.addEventListener('click', () => {
        openDrawer({
          label: `${el.dataset.rowVal} × ${el.dataset.colVal}`,
          [rowDim]: el.dataset.rowVal,
          motivo: el.dataset.colVal
        });
      });
    });

    wrap.querySelectorAll('[data-drill-row]').forEach(el => {
      el.addEventListener('click', () => {
        openDrawer({
          label: `${rowLabel}: ${el.dataset.drillRow}`,
          [rowDim]: el.dataset.drillRow
        });
      });
    });

    wrap.querySelectorAll('[data-drill-col]').forEach(el => {
      el.addEventListener('click', () => {
        openDrawer({
          label: `Motivo: ${el.dataset.drillCol}`,
          motivo: el.dataset.drillCol
        });
      });
    });
  }

  function renderDrawer(filteredDeals) {
    const backdrop = document.getElementById('rsDrawerBackdrop');
    if (!backdrop) return;

    backdrop.classList.toggle('is-open', state.drawerOpen);
    backdrop.setAttribute('aria-hidden', state.drawerOpen ? 'false' : 'true');
    if (!state.drawerOpen) return;

    const drillDeals = getDrillDeals(filteredDeals);
    const totalVal = drillDeals.reduce((s, d) => s + Number(d.valor || 0), 0);
    const ticket = drillDeals.length ? totalVal / drillDeals.length : 0;

    const tituloEl = document.getElementById('rsDrawerTitulo');
    const statsEl = document.getElementById('rsDrawerStats');
    const listEl = document.getElementById('rsDrawerList');

    if (tituloEl) {
      tituloEl.textContent = state.drill ? state.drill.label : 'Negócios Perdidos do Recorte';
    }
    if (statsEl) {
      statsEl.innerHTML = `
        <span class="rs-dstat"><strong>${fmtInt(drillDeals.length)}</strong> ${drillDeals.length === 1 ? 'negócio' : 'negócios'}</span>
        <span class="rs-dstat"><strong>${fmtMoeda(totalVal)}</strong> valor total</span>
        <span class="rs-dstat"><strong>${fmtCompacto(ticket)}</strong> ticket médio</span>
      `;
    }
    if (!listEl) return;

    const sorted = [...drillDeals].sort((a, b) => {
      if (state.detalheSort === 'data_desc') return String(b.dataEvento).localeCompare(String(a.dataEvento)) || (b.valor - a.valor);
      if (state.detalheSort === 'cliente_asc') return a.cliente.localeCompare(b.cliente, 'pt-BR') || (b.valor - a.valor);
      if (state.detalheSort === 'executivo_asc') return a.executivo.localeCompare(b.executivo, 'pt-BR') || (b.valor - a.valor);
      return (b.valor - a.valor) || String(b.dataEvento).localeCompare(String(a.dataEvento));
    });

    if (!sorted.length) {
      listEl.innerHTML = '<div class="contracts-empty">Nenhum negócio encontrado para este recorte.</div>';
      return;
    }

    listEl.innerHTML = sorted.map(d => {
      const badgeCls = MACRO_BADGE_MAP[d.macroMotivo] || 'is-outro';
      const hasJust = d.justificativa && d.justificativa !== '—';
      return `
        <article class="rs-deal-card">
          <div class="rs-deal-card-top">
            <div class="rs-deal-card-title-wrap">
              <div class="rs-deal-card-meta-line">
                <span class="rs-deal-id-pill">#${esc(d.id)}</span>
                <span class="rs-deal-date">${esc(fmtDataBr(d.dataEvento))}</span>
                <span class="rs-unit-pill">${esc(d.unidade)}</span>
              </div>
              <h4 class="rs-deal-card-title">${esc(d.negocio)}</h4>
            </div>
            <div class="rs-deal-card-val">${esc(fmtMoeda(d.valor))}</div>
          </div>

          <div class="rs-deal-card-info">
            <span><i class="ph ph-buildings"></i> <strong>${esc(d.cliente)}</strong></span>
            <span class="rs-exec-inline">${renderExecAvatar(d.executivo, 'is-xs')} ${esc(d.executivo)}</span>
            <span class="rs-motivo-badge ${badgeCls}">${esc(d.motivo)}</span>
          </div>

          ${hasJust ? `
            <div class="rs-deal-card-justificativa">
              <span class="rs-just-label">Justificativa Bitrix:</span>
              <p>${esc(d.justificativa)}</p>
            </div>
          ` : ''}
        </article>
      `;
    }).join('');
  }

  function renderWorkspace() {
    if (!state.payload) return;
    const filteredDeals = getFilteredDeals();

    const boardEl = document.getElementById('rsQuadroUnico');
    if (boardEl) {
      boardEl.classList.toggle('is-mobile-cards', state.mobileMode === 'cards');
    }

    renderExcluidos();
    renderKpis(filteredDeals);
    renderActiveChips();

    if (state.view === 'matriz_exec_motivo') {
      renderCrossMatrix(filteredDeals, 'executivo');
    } else if (state.view === 'matriz_unid_motivo') {
      renderCrossMatrix(filteredDeals, 'unidade');
    } else {
      renderStratifiedTable(filteredDeals);
    }

    renderDrawer(filteredDeals);
  }

  function syncSegmentedButtons() {
    document.querySelectorAll('#rsViewTabs .rs-view-tab').forEach(btn => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('#rsMetricaTabs .rs-seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.metrica === state.metrica);
    });
    document.querySelectorAll('#rsNivelMotivoTabs .rs-seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nivelMotivo === state.nivelMotivo);
    });
    document.querySelectorAll('#rsMobileModeTabs .rs-seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mobileMode === state.mobileMode);
    });
    const selectsWrap = document.getElementById('rsMobileSelectsWrap');
    const toggleBtn = document.getElementById('rsBtnMobileFilters');
    if (selectsWrap) selectsWrap.classList.toggle('is-open', state.mobileFiltersOpen);
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-open', state.mobileFiltersOpen);
      toggleBtn.setAttribute('aria-expanded', state.mobileFiltersOpen ? 'true' : 'false');
    }
  }

  function wireEvents() {
    if (state.wired) return;
    state.wired = true;

    const iniInp = document.getElementById('rsInicioInput');
    const fimInp = document.getElementById('rsFimInput');
    if (iniInp) {
      iniInp.value = state.inicio;
      iniInp.addEventListener('change', () => {
        if (iniInp.value) {
          state.inicio = iniInp.value;
          state.drill = null;
          state.drawerOpen = false;
          load(false);
        }
      });
    }
    if (fimInp) {
      fimInp.value = state.fim;
      fimInp.addEventListener('change', () => {
        if (fimInp.value) {
          state.fim = fimInp.value;
          state.drill = null;
          state.drawerOpen = false;
          load(false);
        }
      });
    }

    document.getElementById('btnRsPresetJunDez')?.addEventListener('click', () => {
      state.inicio = '2026-06';
      state.fim = '2026-12';
      if (iniInp) iniInp.value = state.inicio;
      if (fimInp) fimInp.value = state.fim;
      state.drill = null;
      state.drawerOpen = false;
      load(false);
    });

    document.getElementById('btnAtualizarResumoSemanal')?.addEventListener('click', () => load(true));
    document.getElementById('btnExportarResumoSemanalXlsx')?.addEventListener('click', () => exportarExcel(false));
    document.getElementById('rsBtnExportarRecorte')?.addEventListener('click', () => exportarExcel(true));

    document.getElementById('rsBtnAbrirListaRecorte')?.addEventListener('click', () => {
      openDrawer(null);
    });

    const boardEl = document.getElementById('rsQuadroUnico');
    const fsBtn = document.getElementById('rsBtnFullscreen');
    const syncFullscreenBtn = () => {
      if (!boardEl || !fsBtn) return;
      const isNativeFs = document.fullscreenElement === boardEl;
      const isExpanded = isNativeFs || boardEl.classList.contains('is-fullscreen');
      const icon = fsBtn.querySelector('i');
      if (icon) icon.className = isExpanded ? 'ph ph-arrows-in-simple' : 'ph ph-arrows-out-simple';
      fsBtn.title = isExpanded ? 'Sair da tela inteira' : 'Expandir matriz para tela inteira';
      fsBtn.setAttribute('aria-label', fsBtn.title);
      fsBtn.classList.toggle('is-active', isExpanded);
    };
    fsBtn?.addEventListener('click', async () => {
      if (!boardEl) return;
      if (document.fullscreenElement === boardEl) {
        try { await document.exitFullscreen(); } catch {}
        boardEl.classList.remove('is-fullscreen');
        syncFullscreenBtn();
        return;
      }
      if (boardEl.classList.contains('is-fullscreen')) {
        boardEl.classList.remove('is-fullscreen');
        syncFullscreenBtn();
        return;
      }
      if (typeof boardEl.requestFullscreen === 'function') {
        try {
          await boardEl.requestFullscreen();
          syncFullscreenBtn();
          return;
        } catch {}
      }
      boardEl.classList.add('is-fullscreen');
      syncFullscreenBtn();
    });
    document.addEventListener('fullscreenchange', () => {
      if (boardEl && document.fullscreenElement !== boardEl) {
        boardEl.classList.remove('is-fullscreen');
      }
      syncFullscreenBtn();
    });

    document.getElementById('rsBtnFecharDrawer')?.addEventListener('click', closeDrawer);
    document.getElementById('rsDrawerBackdrop')?.addEventListener('click', e => {
      if (e.target && e.target.id === 'rsDrawerBackdrop') closeDrawer();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (state.drawerOpen) {
          closeDrawer();
        } else if (boardEl?.classList.contains('is-fullscreen') && !document.fullscreenElement) {
          boardEl.classList.remove('is-fullscreen');
          syncFullscreenBtn();
        }
      }
    });

    document.getElementById('rsDrawerSearch')?.addEventListener('input', e => {
      state.drawerBusca = e.target.value || '';
      renderDrawer(getFilteredDeals());
    });

    document.getElementById('rsExcluidosBtn')?.addEventListener('click', () => {
      state.excluidosAberto = !state.excluidosAberto;
      renderExcluidos();
    });

    document.querySelectorAll('#rsViewTabs .rs-view-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view || 'matriz_exec_motivo';
        state.drill = null;
        state.drawerOpen = false;
        syncSegmentedButtons();
        renderWorkspace();
      });
    });

    document.querySelectorAll('#rsMetricaTabs .rs-seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.metrica = btn.dataset.metrica || 'valor';
        syncSegmentedButtons();
        renderWorkspace();
      });
    });

    document.querySelectorAll('#rsNivelMotivoTabs .rs-seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.nivelMotivo = btn.dataset.nivelMotivo || 'oficial';
        state.filtros.motivo = 'ALL';
        state.drill = null;
        state.drawerOpen = false;
        syncSegmentedButtons();
        populateFilterSelects();
        renderWorkspace();
      });
    });

    document.querySelectorAll('#rsMobileModeTabs .rs-seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.mobileMode = btn.dataset.mobileMode || 'cards';
        syncSegmentedButtons();
        renderWorkspace();
      });
    });

    document.getElementById('rsBtnMobileFilters')?.addEventListener('click', () => {
      state.mobileFiltersOpen = !state.mobileFiltersOpen;
      syncSegmentedButtons();
    });

    const bindSelect = (id, key) => {
      document.getElementById(id)?.addEventListener('change', e => {
        state.filtros[key] = e.target.value || 'ALL';
        state.drill = null;
        renderWorkspace();
      });
    };
    bindSelect('rsFiltroExecutivo', 'executivo');
    bindSelect('rsFiltroUnidade', 'unidade');
    bindSelect('rsFiltroMotivo', 'motivo');
    bindSelect('rsFiltroMes', 'mes');

    document.getElementById('rsFiltroBusca')?.addEventListener('input', e => {
      state.filtros.busca = e.target.value || '';
      state.drill = null;
      renderWorkspace();
    });

    document.getElementById('rsBtnLimparFiltros')?.addEventListener('click', () => {
      state.filtros = { executivo: 'ALL', unidade: 'ALL', motivo: 'ALL', mes: 'ALL', busca: '' };
      state.drill = null;
      const inp = document.getElementById('rsFiltroBusca');
      if (inp) inp.value = '';
      populateFilterSelects();
      renderWorkspace();
    });

    document.getElementById('rsDetalheSort')?.addEventListener('change', e => {
      state.detalheSort = e.target.value || 'valor_desc';
      renderDrawer(getFilteredDeals());
    });
  }

  function renderAll(data) {
    state.payload = data;
    const upd = document.getElementById('rsAtualizadoEm');
    if (upd && data.atualizadoEm) {
      upd.textContent = `Sincronizado DW · ${core().formatarDataHoraBr ? core().formatarDataHoraBr(data.atualizadoEm) : data.atualizadoEm.slice(0, 16)}`;
    }
    syncSegmentedButtons();
    populateFilterSelects();
    renderWorkspace();

    core().registrarAtualizacaoTela?.('resumo-semanal', {
      updatedAt: data.atualizadoEm || Date.now(),
      sourceInfo: `Bitrix24 · Perdas Reais (${fmtMesLabel(data.parametros?.inicio)}–${fmtMesLabel(data.parametros?.fim)})`,
      autoRefresh: true
    });
  }

  async function load(force = false) {
    wireEvents();
    const key = `${state.inicio}|${state.fim}`;
    if (!force && state.cache.has(key)) {
      renderAll(state.cache.get(key));
      return;
    }
    if (!force && state.payload && state.loadedKey === key) {
      renderAll(state.payload);
      return;
    }

    const loading = document.getElementById('rsLoading');
    const erro = document.getElementById('rsErro');
    const conteudo = document.getElementById('rsConteudo');
    if (loading && !state.payload) loading.style.display = 'flex';
    if (erro) erro.style.display = 'none';
    if (conteudo && !state.payload) conteudo.style.display = 'none';

    try {
      const qs = new URLSearchParams({ inicio: state.inicio, fim: state.fim });
      if (force) qs.set('refresh', '1');
      const data = await core().fetchRelatorioAutenticado(`/api/resumo-semanal?${qs.toString()}`);
      state.loadedKey = key;
      state.cache.set(key, data);
      if (conteudo) conteudo.style.display = 'block';
      renderAll(data);
    } catch (err) {
      if (conteudo && !state.payload) conteudo.style.display = 'none';
      if (erro) {
        erro.style.display = 'block';
        erro.innerHTML = `<strong>Não foi possível carregar o Resumo Semanal:</strong> ${esc(err.message || 'Erro desconhecido.')}`;
      }
    } finally {
      if (loading) loading.style.display = 'none';
    }
  }

  function exportarExcel(apenasRecorte = false) {
    if (!state.payload) return;
    const filtered = getFilteredDeals();
    const dealsOut = apenasRecorte ? getDrillDeals(filtered) : filtered;
    const filenameBase = apenasRecorte
      ? `resumo-semanal-recorte-${state.inicio}-a-${state.fim}`
      : `resumo-semanal-perdas-${state.inicio}-a-${state.fim}`;

    if (window.XLSX && typeof window.XLSX.utils?.json_to_sheet === 'function') {
      const wb = window.XLSX.utils.book_new();
      const mapAggSheet = (rows, label) => rows.map(r => ({
        [label]: r.key,
        Qtd_Perdida: r.qtd,
        Valor_Total_BRL: Number(r.valor.toFixed(2)),
        Ticket_Medio_BRL: Number(r.ticket.toFixed(2)),
        Principal_Associacao: r.topSub
      }));

      if (!apenasRecorte) {
        const wsExec = window.XLSX.utils.json_to_sheet(mapAggSheet(aggregateBy(filtered, d => d.executivo, d => getMotivoKey(d)), 'Executivo'));
        const wsUnid = window.XLSX.utils.json_to_sheet(mapAggSheet(aggregateBy(filtered, d => d.unidade, d => getMotivoKey(d)), 'Unidade'));
        const wsMot = window.XLSX.utils.json_to_sheet(mapAggSheet(aggregateBy(filtered, d => getMotivoKey(d), d => d.unidade), 'Motivo'));
        window.XLSX.utils.book_append_sheet(wb, wsExec, 'Por Executivo');
        window.XLSX.utils.book_append_sheet(wb, wsUnid, 'Por Unidade');
        window.XLSX.utils.book_append_sheet(wb, wsMot, 'Por Motivo');
      }
      const wsDet = window.XLSX.utils.json_to_sheet(dealsOut.map(d => ({
        Data: d.dataEvento,
        ID_Bitrix: d.id,
        Negocio: d.negocio,
        Cliente: d.cliente,
        Executivo: d.executivo,
        Unidade: d.unidade,
        Macro_Motivo: d.macroMotivo,
        Motivo_Oficial: d.motivo,
        Justificativa_Bitrix: d.justificativa,
        Valor_BRL: Number(d.valor.toFixed(2))
      })));

      window.XLSX.utils.book_append_sheet(wb, wsDet, 'Negocios Perdidos');
      window.XLSX.writeFile(wb, `${filenameBase}.xlsx`);
      return;
    }

    const sep = ';';
    const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['Data', 'ID Bitrix', 'Negocio', 'Cliente', 'Executivo', 'Unidade', 'Macro Motivo', 'Motivo Oficial', 'Justificativa', 'Valor BRL'];
    const rows = dealsOut.map(d => [
      d.dataEvento, d.id, d.negocio, d.cliente, d.executivo, d.unidade,
      d.macroMotivo, d.motivo, d.justificativa, d.valor.toFixed(2)
    ]);
    const csv = '\uFEFF' + [headers, ...rows].map(r => r.map(csvCell).join(sep)).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filenameBase}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  window.FarolResumoSemanal = {
    open: () => load(false),
    refresh: () => load(true)
  };
})();
