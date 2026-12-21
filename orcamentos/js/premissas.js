/* Regras de Premissas, Margem Personalizada, Mob/Desmob, HE e Impostos – Grupo Cordeiro */
(function (global) {
  "use strict";

  const INCLUSOS_PADRAO = [
    { key: "combustivel", label: "Combustível" },
    { key: "operador", label: "Operador qualificado" },
    { key: "sinaleiro", label: "Sinaleiro / Rigger" },
    { key: "materialIcamento", label: "Material de içamento e amarração" },
    { key: "alimentacao", label: "Alimentação da equipe" },
    { key: "hospedagem", label: "Hospedagem / Mobilização local" },
    { key: "seguro", label: "Seguro e manutenção preventiva" }
  ];

  function defaultPremissas() {
    return {
      combustivelDescontoPct: 0,
      alimentacaoMes: 0,
      operadorMes: 0,
      mdoAjusteMes: 0,
      aliquotaImpostoPct: 16.33,
      mobValor: 0,
      desmobValor: 0,
      mobIsentar: false,
      desmobIsentar: false,
      heSabPct: 50,
      heDomPct: 100,
      heFerPct: 100,
      heSabHoras: 0,
      heDomHoras: 0,
      heFerHoras: 0,
      inclusos: {
        combustivel: true,
        operador: true,
        sinaleiro: false,
        materialIcamento: false,
        alimentacao: false,
        hospedagem: false,
        seguro: true
      }
    };
  }

  function sanearPremissas(raw) {
    const def = defaultPremissas();
    if (!raw || typeof raw !== "object") return def;
    const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
    return {
      combustivelDescontoPct: Math.max(-100, Math.min(200, num(raw.combustivelDescontoPct, def.combustivelDescontoPct))),
      alimentacaoMes: num(raw.alimentacaoMes, def.alimentacaoMes),
      operadorMes: num(raw.operadorMes, def.operadorMes),
      mdoAjusteMes: num(raw.mdoAjusteMes, def.mdoAjusteMes),
      aliquotaImpostoPct: Math.max(0, Math.min(60, num(raw.aliquotaImpostoPct, def.aliquotaImpostoPct))),
      mobValor: Math.max(0, num(raw.mobValor, 0)),
      desmobValor: Math.max(0, num(raw.desmobValor, 0)),
      mobIsentar: !!raw.mobIsentar,
      desmobIsentar: !!raw.desmobIsentar,
      heSabPct: Math.max(0, Math.min(300, num(raw.heSabPct, def.heSabPct))),
      heDomPct: Math.max(0, Math.min(300, num(raw.heDomPct, def.heDomPct))),
      heFerPct: Math.max(0, Math.min(300, num(raw.heFerPct, def.heFerPct))),
      heSabHoras: Math.max(0, num(raw.heSabHoras, 0)),
      heDomHoras: Math.max(0, num(raw.heDomHoras, 0)),
      heFerHoras: Math.max(0, num(raw.heFerHoras, 0)),
      inclusos: Object.assign({}, def.inclusos, raw.inclusos && typeof raw.inclusos === "object" ? raw.inclusos : {})
    };
  }

  function calcularAjustesItem(baseResult, item, db) {
    if (!baseResult || !baseResult.ok) return baseResult;
    const p = sanearPremissas(item.premissas);
    const horas = item.horas || 176;
    const qtd = item.qtd || 1;
    const meses = item.prazoUn === "dias" ? (item.prazo || 1) / 30 : (item.prazo || 1);

    const pctTabela = baseResult.pct != null ? baseResult.pct : 15;
    const vhBase = baseResult.vh || (baseResult.unit / horas);
    const mensalTabela = baseResult.mensal;

    let ajusteFuelHora = 0;
    if (!baseResult.manual && baseResult.rec && baseResult.rec.ve !== undefined && baseResult.rec.vsc !== undefined && item.comFuel) {
      const parcelaFuel = Math.max(0, baseResult.rec.ve - baseResult.rec.vsc);
      ajusteFuelHora = parcelaFuel * (p.combustivelDescontoPct / 100);
    }
    const ajustePremissasMes = (ajusteFuelHora * horas * qtd) + ((p.alimentacaoMes + p.operadorMes + p.mdoAjusteMes) * qtd);

    const custoTabelaMes = mensalTabela * (1 - pctTabela / 100);
    const custoComPremissasMes = Math.max(0, custoTabelaMes + ajustePremissasMes);
    const mensalComPremissas = Math.max(0, mensalTabela + ajustePremissasMes);

    let mensalFinal = mensalComPremissas;
    let pctReal = mensalFinal > 0 ? ((mensalFinal - custoComPremissasMes) / mensalFinal) * 100 : 0;
    const modoMargem = item.margemModo || "padrao";

    if (modoMargem === "pct" && typeof item.margemCustomPct === "number" && isFinite(item.margemCustomPct)) {
      const m = Math.max(-90, Math.min(95, item.margemCustomPct));
      mensalFinal = custoComPremissasMes / (1 - m / 100);
      pctReal = m;
    } else if (modoMargem === "valor" && typeof item.valorNegociadoUnit === "number" && isFinite(item.valorNegociadoUnit) && item.valorNegociadoUnit > 0) {
      mensalFinal = item.valorNegociadoTipo === "vh"
        ? item.valorNegociadoUnit * horas * qtd
        : item.valorNegociadoUnit * qtd;
      pctReal = mensalFinal > 0 ? ((mensalFinal - custoComPremissasMes) / mensalFinal) * 100 : 0;
    }

    const vhOriginal = vhBase || 0;
    const heSabVh = vhOriginal * (1 + p.heSabPct / 100);
    const heDomVh = vhOriginal * (1 + p.heDomPct / 100);
    const heFerVh = vhOriginal * (1 + p.heFerPct / 100);
    const heMes = (heSabVh * p.heSabHoras + heDomVh * p.heDomHoras + heFerVh * p.heFerHoras) * qtd;

    const mobCobrada = p.mobIsentar ? 0 : p.mobValor * qtd;
    const desmobCobrada = p.desmobIsentar ? 0 : p.desmobValor * qtd;
    const mobTotal = mobCobrada + desmobCobrada;

    const unitFinal = mensalFinal / qtd;
    const vhFinal = baseResult.manual ? null : unitFinal / horas;
    const contratoFinal = (mensalFinal + heMes) * meses + mobTotal;

    const pctA = (db && db.margens && db.margens.A) || 15;
    const pctB = (db && db.margens && db.margens.B) || 10;
    const valorMargemReal = mensalFinal - custoComPremissasMes;

    return Object.assign({}, baseResult, {
      vh: vhFinal,
      unit: unitFinal,
      mensal: mensalFinal,
      heMes,
      mobCobrada,
      desmobCobrada,
      mobTotal,
      contrato: contratoFinal,
      pct: pctReal,
      pctTabela,
      custoBaseMes: custoComPremissasMes,
      valorMargemReal,
      ajustePremissasMes,
      heDetalhe: { heSabVh, heDomVh, heFerVh },
      comparativo: {
        pctA,
        pctB,
        pctReal,
        deltaVsA_pp: pctReal - pctA,
        deltaVsB_pp: pctReal - pctB,
        deltaReaisVsTabela: mensalFinal - mensalTabela
      }
    });
  }

  function aplicarImposto(valor, premissas, exibirLiquido) {
    if (!exibirLiquido || typeof valor !== "number" || !isFinite(valor)) return valor;
    const aliq = premissas && typeof premissas.aliquotaImpostoPct === "number" ? premissas.aliquotaImpostoPct : 16.33;
    return valor * (1 - aliq / 100);
  }

  global.GCPremissas = {
    INCLUSOS_PADRAO,
    defaultPremissas,
    sanearPremissas,
    calcularAjustesItem,
    aplicarImposto
  };
})(window);
