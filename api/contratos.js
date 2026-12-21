import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import { checkTableReadable, buildBillingBaseCte } from './_dw.js';
import {
  backofficeRestGet,
  backofficeRestUpsert,
  clientsMatchLoose,
  normalizeCnpj
} from './_backoffice_db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = fs.existsSync(path.join(process.cwd(), 'data', 'contratos-planilha.json'))
  ? path.join(process.cwd(), 'data', 'contratos-planilha.json')
  : path.resolve(__dirname, '..', 'data', 'contratos-planilha.json');

function classifyStatusPrazo(faltamDias) {
  if (faltamDias === null || faltamDias === undefined) return 'sem_data';
  if (faltamDias < 0) return 'vencido';
  if (faltamDias <= 30) return 'critico_30';
  if (faltamDias <= 90) return 'alerta_90';
  if (faltamDias <= 180) return 'atencao_180';
  return 'vigente';
}

function prazoOrderWeight(statusPrazo) {
  if (statusPrazo === 'critico_30') return 0;
  if (statusPrazo === 'alerta_90') return 1;
  if (statusPrazo === 'atencao_180') return 2;
  if (statusPrazo === 'vigente') return 3;
  if (statusPrazo === 'vencido') return 4;
  return 5;
}

function uniqueSorted(items) {
  return [...new Set(items.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function getTodayIsoFortaleza() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function diffDaysIso(targetIso, baseIso) {
  if (!targetIso || !baseIso) return null;
  const t = Date.parse(`${String(targetIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(baseIso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t) || Number.isNaN(b)) return null;
  return Math.round((t - b) / 86400000);
}

const MESES_ABREV = {
  jan: 'Jan', fev: 'Fev', mar: 'Mar', abr: 'Abr',
  mai: 'Mai', maio: 'Mai', jun: 'Jun', jul: 'Jul',
  ago: 'Ago', set: 'Set', out: 'Out', nov: 'Nov', dez: 'Dez',
  '01': 'Jan', '02': 'Fev', '03': 'Mar', '04': 'Abr',
  '05': 'Mai', '06': 'Jun', '07': 'Jul', '08': 'Ago',
  '09': 'Set', '10': 'Out', '11': 'Nov', '12': 'Dez'
};

export function extractDataReajuste(texto) {
  const s = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const full = s.match(/(?:pr[oó]x\.?\s*reajuste|per[ií]odo\s*de\s*reajuste|reajuste\s*(?:de\s*valor\s*)?(?:a\s*ser\s*realizado\s*)?(?:em|-)?)\s*[-:]?\s*(\d{2})\/(\d{2})\/(\d{4})/i);
  if (full) return `${full[1]}/${full[2]}/${full[3]}`;
  const re = /(?:pr[oó]x\.?\s*reajuste|per[ií]odo\s*de\s*reajuste|reajuste\s*(?:de\s*valor\s*)?(?:a\s*ser\s*realizado\s*)?(?:em|-)?)\s*[-:]?\s*([a-zç]+|\d{2})\/(\d{2,4})/gi;
  let lastMatch = null;
  for (const m of s.matchAll(re)) {
    const mes = MESES_ABREV[String(m[1] || '').toLowerCase()];
    let ano = String(m[2] || '');
    if (ano.length === 2) ano = `20${ano}`;
    if (mes && ano.length === 4) lastMatch = `${mes}/${ano}`;
  }
  return lastMatch;
}

function userCanEditContratos(user) {
  if (!user) return false;
  if (user.farolIsMaster) return true;
  const perfil = String(user.farolPerfilRelatorios || '').trim().toLowerCase();
  return perfil === 'editor' || perfil === 'admin';
}

function sanitizeIsoDate(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parseBitrixIsoDate(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return sanitizeIsoDate(s.slice(0, 10));
}

const BITRIX_VIGENCIA_FIELDS = {
  inicio: 'UF_CRM_1795008029033', // Vigência Inicial (date)
  fim: 'UF_CRM_1795008143114'     // Vigência Final (date)
};
const BITRIX_VIGENCIA_CACHE_TTL_MS = 2 * 60 * 1000;
let bitrixVigenciaCache = null;

async function fetchBitrixVigenciaFromApi(dealIds) {
  const hook = String(process.env.BITRIX_HOOK || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+\/rest\/\d+\/[A-Za-z0-9]+$/.test(hook) || !dealIds.length) {
    return { ok: false, map: new Map() };
  }

  const map = new Map();
  let okBatches = 0;

  for (let i = 0; i < dealIds.length; i += 50) {
    const chunk = dealIds.slice(i, i + 50);
    try {
      const res = await fetch(`${hook}/crm.deal.list.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filter: { ID: chunk },
          select: ['ID', BITRIX_VIGENCIA_FIELDS.inicio, BITRIX_VIGENCIA_FIELDS.fim]
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (json?.error || !Array.isArray(json?.result)) continue;
      okBatches += 1;

      for (const deal of json.result) {
        const id = String(deal?.ID || '').trim();
        if (!id) continue;
        const dataInicio = parseBitrixIsoDate(deal[BITRIX_VIGENCIA_FIELDS.inicio]);
        const dataFim = parseBitrixIsoDate(deal[BITRIX_VIGENCIA_FIELDS.fim]);
        if (dataInicio || dataFim) {
          map.set(id, { dataInicio, dataFim });
        }
      }
    } catch {
      // Falha pontual no Bitrix não deve derrubar a listagem de contratos
    }
  }

  return { ok: okBatches > 0, map };
}

async function fetchBitrixVigenciaFromDw(dealIds) {
  if (!dealIds.length) return { ok: false, map: new Map() };
  try {
    const pool = getPool();
    const permUf = await checkTableReadable(pool, 'stage_bitrix', 'b_crm_deal_uf');
    if (!permUf.canSelect) return { ok: false, map: new Map() };

    const colRes = await pool.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'stage_bitrix'
        AND table_name = 'b_crm_deal_uf'
        AND column_name IN ($1, $2)
    `, [BITRIX_VIGENCIA_FIELDS.inicio, BITRIX_VIGENCIA_FIELDS.fim]);

    const available = new Set(colRes.rows.map(r => r.column_name));
    const hasInicio = available.has(BITRIX_VIGENCIA_FIELDS.inicio);
    const hasFim = available.has(BITRIX_VIGENCIA_FIELDS.fim);
    if (!hasInicio && !hasFim) return { ok: false, map: new Map() };

    const selInicio = hasInicio ? `"${BITRIX_VIGENCIA_FIELDS.inicio}"::text AS data_inicio` : 'NULL::text AS data_inicio';
    const selFim = hasFim ? `"${BITRIX_VIGENCIA_FIELDS.fim}"::text AS data_fim` : 'NULL::text AS data_fim';

    const res = await pool.query(`
      SELECT "ID"::text AS deal_id, ${selInicio}, ${selFim}
      FROM stage_bitrix.b_crm_deal_uf
      WHERE "ID"::text = ANY($1::text[])
    `, [dealIds]);

    const map = new Map();
    for (const r of res.rows) {
      const dataInicio = parseBitrixIsoDate(r.data_inicio);
      const dataFim = parseBitrixIsoDate(r.data_fim);
      if (dataInicio || dataFim) {
        map.set(String(r.deal_id).trim(), { dataInicio, dataFim });
      }
    }
    return { ok: true, map };
  } catch {
    return { ok: false, map: new Map() };
  }
}

async function fetchBitrixVigenciaMap(dealIds, { forceRefresh = false } = {}) {
  const uniqueIds = [...new Set(dealIds.map(id => String(id || '').trim()).filter(id => /^\d+$/.test(id)))];
  if (!uniqueIds.length) {
    return { ok: false, fonte: 'none', map: new Map(), syncedCount: 0 };
  }

  const cacheKey = uniqueIds.slice().sort().join(',');
  if (
    !forceRefresh &&
    bitrixVigenciaCache &&
    bitrixVigenciaCache.key === cacheKey &&
    Date.now() < bitrixVigenciaCache.expiresAt
  ) {
    return bitrixVigenciaCache.value;
  }

  const apiRes = await fetchBitrixVigenciaFromApi(uniqueIds);
  if (apiRes.ok) {
    const value = {
      ok: true,
      fonte: 'bitrix_api',
      map: apiRes.map,
      syncedCount: apiRes.map.size
    };
    bitrixVigenciaCache = { key: cacheKey, expiresAt: Date.now() + BITRIX_VIGENCIA_CACHE_TTL_MS, value };
    return value;
  }

  const dwRes = await fetchBitrixVigenciaFromDw(uniqueIds);
  const value = {
    ok: dwRes.ok,
    fonte: dwRes.ok ? 'dw_b_crm_deal_uf' : 'unavailable',
    map: dwRes.map,
    syncedCount: dwRes.map.size
  };
  if (dwRes.ok) {
    bitrixVigenciaCache = { key: cacheKey, expiresAt: Date.now() + BITRIX_VIGENCIA_CACHE_TTL_MS, value };
  }
  return value;
}

function buildContractLookupKeys(numeroContrato) {
  const raw = String(numeroContrato || '').trim();
  if (!raw) return [];
  const keys = new Set([raw]);
  for (const part of raw.split('.')) {
    const clean = part.trim();
    if (clean.length >= 4) keys.add(clean);
  }
  return Array.from(keys);
}

async function fetchDwContractEnrichment() {
  try {
    const pool = getPool();
    const [permSd2, permMed] = await Promise.all([
      checkTableReadable(pool, 'stage_protheus', 'sd2010'),
      checkTableReadable(pool, 'comercial', 'protheus_gold_medicoes_pendentes')
    ]);

    const hojeIso = getTodayIsoFortaleza();
    const [hy, hm, hd] = hojeIso.split('-').map(Number);
    const start365Iso = new Date(Date.UTC(hy, hm - 1, hd - 365)).toISOString().slice(0, 10);
    const endExclIso = new Date(Date.UTC(hy, hm - 1, hd + 1)).toISOString().slice(0, 10);
    const currentMonthIso = hojeIso.slice(0, 7);
    const baseCte = buildBillingBaseCte({ startParam: '$1', endParam: '$2', escopo: 'pbix' });

    const [fatRes, medRes, fatHistRes] = await Promise.all([
      permSd2.canSelect
        ? pool.query(`
            ${baseCte}
            SELECT
              TRIM(numero_contrato) AS numero_contrato,
              MAX(NULLIF(TRIM(cliente), '')) AS cliente,
              REGEXP_REPLACE(COALESCE(cnpj::text, ''), '[^0-9]', '', 'g') AS cnpj,
              ROUND(COALESCE(SUM(valor_total), 0)::numeric, 2) AS faturamento_12m,
              ROUND(COALESCE(SUM(CASE WHEN mes_iso = $3 THEN valor_total ELSE 0 END), 0)::numeric, 2) AS faturamento_mes,
              MAX(emissao::text) AS ultima_nf,
              MAX(NULLIF(TRIM(margem), '')) AS margem
            FROM faturamento_base
            WHERE NOT is_expurgo
              AND NULLIF(TRIM(COALESCE(numero_contrato, '')), '') IS NOT NULL
            GROUP BY 1, 3
          `, [start365Iso, endExclIso, currentMonthIso]).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),
      permMed.canSelect
        ? pool.query(`
            SELECT
              TRIM(COALESCE(numero_contrato::text, '')) AS numero_contrato,
              MAX(NULLIF(TRIM(cliente), '')) AS cliente,
              REGEXP_REPLACE(COALESCE(cnpj::text, ''), '[^0-9]', '', 'g') AS cnpj,
              MAX(COALESCE(valor_global, 0))::numeric AS valor_global,
              MAX(NULLIF(TRIM(situacao), '')) AS situacao,
              MAX(NULLIF(TRIM(modalidade), '')) AS modalidade
            FROM comercial.protheus_gold_medicoes_pendentes
            WHERE NULLIF(TRIM(COALESCE(numero_contrato::text, '')), '') IS NOT NULL
            GROUP BY 1, 3
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),
      permSd2.canSelect
        ? pool.query(`
            SELECT
              TRIM(d2_ynumctr) AS numero_contrato,
              ROUND(COALESCE(SUM(d2_total), 0)::numeric, 2) AS faturamento_total
            FROM stage_protheus.sd2010
            WHERE COALESCE(TRIM(d_e_l_e_t_), '') <> '*'
              AND NULLIF(TRIM(COALESCE(d2_ynumctr, '')), '') IS NOT NULL
            GROUP BY 1
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] })
    ]);

    const fatMap = new Map();
    for (const r of fatRes.rows) {
      if (!fatMap.has(r.numero_contrato)) fatMap.set(r.numero_contrato, []);
      fatMap.get(r.numero_contrato).push(r);
    }

    const fatHistMap = new Map();
    for (const r of (fatHistRes?.rows || [])) {
      fatHistMap.set(r.numero_contrato, toNumber(r.faturamento_total));
    }

    const medMap = new Map();
    for (const r of medRes.rows) {
      if (!medMap.has(r.numero_contrato)) medMap.set(r.numero_contrato, []);
      medMap.get(r.numero_contrato).push(r);
    }

    return { ok: true, fatMap, fatHistMap, medMap };
  } catch {
    return { ok: false, fatMap: new Map(), fatHistMap: new Map(), medMap: new Map() };
  }
}

function matchDwRecord(map, numeroContrato, cliente, cnpj) {
  const cleanCnpj = normalizeCnpj(cnpj);
  const keys = buildContractLookupKeys(numeroContrato);
  for (const key of keys) {
    const candidates = map.get(key) || [];
    for (const cand of candidates) {
      const candCnpj = normalizeCnpj(cand.cnpj);
      if (cleanCnpj && candCnpj && cleanCnpj === candCnpj) return cand;
      if (clientsMatchLoose(cliente, cand.cliente)) return cand;
    }
  }
  for (const key of keys) {
    if (key.length < 5) continue;
    const candidates = map.get(key) || [];
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

export async function buildContratosPayload({ canEdit = false, forceRefresh = false } = {}) {
  const bitrixPortal = String(process.env.BITRIX_PORTAL_URL || 'https://grupocordeiro.bitrix24.com.br').trim().replace(/\/+$/, '');
  const hojeIso = getTodayIsoFortaleza();

  const [dbResult, dwEnrich] = await Promise.all([
    backofficeRestGet('contratos', 'ativo=eq.true&order=data_fim.asc.nullslast'),
    fetchDwContractEnrichment()
  ]);

  let sourceRows = [];
  let fonte = 'supabase_backoffice_contratos';
  let planilhaMeta = { dataReferenciaPlanilha: null, importadoEm: null };

  if (dbResult.disponivel) {
    sourceRows = dbResult.rows.map(r => ({
      id: r.numero_contrato,
      numeroSeq: r.numero_seq || null,
      bitrixDealId: r.deal_id ? String(r.deal_id) : null,
      titulo: r.titulo,
      cliente: r.cliente,
      cnpj: r.cnpj || null,
      consultor: r.consultor || 'Sem consultor',
      unidade: r.unidade || 'Não informado',
      tipoContrato: r.tipo_contrato || 'Não informado',
      contratoAssinado: r.contrato_assinado || null,
      indiceReajuste: r.indice_reajuste || null,
      dataReajuste: r.data_reajuste || null,
      observacao: r.observacao || null,
      etapa: r.etapa || 'Em andamento',
      equipamentos: r.equipamentos || '',
      valor: toNumber(r.valor),
      dataInicio: r.data_inicio || null,
      dataFim: r.data_fim || null,
      origem: r.origem || 'pgc_planilha',
      atualizadoPor: r.atualizado_por || null,
      atualizadoEm: r.atualizado_em || null
    }));
  } else {
    fonte = 'planilha_pgc_consolidada';
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const planilha = JSON.parse(raw);
    planilhaMeta = {
      dataReferenciaPlanilha: planilha.dataReferenciaPlanilha || null,
      importadoEm: planilha.importadoEm || null
    };
    sourceRows = planilha.contratos || [];
  }

  const bitrixVigencia = await fetchBitrixVigenciaMap(
    sourceRows.map(r => r.bitrixDealId),
    { forceRefresh }
  );

  const contratos = sourceRows.map(row => {
    const bitrixDealId = row.bitrixDealId ? String(row.bitrixDealId).trim() : null;
    const bxVig = bitrixDealId ? bitrixVigencia.map.get(bitrixDealId) : null;
    const dataInicio = bxVig?.dataInicio || row.dataInicio || null;
    const dataFim = bxVig?.dataFim || row.dataFim || null;
    const faltamDias = diffDaysIso(dataFim, hojeIso);
    const vigenciaDias = diffDaysIso(dataFim, dataInicio);
    const statusPrazo = classifyStatusPrazo(faltamDias);
    const contratoAssinado = row.contratoAssinado || null;
    const assinaturaPendente =
      contratoAssinado !== null &&
      ['não', 'nao'].includes(String(contratoAssinado).trim().toLowerCase());

    const fatMatch = dwEnrich.ok ? matchDwRecord(dwEnrich.fatMap, row.id, row.cliente, row.cnpj) : null;
    const medMatch = dwEnrich.ok ? matchDwRecord(dwEnrich.medMap, row.id, row.cliente, row.cnpj) : null;

    const valorGlobal = Number(row.valor || 0) > 0
      ? Number(row.valor)
      : toNumber(medMatch?.valor_global);

    let valorTotalFat = toNumber(fatMatch?.faturamento_12m);
    if (dwEnrich.ok && dwEnrich.fatHistMap) {
      for (const k of buildContractLookupKeys(row.id)) {
        if (dwEnrich.fatHistMap.has(k)) {
          valorTotalFat = toNumber(dwEnrich.fatHistMap.get(k));
          break;
        }
      }
    }

    let valorPrevFat = 0;
    if (valorGlobal > 0) {
      if (dataInicio && dataFim && vigenciaDias && vigenciaDias > 0) {
        const decorridos = diffDaysIso(hojeIso, dataInicio);
        const diasPassados = decorridos === null ? 0 : Math.max(0, Math.min(vigenciaDias, decorridos));
        valorPrevFat = Number(((valorGlobal * diasPassados) / vigenciaDias).toFixed(2));
      } else {
        valorPrevFat = valorGlobal;
      }
    }
    const saldoContratual = Number(Math.max(valorGlobal - valorTotalFat, 0).toFixed(2));
    const tipoContratoResolvido =
      row.tipoContrato && row.tipoContrato !== 'Não informado'
        ? row.tipoContrato
        : (medMatch?.modalidade || 'Não informado');

    return {
      id: row.id,
      numeroSeq: row.numeroSeq || null,
      bitrixDealId,
      titulo: row.titulo,
      cliente: row.cliente,
      cnpj: normalizeCnpj(row.cnpj) || normalizeCnpj(fatMatch?.cnpj) || normalizeCnpj(medMatch?.cnpj) || null,
      consultor: row.consultor || 'Sem consultor',
      unidade: row.unidade || 'Não informado',
      tipoContrato: tipoContratoResolvido,
      contratoAssinado,
      indiceReajuste: row.indiceReajuste || null,
      dataReajuste: row.dataReajuste || extractDataReajuste(row.observacao) || null,
      observacao: row.observacao || null,
      aditivoPdf: null,
      stageId: null,
      etapa: row.etapa || 'Em andamento',
      equipamentos: row.equipamentos || '',
      valor: valorGlobal,
      valorGlobal,
      valorPrevFat,
      valorTotalFat,
      saldoContratual,
      faturamento12m: toNumber(fatMatch?.faturamento_12m),
      faturamentoMes: toNumber(fatMatch?.faturamento_mes),
      ultimaNf: fatMatch?.ultima_nf || null,
      margemProtheus: fatMatch?.margem || null,
      dataInicio,
      dataFim,
      vigenciaOrigem: (bxVig?.dataInicio || bxVig?.dataFim) ? 'bitrix' : 'cadastro',
      faltamDias,
      vigenciaDias,
      statusPrazo,
      assinaturaPendente,
      origem: row.origem || 'pgc_planilha',
      atualizadoPor: row.atualizadoPor || null,
      dataAtualizacao: row.atualizadoEm || planilhaMeta.importadoEm || null,
      bitrixUrl: bitrixDealId && bitrixPortal
        ? `${bitrixPortal}/crm/deal/details/${encodeURIComponent(bitrixDealId)}/`
        : null
    };
  });

  contratos.sort((a, b) => {
    const wA = prazoOrderWeight(a.statusPrazo);
    const wB = prazoOrderWeight(b.statusPrazo);
    if (wA !== wB) return wA - wB;
    if (a.faltamDias !== null && b.faltamDias !== null && a.faltamDias !== b.faltamDias) {
      return a.faltamDias - b.faltamDias;
    }
    if (a.faltamDias !== null && b.faltamDias === null) return -1;
    if (a.faltamDias === null && b.faltamDias !== null) return 1;
    return String(a.cliente || '').localeCompare(String(b.cliente || ''), 'pt-BR');
  });

  const resumo = {
    total: contratos.length,
    valorTotal: 0,
    faturamento12mTotal: 0,
    em180Dias: 0,
    valor180Dias: 0,
    critico30: 0,
    alerta90: 0,
    atencao180: 0,
    vigente: 0,
    vencido: 0,
    semData: 0,
    assinaturaPendente: 0
  };

  for (const item of contratos) {
    resumo.valorTotal += item.valor;
    resumo.faturamento12mTotal += item.faturamento12m;
    if (item.assinaturaPendente) resumo.assinaturaPendente += 1;

    if (item.statusPrazo === 'critico_30') {
      resumo.critico30 += 1;
      resumo.em180Dias += 1;
      resumo.valor180Dias += item.valor;
    } else if (item.statusPrazo === 'alerta_90') {
      resumo.alerta90 += 1;
      resumo.em180Dias += 1;
      resumo.valor180Dias += item.valor;
    } else if (item.statusPrazo === 'atencao_180') {
      resumo.atencao180 += 1;
      resumo.em180Dias += 1;
      resumo.valor180Dias += item.valor;
    } else if (item.statusPrazo === 'vigente') {
      resumo.vigente += 1;
    } else if (item.statusPrazo === 'vencido') {
      resumo.vencido += 1;
    } else {
      resumo.semData += 1;
    }
  }

  const unidadesIndividuais = uniqueSorted(
    contratos.flatMap(c => String(c.unidade || '').split(',').map(part => part.trim()).filter(Boolean))
  );

  const ultimaEdicaoDb = dbResult.disponivel
    ? contratos.map(c => c.dataAtualizacao).filter(Boolean).sort().pop() || null
    : null;

  return {
    ok: true,
    geradoEm: new Date().toISOString(),
    fonte,
    canEdit,
    dwEnriched: dwEnrich.ok,
    persistencia: {
      disponivel: dbResult.disponivel,
      motivo: dbResult.motivo
    },
    camposNovosSincronizados: {
      vigenciaBitrix: bitrixVigencia.ok,
      vigenciaBitrixFonte: bitrixVigencia.fonte,
      vigenciaBitrixDeals: bitrixVigencia.syncedCount
    },
    atualizacao: {
      planilha: planilhaMeta.dataReferenciaPlanilha,
      importadoEm: ultimaEdicaoDb || planilhaMeta.importadoEm
    },
    resumo,
    filtros: {
      unidades: unidadesIndividuais,
      consultores: uniqueSorted(contratos.map(c => c.consultor)),
      etapas: uniqueSorted(contratos.map(c => c.etapa)),
      tipos: uniqueSorted(contratos.map(c => c.tipoContrato))
    },
    contratos
  };
}

export default async function handler(req, res) {
  const user = await requireAdminMaster(req, res, { reportKey: 'contratos' });
  if (!user) return;

  const canEdit = userCanEditContratos(user);

  if (req.method === 'POST') {
    if (!canEdit) {
      return res.status(403).json({
        ok: false,
        error: 'Seu perfil possui apenas permissão de leitura em Gestão de Contratos.'
      });
    }

    try {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      const numeroContrato = String(body?.numero_contrato ?? body?.id ?? '').trim();
      const cliente = String(body?.cliente || '').trim();
      const titulo = String(body?.titulo || body?.equipamentos || '').trim();

      if (!numeroContrato) {
        return res.status(400).json({ ok: false, error: 'Informe o número do contrato.' });
      }
      if (!cliente) {
        return res.status(400).json({ ok: false, error: 'Informe o cliente.' });
      }
      if (!titulo) {
        return res.status(400).json({ ok: false, error: 'Informe o objeto / equipamentos do contrato.' });
      }

      const rawDealId = String(body?.deal_id ?? body?.bitrixDealId ?? '').trim();
      let dealId = null;
      if (rawDealId) {
        if (!/^\d+$/.test(rawDealId)) {
          return res.status(400).json({ ok: false, error: 'ID do card Bitrix deve conter apenas números.' });
        }
        dealId = Number(rawDealId);
      }

      const row = {
        numero_contrato: numeroContrato,
        deal_id: dealId,
        cliente,
        cnpj: normalizeCnpj(body?.cnpj) || null,
        titulo,
        equipamentos: String(body?.equipamentos || titulo).trim() || null,
        unidade: String(body?.unidade || 'Não informado').trim() || 'Não informado',
        consultor: String(body?.consultor || 'Sem consultor').trim() || 'Sem consultor',
        tipo_contrato: String(body?.tipo_contrato ?? body?.tipoContrato ?? 'Não informado').trim() || 'Não informado',
        etapa: String(body?.etapa || 'Em andamento').trim() || 'Em andamento',
        contrato_assinado: body?.contrato_assinado ? String(body.contrato_assinado).trim() : null,
        indice_reajuste: body?.indice_reajuste ? String(body.indice_reajuste).trim() : null,
        data_reajuste: body?.data_reajuste ? String(body.data_reajuste).trim() : null,
        data_inicio: sanitizeIsoDate(body?.data_inicio),
        data_fim: sanitizeIsoDate(body?.data_fim),
        valor: Number.isFinite(Number(body?.valor)) ? Number(body.valor) : 0,
        observacao: body?.observacao ? String(body.observacao).trim() : null,
        ativo: body?.ativo === undefined ? true : Boolean(body.ativo),
        origem: String(body?.origem || 'farol_editor').trim(),
        atualizado_por: String(user.email || '').trim().toLowerCase()
      };

      const saved = await backofficeRestUpsert('contratos', 'numero_contrato', row);
      if (!saved.ok) {
        return res.status(saved.status).json({ ok: false, error: saved.error });
      }
      return res.status(200).json({ ok: true, record: saved.record });
    } catch (err) {
      console.error('Erro POST /api/contratos:', err);
      return res.status(500).json({ ok: false, error: 'Erro interno ao salvar o contrato.' });
    }
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  try {
    const forceRefresh = String(req.query?.refresh || '') === '1';
    const payload = await buildContratosPayload({ canEdit, forceRefresh });
    return res.status(200).json(payload);
  } catch (error) {
    console.error('Falha ao carregar contratos:', error);
    return res.status(500).json({ ok: false, error: 'Não foi possível carregar os contratos agora.' });
  }
}
