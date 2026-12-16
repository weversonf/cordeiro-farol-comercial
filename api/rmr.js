import fs from 'fs';
import path from 'path';
import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import {
  buildBillingBaseCte,
  COMMERCIAL_TES,
  EXPURGO_CONTRATO_SERIE,
  EXPURGO_FILIAIS,
  EXPURGO_VENDEDORES,
  mapIndicadorUnitName,
  normalizeDealUnitSql,
  PBIX_FILIAIS,
  REVENUE_CFOPS,
  safeNumericDealSql,
  UNIT_FROM_CC3_SQL
} from './_dw.js';
import { queryInadimplencia } from './_inad_query.js';
import { REGRAS_PADRAO } from './_inad_rules.js';

function loadRmrBaseOficial() {
  try {
    const pCwd = path.join(process.cwd(), 'data', 'rmr-base-oficial.json');
    if (fs.existsSync(pCwd)) {
      return JSON.parse(fs.readFileSync(pCwd, 'utf8'));
    }
    const fileUrl = new URL('../data/rmr-base-oficial.json', import.meta.url);
    return JSON.parse(fs.readFileSync(fileUrl, 'utf8'));
  } catch {
    return { metasExecutivos: [], unidadesRmr: [], medicoesPendentes: [] };
  }
}

const EXPURGO_UNIDADES_SET = new Set(['CM Máquinas', 'Central ADM', 'Metalmecânica', 'Outras / Controladoria']);

const ORDEM_UNIDADES_RMR = ['Complexo', 'Norte', 'Pecém', 'Transportes', 'Wind', 'Engenharia'];

function getUnitOrderIndex(unidade) {
  const idx = ORDEM_UNIDADES_RMR.indexOf(String(unidade || '').trim());
  return idx === -1 ? 999 : idx;
}

function sortByUnitOrder(list, key = 'unidade') {
  return [...(list || [])].sort((a, b) => {
    const ia = getUnitOrderIndex(a?.[key]);
    const ib = getUnitOrderIndex(b?.[key]);
    if (ia !== ib) return ia - ib;
    return String(a?.[key] || '').localeCompare(String(b?.[key] || ''), 'pt-BR');
  });
}

let cacheBitrixTempC4 = { ts: 0, map: {} };
async function getBitrixTemperaturasC4() {
  const agora = Date.now();
  if (agora - cacheBitrixTempC4.ts < 60 * 1000 && Object.keys(cacheBitrixTempC4.map).length > 0) {
    return cacheBitrixTempC4.map;
  }
  const webhook = process.env.BITRIX_WEBHOOK_URL || 'https://grupocordeiro.bitrix24.com.br/rest/15605/83aqgne7c875cvkz';
  const map = {};
  try {
    let start = 0;
    while (true) {
      const url = `${webhook.replace(/\/$/, '')}/crm.deal.list.json?filter[CATEGORY_ID]=19&filter[STAGE_SEMANTIC_ID]=P&select[]=ID&select[]=UF_CRM_1793185794697&start=${start}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) break;
      const data = await res.json();
      if (!data.result || !Array.isArray(data.result) || !data.result.length) break;
      for (const d of data.result) {
        const raw = String(d.UF_CRM_1793185794697 || '').trim();
        if (raw === '14580' || raw.toLowerCase().includes('quente')) map[String(d.ID)] = 'quente';
        else if (raw === '14582' || raw.toLowerCase().includes('morno')) map[String(d.ID)] = 'morno';
        else if (raw === '14584' || raw.toLowerCase().includes('frio')) map[String(d.ID)] = 'frio';
        else map[String(d.ID)] = 'sem_temperatura';
      }
      if (!data.next) break;
      start = data.next;
    }
    if (Object.keys(map).length > 0) {
      cacheBitrixTempC4 = { ts: agora, map };
    }
  } catch (err) {
    console.warn('Falha ao buscar temperaturas Bitrix C4:', err.message);
  }
  return Object.keys(map).length > 0 ? map : cacheBitrixTempC4.map;
}

function isCanceladoOuDeclinado(motivoRaw) {
  if (!motivoRaw) return false;
  const m = String(motivoRaw)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (m.includes('limpeza crm') || m.includes('executivo anterior')) return true;
  if (m.includes('cancelad') || m.includes('cancelou') || m.includes('cancelar') || m.includes('cancelamento')) return true;
  if (m.includes('declinad') || m.includes('declinou')) return true;
  if (m.includes('desist') || m.includes('desprogram') || m.includes('primariz')) return true;
  if (m.includes('orientativ') || m.includes('referencial') || m.includes('conhecer os precos') || m.includes('conhecer precos') || m.includes('nao apresentou proposta')) return true;
  if (m.includes('inadimpl')) return true;
  if (m.includes('nao ira mais realizar') || m.includes('nao vai mais necessitar') || m.includes('nao vamos mais precisar') || m.includes('nao vao mais precisar')) return true;
  if (m.includes('optou por nao continuar') || m.includes('optou em nao continuar')) return true;
  if (m.includes('nao precisou dos equipamentos') || m.includes('nao sera mais necessario')) return true;
  if (m.includes('atividade nao realizada') || m.includes('servico nao executado') || m.includes('operacao nao foi viabilizada')) return true;
  if (m.includes('nao aprovad') || m.includes('nao aprovou') || m.includes('aprovacao negada') || m.includes('sem aprovacao do cliente')) return true;
  if (m.includes('invalid') || m.includes('licitac') || m.includes('edital') || m.includes('concorrendo a um tac')) return true;
  return false;
}

function getStageWeight(stageId, categoryId) {
  const s = String(stageId || '');
  if (s === 'C19:PREPAYMENT_INVOIC') return { peso: 0.5, grupo: 'Curto Prazo (1-2m)', etapaLabel: 'Fechamento Curto Prazo' };
  if (s === 'C19:PREPARATION') return { peso: 0.25, grupo: 'Médio Prazo (3-5m)', etapaLabel: 'Fechamento Médio Prazo' };
  if (s === 'C19:NEW') return { peso: 0.1, grupo: 'Longo Prazo (6-12m)', etapaLabel: 'Fechamento Longo Prazo' };
  if (s === 'C4:UC_RPFFJU' || s === 'C4:UC_2ZQLVL') return { peso: 0.9, grupo: 'Ganho / Atendimento', etapaLabel: 'Ganho / Em Atendimento' };
  if (s === 'C4:UC_JDNYZT' || s === 'C4:UC_FOYMHF' || s === 'C4:UC_VHKW1X') return { peso: 0.85, grupo: 'Contratação / Jurídico', etapaLabel: 'Contrato / Jurídico / Assinatura' };
  if (s === 'C4:UC_14YH5M' || s === 'C4:UC_9K4V7E') return { peso: 0.55, grupo: 'Negociação / Proposta', etapaLabel: 'Em Negociação / Mobilização' };
  if (s === 'C4:UC_MJVUDX' || s === 'C4:UC_3I7OLC' || s === 'C4:UC_PTGX4A') return { peso: 0.35, grupo: 'Qualificação Técnica/Crédito', etapaLabel: 'Avaliação Técnica / Crédito' };
  if (String(categoryId) === '4') return { peso: 0.15, grupo: 'Prospecção / Demanda', etapaLabel: 'Prospecção / Avaliação Inicial' };
  return { peso: 0.2, grupo: 'Pipeline Comercial', etapaLabel: s || 'Sem etapa' };
}

function addMonths(year, month, delta) {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    mesIso: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  };
}

function monthRangeDates(year, monthStart, monthEndInclusive) {
  const start = `${year}-${String(monthStart).padStart(2, '0')}-01`;
  const next = addMonths(year, monthEndInclusive, 1);
  const endExclusive = `${next.year}-${String(next.month).padStart(2, '0')}-01`;
  return { start, endExclusive };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  const user = await requireAdminMaster(req, res, { reportKey: 'rmr' });
  if (!user) return;

  // Data atual em BRT (-03:00)
  const nowBr = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const currentYear = nowBr.getUTCFullYear();
  const currentMonth = nowBr.getUTCMonth() + 1;
  const defaultRefMonth = currentMonth > 1 ? currentMonth - 1 : 12;
  const defaultRefYear = currentMonth > 1 ? currentYear : currentYear - 1;

  const reqYear = Number(req.query?.year);
  const reqMonth = Number(req.query?.month);
  const year = Number.isInteger(reqYear) && reqYear >= 2023 && reqYear <= currentYear + 1 ? reqYear : defaultRefYear;
  const month = Number.isInteger(reqMonth) && reqMonth >= 1 && reqMonth <= 12
    ? reqMonth
    : (year === defaultRefYear ? defaultRefMonth : 12);

  const escopo = req.query?.escopo === 'all' ? 'all' : 'pbix';
  const incluirExpurgos = req.query?.incluirExpurgos === '1';
  const forceRefresh = req.query?.refresh === '1';

  const cacheKey = `${year}-${month}-${escopo}-${incluirExpurgos ? '1' : '0'}`;
  const RMR_CACHE_TTL_MS = 3 * 60 * 1000;
  if (!globalThis.__rmrResponseCache) globalThis.__rmrResponseCache = new Map();
  const cachedEntry = !forceRefresh ? globalThis.__rmrResponseCache.get(cacheKey) : null;
  if (cachedEntry && (Date.now() - cachedEntry.ts) < RMR_CACHE_TTL_MS) {
    return res.status(200).json(cachedEntry.payload);
  }

  const mesRefIso = `${year}-${String(month).padStart(2, '0')}`;
  const prevM = addMonths(year, month, -1);
  const prevMesIso = prevM.mesIso;
  const prevYear = year - 1;

  // Consultamos o ano inteiro selecionado (para série mensal + YTD) e o ano anterior inteiro (para YoY mensal e acumulado)
  const { start: yearStart, endExclusive: yearEndExcl } = monthRangeDates(year, 1, 12);
  const { start: prevYearStart, endExclusive: prevYearEndExcl } = monthRangeDates(prevYear, 1, 12);

  const valorExpr = incluirExpurgos
    ? 'valor_total'
    : 'CASE WHEN NOT is_expurgo THEN valor_total ELSE 0 END';

  try {
    const pool = getPool();

    const baseCte = buildBillingBaseCte({ startParam: '$1', endParam: '$2', escopo });

    const PRIV_CACHE_TTL_MS = 10 * 60 * 1000;
    let privMap = globalThis.__rmrPrivCache && (Date.now() - globalThis.__rmrPrivCache.ts) < PRIV_CACHE_TTL_MS
      ? globalThis.__rmrPrivCache.map
      : null;

    if (!privMap) {
      const privBatchRes = await pool.query(`
        SELECT
          n.nspname || '.' || c.relname AS obj,
          (has_schema_privilege(current_user, n.nspname, 'USAGE')
           AND pg_catalog.has_table_privilege(current_user, c.oid, 'SELECT')) AS can_select
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE (n.nspname = 'comercial' AND c.relname IN (
          'protheus_gold_medicoes_pendentes',
          'contratos_operacional',
          'fato_apropriacao_receita_mensal',
          'fato_tempo_etapa_negocio',
          'dim_motivo_perda',
          'fato_negocios'
        ))
        OR (n.nspname = 'stage_bitrix' AND c.relname = 'b_crm_deal')
        OR (n.nspname = 'stage_protheus' AND c.relname = 'se1010')
      `);
      privMap = Object.fromEntries(privBatchRes.rows.map(r => [r.obj, Boolean(r.can_select)]));
      globalThis.__rmrPrivCache = { ts: Date.now(), map: privMap };
    }
    const permMedicoes = { canSelect: Boolean(privMap['comercial.protheus_gold_medicoes_pendentes']) };
    const permContratosOp = { canSelect: Boolean(privMap['comercial.contratos_operacional']) };
    const permAprop = { canSelect: Boolean(privMap['comercial.fato_apropriacao_receita_mensal']) };
    const permTempoEtapa = { canSelect: Boolean(privMap['comercial.fato_tempo_etapa_negocio']) };
    const permNegocios = { canSelect: Boolean(privMap['comercial.fato_negocios']) };
    const permBitrixDeal = { canSelect: Boolean(privMap['stage_bitrix.b_crm_deal']) };
    const permSe1010 = { canSelect: Boolean(privMap['stage_protheus.se1010']) };

    const rmrProtheusAggQuery = `
      ${baseCte},
      mensal_agg AS (
        SELECT
          mes_iso AS mes,
          COALESCE(SUM(valor_total), 0) AS bruto,
          COALESCE(SUM(CASE WHEN NOT is_expurgo THEN valor_total ELSE 0 END), 0) AS liquido,
          COALESCE(SUM(CASE WHEN is_expurgo THEN valor_total ELSE 0 END), 0) AS expurgos,
          COUNT(DISTINCT (cod_filial || '-' || numero_documento || '-' || serie)) AS qtd_nfs,
          COUNT(DISTINCT cod_cliente) AS qtd_clientes
        FROM faturamento_base
        GROUP BY 1
        ORDER BY 1
      ),
      unidades_agg AS (
        SELECT
          unidade,
          COALESCE(SUM(CASE WHEN mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS realizado_mes,
          COALESCE(SUM(CASE WHEN mes_iso >= $4 AND mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS realizado_s2,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS realizado_ytd,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 THEN valor_total ELSE 0 END), 0) AS bruto_ytd,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 AND is_expurgo THEN valor_total ELSE 0 END), 0) AS expurgo_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 THEN (cod_filial || '-' || numero_documento || '-' || serie) END) AS qtd_nfs_ytd
        FROM faturamento_base
        GROUP BY 1
        ORDER BY realizado_ytd DESC
      ),
      unidades_mes_agg AS (
        SELECT
          unidade,
          mes_iso AS mes,
          COALESCE(SUM(${valorExpr}), 0) AS valor
        FROM faturamento_base
        WHERE mes_iso <= $3
        GROUP BY 1, 2
      ),
      executivos_agg AS (
        SELECT
          CASE
            WHEN TRIM(COALESCE(cod_vendedor, '')) = '000056' AND unidade <> 'Norte' THEN '000016'
            WHEN COALESCE(NULLIF(TRIM(cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN TRIM(cod_vendedor)
            ELSE '000016'
          END AS cod_vendedor,
          CASE
            WHEN TRIM(COALESCE(cod_vendedor, '')) = '000056' AND unidade <> 'Norte' THEN 'CORDEIRO GUINDASTES (Institucional)'
            WHEN COALESCE(NULLIF(TRIM(cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN executivo
            ELSE 'CORDEIRO GUINDASTES (Institucional)'
          END AS executivo,
          COALESCE(SUM(CASE WHEN mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS realizado_mes,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS realizado_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 THEN (cod_filial || '-' || numero_documento || '-' || serie) END) AS qtd_nfs_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 THEN cliente END) AS qtd_clientes_ytd
        FROM faturamento_base
        GROUP BY 1, 2
        ORDER BY realizado_ytd DESC
      ),
      clientes_agg AS (
        SELECT
          cliente,
          MAX(cnpj) AS cnpj,
          MODE() WITHIN GROUP (ORDER BY unidade) AS unidade_principal,
          MODE() WITHIN GROUP (ORDER BY executivo) AS executivo_principal,
          COALESCE(SUM(CASE WHEN mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 THEN (cod_filial || '-' || numero_documento || '-' || serie) END) AS qtd_nfs_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 AND NULLIF(numero_contrato, '') IS NOT NULL THEN numero_contrato END) AS qtd_contratos_ytd
        FROM faturamento_base
        WHERE mes_iso <= $3
        GROUP BY 1
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY valor_ytd DESC
        LIMIT 30
      ),
      contratos_agg AS (
        SELECT
          numero_contrato,
          MAX(cliente) AS cliente,
          MODE() WITHIN GROUP (ORDER BY unidade) AS unidade,
          MODE() WITHIN GROUP (ORDER BY executivo) AS executivo,
          COALESCE(SUM(CASE WHEN mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN mes_iso <= $3 THEN (cod_filial || '-' || numero_documento || '-' || serie) END) AS qtd_nfs_ytd,
          MAX(emissao) AS ultima_emissao
        FROM faturamento_base
        WHERE mes_iso <= $3
          AND NULLIF(numero_contrato, '') IS NOT NULL
        GROUP BY 1
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY valor_ytd DESC
        LIMIT 25
      ),
      clientes_contratos_agg AS (
        SELECT
          fb.cliente,
          COALESCE(NULLIF(TRIM(fb.numero_contrato), ''), 'SEM_CONTRATO') AS numero_contrato,
          MODE() WITHIN GROUP (ORDER BY fb.unidade) AS unidade,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND fb.cliente IN (SELECT cliente FROM clientes_agg)
        GROUP BY 1, 2
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY fb.cliente, valor_ytd DESC
      ),
      contratos_itens_agg AS (
        SELECT
          fb.cliente,
          COALESCE(NULLIF(TRIM(fb.numero_contrato), ''), 'SEM_CONTRATO') AS numero_contrato,
          COALESCE(NULLIF(TRIM(fb.cod_produto), ''), '—') AS cod_produto,
          COALESCE(NULLIF(TRIM(fb.produto), ''), 'Produto não identificado') AS produto,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 AND (NOT is_expurgo OR ${incluirExpurgos ? 'TRUE' : 'FALSE'}) THEN fb.quantidade ELSE 0 END), 0) AS quantidade,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND (
            fb.cliente IN (SELECT cliente FROM clientes_agg)
            OR fb.numero_contrato IN (SELECT numero_contrato FROM contratos_agg)
          )
        GROUP BY 1, 2, 3, 4
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY valor_ytd DESC
      ),
      unid_clientes_agg AS (
        SELECT
          fb.unidade,
          fb.cliente,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND fb.unidade IN ('Wind', 'Norte', 'Pecém', 'Complexo', 'Engenharia', 'Transportes')
        GROUP BY 1, 2
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY fb.unidade, valor_ytd DESC
      ),
      unid_contratos_agg AS (
        SELECT
          fb.unidade,
          fb.cliente,
          COALESCE(NULLIF(TRIM(fb.numero_contrato), ''), 'SEM_CONTRATO') AS numero_contrato,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND fb.unidade IN ('Wind', 'Norte', 'Pecém', 'Complexo', 'Engenharia', 'Transportes')
        GROUP BY 1, 2, 3
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY fb.unidade, fb.cliente, valor_ytd DESC
      ),
      unid_itens_agg AS (
        SELECT
          fb.unidade,
          fb.cliente,
          COALESCE(NULLIF(TRIM(fb.numero_contrato), ''), 'SEM_CONTRATO') AS numero_contrato,
          COALESCE(NULLIF(TRIM(fb.cod_produto), ''), '—') AS cod_produto,
          COALESCE(NULLIF(TRIM(fb.produto), ''), 'Produto não identificado') AS produto,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN fb.quantidade ELSE 0 END), 0) AS quantidade,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND fb.unidade IN ('Wind', 'Norte', 'Pecém', 'Complexo', 'Engenharia', 'Transportes')
        GROUP BY 1, 2, 3, 4, 5
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY valor_ytd DESC
      ),
      exec_clientes_agg AS (
        SELECT
          CASE
            WHEN TRIM(COALESCE(fb.cod_vendedor, '')) = '000056' AND fb.unidade <> 'Norte' THEN '000016'
            WHEN COALESCE(NULLIF(TRIM(fb.cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN TRIM(fb.cod_vendedor)
            ELSE '000016'
          END AS cod_vendedor,
          fb.cliente,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
        GROUP BY 1, 2
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY 1, valor_ytd DESC
      ),
      exec_contratos_agg AS (
        SELECT
          CASE
            WHEN TRIM(COALESCE(fb.cod_vendedor, '')) = '000056' AND fb.unidade <> 'Norte' THEN '000016'
            WHEN COALESCE(NULLIF(TRIM(fb.cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN TRIM(fb.cod_vendedor)
            ELSE '000016'
          END AS cod_vendedor,
          fb.cliente,
          COALESCE(NULLIF(TRIM(fb.numero_contrato), ''), 'SEM_CONTRATO') AS numero_contrato,
          MODE() WITHIN GROUP (ORDER BY fb.unidade) AS unidade,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_mes,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd,
          COUNT(DISTINCT CASE WHEN fb.mes_iso <= $3 THEN (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie) END) AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
        GROUP BY 1, 2, 3
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY 1, 2, valor_ytd DESC
      ),
      exec_itens_agg AS (
        SELECT
          CASE
            WHEN TRIM(COALESCE(fb.cod_vendedor, '')) = '000056' AND fb.unidade <> 'Norte' THEN '000016'
            WHEN COALESCE(NULLIF(TRIM(fb.cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN TRIM(fb.cod_vendedor)
            ELSE '000016'
          END AS cod_vendedor,
          CASE
            WHEN TRIM(COALESCE(fb.cod_vendedor, '')) = '000056' AND fb.unidade <> 'Norte' THEN 'CORDEIRO GUINDASTES (Institucional)'
            WHEN COALESCE(NULLIF(TRIM(fb.cod_vendedor), ''), 'SEM_COD') IN ('000056', '000036', '000057', '000058', '0050', '059') THEN fb.executivo
            ELSE 'CORDEIRO GUINDASTES (Institucional)'
          END AS executivo,
          COALESCE(NULLIF(TRIM(fb.produto), ''), 'Produto não identificado') AS produto,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
        GROUP BY 1, 2, 3
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY 1, valor_ytd DESC
      ),
      ctr_itens_all_agg AS (
        SELECT
          TRIM(fb.numero_contrato) AS numero_contrato,
          COALESCE(NULLIF(TRIM(fb.cod_produto), ''), '—') AS cod_produto,
          COALESCE(NULLIF(TRIM(fb.produto), ''), 'Produto não identificado') AS produto,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN fb.quantidade ELSE 0 END), 0) AS quantidade,
          COALESCE(SUM(CASE WHEN fb.mes_iso <= $3 THEN ${valorExpr} ELSE 0 END), 0) AS valor_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND NULLIF(TRIM(fb.numero_contrato), '') IS NOT NULL
        GROUP BY 1, 2, 3
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
        ORDER BY 1, valor_ytd DESC
      ),
      clientes_ano_novos AS (
        SELECT
          TRIM(COALESCE(fb.cod_cliente, '')) AS cod_cliente,
          MODE() WITHIN GROUP (ORDER BY fb.cliente) AS cliente,
          MODE() WITHIN GROUP (ORDER BY fb.unidade) AS unidade,
          MODE() WITHIN GROUP (ORDER BY fb.executivo) AS executivo,
          TO_CHAR(MIN(fb.emissao), 'YYYY-MM-DD') AS primeira_emissao_ano,
          COALESCE(SUM(CASE WHEN fb.mes_iso = $3 THEN ${valorExpr} ELSE 0 END), 0) AS fat_mes,
          COALESCE(SUM(${valorExpr}), 0) AS fat_ytd,
          COUNT(DISTINCT (fb.cod_filial || '-' || fb.numero_documento || '-' || fb.serie))::int AS qtd_nfs_ytd
        FROM faturamento_base fb
        WHERE fb.mes_iso <= $3
          AND NOT fb.is_expurgo
        GROUP BY 1
        HAVING COALESCE(SUM(${valorExpr}), 0) > 0
      )
      SELECT
        COALESCE((SELECT JSON_AGG(mensal_agg) FROM mensal_agg), '[]'::json) AS mensal,
        COALESCE((SELECT JSON_AGG(unidades_agg) FROM unidades_agg), '[]'::json) AS unidades,
        COALESCE((SELECT JSON_AGG(unidades_mes_agg) FROM unidades_mes_agg), '[]'::json) AS unidades_mes,
        COALESCE((SELECT JSON_AGG(executivos_agg) FROM executivos_agg), '[]'::json) AS executivos,
        COALESCE((SELECT JSON_AGG(clientes_agg) FROM clientes_agg), '[]'::json) AS clientes,
        COALESCE((SELECT JSON_AGG(contratos_agg) FROM contratos_agg), '[]'::json) AS contratos,
        COALESCE((SELECT JSON_AGG(clientes_contratos_agg) FROM clientes_contratos_agg), '[]'::json) AS clientes_contratos,
        COALESCE((SELECT JSON_AGG(contratos_itens_agg) FROM contratos_itens_agg), '[]'::json) AS contratos_itens,
        COALESCE((SELECT JSON_AGG(unid_clientes_agg) FROM unid_clientes_agg), '[]'::json) AS unid_clientes,
        COALESCE((SELECT JSON_AGG(unid_contratos_agg) FROM unid_contratos_agg), '[]'::json) AS unid_contratos,
        COALESCE((SELECT JSON_AGG(unid_itens_agg) FROM unid_itens_agg), '[]'::json) AS unid_itens,
        COALESCE((SELECT JSON_AGG(exec_clientes_agg) FROM exec_clientes_agg), '[]'::json) AS exec_clientes,
        COALESCE((SELECT JSON_AGG(exec_contratos_agg) FROM exec_contratos_agg), '[]'::json) AS exec_contratos,
        COALESCE((SELECT JSON_AGG(exec_itens_agg) FROM exec_itens_agg), '[]'::json) AS exec_itens,
        COALESCE((SELECT JSON_AGG(ctr_itens_all_agg) FROM ctr_itens_all_agg), '[]'::json) AS ctr_itens_all,
        COALESCE((SELECT JSON_AGG(clientes_ano_novos) FROM clientes_ano_novos), '[]'::json) AS clientes_ano_novos
    `;

    const tesSql = COMMERCIAL_TES.map(t => `'${t}'`).join(',');
    const cfopSql = REVENUE_CFOPS.map(c => `'${c}'`).join(',');
    const expurgoFilialSql = EXPURGO_FILIAIS.map(f => `'${f}'`).join(',');
    const { start: mesRefStart, endExclusive: mesRefEndExcl } = monthRangeDates(year, month, month);
    const unitFromSd2Cc3Sql = UNIT_FROM_CC3_SQL.replace(/f\.cod_centro_custo/g, 'sd.d2_ccusto');
    const sdStart = String(mesRefStart || '').replace(/-/g, '');
    const sdEnd = String(mesRefEndExcl || '').replace(/-/g, '');
    const unitSqlDeal = permBitrixDeal.canSelect ? normalizeDealUnitSql('d', 'uf') : "''";
    const oppSqlDeal = permBitrixDeal.canSelect ? safeNumericDealSql('d."OPPORTUNITY"') : '0::numeric';
    const lookbackSdStart = `${year - 2}0101`;
    const yearSdStart = `${year}0101`;

    const [
      protheusAggRes,
      mensalPrevYearRes,
      metasUnidadesRes,
      metasExecRes,
      freshnessRes,
      prevMesRes,
      apropResult,
      contratosOpResult,
      medicoesOpResult,
      backlogRealResult,
      inadResult,
      bitrixBundleResult,
      margemRes,
      prazoRes,
      priorClientsRes
    ] = await Promise.all([
      pool.query(rmrProtheusAggQuery, [yearStart, yearEndExcl, mesRefIso, `${year}-07`]),
      pool.query(`
        ${baseCte}
        SELECT
          mes_iso AS mes,
          COALESCE(SUM(valor_total), 0) AS bruto,
          COALESCE(SUM(CASE WHEN NOT is_expurgo THEN valor_total ELSE 0 END), 0) AS liquido
        FROM faturamento_base
        GROUP BY 1
        ORDER BY 1
      `, [prevYearStart, prevYearEndExcl]),
      pool.query(`
        SELECT
          TRIM(zi0_unidad) AS zi0_unidad,
          LPAD(TRIM(zi1_mes), 2, '0') AS mes_num,
          COALESCE(MAX(zi1_vlrmet), 0) AS meta_orcada,
          COALESCE(MAX(zi1_vlmalv), 0) AS meta_alvo
        FROM comercial.indicador_unidade
        WHERE zi0_ano = $1
          AND zi0_metric = '000001'
          AND zi0_status = 'A'
        GROUP BY 1, 2
        ORDER BY 1, 2
      `, [String(year)]),
      pool.query(`
        WITH meta_anual AS (
          SELECT
            TRIM(COALESCE(cod_vendedor::text, '')) AS cod_vendedor,
            MAX(COALESCE(valor_alvo, 0))::numeric AS meta_anual_alvo,
            MAX(COALESCE(valor_meta_realista, 0))::numeric AS meta_anual_realista,
            MAX(COALESCE(valor_meta, 0))::numeric AS meta_anual_base,
            MAX(NULLIF(TRIM(descricao), '')) AS nome_meta,
            MAX(NULLIF(TRIM(unidade), '')) AS unidade_meta
          FROM comercial.dim_meta_vendedores
          WHERE EXTRACT(YEAR FROM data_referencia)::int = $1
            AND UPPER(COALESCE(descricao, '')) NOT LIKE '%NPS%'
          GROUP BY 1
        )
        SELECT * FROM meta_anual WHERE cod_vendedor <> ''
      `, [year]),
      pool.query(`
        SELECT
          (SELECT MAX(TO_DATE(TRIM(d2_emissao), 'YYYYMMDD'))
           FROM stage_protheus.sd2010
           WHERE COALESCE(TRIM(d_e_l_e_t_), '') <> '*' AND TRIM(COALESCE(d2_emissao, '')) ~ '^\\d{8}$') AS max_emissao_protheus,
          (SELECT MAX(s_t_a_m_p_) FROM stage_protheus.sd2010 WHERE COALESCE(TRIM(d_e_l_e_t_), '') <> '*') AS max_carga_protheus,
          (SELECT MAX("DATE_MODIFY") FROM stage_bitrix.b_crm_deal) AS max_modify_bitrix,
          (SELECT MAX(atualizado_em) FROM stage_bitrix._controle_extracao) AS max_extracao_bitrix
      `),
      prevM.year < year
        ? pool.query(`
            ${buildBillingBaseCte({ startParam: '$1', endParam: '$2', escopo })}
            SELECT
              COALESCE(SUM(valor_total), 0) AS bruto,
              COALESCE(SUM(CASE WHEN NOT is_expurgo THEN valor_total ELSE 0 END), 0) AS liquido
            FROM faturamento_base
          `, monthRangeDates(prevM.year, prevM.month, prevM.month).start
            ? [monthRangeDates(prevM.year, prevM.month, prevM.month).start, monthRangeDates(prevM.year, prevM.month, prevM.month).endExclusive]
            : [`${prevM.year}-12-01`, `${year}-01-01`])
        : Promise.resolve({ rows: [] }),
      permAprop.canSelect
        ? Promise.all([
            pool.query(`
              SELECT
                mes,
                COUNT(DISTINCT id_negocio)::int AS qtd_contratos,
                COALESCE(SUM(receita_apropriada), 0) AS receita_apropriada
              FROM comercial.fato_apropriacao_receita_mensal
              WHERE ano = $1
              GROUP BY 1
              ORDER BY 1
            `, [year]),
            pool.query(`
              SELECT
                COALESCE(NULLIF(TRIM(unidade_negocio), ''), 'Não informado') AS unidade,
                COUNT(DISTINCT id_negocio)::int AS qtd_contratos,
                COALESCE(SUM(CASE WHEN mes = $2 THEN receita_apropriada ELSE 0 END), 0) AS receita_mes,
                COALESCE(SUM(CASE WHEN mes <= $2 THEN receita_apropriada ELSE 0 END), 0) AS receita_ytd,
                COALESCE(SUM(receita_apropriada), 0) AS receita_ano_completo
              FROM comercial.fato_apropriacao_receita_mensal
              WHERE ano = $1
              GROUP BY 1
              ORDER BY receita_ytd DESC
            `, [year, month]),
            pool.query(`
              SELECT
                COALESCE(SUM(CASE WHEN ano = $1 AND mes > $2 THEN receita_apropriada ELSE 0 END), 0) AS restante_ano,
                COALESCE(SUM(CASE WHEN ano > $1 THEN receita_apropriada ELSE 0 END), 0) AS anos_seguintes
              FROM comercial.fato_apropriacao_receita_mensal
            `, [year, month]),
            pool.query(`
              SELECT
                mes,
                COALESCE(NULLIF(TRIM(unidade_negocio), ''), 'Não informado') AS unidade,
                COALESCE(SUM(receita_apropriada), 0) AS valor
              FROM comercial.fato_apropriacao_receita_mensal
              WHERE ano = $1 AND mes > $2
              GROUP BY 1, 2
              ORDER BY 1, 2
            `, [year, month])
          ])
        : Promise.resolve(null),
      permContratosOp.canSelect
        ? Promise.all([
            pool.query(`
              SELECT
                COUNT(*) FILTER (WHERE status = 'Aberto')::int AS qtd_abertos,
                COUNT(*) FILTER (WHERE status = 'Aberto' AND modalidade_contrato = 'Contrato')::int AS qtd_contratos_abertos,
                COUNT(*) FILTER (WHERE status = 'Aberto' AND modalidade_contrato = 'Spot')::int AS qtd_spot_abertos,
                COALESCE(SUM(valor_global_contrato) FILTER (WHERE status = 'Aberto'), 0) AS valor_global_abertos,
                COALESCE(SUM(valor_faturado) FILTER (WHERE status = 'Aberto'), 0) AS valor_faturado_abertos,
                COALESCE(SUM(GREATEST(COALESCE(valor_global_contrato, 0) - COALESCE(valor_faturado, 0), 0)) FILTER (WHERE status = 'Aberto'), 0) AS saldo_contratual_abertos,
                COALESCE(SUM(saldo_receber) FILTER (WHERE status = 'Aberto'), 0) AS saldo_receber_abertos,
                MAX(data_emissao_contrato) AS ultima_emissao,
                MAX(ultima_alteracao) AS ultima_alteracao
              FROM comercial.contratos_operacional
            `),
            pool.query(`
              SELECT
                TRIM(COALESCE(nr_contrato, '')) AS nr_contrato,
                TRIM(COALESCE(cod_filial, '')) AS cod_filial,
                COALESCE(NULLIF(TRIM(modalidade_contrato), ''), 'Não informado') AS modalidade,
                COALESCE(NULLIF(TRIM(nome_cliente), ''), 'Cliente N/I') AS cliente,
                COALESCE(NULLIF(TRIM(nome_unidade), ''), NULLIF(TRIM(cod_unidade), ''), '—') AS unidade,
                COALESCE(NULLIF(TRIM(nome_gerente), ''), NULLIF(TRIM(nome_vendedor), ''), '—') AS responsavel,
                TO_CHAR(data_inicio_contrato, 'YYYY-MM-DD') AS data_inicio,
                TO_CHAR(data_fim_contrato, 'YYYY-MM-DD') AS data_fim,
                COALESCE(valor_global_contrato, 0)::numeric AS valor_global,
                COALESCE(valor_faturado, 0)::numeric AS valor_faturado,
                GREATEST(COALESCE(valor_global_contrato, 0) - COALESCE(valor_faturado, 0), 0)::numeric AS saldo_contratual,
                COALESCE(saldo_receber, 0)::numeric AS saldo_receber
              FROM comercial.contratos_operacional
              WHERE status = 'Aberto'
              ORDER BY COALESCE(valor_global_contrato, 0) DESC, data_inicio_contrato DESC NULLS LAST
              LIMIT 15
            `)
          ]).catch(() => null)
        : Promise.resolve(null),
      permMedicoes.canSelect
        ? pool.query(`
            SELECT
              COALESCE(NULLIF(TRIM(situacao), ''), 'Sem situação') AS situacao,
              COALESCE(NULLIF(TRIM(modalidade), ''), 'Não informado') AS modalidade,
              COUNT(*)::int AS qtd,
              COALESCE(SUM(valor_global), 0)::numeric AS valor_global,
              MAX(dt_emissao) AS max_emissao
            FROM comercial.protheus_gold_medicoes_pendentes
            GROUP BY 1, 2
            ORDER BY qtd DESC
          `).catch(() => null)
        : Promise.resolve(null),
      permMedicoes.canSelect
        ? pool.query(`
            WITH sd2_ctr AS (
              SELECT
                TRIM(d2_ynumctr) AS nr_contrato,
                COALESCE(SUM(d2_total), 0)::numeric AS fat_sd2,
                MAX(NULLIF(LEFT(TRIM(COALESCE(d2_ccusto, '')), 3), '')) AS sd2_cc3
              FROM stage_protheus.sd2010
              WHERE COALESCE(TRIM(d_e_l_e_t_), '') <> '*'
                AND TRIM(COALESCE(d2_ynumctr, '')) <> ''
                AND TRIM(COALESCE(d2_tes, '')) IN (${tesSql})
                AND TRIM(COALESCE(d2_cf, '')) IN (${cfopSql})
              GROUP BY 1
            ),
            ctr_base AS (
              SELECT DISTINCT ON (TRIM(numero_contrato))
                TRIM(numero_contrato) AS nr_contrato,
                TRIM(COALESCE(cod_filial, '')) AS cod_filial,
                COALESCE(NULLIF(TRIM(modalidade), ''), 'Contrato') AS modalidade,
                COALESCE(NULLIF(TRIM(cliente), ''), 'Cliente N/I') AS cliente,
                NULLIF(LEFT(TRIM(COALESCE(centro_custo, '')), 3), '') AS cc3,
                COALESCE(NULLIF(TRIM(vendedor), ''), '—') AS responsavel,
                dt_inicio::date AS dt_ini,
                CASE
                  WHEN dt_inicio IS NULL OR COALESCE(duracao, 0) <= 0 THEN NULL
                  WHEN UPPER(COALESCE(tipo_duracao, '')) LIKE 'DIA%' THEN (dt_inicio::date + (duracao || ' days')::interval)::date
                  WHEN UPPER(COALESCE(tipo_duracao, '')) LIKE 'M%' THEN (dt_inicio::date + (duracao || ' months')::interval)::date
                  WHEN UPPER(COALESCE(tipo_duracao, '')) LIKE 'ANO%' THEN (dt_inicio::date + (duracao || ' years')::interval)::date
                  ELSE NULL
                END AS dt_fim,
                COALESCE(valor_global, 0)::numeric AS valor_global
              FROM comercial.protheus_gold_medicoes_pendentes
              WHERE situacao = 'Aberto'
                AND TRIM(COALESCE(cod_filial, '')) NOT IN (${expurgoFilialSql})
                AND LEFT(TRIM(COALESCE(centro_custo, '')), 3) NOT IN ('321', '330', '421')
              ORDER BY TRIM(numero_contrato), dt_inicio DESC NULLS LAST, valor_global DESC
            ),
            ctr_vigente AS (
              SELECT
                c.*,
                COALESCE(c.cc3, s.sd2_cc3) AS cc3_real,
                COALESCE(s.fat_sd2, 0)::numeric AS fat_sd2
              FROM ctr_base c
              LEFT JOIN sd2_ctr s ON s.nr_contrato = c.nr_contrato
              WHERE c.dt_fim IS NULL OR c.dt_fim >= CURRENT_DATE
            )
            SELECT
              c.nr_contrato,
              c.cod_filial,
              c.modalidade,
              c.cliente,
              CASE
                WHEN c.cc3_real = '413' THEN 'Pecém'
                WHEN c.cc3_real IN ('414', '423') THEN 'Wind'
                WHEN c.cc3_real = '415' THEN 'Engenharia'
                WHEN c.cc3_real = '416' THEN 'Norte'
                WHEN c.cc3_real IN ('417', '424', '425') THEN 'Complexo'
                WHEN c.cc3_real = '420' THEN 'Transportes'
                WHEN UPPER(c.responsavel) LIKE '%BRUNO%' THEN 'Wind'
                WHEN UPPER(c.responsavel) LIKE '%CRISTIANO%' THEN 'Norte'
                WHEN UPPER(c.responsavel) LIKE '%MARCIO%' THEN 'Engenharia'
                WHEN UPPER(c.responsavel) LIKE '%THIAGO%' THEN 'Pecém'
                WHEN UPPER(c.responsavel) LIKE '%FERNANDO%' OR UPPER(c.responsavel) LIKE '%FABRICIO%' THEN 'Complexo'
                WHEN c.cod_filial = '030301' THEN 'Norte'
                WHEN c.cod_filial = '060601' THEN 'Pecém'
                ELSE 'Outros'
              END AS unidade,
              c.responsavel,
              TO_CHAR(c.dt_ini, 'YYYY-MM-DD') AS data_inicio,
              TO_CHAR(c.dt_fim, 'YYYY-MM-DD') AS data_fim,
              CASE WHEN c.dt_ini IS NOT NULL THEN GREATEST(0, (CURRENT_DATE - c.dt_ini)::int) ELSE NULL END AS dias_decorridos,
              CASE WHEN c.dt_fim IS NOT NULL THEN (c.dt_fim - CURRENT_DATE)::int ELSE NULL END AS dias_restantes,
              CASE WHEN c.dt_ini IS NOT NULL AND c.dt_fim IS NOT NULL THEN GREATEST(1, (c.dt_fim - c.dt_ini)::int) ELSE NULL END AS dias_totais,
              c.valor_global,
              c.fat_sd2 AS faturado_real,
              GREATEST(c.valor_global - c.fat_sd2, 0)::numeric AS backlog_real
            FROM ctr_vigente c
            ORDER BY backlog_real DESC, c.valor_global DESC
          `).catch(() => null)
        : Promise.resolve(null),
      permSe1010.canSelect
        ? queryInadimplencia(pool, {
            filiais: escopo === 'pbix' ? PBIX_FILIAIS : null,
            corte: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
            regras: REGRAS_PADRAO
          }).catch(() => null)
        : Promise.resolve(null),
      permBitrixDeal.canSelect
        ? Promise.all([
            pool.query(`
              SELECT
                d."ID"::text AS id,
                d."CATEGORY_ID"::text AS category_id,
                d."STAGE_ID"::text AS stage_id,
                COALESCE(st."NAME", d."STAGE_ID"::text) AS stage_name,
                COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS negocio,
                COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
                COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                ${unitSqlDeal} AS unidade,
                ${oppSqlDeal} AS valor,
                LEFT(COALESCE(uf."UF_CRM_1704904017946"::text, d."BEGINDATE"::text, ''), 10) AS data_inicio,
                LEFT(COALESCE(uf."UF_CRM_1704904033370"::text, d."CLOSEDATE"::text, ''), 10) AS data_fechamento,
                LEFT(COALESCE(d."DATE_CREATE"::text, ''), 10) AS data_criacao
              FROM stage_bitrix.b_crm_deal d
              LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
              LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
              LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
              LEFT JOIN stage_bitrix.b_crm_status st
                ON st."STATUS_ID"::text = d."STAGE_ID"::text
               AND st."ENTITY_ID" = 'DEAL_STAGE_19'
              WHERE d."CATEGORY_ID" = '19'
                AND d."STAGE_SEMANTIC_ID" = 'P'
                AND COALESCE(d."TITLE", '') NOT ILIKE '%ORÇAMENTO ORIENTATIVO%'
                AND COALESCE(d."TITLE", '') NOT ILIKE '%ORCAMENTO ORIENTATIVO%'
              ORDER BY valor DESC
            `),
            pool.query(`
              SELECT
                d."ID"::text AS id,
                d."STAGE_ID"::text AS stage_id,
                COALESCE(st."NAME", d."STAGE_ID"::text) AS etapa,
                COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS titulo,
                COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
                COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                ${unitSqlDeal} AS unidade,
                ${oppSqlDeal} AS valor,
                LEFT(COALESCE(uf."UF_CRM_1704904017946"::text, d."BEGINDATE"::text, ''), 10) AS data_inicio,
                LEFT(COALESCE(uf."UF_CRM_1704904033370"::text, d."CLOSEDATE"::text, ''), 10) AS data_termino
              FROM stage_bitrix.b_crm_deal d
              LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
              LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
              LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
              LEFT JOIN stage_bitrix.b_crm_status st
                ON st."STATUS_ID"::text = d."STAGE_ID"::text
               AND st."ENTITY_ID" = 'DEAL_STAGE_4'
              WHERE d."STAGE_ID" IN ('C4:UC_2ZQLVL', 'C4:UC_RPFFJU', 'C4:UC_JDNYZT', 'C4:UC_FOYMHF', 'C4:UC_VHKW1X')
              ORDER BY valor DESC
              LIMIT 60
            `),
            pool.query(`
              SELECT
                d."ID"::text AS id,
                d."CATEGORY_ID"::text AS category_id,
                d."STAGE_ID"::text AS stage_id,
                d."STAGE_SEMANTIC_ID"::text AS semantic_id,
                COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS negocio,
                COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
                COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                ${unitSqlDeal} AS unidade,
                ${oppSqlDeal} AS valor,
                COALESCE(
                  NULLIF(TRIM(uf."UF_CRM_1728564440301"::text), ''),
                  ${permNegocios.canSelect ? "NULLIF(TRIM(fn.id_motivo_perda), '')," : ''}
                  'Não informado'
                ) AS motivo_perda,
                ${permNegocios.canSelect ? 'fn.dias_ciclo_venda' : 'NULL::integer'} AS dias_ciclo,
                LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, d."DATE_MODIFY"::text, ''), 10) AS data_evento
              FROM stage_bitrix.b_crm_deal d
              LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
              LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
              LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
              ${permNegocios.canSelect ? 'LEFT JOIN comercial.fato_negocios fn ON fn.id_negocio::text = d."ID"::text' : ''}
              WHERE d."CATEGORY_ID" IN ('4', '19')
                AND d."STAGE_SEMANTIC_ID" IN ('S', 'F')
                AND LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, ''), 7) = $1
                AND TRIM(CONCAT(COALESCE(u."NAME", ''), ' ', COALESCE(u."LAST_NAME", ''))) NOT ILIKE '%Weverson%'
            `, [mesRefIso]),
            permTempoEtapa.canSelect
              ? pool.query(`
                  SELECT
                    nome_funil,
                    nome_etapa,
                    COUNT(*)::int AS passagens,
                    ROUND(AVG(COALESCE(dias_na_etapa, 0))::numeric, 1) AS media_dias
                  FROM comercial.fato_tempo_etapa_negocio
                  WHERE EXTRACT(YEAR FROM data_entrada)::int = $1
                    AND id_categoria_funil = 19
                  GROUP BY 1, 2
                  ORDER BY passagens DESC
                  LIMIT 12
                `, [year]).catch(() => ({ rows: [] }))
              : Promise.resolve({ rows: [] }),
            pool.query(`
              SELECT
                d."ID"::text AS deal_id,
                COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                COALESCE(NULLIF(TRIM(pr."PRODUCT_NAME"), ''), NULLIF(TRIM(pr."ORIGINAL_PRODUCT_NAME"), ''), 'Equipamento não especificado') AS produto,
                COALESCE(SUM(COALESCE(NULLIF(pr."QUANTITY"::numeric, 0), 1)), 0)::numeric AS quantidade,
                COALESCE(SUM(COALESCE(pr."PRICE_ACCOUNT"::numeric, pr."PRICE"::numeric, 0) * COALESCE(NULLIF(pr."QUANTITY"::numeric, 0), 1)), 0)::numeric AS valor_total
              FROM stage_bitrix.b_crm_product_row pr
              JOIN stage_bitrix.b_crm_deal d ON d."ID"::text = pr."OWNER_ID"::text
              LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
              WHERE pr."OWNER_TYPE" = 'D'
                AND d."CATEGORY_ID" = '19'
                AND d."STAGE_SEMANTIC_ID" = 'P'
                AND COALESCE(d."TITLE", '') NOT ILIKE '%ORÇAMENTO ORIENTATIVO%'
                AND COALESCE(d."TITLE", '') NOT ILIKE '%ORCAMENTO ORIENTATIVO%'
              GROUP BY 1, 2, 3
              HAVING COALESCE(SUM(COALESCE(pr."PRICE_ACCOUNT"::numeric, pr."PRICE"::numeric, 0) * COALESCE(NULLIF(pr."QUANTITY"::numeric, 0), 1)), 0) > 0
              ORDER BY valor_total DESC
            `).catch(() => ({ rows: [] })),
            getBitrixTemperaturasC4().catch(() => ({}))
          ])
        : Promise.resolve(null),
      pool.query(`
        WITH fiv_vend_nf AS (
          SELECT DISTINCT ON (
            TRIM(COALESCE(cod_filial::text, '')),
            TRIM(COALESCE(numero_documento::text, '')),
            TRIM(COALESCE(serie::text, ''))
          )
            TRIM(COALESCE(cod_filial::text, '')) AS cod_filial,
            TRIM(COALESCE(numero_documento::text, '')) AS numero_documento,
            TRIM(COALESCE(serie::text, '')) AS serie,
            TRIM(COALESCE(cod_vendedor::text, '')) AS cod_vendedor
          FROM comercial.fato_itens_vendas
          WHERE emissao >= ($1::date - INTERVAL '14 days')
            AND emissao < ($2::date + INTERVAL '14 days')
          ORDER BY
            TRIM(COALESCE(cod_filial::text, '')),
            TRIM(COALESCE(numero_documento::text, '')),
            TRIM(COALESCE(serie::text, '')),
            data_criacao DESC NULLS LAST,
            id DESC
        ),
        dim_cli AS (
          SELECT DISTINCT ON (TRIM(cod_cliente))
            TRIM(cod_cliente) AS cod_cliente,
            NULLIF(TRIM(nome_cliente), '') AS nome_cliente
          FROM comercial.dim_clientes
          ORDER BY TRIM(cod_cliente), data_modificacao DESC NULLS LAST, id DESC
        ),
        dim_vend AS (
          SELECT DISTINCT ON (TRIM(cod_vendedor))
            TRIM(cod_vendedor) AS cod_vendedor,
            NULLIF(TRIM(nome_vendedor), '') AS nome_vendedor
          FROM comercial.dim_vendedor
          ORDER BY TRIM(cod_vendedor), id DESC
        )
        SELECT
          TRIM(sd.d2_ynumctr::text) AS numero_contrato,
          TRIM(sd.d2_ymargct::text) AS margem,
          COALESCE(
            MODE() WITHIN GROUP (ORDER BY c.nome_cliente),
            MAX(TRIM(sd.d2_cliente::text)),
            'Cliente não identificado'
          ) AS cliente,
          COALESCE(
            MODE() WITHIN GROUP (ORDER BY ${unitFromSd2Cc3Sql}),
            'Outras / Controladoria'
          ) AS unidade,
          COALESCE(
            MODE() WITHIN GROUP (ORDER BY v.nome_vendedor),
            'Sem executivo'
          ) AS executivo,
          COALESCE(SUM(COALESCE(sd.d2_total::numeric, 0)), 0)::numeric AS valor_contrato
        FROM stage_protheus.sd2010 sd
        LEFT JOIN fiv_vend_nf fv
          ON fv.cod_filial = TRIM(COALESCE(sd.d2_filial::text, ''))
         AND fv.numero_documento = TRIM(COALESCE(sd.d2_doc::text, ''))
         AND fv.serie = TRIM(COALESCE(sd.d2_serie::text, ''))
        LEFT JOIN dim_cli c ON c.cod_cliente = TRIM(COALESCE(sd.d2_cliente::text, ''))
        LEFT JOIN dim_vend v ON v.cod_vendedor = fv.cod_vendedor
        WHERE TRIM(COALESCE(sd.d_e_l_e_t_, '')) = ''
          AND sd.d2_emissao >= $3
          AND sd.d2_emissao < $4
          AND TRIM(COALESCE(sd.d2_ymargct::text, '')) IN ('A', 'B', 'C')
          AND NULLIF(TRIM(COALESCE(sd.d2_ynumctr::text, '')), '') IS NOT NULL
          AND TRIM(COALESCE(sd.d2_tes::text, '')) = ANY($5)
          AND TRIM(COALESCE(sd.d2_cf::text, '')) = ANY($6)
          AND ($7::boolean OR TRIM(COALESCE(sd.d2_filial::text, '')) = ANY($8))
          AND (
            $9::boolean
            OR NOT (
              TRIM(COALESCE(sd.d2_filial::text, '')) = ANY($10)
              OR TRIM(COALESCE(fv.cod_vendedor, '')) = ANY($11)
              OR LEFT(TRIM(COALESCE(sd.d2_ccusto::text, '')), 2) = '32'
              OR LEFT(TRIM(COALESCE(sd.d2_ccusto::text, '')), 3) IN ('330', '421')
              OR (
                TRIM(COALESCE(sd.d2_ynumctr::text, '')) = '${EXPURGO_CONTRATO_SERIE.numero}'
                AND TRIM(COALESCE(sd.d2_serie::text, '')) = '${EXPURGO_CONTRATO_SERIE.serie}'
              )
            )
          )
        GROUP BY TRIM(sd.d2_ynumctr::text), TRIM(sd.d2_ymargct::text)
        HAVING COALESCE(SUM(COALESCE(sd.d2_total::numeric, 0)), 0) > 0
        ORDER BY valor_contrato DESC
      `, [
        mesRefStart,
        mesRefEndExcl,
        sdStart,
        sdEnd,
        COMMERCIAL_TES,
        REVENUE_CFOPS,
        escopo === 'all',
        PBIX_FILIAIS,
        incluirExpurgos,
        EXPURGO_FILIAIS,
        EXPURGO_VENDEDORES
      ]).catch(() => ({ rows: [] })),
      permBitrixDeal.canSelect
        ? pool.query(
            permTempoEtapa.canSelect
              ? `
                WITH passou_19 AS (
                  SELECT id_negocio::text AS deal_id,
                         MAX(CASE WHEN id_etapa = '19:C19:LOSE' THEN data_entrada END) AS dt_perda_19
                  FROM comercial.fato_tempo_etapa_negocio
                  WHERE id_categoria_funil = 19
                  GROUP BY 1
                ),
                ganho_c4 AS (
                  SELECT id_negocio::text AS deal_id,
                         MIN(data_entrada) AS dt_negocio_ganho
                  FROM comercial.fato_tempo_etapa_negocio
                  WHERE id_etapa = '4:C4:UC_RPFFJU'
                  GROUP BY 1
                ),
                base AS (
                  SELECT
                    d."ID"::text AS id,
                    d."CATEGORY_ID"::text AS category_id,
                    CASE
                      WHEN d."CATEGORY_ID"::text = '19' THEN 'Funil de Vendas'
                      WHEN d."CATEGORY_ID"::text = '4' THEN 'Contratos / Operação'
                      ELSE 'Pipeline ' || COALESCE(d."CATEGORY_ID"::text, '—')
                    END AS pipeline,
                    d."STAGE_ID"::text AS stage_id,
                    COALESCE(NULLIF(TRIM(st."NAME"), ''), d."STAGE_ID"::text, '—') AS fase,
                    COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS negocio,
                    COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
                    COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                    ${unitSqlDeal} AS unidade,
                    ${oppSqlDeal} AS valor,
                    LEFT(COALESCE(d."DATE_CREATE"::text, ''), 10) AS data_criacao,
                    d."DATE_CREATE"::date AS dt_criacao_date,
                    CASE
                      WHEN COALESCE(d."STAGE_SEMANTIC_ID", '') = 'F' OR COALESCE(d."STAGE_ID", '') LIKE '%:LOSE'
                        THEN COALESCE((p19.dt_perda_19 AT TIME ZONE 'America/Fortaleza')::date, d."CLOSEDATE"::date, d."MOVED_TIME"::date)
                      WHEN d."CATEGORY_ID" = '4' AND COALESCE(d."STAGE_SEMANTIC_ID", '') <> 'F' AND COALESCE(d."STAGE_ID", '') <> 'C4:LOSE' AND (gc.dt_negocio_ganho IS NOT NULL OR d."STAGE_ID" = 'C4:UC_RPFFJU')
                        THEN COALESCE((gc.dt_negocio_ganho AT TIME ZONE 'America/Fortaleza')::date, d."MOVED_TIME"::date, d."CLOSEDATE"::date)
                      ELSE CURRENT_DATE
                    END AS dt_fim,
                    CASE
                      WHEN COALESCE(d."STAGE_SEMANTIC_ID", '') = 'F' OR COALESCE(d."STAGE_ID", '') LIKE '%:LOSE'
                        THEN CASE WHEN p19.deal_id IS NOT NULL THEN 'F' ELSE NULL END
                      WHEN d."CATEGORY_ID" = '4' AND COALESCE(d."STAGE_SEMANTIC_ID", '') <> 'F' AND COALESCE(d."STAGE_ID", '') <> 'C4:LOSE' AND (gc.dt_negocio_ganho IS NOT NULL OR d."STAGE_ID" = 'C4:UC_RPFFJU')
                        THEN 'S'
                      WHEN d."CATEGORY_ID" = '19' AND COALESCE(d."STAGE_SEMANTIC_ID", '') = 'P'
                        THEN 'P'
                      ELSE NULL
                    END AS semantic_id
                  FROM stage_bitrix.b_crm_deal d
                  LEFT JOIN passou_19 p19 ON p19.deal_id = d."ID"::text
                  LEFT JOIN ganho_c4 gc ON gc.deal_id = d."ID"::text
                  LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
                  LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
                  LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
                  LEFT JOIN stage_bitrix.b_crm_status st
                    ON st."STATUS_ID"::text = d."STAGE_ID"::text
                   AND st."ENTITY_ID" = ('DEAL_STAGE_' || d."CATEGORY_ID"::text)
                  WHERE d."DATE_CREATE" IS NOT NULL
                    AND COALESCE(d."TITLE", '') NOT ILIKE '%ORÇAMENTO ORIENTATIVO%'
                    AND COALESCE(d."TITLE", '') NOT ILIKE '%ORCAMENTO ORIENTATIVO%'
                    AND TRIM(CONCAT(COALESCE(u."NAME", ''), ' ', COALESCE(u."LAST_NAME", ''))) NOT ILIKE '%Weverson%'
                    AND (
                      (d."CATEGORY_ID" = '4' AND COALESCE(d."STAGE_SEMANTIC_ID", '') <> 'F' AND COALESCE(d."STAGE_ID", '') <> 'C4:LOSE' AND (gc.dt_negocio_ganho IS NOT NULL OR d."STAGE_ID" = 'C4:UC_RPFFJU'))
                      OR p19.deal_id IS NOT NULL
                      OR (d."CATEGORY_ID" = '19' AND d."STAGE_SEMANTIC_ID" = 'P')
                    )
                )
                SELECT
                  id,
                  category_id,
                  pipeline,
                  stage_id,
                  fase,
                  semantic_id,
                  negocio,
                  cliente,
                  executivo,
                  unidade,
                  valor,
                  data_criacao,
                  CASE WHEN semantic_id IN ('S', 'F') THEN TO_CHAR(dt_fim, 'YYYY-MM-DD') ELSE NULL END AS data_fechamento,
                  GREATEST(0, (COALESCE(dt_fim, CURRENT_DATE) - dt_criacao_date))::int AS dias_negociacao
                FROM base
                WHERE semantic_id IS NOT NULL
                  AND (
                    semantic_id = 'P'
                    OR (semantic_id IN ('S', 'F') AND TO_CHAR(dt_fim, 'YYYY') = $1)
                  )
              `
              : `
                SELECT
                  d."ID"::text AS id,
                  d."CATEGORY_ID"::text AS category_id,
                  CASE
                    WHEN d."CATEGORY_ID"::text = '19' THEN 'Funil de Vendas'
                    WHEN d."CATEGORY_ID"::text = '4' THEN 'Contratos / Operação'
                    ELSE 'Pipeline ' || COALESCE(d."CATEGORY_ID"::text, '—')
                  END AS pipeline,
                  d."STAGE_ID"::text AS stage_id,
                  COALESCE(NULLIF(TRIM(st."NAME"), ''), d."STAGE_ID"::text, '—') AS fase,
                  d."STAGE_SEMANTIC_ID"::text AS semantic_id,
                  COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS negocio,
                  COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
                  COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo,
                  ${unitSqlDeal} AS unidade,
                  ${oppSqlDeal} AS valor,
                  LEFT(COALESCE(d."DATE_CREATE"::text, ''), 10) AS data_criacao,
                  CASE WHEN d."STAGE_SEMANTIC_ID" IN ('S', 'F') THEN LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, ''), 10) ELSE NULL END AS data_fechamento,
                  CASE
                    WHEN d."STAGE_SEMANTIC_ID" IN ('S', 'F')
                      THEN GREATEST(0, (COALESCE(d."CLOSEDATE"::date, d."MOVED_TIME"::date, CURRENT_DATE) - d."DATE_CREATE"::date))::int
                    ELSE GREATEST(0, (CURRENT_DATE - d."DATE_CREATE"::date))::int
                  END AS dias_negociacao
                FROM stage_bitrix.b_crm_deal d
                LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
                LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
                LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
                LEFT JOIN stage_bitrix.b_crm_status st
                  ON st."STATUS_ID"::text = d."STAGE_ID"::text
                 AND st."ENTITY_ID" = ('DEAL_STAGE_' || d."CATEGORY_ID"::text)
                WHERE d."CATEGORY_ID" = '19'
                  AND d."DATE_CREATE" IS NOT NULL
                  AND COALESCE(d."TITLE", '') NOT ILIKE '%ORÇAMENTO ORIENTATIVO%'
                  AND COALESCE(d."TITLE", '') NOT ILIKE '%ORCAMENTO ORIENTATIVO%'
                  AND (
                    (d."STAGE_SEMANTIC_ID" IN ('S', 'F') AND LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, ''), 4) = $1)
                    OR d."STAGE_SEMANTIC_ID" = 'P'
                  )
                  AND TRIM(CONCAT(COALESCE(u."NAME", ''), ' ', COALESCE(u."LAST_NAME", ''))) NOT ILIKE '%Weverson%'
              `,
            [String(year)]
          ).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),
      pool.query(`
        SELECT
          TRIM(COALESCE(d2_cliente::text, '')) AS cod_cliente,
          TO_CHAR(MAX(TO_DATE(TRIM(d2_emissao::text), 'YYYYMMDD')), 'YYYY-MM-DD') AS ultima_emissao_ant
        FROM stage_protheus.sd2010
        WHERE COALESCE(TRIM(d_e_l_e_t_), '') <> '*'
          AND TRIM(COALESCE(d2_emissao::text, '')) ~ '^\\d{8}$'
          AND TRIM(d2_emissao::text) >= $1
          AND TRIM(d2_emissao::text) < $2
          AND TRIM(COALESCE(d2_tes::text, '')) = ANY($3)
          AND TRIM(COALESCE(d2_cf::text, '')) = ANY($4)
          AND ($5::boolean OR TRIM(COALESCE(d2_filial::text, '')) = ANY($6))
          AND (
            $7::boolean
            OR NOT (
              TRIM(COALESCE(d2_filial::text, '')) = ANY($8)
              OR LEFT(TRIM(COALESCE(d2_ccusto::text, '')), 2) = '32'
              OR LEFT(TRIM(COALESCE(d2_ccusto::text, '')), 3) IN ('330', '421')
            )
          )
        GROUP BY 1
      `, [lookbackSdStart, yearSdStart, COMMERCIAL_TES, REVENUE_CFOPS, escopo === 'all', PBIX_FILIAIS, incluirExpurgos, EXPURGO_FILIAIS]).catch(() => ({ rows: [] }))
    ]);

    const rmrAgg = protheusAggRes.rows[0] || {};
    const mensalAtualRes = { rows: rmrAgg.mensal || [] };
    const unidadesAtualRes = { rows: rmrAgg.unidades || [] };
    const unidadesMesAtualRes = { rows: rmrAgg.unidades_mes || [] };
    const executivosAtualRes = { rows: rmrAgg.executivos || [] };
    const clientesAtualRes = { rows: rmrAgg.clientes || [] };
    const contratosAtualRes = { rows: rmrAgg.contratos || [] };

    // 2) Bitrix CRM + Apropriação + Funil + Perdas + Pipeline + Backlog Protheus + Inadimplência SE1010
    let apropMensal = [];
    let apropPorUnidade = [];
    let apropBacklogResumo = { noAno: 0, noMesRef: 0, futurosProximoAno: 0, qtdContratosMes: 0, qtdContratosAno: 0 };
    let contratosProtheusOp = { resumo: null, itens: [] };
    let medicoesProtheusInfo = { resumoPorSituacao: [], maxEmissao: null };
    let backlogProtheusReal = { disponivel: false, resumo: null, porUnidade: [], contratos: [] };
    let inadimplencia = { disponivel: false, resumo: null, porFaixa: [], topClientes: [] };

    let apropRestantePorUnidadeMes = [];
    if (apropResult) {
      const [apropMesRes, apropUnidRes, apropFutRes, apropRestUnidRes] = apropResult;
      apropRestantePorUnidadeMes = apropRestUnidRes?.rows || [];
      apropMensal = apropMesRes.rows.map(r => ({
        mes: `${year}-${String(r.mes).padStart(2, '0')}`,
        qtdContratos: Number(r.qtd_contratos || 0),
        valor: toNumber(r.receita_apropriada)
      }));
      apropPorUnidade = apropUnidRes.rows.map(r => ({
        unidade: r.unidade,
        qtdContratos: Number(r.qtd_contratos || 0),
        receitaMes: toNumber(r.receita_mes),
        receitaYtd: toNumber(r.receita_ytd),
        receitaAnoCompleto: toNumber(r.receita_ano_completo)
      }));
      const rowMes = apropMesRes.rows.find(r => Number(r.mes) === month);
      apropBacklogResumo = {
        noMesRef: toNumber(rowMes?.receita_apropriada),
        qtdContratosMes: Number(rowMes?.qtd_contratos || 0),
        noAnoYtd: apropMesRes.rows
          .filter(r => Number(r.mes) <= month)
          .reduce((s, r) => s + toNumber(r.receita_apropriada), 0),
        noAnoTotal: apropMesRes.rows.reduce((s, r) => s + toNumber(r.receita_apropriada), 0),
        restanteAno: toNumber(apropFutRes.rows[0]?.restante_ano),
        anosSeguintes: toNumber(apropFutRes.rows[0]?.anos_seguintes)
      };
    }

    if (contratosOpResult) {
      const [ctrResumoRes, ctrItensRes] = contratosOpResult;
      const cr = ctrResumoRes.rows[0] || {};
      contratosProtheusOp = {
        resumo: {
          qtdAbertos: Number(cr.qtd_abertos || 0),
          qtdContratosAbertos: Number(cr.qtd_contratos_abertos || 0),
          qtdSpotAbertos: Number(cr.qtd_spot_abertos || 0),
          valorGlobalAbertos: toNumber(cr.valor_global_abertos),
          valorFaturadoAbertos: toNumber(cr.valor_faturado_abertos),
          saldoContratualAbertos: toNumber(cr.saldo_contratual_abertos),
          saldoReceberAbertos: toNumber(cr.saldo_receber_abertos),
          ultimaEmissao: cr.ultima_emissao ? String(cr.ultima_emissao).slice(0, 10) : null,
          ultimaAlteracao: cr.ultima_alteracao ? String(cr.ultima_alteracao).slice(0, 10) : null
        },
        itens: (ctrItensRes.rows || []).map(r => ({
          nrContrato: r.nr_contrato,
          codFilial: r.cod_filial,
          modalidade: r.modalidade,
          cliente: r.cliente,
          unidade: r.unidade,
          responsavel: r.responsavel,
          dataInicio: r.data_inicio || null,
          dataFim: r.data_fim || null,
          valorGlobal: toNumber(r.valor_global),
          valorFaturado: toNumber(r.valor_faturado),
          saldoContratual: toNumber(r.saldo_contratual),
          saldoReceber: toNumber(r.saldo_receber)
        }))
      };
    }

    if (medicoesOpResult) {
      const medRows = medicoesOpResult.rows || [];
      const maxDt = medRows.reduce((acc, r) => {
        const d = r.max_emissao ? String(r.max_emissao).slice(0, 10) : '';
        return d && d > acc ? d : acc;
      }, '');
      medicoesProtheusInfo = {
        maxEmissao: maxDt || null,
        resumoPorSituacao: medRows.map(r => ({
          situacao: r.situacao,
          modalidade: r.modalidade,
          qtd: Number(r.qtd || 0),
          valorGlobal: toNumber(r.valor_global)
        }))
      };
    }

    if (backlogRealResult && backlogRealResult.rows) {
      const rows = backlogRealResult.rows;
      const contratos = rows.map(r => {
        const valorGlobal = toNumber(r.valor_global);
        const faturadoReal = toNumber(r.faturado_real);
        const backlogReal = toNumber(r.backlog_real);
        const pctConsumido = valorGlobal > 0 ? Math.min(100, (faturadoReal / valorGlobal) * 100) : 0;
        return {
          nrContrato: r.nr_contrato,
          codFilial: r.cod_filial,
          modalidade: r.modalidade,
          cliente: r.cliente,
          unidade: r.unidade,
          responsavel: r.responsavel,
          dataInicio: r.data_inicio || null,
          dataFim: r.data_fim || null,
          diasDecorridos: r.dias_decorridos !== null && r.dias_decorridos !== undefined ? Number(r.dias_decorridos) : null,
          diasRestantes: r.dias_restantes !== null && r.dias_restantes !== undefined ? Number(r.dias_restantes) : null,
          diasTotais: r.dias_totais !== null && r.dias_totais !== undefined ? Number(r.dias_totais) : null,
          valorGlobal,
          faturadoReal,
          backlogReal,
          pctConsumido
        };
      });
      const porUnidadeMap = {};
      let venc30Qtd = 0;
      let venc30Val = 0;
      let venc60Qtd = 0;
      let venc60Val = 0;
      for (const c of contratos) {
        if (!porUnidadeMap[c.unidade]) {
          porUnidadeMap[c.unidade] = { unidade: c.unidade, qtd: 0, valorGlobal: 0, faturadoReal: 0, backlogReal: 0 };
        }
        porUnidadeMap[c.unidade].qtd += 1;
        porUnidadeMap[c.unidade].valorGlobal += c.valorGlobal;
        porUnidadeMap[c.unidade].faturadoReal += c.faturadoReal;
        porUnidadeMap[c.unidade].backlogReal += c.backlogReal;
        if (c.diasRestantes !== null && c.diasRestantes <= 30) {
          venc30Qtd += 1;
          venc30Val += c.backlogReal;
        } else if (c.diasRestantes !== null && c.diasRestantes <= 60) {
          venc60Qtd += 1;
          venc60Val += c.backlogReal;
        }
      }
      backlogProtheusReal = {
        disponivel: true,
        resumo: {
          qtdVigentes: contratos.length,
          valorGlobal: contratos.reduce((s, c) => s + c.valorGlobal, 0),
          faturadoReal: contratos.reduce((s, c) => s + c.faturadoReal, 0),
          backlogReal: contratos.reduce((s, c) => s + c.backlogReal, 0),
          vencendo30dQtd: venc30Qtd,
          vencendo30dValor: venc30Val,
          vencendo60dQtd: venc60Qtd,
          vencendo60dValor: venc60Val
        },
        porUnidade: Object.values(porUnidadeMap).sort((a, b) => b.backlogReal - a.backlogReal),
        contratos
      };
    }

    const baseOficial = loadRmrBaseOficial();
    const inadFechOficial = !incluirExpurgos
      ? (baseOficial.inadimplenciaFechamento || []).find(x => x.competencia === mesRefIso)
      : null;

    if (inadResult && Array.isArray(inadResult.titulos)) {
      const corteIso = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      const corteMs = Date.parse(`${corteIso}T00:00:00Z`);
      let ate30Qtd = 0; let ate30Val = 0;
      let de31a365Qtd = 0; let de31a365Val = 0;
      const cliInadMap = {};
      const faixasDef = [
        { ordem: 1, faixa: '1 a 30 dias (Atraso)', qtd: 0, valor: 0 },
        { ordem: 2, faixa: '31 a 90 dias', qtd: 0, valor: 0 },
        { ordem: 3, faixa: '91 a 180 dias', qtd: 0, valor: 0 },
        { ordem: 4, faixa: '181 a 365 dias', qtd: 0, valor: 0 }
      ];
      for (const t of inadResult.titulos) {
        const saldo = toNumber(t.saldo_inadimplente);
        const vencMs = t.vencimento_real ? Date.parse(`${String(t.vencimento_real).slice(0, 10)}T00:00:00Z`) : corteMs;
        const dias = Math.max(0, Math.round((corteMs - vencMs) / 86400000));
        if (dias <= 30) {
          ate30Qtd += 1; ate30Val += saldo;
          faixasDef[0].qtd += 1; faixasDef[0].valor += saldo;
        } else {
          de31a365Qtd += 1; de31a365Val += saldo;
          const idx = dias <= 90 ? 1 : (dias <= 180 ? 2 : 3);
          faixasDef[idx].qtd += 1; faixasDef[idx].valor += saldo;
        }
        const cli = String(t.cliente || 'Cliente N/I').trim();
        if (!cliInadMap[cli]) cliInadMap[cli] = { cliente: cli, qtdTitulos: 0, maxDiasAtraso: 0, valor: 0 };
        cliInadMap[cli].qtdTitulos += 1;
        cliInadMap[cli].valor += saldo;
        if (dias > cliInadMap[cli].maxDiasAtraso) cliInadMap[cli].maxDiasAtraso = dias;
      }

      const impactoPerda = (inadResult.impacto || []).find(i => i.motivo === 'janela_365');
      const totalDw365 = ate30Val + de31a365Val;
      inadimplencia = {
        disponivel: true,
        fonte: inadFechOficial
          ? `Fechamento Oficial Financeiro (${mesRefIso}) · SE1 R$ ${toNumber(inadFechOficial.comercialSe1).toLocaleString('pt-BR', { minimumFractionDigits: 2 })} + Informakon R$ ${toNumber(inadFechOficial.informakonEngenharia).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`
          : 'stage_protheus.se1010 (Query unificada _inad_query · Vencrea <= corte · Sem CM/Intercompany/RA/Ativos/Petrobras)',
        resumo: {
          ate30DiasQtd: inadFechOficial?.ate30DiasQtd ?? ate30Qtd,
          ate30DiasValor: inadFechOficial ? toNumber(inadFechOficial.ate30Dias) : ate30Val,
          de31a365DiasQtd: inadFechOficial?.de31a365DiasQtd ?? de31a365Qtd,
          de31a365DiasValor: inadFechOficial ? toNumber(inadFechOficial.de31a365Dias) : de31a365Val,
          total365DiasQtd: inadFechOficial ? Number(inadFechOficial.qtdTitulosComercial || 0) : inadResult.titulos.length,
          total365DiasValor: inadFechOficial ? toNumber(inadFechOficial.totalOficial) : totalDw365,
          clientes365: inadFechOficial ? Number(inadFechOficial.qtdClientes || 0) : Object.keys(cliInadMap).length,
          perdaAcima365Qtd: Number(impactoPerda?.qtd || 0),
          perdaAcima365Valor: toNumber(impactoPerda?.saldo)
        },
        porFaixa: (inadFechOficial?.porFaixa?.length ? inadFechOficial.porFaixa : faixasDef.filter(f => f.qtd > 0 || f.valor !== 0)),
        topClientes: (inadFechOficial?.topClientes?.length
          ? inadFechOficial.topClientes
          : Object.values(cliInadMap)
              .filter(c => c.valor > 0)
              .sort((a, b) => b.valor - a.valor)
              .slice(0, 15))
      };
    }

    // Pipeline aberto + Contratos Ativos Bitrix + Ganhos/Perdas Bitrix + Produtos Funil (já buscados em paralelo)
    let pipelineRows = [];
    let activeContractsBitrix = [];
    let closedDealsRows = [];
    let stageAvgRows = [];
    let funilProdRows = [];
    let bitrixTempMap = {};

    if (bitrixBundleResult) {
      const [pipeRes, activeCtrRes, closedRes, tempoRes, funilProdRes, tempRes] = bitrixBundleResult;
      pipelineRows = pipeRes.rows;
      activeContractsBitrix = activeCtrRes.rows;
      closedDealsRows = closedRes.rows;
      stageAvgRows = tempoRes.rows;
      funilProdRows = funilProdRes?.rows || [];
      bitrixTempMap = tempRes || {};
    }

    const UNIDADES_COMERCIAIS_OFICIAIS = new Set([
      'Wind',
      'Norte',
      'Pecém',
      'Complexo',
      'Engenharia',
      'Transportes'
    ]);

    const EXECUTIVOS_COMERCIAIS_OFICIAIS = [
      'CRISTIANO',
      'BRUNO',
      'FERNANDO',
      'CORDEIRO',
      'CRISTIANE',
      'MARCIO',
      'FABRICIO'
    ];

    function isExecutivoComercialOficial(nome) {
      const norm = String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
      return EXECUTIVOS_COMERCIAIS_OFICIAIS.some(ex => norm.includes(ex));
    }

    // --- Montagem 1: Metas de Unidades & Série Mensal Consolidada ---
    const unidPlanilhaMesMap = {};
    const unidPlanilhaAnualMap = {};
    const unidPlanilhaMesTotalRealizado = {};
    const unidPlanilhaMesTotalMeta = {};

    for (const r of baseOficial.unidadesRmr || []) {
      if (Number(r.ano) !== year) continue;
      const mIso = r.mesIso || `${year}-${String(r.mes).padStart(2, '0')}`;
      if (!unidPlanilhaMesMap[mIso]) unidPlanilhaMesMap[mIso] = {};
      unidPlanilhaMesMap[mIso][r.unidade] = r;
      if (r.metaAnualOficial !== null && r.metaAnualOficial !== undefined) {
        unidPlanilhaAnualMap[r.unidade] = toNumber(r.metaAnualOficial);
      }
      if (r.realizadoOficial !== null && r.realizadoOficial !== undefined) {
        unidPlanilhaMesTotalRealizado[mIso] = (unidPlanilhaMesTotalRealizado[mIso] || 0) + toNumber(r.realizadoOficial);
      }
      if (r.metaMes !== null && r.metaMes !== undefined) {
        unidPlanilhaMesTotalMeta[mIso] = (unidPlanilhaMesTotalMeta[mIso] || 0) + toNumber(r.metaMes);
      }
    }

    const metaPorMes = {};
    const metaPorUnidadeMes = {};
    const metaUnidadeAnualMap = {};

    for (const r of metasUnidadesRes.rows) {
      const unitName = mapIndicadorUnitName(r.zi0_unidad);
      const mesIso = `${year}-${r.mes_num}`;
      const metaAlvo = toNumber(r.meta_alvo);
      const metaOrc = toNumber(r.meta_orcada);
      metaPorMes[mesIso] = (metaPorMes[mesIso] || 0) + metaAlvo;
      if (!metaPorUnidadeMes[unitName]) metaPorUnidadeMes[unitName] = {};
      metaPorUnidadeMes[unitName][mesIso] = { alvo: metaAlvo, orcada: metaOrc };
      metaUnidadeAnualMap[unitName] = (metaUnidadeAnualMap[unitName] || 0) + metaAlvo;
    }

    if (!incluirExpurgos) {
      for (const [u, metaAnual] of Object.entries(unidPlanilhaAnualMap)) {
        metaUnidadeAnualMap[u] = metaAnual;
      }
      for (const [mIso, rowsByU] of Object.entries(unidPlanilhaMesMap)) {
        if (unidPlanilhaMesTotalMeta[mIso] > 0) {
          metaPorMes[mIso] = unidPlanilhaMesTotalMeta[mIso];
        }
        for (const [u, r] of Object.entries(rowsByU)) {
          if (r.metaMes !== null && r.metaMes !== undefined) {
            if (!metaPorUnidadeMes[u]) metaPorUnidadeMes[u] = {};
            metaPorUnidadeMes[u][mIso] = {
              ...(metaPorUnidadeMes[u][mIso] || {}),
              alvo: toNumber(r.metaMes)
            };
          }
        }
      }
      if (year === 2026) {
        const officialUnitsArr = Array.from(UNIDADES_COMERCIAIS_OFICIAIS);
        for (let m = 1; m <= 6; m++) {
          const mIso = `2026-${String(m).padStart(2, '0')}`;
          if (!(unidPlanilhaMesTotalMeta[mIso] > 0)) {
            metaPorMes[mIso] = 11723765.73;
            const dwSum = officialUnitsArr.reduce((s, u) => s + toNumber(metaPorUnidadeMes[u]?.[mIso]?.alvo), 0);
            if (dwSum > 0) {
              const fator = 11723765.73 / dwSum;
              for (const u of officialUnitsArr) {
                if (metaPorUnidadeMes[u]?.[mIso]) {
                  metaPorUnidadeMes[u][mIso].alvo = toNumber(metaPorUnidadeMes[u][mIso].alvo) * fator;
                }
              }
            }
          }
        }
      }
    }

    const mensalAtualMap = Object.fromEntries(mensalAtualRes.rows.map(r => [r.mes, r]));
    const mensalPrevMap = Object.fromEntries(mensalPrevYearRes.rows.map(r => [r.mes.slice(5, 7), r]));
    const apropMesMap = Object.fromEntries(apropMensal.map(r => [r.mes, r.valor]));

    const serieMensal = [];
    for (let m = 1; m <= 12; m++) {
      const mm = String(m).padStart(2, '0');
      const mesIso = `${year}-${mm}`;
      const row = mensalAtualMap[mesIso];
      const prevRow = mensalPrevMap[mm];
      const bruto = toNumber(row?.bruto);
      const hasOficialMes = !incluirExpurgos && unidPlanilhaMesTotalRealizado[mesIso] !== undefined;
      const liquido = hasOficialMes ? unidPlanilhaMesTotalRealizado[mesIso] : toNumber(row?.liquido);
      const expurgos = toNumber(row?.expurgos);
      const principal = incluirExpurgos ? bruto : liquido;
      const prevPrincipal = incluirExpurgos ? toNumber(prevRow?.bruto) : toNumber(prevRow?.liquido);
      const metaMes = metaPorMes[mesIso] || 0;
      serieMensal.push({
        mes: mesIso,
        mesNumero: m,
        fechado: m <= month,
        bruto,
        liquido,
        expurgos,
        valorPrincipal: principal,
        metaUnidades: metaMes,
        atingimentoPct: metaMes > 0 && principal > 0 ? (principal / metaMes) * 100 : null,
        anoAnterior: prevPrincipal,
        apropriacaoBitrix: toNumber(apropMesMap[mesIso]),
        qtdNfs: Number(row?.qtd_nfs || 0),
        qtdClientes: Number(row?.qtd_clientes || 0)
      });
    }

    // Indicadores Executivos (Mês ref & YTD)
    const refSerie = serieMensal[month - 1] || {};
    const ytdSlices = serieMensal.slice(0, month);
    const ytdBruto = ytdSlices.reduce((s, r) => s + r.bruto, 0);
    const ytdLiquido = ytdSlices.reduce((s, r) => s + r.liquido, 0);
    const ytdExpurgos = ytdSlices.reduce((s, r) => s + r.expurgos, 0);
    const ytdPrincipal = ytdSlices.reduce((s, r) => s + r.valorPrincipal, 0);
    const ytdMeta = ytdSlices.reduce((s, r) => s + r.metaUnidades, 0);
    const ytdAnoAnterior = ytdSlices.reduce((s, r) => s + r.anoAnterior, 0);

    const metaAnualTotal = Array.from(UNIDADES_COMERCIAIS_OFICIAIS)
      .reduce((s, u) => s + (metaUnidadeAnualMap[u] || 0), 0);

    let prevMonthPrincipal = 0;
    if (month > 1) {
      prevMonthPrincipal = serieMensal[month - 2]?.valorPrincipal || 0;
    } else if (prevMesRes.rows[0]) {
      prevMonthPrincipal = incluirExpurgos
        ? toNumber(prevMesRes.rows[0].bruto)
        : toNumber(prevMesRes.rows[0].liquido);
    }

    const executivoResumo = {
      ano: year,
      mesReferencia: mesRefIso,
      mesAnterior: prevMesIso,
      mes: {
        valorPrincipal: refSerie.valorPrincipal || 0,
        faturamentoLiquido: refSerie.liquido || 0,
        faturamentoBruto: refSerie.bruto || 0,
        expurgos: refSerie.expurgos || 0,
        meta: refSerie.metaUnidades || 0,
        atingimentoPct: (refSerie.metaUnidades || 0) > 0 ? ((refSerie.valorPrincipal || 0) / refSerie.metaUnidades) * 100 : null,
        variacaoMoMPct: prevMonthPrincipal > 0 ? (((refSerie.valorPrincipal || 0) - prevMonthPrincipal) / prevMonthPrincipal) * 100 : null,
        variacaoYoYPct: (refSerie.anoAnterior || 0) > 0 ? (((refSerie.valorPrincipal || 0) - refSerie.anoAnterior) / refSerie.anoAnterior) * 100 : null,
        valorMesAnterior: prevMonthPrincipal,
        valorAnoAnterior: refSerie.anoAnterior || 0,
        qtdNfs: refSerie.qtdNfs || 0,
        qtdClientes: refSerie.qtdClientes || 0,
        apropriacaoBitrix: refSerie.apropriacaoBitrix || 0
      },
      ytd: {
        valorPrincipal: ytdPrincipal,
        faturamentoLiquido: ytdLiquido,
        faturamentoBruto: ytdBruto,
        expurgos: ytdExpurgos,
        metaYtd: ytdMeta,
        metaAnual: metaAnualTotal,
        atingimentoYtdPct: ytdMeta > 0 ? (ytdPrincipal / ytdMeta) * 100 : null,
        atingimentoAnualPct: metaAnualTotal > 0 ? (ytdPrincipal / metaAnualTotal) * 100 : null,
        variacaoYoYPct: ytdAnoAnterior > 0 ? ((ytdPrincipal - ytdAnoAnterior) / ytdAnoAnterior) * 100 : null,
        valorAnoAnteriorYtd: ytdAnoAnterior,
        apropriacaoBitrixYtd: apropBacklogResumo.noAnoYtd || 0
      }
    };

    // --- Montagem 2: Metas vs Realizado (Unidades + Executivos) ---
    const allUnits = new Set([
      ...Object.keys(metaUnidadeAnualMap),
      ...unidadesAtualRes.rows.map(r => r.unidade)
    ]);
    const fatUnitMap = Object.fromEntries(unidadesAtualRes.rows.map(r => [r.unidade, r]));
    const fatUnitMesMap = {};
    for (const r of unidadesMesAtualRes.rows) {
      if (!fatUnitMesMap[r.unidade]) fatUnitMesMap[r.unidade] = {};
      fatUnitMesMap[r.unidade][r.mes] = toNumber(r.valor);
    }

    const calcRealizadoYtdUnidade = (unidade, fallbackDwYtd) => {
      if (incluirExpurgos) return toNumber(fallbackDwYtd);
      const planMes = unidPlanilhaMesMap[mesRefIso]?.[unidade];
      if (planMes?.realizadoYtdOficial !== null && planMes?.realizadoYtdOficial !== undefined) {
        return toNumber(planMes.realizadoYtdOficial);
      }
      // Se o mês atual ainda não tem fechamento oficial YTD, soma o último mês fechado oficial + meses seguintes do DW
      for (let mPrev = month - 1; mPrev >= 1; mPrev--) {
        const mPrevIso = `${year}-${String(mPrev).padStart(2, '0')}`;
        const prevPlan = unidPlanilhaMesMap[mPrevIso]?.[unidade];
        if (prevPlan?.realizadoYtdOficial !== null && prevPlan?.realizadoYtdOficial !== undefined) {
          let soma = toNumber(prevPlan.realizadoYtdOficial);
          for (let mPost = mPrev + 1; mPost <= month; mPost++) {
            const mPostIso = `${year}-${String(mPost).padStart(2, '0')}`;
            soma += fatUnitMesMap[unidade]?.[mPostIso] || 0;
          }
          return soma;
        }
      }
      return toNumber(fallbackDwYtd);
    };

    const unidItensMap = {};
    for (const it of rmrAgg.unid_itens || []) {
      const k = `${it.unidade}|||${it.cliente}|||${it.numero_contrato}`;
      if (!unidItensMap[k]) unidItensMap[k] = [];
      unidItensMap[k].push({
        codProduto: it.cod_produto,
        produto: it.produto,
        quantidade: toNumber(it.quantidade),
        valorYtd: toNumber(it.valor_ytd),
        qtdNfsYtd: Number(it.qtd_nfs_ytd || 0)
      });
    }
    const unidContratosMap = {};
    for (const cc of rmrAgg.unid_contratos || []) {
      const kCli = `${cc.unidade}|||${cc.cliente}`;
      const kCtr = `${cc.unidade}|||${cc.cliente}|||${cc.numero_contrato}`;
      if (!unidContratosMap[kCli]) unidContratosMap[kCli] = [];
      unidContratosMap[kCli].push({
        numeroContrato: cc.numero_contrato,
        valorMes: toNumber(cc.valor_mes),
        valorYtd: toNumber(cc.valor_ytd),
        qtdNfsYtd: Number(cc.qtd_nfs_ytd || 0),
        itens: unidItensMap[kCtr] || []
      });
    }
    const unidClientesMap = {};
    for (const cl of rmrAgg.unid_clientes || []) {
      if (!unidClientesMap[cl.unidade]) unidClientesMap[cl.unidade] = [];
      const kCli = `${cl.unidade}|||${cl.cliente}`;
      unidClientesMap[cl.unidade].push({
        cliente: cl.cliente,
        valorMes: toNumber(cl.valor_mes),
        valorYtd: toNumber(cl.valor_ytd),
        qtdNfsYtd: Number(cl.qtd_nfs_ytd || 0),
        contratos: unidContratosMap[kCli] || []
      });
    }

    // Suplemento Informakon Engenharia (ERP externo ao Protheus) nos drill-downs de Unidade, Executivo Institucional e Clientes
    const infYearItems = !incluirExpurgos
      ? (baseOficial.faturamentoInformakon || []).filter(it => {
          const comp = String(it.competencia || '').trim();
          if (!comp.startsWith(`${year}-`)) return false;
          const mNum = Number(comp.slice(5, 7));
          return Number.isInteger(mNum) && mNum >= 1 && mNum <= month;
        })
      : [];

    const infByMesTotal = {};
    const infCliMap = {};
    for (const it of infYearItems) {
      const comp = String(it.competencia).trim();
      const val = toNumber(it.valor);
      const cli = String(it.cliente || 'Cliente Informakon').trim();
      const ctr = String(it.contrato || 'INFORMAKON').trim();
      const nf = String(it.numeroNf || 'NFS-e').trim();

      infByMesTotal[comp] = (infByMesTotal[comp] || 0) + val;

      if (!infCliMap[cli]) {
        infCliMap[cli] = {
          cliente: cli,
          unidade: it.unidade || 'Engenharia',
          valorMes: 0,
          valorYtd: 0,
          qtdNfsYtd: 0,
          contratos: {}
        };
      }
      infCliMap[cli].valorYtd += val;
      infCliMap[cli].qtdNfsYtd += 1;
      if (comp === mesRefIso) infCliMap[cli].valorMes += val;

      if (!infCliMap[cli].contratos[ctr]) {
        infCliMap[cli].contratos[ctr] = {
          numeroContrato: `${ctr} (Informakon)`,
          unidade: it.unidade || 'Engenharia',
          valorMes: 0,
          valorYtd: 0,
          qtdNfsYtd: 0,
          itens: []
        };
      }
      infCliMap[cli].contratos[ctr].valorYtd += val;
      infCliMap[cli].contratos[ctr].qtdNfsYtd += 1;
      if (comp === mesRefIso) infCliMap[cli].contratos[ctr].valorMes += val;
      infCliMap[cli].contratos[ctr].itens.push({
        codProduto: nf,
        produto: `${nf} · Engenharia Informakon (${comp})`,
        quantidade: 1,
        valorYtd: val,
        qtdNfsYtd: 1
      });
    }

    if (infYearItems.length > 0) {
      if (!unidClientesMap.Engenharia) unidClientesMap.Engenharia = [];
      for (const ic of Object.values(infCliMap)) {
        const ctrsList = Object.values(ic.contratos).sort((a, b) => b.valorYtd - a.valorYtd);
        const existingCli = unidClientesMap.Engenharia.find(x => x.cliente === ic.cliente);
        if (existingCli) {
          existingCli.valorMes += ic.valorMes;
          existingCli.valorYtd += ic.valorYtd;
          existingCli.qtdNfsYtd += ic.qtdNfsYtd;
          existingCli.contratos.push(...ctrsList);
        } else {
          unidClientesMap.Engenharia.push({
            cliente: ic.cliente,
            valorMes: ic.valorMes,
            valorYtd: ic.valorYtd,
            qtdNfsYtd: ic.qtdNfsYtd,
            contratos: ctrsList
          });
        }
      }
      unidClientesMap.Engenharia.sort((a, b) => b.valorYtd - a.valorYtd);
    }

    const nextMesIso = month < 12 ? `${year}-${String(month + 1).padStart(2, '0')}` : `${year + 1}-01`;

    const unidadesComparativo = sortByUnitOrder(
      Array.from(allUnits)
        .filter(unidade => UNIDADES_COMERCIAIS_OFICIAIS.has(unidade))
        .map(unidade => {
        const f = fatUnitMap[unidade];
        const planMes = !incluirExpurgos ? unidPlanilhaMesMap[mesRefIso]?.[unidade] : null;
        const planNextMes = !incluirExpurgos ? unidPlanilhaMesMap[nextMesIso]?.[unidade] : null;
        const mesesMeta = metaPorUnidadeMes[unidade] || {};
        const metaMes = mesesMeta[mesRefIso]?.alvo || 0;
        let metaYtd = 0;
        for (let m = 1; m <= month; m++) {
          const k = `${year}-${String(m).padStart(2, '0')}`;
          metaYtd += mesesMeta[k]?.alvo || 0;
        }
        const metaAnual = metaUnidadeAnualMap[unidade] || 0;
        const realizadoMes = planMes?.realizadoOficial !== null && planMes?.realizadoOficial !== undefined
          ? toNumber(planMes.realizadoOficial)
          : toNumber(f?.realizado_mes);
        const realizadoYtd = calcRealizadoYtdUnidade(unidade, f?.realizado_ytd);
        const backlogMes = toNumber(planMes?.backlogContratado);
        const backlogMesSeguinte = toNumber(planNextMes?.backlogContratado);
        const backlogProjetadoMaisEntregue = realizadoYtd + backlogMesSeguinte;
        const runRateAnual = month > 0 ? (realizadoYtd / month) * 12 : realizadoYtd;
        return {
          unidade,
          isExpurgoUnidade: EXPURGO_UNIDADES_SET.has(unidade),
          realizadoMes,
          metaMes,
          atingimentoMesPct: metaMes > 0 ? (realizadoMes / metaMes) * 100 : null,
          realizadoYtd,
          metaYtd,
          atingimentoYtdPct: metaYtd > 0 ? (realizadoYtd / metaYtd) * 100 : null,
          gapYtd: realizadoYtd - metaYtd,
          metaAnual,
          atingimentoAnualPct: metaAnual > 0 ? (realizadoYtd / metaAnual) * 100 : null,
          gapAnual: realizadoYtd - metaAnual,
          backlogMes,
          backlogProjetadoMaisEntregue,
          backlogMesSeguinte,
          runRateAnual,
          qtdNfsYtd: Number(f?.qtd_nfs_ytd || 0),
          clientes: unidClientesMap[unidade] || []
        };
      }),
      'unidade'
    );

    // Garante consistência total entre o YTD Executivo, a Série Mensal e a soma das Unidades Oficiais
    const ytdUnidadesTotal = unidadesComparativo.reduce((s, u) => s + u.realizadoYtd, 0);
    if (!incluirExpurgos && ytdUnidadesTotal > 0) {
      executivoResumo.ytd.valorPrincipal = ytdUnidadesTotal;
      executivoResumo.ytd.atingimentoYtdPct = executivoResumo.ytd.metaYtd > 0 ? (ytdUnidadesTotal / executivoResumo.ytd.metaYtd) * 100 : null;
      executivoResumo.ytd.atingimentoAnualPct = executivoResumo.ytd.metaAnual > 0 ? (ytdUnidadesTotal / executivoResumo.ytd.metaAnual) * 100 : null;
      executivoResumo.ytd.variacaoYoYPct = executivoResumo.ytd.valorAnoAnteriorYtd > 0 ? ((ytdUnidadesTotal - executivoResumo.ytd.valorAnoAnteriorYtd) / executivoResumo.ytd.valorAnoAnteriorYtd) * 100 : null;

      const serieYtdAtual = serieMensal.slice(0, month).reduce((s, r) => s + toNumber(r.valorPrincipal), 0);
      const deltaYtd = ytdUnidadesTotal - serieYtdAtual;
      if (Math.abs(deltaYtd) > 1) {
        const mesesSemFech = serieMensal.slice(0, month).filter(r => unidPlanilhaMesTotalRealizado[r.mes] === undefined && r.valorPrincipal > 0);
        const baseSemFech = mesesSemFech.reduce((s, r) => s + toNumber(r.valorPrincipal), 0);
        if (baseSemFech > 0) {
          for (const r of mesesSemFech) {
            const novoVal = toNumber(r.valorPrincipal) + (deltaYtd * (toNumber(r.valorPrincipal) / baseSemFech));
            r.valorPrincipal = novoVal;
            r.liquido = novoVal;
            r.atingimentoPct = r.metaUnidades > 0 ? (novoVal / r.metaUnidades) * 100 : null;
          }
        }
      }
    }

    const planExecMesMap = {};
    const planExecYtdMap = {};
    const planExecMetaInfoMap = {};
    for (const r of baseOficial.metasExecutivos || []) {
      if (Number(r.ano) !== year) continue;
      const cod = String(r.codVendedor || '').trim();
      if (!cod) continue;
      planExecMetaInfoMap[cod] = r;
      if (Number(r.mes) === month) {
        planExecMesMap[cod] = toNumber(r.metaMensal);
      }
      if (Number(r.mes) <= month) {
        if (!planExecYtdMap[cod]) planExecYtdMap[cod] = { sum: 0, count: 0 };
        planExecYtdMap[cod].sum += toNumber(r.metaMensal);
        planExecYtdMap[cod].count += 1;
      }
    }

    const metaExecMap = Object.fromEntries(metasExecRes.rows.map(r => [r.cod_vendedor, r]));
    const execRealMap = Object.fromEntries(executivosAtualRes.rows.map(r => [r.cod_vendedor, r]));

    const execContratosMap = {};
    for (const cc of rmrAgg.exec_contratos || []) {
      const k = `${cc.cod_vendedor}|||${cc.cliente}`;
      if (!execContratosMap[k]) execContratosMap[k] = [];
      execContratosMap[k].push({
        numeroContrato: cc.numero_contrato,
        unidade: cc.unidade || '—',
        valorMes: toNumber(cc.valor_mes),
        valorYtd: toNumber(cc.valor_ytd),
        qtdNfsYtd: Number(cc.qtd_nfs_ytd || 0)
      });
    }
    const execClientesMap = {};
    for (const cl of rmrAgg.exec_clientes || []) {
      if (!execClientesMap[cl.cod_vendedor]) execClientesMap[cl.cod_vendedor] = [];
      const k = `${cl.cod_vendedor}|||${cl.cliente}`;
      execClientesMap[cl.cod_vendedor].push({
        cliente: cl.cliente,
        valorMes: toNumber(cl.valor_mes),
        valorYtd: toNumber(cl.valor_ytd),
        qtdNfsYtd: Number(cl.qtd_nfs_ytd || 0),
        contratos: execContratosMap[k] || []
      });
    }

    if (infYearItems.length > 0) {
      const infMesVal = infByMesTotal[mesRefIso] || 0;
      const infYtdVal = Object.values(infByMesTotal).reduce((s, v) => s + v, 0);
      if (!execRealMap['000016']) {
        execRealMap['000016'] = {
          cod_vendedor: '000016',
          executivo: 'CORDEIRO GUINDASTES (Institucional)',
          realizado_mes: 0,
          realizado_ytd: 0,
          qtd_nfs_ytd: 0,
          qtd_clientes_ytd: 0
        };
      }
      execRealMap['000016'].realizado_mes = toNumber(execRealMap['000016'].realizado_mes) + infMesVal;
      execRealMap['000016'].realizado_ytd = toNumber(execRealMap['000016'].realizado_ytd) + infYtdVal;
      execRealMap['000016'].qtd_nfs_ytd = Number(execRealMap['000016'].qtd_nfs_ytd || 0) + infYearItems.length;
      if (!execClientesMap['000016']) execClientesMap['000016'] = [];
      for (const ic of Object.values(infCliMap)) {
        const ctrsList = Object.values(ic.contratos);
        const existingExCli = execClientesMap['000016'].find(x => x.cliente === ic.cliente);
        if (existingExCli) {
          existingExCli.valorMes += ic.valorMes;
          existingExCli.valorYtd += ic.valorYtd;
          existingExCli.qtdNfsYtd += ic.qtdNfsYtd;
          existingExCli.contratos.push(...ctrsList);
        } else {
          execClientesMap['000016'].push({
            cliente: ic.cliente,
            valorMes: ic.valorMes,
            valorYtd: ic.valorYtd,
            qtdNfsYtd: ic.qtdNfsYtd,
            contratos: ctrsList
          });
        }
      }
      execClientesMap['000016'].sort((a, b) => b.valorYtd - a.valorYtd);
    }

    const allExecCod = new Set([
      ...Object.keys(metaExecMap),
      ...Object.keys(execRealMap),
      ...Object.keys(planExecMetaInfoMap)
    ]);

    const executivosComparativo = Array.from(allExecCod).map(cod => {
      const real = execRealMap[cod];
      const meta = metaExecMap[cod];
      const planInfo = planExecMetaInfoMap[cod];
      const nome = real?.executivo || planInfo?.executivo || meta?.nome_meta || `Vendedor ${cod}`;
      const realizadoMes = toNumber(real?.realizado_mes);
      const realizadoYtd = toNumber(real?.realizado_ytd);
      const metaAnualAlvo = cod === '000056' && metaUnidadeAnualMap['Norte']
        ? metaUnidadeAnualMap['Norte']
        : toNumber(meta?.meta_anual_alvo);
      const hasPlanMes = planExecMesMap[cod] !== undefined;
      const metaMes = hasPlanMes
        ? planExecMesMap[cod]
        : (metaAnualAlvo > 0 ? metaAnualAlvo / 12 : 0);
      const planYtd = planExecYtdMap[cod];
      let metaYtdNorte = 0;
      if (cod === '000056') {
        for (let m = 1; m <= month; m++) {
          const k = `${year}-${String(m).padStart(2, '0')}`;
          metaYtdNorte += metaPorUnidadeMes['Norte']?.[k]?.alvo || 0;
        }
      }
      const metaProportionalYtd = cod === '000056' && metaYtdNorte > 0
        ? metaYtdNorte
        : (planYtd && planYtd.count >= month
          ? planYtd.sum
          : (metaAnualAlvo > 0 ? (metaAnualAlvo / 12) * month : (planYtd?.sum || 0)));
      return {
        codVendedor: cod,
        executivo: nome,
        unidadeMeta: planInfo?.unidadeRef || meta?.unidade_meta || '—',
        metaMes,
        metaFonte: hasPlanMes ? 'Planilha RMR' : 'DW (Anual/12)',
        atingimentoMesPct: metaMes > 0 ? (realizadoMes / metaMes) * 100 : null,
        realizadoMes,
        realizadoYtd,
        metaProportionalYtd,
        metaAnualAlvo,
        atingimentoYtdPct: metaProportionalYtd > 0 ? (realizadoYtd / metaProportionalYtd) * 100 : null,
        atingimentoAnualPct: metaAnualAlvo > 0 ? (realizadoYtd / metaAnualAlvo) * 100 : null,
        gapAnual: metaAnualAlvo > 0 ? realizadoYtd - metaAnualAlvo : null,
        qtdNfsYtd: Number(real?.qtd_nfs_ytd || 0),
        qtdClientesYtd: Number(real?.qtd_clientes_ytd || 0),
        clientes: execClientesMap[cod] || []
      };
    })
      .filter(e => (e.realizadoYtd > 0 || e.metaAnualAlvo > 0 || e.metaMes > 0) && isExecutivoComercialOficial(e.executivo))
      .sort((a, b) => b.realizadoYtd - a.realizadoYtd);

    // --- Montagem 3: Backlog & Medições Pendentes ---
    const porEstagioContrato = {};
    for (const c of activeContractsBitrix) {
      const st = c.etapa || c.stage_id;
      if (!porEstagioContrato[st]) porEstagioContrato[st] = { etapa: st, stageId: c.stage_id, qtd: 0, valor: 0 };
      porEstagioContrato[st].qtd += 1;
      porEstagioContrato[st].valor += toNumber(c.valor);
    }

    const medPlanAll = baseOficial.medicoesPendentes || [];
    const medPlanMes = medPlanAll.filter(x => x.competencia === mesRefIso);
    const medPlanComp = medPlanMes.length
      ? mesRefIso
      : (medPlanAll.map(x => x.competencia).sort().pop() || mesRefIso);
    const medPlanItens = medPlanMes.length
      ? medPlanMes
      : medPlanAll.filter(x => x.competencia === medPlanComp);

    const backlogMedicoes = {
      statusMedicoesProtheus: {
        disponivel: Boolean(permMedicoes.canSelect),
        objeto: 'comercial.protheus_gold_medicoes_pendentes',
        observacao: permMedicoes.canSelect
          ? 'Permissão liberada (objeto espelha cabeçalho ZC0010; não contém itens mensais da ZD1010 nem planilha SharePoint).'
          : 'Acesso bloqueado (SELECT negado em comercial.protheus_gold_medicoes_pendentes) e planilha SharePoint CONTROLE DE MEDICAO (Medições Pendentes / Fechamento Informakon) não ingerida no PostgreSQL.'
      },
      statusContratosProtheus: {
        disponivel: Boolean(permContratosOp.canSelect),
        objeto: 'comercial.contratos_operacional',
        observacao: permContratosOp.canSelect
          ? 'Permissão liberada e contratos operacionais em aberto integrados abaixo.'
          : 'Acesso bloqueado (SELECT negado em comercial.contratos_operacional) e comercial.contratos_comercial possui 0 registros.'
      },
      contratosProtheusOperacional: contratosProtheusOp,
      backlogProtheusReal,
      medicoesProtheus: medicoesProtheusInfo,
      medicoesPlanilha: {
        competencia: medPlanComp,
        mesSolicitado: mesRefIso,
        qtd: medPlanItens.length,
        valorTotal: medPlanItens.reduce((s, r) => s + toNumber(r.valor), 0),
        itens: medPlanItens
      },
      apropriacaoBitrix: {
        disponivel: Boolean(permAprop.canSelect),
        resumo: apropBacklogResumo,
        porUnidade: apropPorUnidade
      },
      carteiraContratosBitrix: {
        qtdTotal: activeContractsBitrix.length,
        valorTotal: activeContractsBitrix.reduce((s, r) => s + toNumber(r.valor), 0),
        porEtapa: Object.values(porEstagioContrato).sort((a, b) => b.valor - a.valor),
        itens: activeContractsBitrix.slice(0, 30).map(r => ({
          id: r.id,
          etapa: r.etapa,
          titulo: r.titulo,
          cliente: r.cliente,
          executivo: r.executivo,
          unidade: r.unidade,
          valor: toNumber(r.valor),
          dataInicio: r.data_inicio || null,
          dataTermino: r.data_termino || null
        }))
      }
    };

    // --- Montagem 4: Contratos & Resultados por Cliente ---
    const itensPorCliCtr = {};
    const itensPorCtr = {};
    for (const it of rmrAgg.contratos_itens || []) {
      const itemObj = {
        codProduto: it.cod_produto,
        produto: it.produto,
        quantidade: toNumber(it.quantidade),
        valorYtd: toNumber(it.valor_ytd),
        qtdNfsYtd: Number(it.qtd_nfs_ytd || 0)
      };
      const kCliCtr = `${it.cliente}|||${it.numero_contrato}`;
      if (!itensPorCliCtr[kCliCtr]) itensPorCliCtr[kCliCtr] = [];
      itensPorCliCtr[kCliCtr].push(itemObj);

      if (it.numero_contrato && it.numero_contrato !== 'SEM_CONTRATO') {
        if (!itensPorCtr[it.numero_contrato]) itensPorCtr[it.numero_contrato] = [];
        itensPorCtr[it.numero_contrato].push(itemObj);
      }
    }

    const contratosPorCli = {};
    for (const cc of rmrAgg.clientes_contratos || []) {
      if (!contratosPorCli[cc.cliente]) contratosPorCli[cc.cliente] = [];
      const kCliCtr = `${cc.cliente}|||${cc.numero_contrato}`;
      contratosPorCli[cc.cliente].push({
        numeroContrato: cc.numero_contrato,
        unidade: cc.unidade || '—',
        valorMes: toNumber(cc.valor_mes),
        valorYtd: toNumber(cc.valor_ytd),
        qtdNfsYtd: Number(cc.qtd_nfs_ytd || 0),
        itens: itensPorCliCtr[kCliCtr] || []
      });
    }

    let paretoAcum = 0;
    const clientesRanking = clientesAtualRes.rows.map((r, idx) => {
      const val = toNumber(r.valor_ytd);
      paretoAcum += val;
      return {
        posicao: idx + 1,
        cliente: r.cliente,
        cnpj: r.cnpj || '',
        unidadePrincipal: r.unidade_principal || '—',
        executivoPrincipal: r.executivo_principal || '—',
        valorMes: toNumber(r.valor_mes),
        valorYtd: val,
        participacaoPct: ytdPrincipal > 0 ? (val / ytdPrincipal) * 100 : 0,
        paretoAcumuladoPct: ytdPrincipal > 0 ? (paretoAcum / ytdPrincipal) * 100 : 0,
        qtdNfsYtd: Number(r.qtd_nfs_ytd || 0),
        qtdContratosYtd: Number(r.qtd_contratos_ytd || 0),
        contratos: contratosPorCli[r.cliente] || []
      };
    });

    const contratosProtheus = contratosAtualRes.rows.map(r => ({
      numeroContrato: r.numero_contrato,
      cliente: r.cliente,
      unidade: r.unidade,
      executivo: r.executivo,
      valorMes: toNumber(r.valor_mes),
      valorYtd: toNumber(r.valor_ytd),
      qtdNfsYtd: Number(r.qtd_nfs_ytd || 0),
      ultimaEmissao: r.ultima_emissao ? String(r.ultima_emissao).slice(0, 10) : null,
      itens: itensPorCtr[r.numero_contrato] || []
    }));

    // --- Montagem 5: Projeções Comerciais (Metodologia projecao-comercial) ---
    const mesesFechadosCount = month;
    const mesesRestantes = Math.max(0, 12 - mesesFechadosCount);
    const runRateMensal = mesesFechadosCount > 0 ? ytdPrincipal / mesesFechadosCount : 0;
    const cutoffYearEnd = `${year}-12-31`;

    let pipelineBrutoTotal = 0;
    let pipelinePonderadoTotal = 0;
    let pipelineCurtoAnoBruto = 0;
    let pipelineCurtoAnoPonderado = 0;
    let negociosQuentesQtd = 0;
    let negociosQuentesBruto = 0;
    let quenteCurtoPrazoQtd = 0;
    let quenteCurtoPrazoBruto = 0;
    const pipelinePorEtapaMap = {};
    const pipelinePorUnidadeMap = {};
    const tempLabels = {
      quente: 'Quente',
      morno: 'Morno',
      frio: 'Frio',
      sem_temperatura: 'Não informado'
    };
    const pipelinePorTempMap = {
      quente: { temperatura: 'quente', label: 'Quente', qtd: 0, valorBruto: 0, valorPonderado: 0 },
      morno: { temperatura: 'morno', label: 'Morno', qtd: 0, valorBruto: 0, valorPonderado: 0 },
      frio: { temperatura: 'frio', label: 'Frio', qtd: 0, valorBruto: 0, valorPonderado: 0 },
      sem_temperatura: { temperatura: 'sem_temperatura', label: 'Não informado', qtd: 0, valorBruto: 0, valorPonderado: 0 }
    };
    const pipelineUnidadesPorTempMap = {
      todas: {},
      quente: {},
      morno: {},
      frio: {},
      sem_temperatura: {}
    };
    const negociosAbertosLista = [];

    const hasLiveBitrixC19 = Object.keys(bitrixTempMap).length > 0;
    for (const deal of pipelineRows) {
      if (hasLiveBitrixC19 && !Object.prototype.hasOwnProperty.call(bitrixTempMap, String(deal.id))) continue;
      const val = toNumber(deal.valor);
      if (val <= 0) continue;
      const { peso, grupo, etapaLabel } = getStageWeight(deal.stage_id, deal.category_id);
      const valPonderado = val * peso;
      const dtClose = String(deal.data_fechamento || '').slice(0, 10);
      const dentroDoAno = !dtClose || dtClose <= cutoffYearEnd;
      const tempKey = bitrixTempMap[String(deal.id)] || 'sem_temperatura';

      pipelineBrutoTotal += val;
      pipelinePonderadoTotal += valPonderado;
      if (tempKey === 'quente') {
        negociosQuentesQtd += 1;
        negociosQuentesBruto += val;
        if (String(deal.stage_id || '') === 'C19:PREPAYMENT_INVOIC') {
          quenteCurtoPrazoQtd += 1;
          quenteCurtoPrazoBruto += val;
        }
      }
      if (dentroDoAno) {
        pipelineCurtoAnoBruto += val;
        pipelineCurtoAnoPonderado += valPonderado;
      }

      if (!pipelinePorEtapaMap[etapaLabel]) {
        pipelinePorEtapaMap[etapaLabel] = {
          etapa: etapaLabel,
          grupo,
          pesoPct: Math.round(peso * 100),
          qtd: 0,
          valorBruto: 0,
          valorPonderado: 0
        };
      }
      pipelinePorEtapaMap[etapaLabel].qtd += 1;
      pipelinePorEtapaMap[etapaLabel].valorBruto += val;
      pipelinePorEtapaMap[etapaLabel].valorPonderado += valPonderado;

      pipelinePorTempMap[tempKey].qtd += 1;
      pipelinePorTempMap[tempKey].valorBruto += val;
      pipelinePorTempMap[tempKey].valorPonderado += valPonderado;

      const un = deal.unidade || 'Não informado';
      if (!pipelinePorUnidadeMap[un]) {
        pipelinePorUnidadeMap[un] = { unidade: un, qtd: 0, valorBruto: 0, valorPonderado: 0 };
      }
      pipelinePorUnidadeMap[un].qtd += 1;
      pipelinePorUnidadeMap[un].valorBruto += val;
      pipelinePorUnidadeMap[un].valorPonderado += valPonderado;

      for (const bucketKey of ['todas', tempKey]) {
        const uMap = pipelineUnidadesPorTempMap[bucketKey];
        if (!uMap[un]) uMap[un] = { unidade: un, qtd: 0, valorBruto: 0, valorPonderado: 0 };
        uMap[un].qtd += 1;
        uMap[un].valorBruto += val;
        uMap[un].valorPonderado += valPonderado;
      }

      negociosAbertosLista.push({
        id: deal.id,
        negocio: deal.negocio,
        cliente: deal.cliente,
        executivo: deal.executivo,
        unidade: un,
        etapa: deal.stage_name || etapaLabel,
        dataFechamento: dtClose || null,
        valor: val,
        temperatura: tempKey,
        temperaturaLabel: tempLabels[tempKey] || 'Não informado'
      });
    }

    const metaRestanteAno = Math.max(0, metaAnualTotal - ytdPrincipal);
    const gapInicialPct = metaAnualTotal > 0 ? ((ytdPrincipal - metaAnualTotal) / metaAnualTotal) * 100 : null;

    const cenarios = [
      {
        codigo: 'inercia',
        nome: 'Inércia (Run-Rate Puro)',
        premissa: `YTD (${mesesFechadosCount}m) + média mensal histórica × ${mesesRestantes}m`,
        valorAnual: ytdPrincipal + runRateMensal * mesesRestantes
      },
      {
        codigo: 'conservador',
        nome: 'Conservador',
        premissa: 'YTD + 70% Run-Rate restante + 15% Pipeline Curto Ponderado',
        valorAnual: ytdPrincipal + runRateMensal * mesesRestantes * 0.7 + pipelineCurtoAnoPonderado * 0.15
      },
      {
        codigo: 'base',
        nome: 'Base (Recomendado)',
        premissa: 'YTD + 100% Run-Rate restante + Pipeline Janela Ano Ponderado',
        valorAnual: ytdPrincipal + runRateMensal * mesesRestantes + pipelineCurtoAnoPonderado * 0.35
      },
      {
        codigo: 'otimista',
        nome: 'Otimista',
        premissa: 'YTD + 110% Run-Rate restante + 60% Pipeline Curto Ponderado',
        valorAnual: ytdPrincipal + runRateMensal * mesesRestantes * 1.1 + pipelineCurtoAnoPonderado * 0.6
      }
    ].map(c => ({
      ...c,
      gapVsMetaAnual: metaAnualTotal > 0 ? c.valorAnual - metaAnualTotal : null,
      atingimentoProjetadoPct: metaAnualTotal > 0 ? (c.valorAnual / metaAnualTotal) * 100 : null
    }));

    // --- Montagem 5B: Cenário Dinâmico Backlog + Funil de Vendas ---
    const normalizeUnitCenario = raw => {
      const s = String(raw || '').trim().toLowerCase();
      if (s.includes('complexo') || s.includes('centro') || s.includes('clcp')) return 'Complexo';
      if (s.includes('norte')) return 'Norte';
      if (s.includes('pec')) return 'Pecém';
      if (s.includes('transp')) return 'Transportes';
      if (s.includes('wind')) return 'Wind';
      if (s.includes('eng')) return 'Engenharia';
      return raw || 'Não informado';
    };

    const mesesRestantesLista = [];
    for (let m = month + 1; m <= 12; m++) {
      mesesRestantesLista.push({
        mes: m,
        mesIso: `${year}-${String(m).padStart(2, '0')}`
      });
    }

    const backlogUnidMesMap = {};
    for (const r of apropRestantePorUnidadeMes) {
      const u = normalizeUnitCenario(r.unidade);
      const m = Number(r.mes);
      if (!backlogUnidMesMap[u]) backlogUnidMesMap[u] = {};
      backlogUnidMesMap[u][m] = (backlogUnidMesMap[u][m] || 0) + toNumber(r.valor);
    }

    const funilUnidMesBrutoMap = {};
    const funilUnidMesPondMap = {};
    for (const deal of pipelineRows) {
      const u = normalizeUnitCenario(deal.unidade);
      const fechaMesIso = String(deal.data_fechamento || '').slice(0, 7);
      if (!fechaMesIso.startsWith(`${year}-`)) continue;
      const m = Number(fechaMesIso.slice(5, 7));
      if (!Number.isInteger(m) || m <= month || m > 12) continue;
      const val = toNumber(deal.valor);
      const { peso } = getStageWeight(deal.stage_id, deal.category_id);
      if (!funilUnidMesBrutoMap[u]) funilUnidMesBrutoMap[u] = {};
      if (!funilUnidMesPondMap[u]) funilUnidMesPondMap[u] = {};
      funilUnidMesBrutoMap[u][m] = (funilUnidMesBrutoMap[u][m] || 0) + val;
      funilUnidMesPondMap[u][m] = (funilUnidMesPondMap[u][m] || 0) + val * peso;
    }

    const cenarioBacklogFunilUnidades = sortByUnitOrder(Array.from(UNIDADES_COMERCIAIS_OFICIAIS).map(unidade => {
      const f = fatUnitMap[unidade];
      const planMes = !incluirExpurgos ? unidPlanilhaMesMap[mesRefIso]?.[unidade] : null;
      const metaMes = metaPorUnidadeMes[unidade]?.[mesRefIso]?.alvo || 0;
      const realizadoMes = planMes?.realizadoOficial !== null && planMes?.realizadoOficial !== undefined
        ? toNumber(planMes.realizadoOficial)
        : toNumber(f?.realizado_mes);
      const realizadoS2 = planMes?.realizadoS2Oficial !== null && planMes?.realizadoS2Oficial !== undefined
        ? toNumber(planMes.realizadoS2Oficial)
        : toNumber(f?.realizado_s2);
      const realizadoYtd = calcRealizadoYtdUnidade(unidade, f?.realizado_ytd);
      const metaAnual = metaUnidadeAnualMap[unidade] || 0;

      const backlogPorMes = {};
      const funilBrutoPorMes = {};
      const funilPonderadoPorMes = {};
      let backlogRestante = 0;
      let funilTotalBruto = 0;
      let funilTotalPonderado = 0;

      for (const mr of mesesRestantesLista) {
        const planRest = !incluirExpurgos ? unidPlanilhaMesMap[mr.mesIso]?.[unidade] : null;
        const bVal = planRest?.backlogContratado !== null && planRest?.backlogContratado !== undefined
          ? toNumber(planRest.backlogContratado)
          : (backlogUnidMesMap[unidade]?.[mr.mes] || 0);
        const fBruto = funilUnidMesBrutoMap[unidade]?.[mr.mes] || 0;
        const fPond = funilUnidMesPondMap[unidade]?.[mr.mes] || 0;
        backlogPorMes[mr.mes] = bVal;
        funilBrutoPorMes[mr.mes] = fBruto;
        funilPonderadoPorMes[mr.mes] = fPond;
        backlogRestante += bVal;
        funilTotalBruto += fBruto;
        funilTotalPonderado += fPond;
      }

      const totalMesMaisBacklog = realizadoMes + backlogRestante;
      const semestre2ComBacklog = realizadoS2 + backlogRestante;
      const totalAnoComBacklog = realizadoYtd + backlogRestante;
      const atingimentoPct = metaAnual > 0 ? (totalAnoComBacklog / metaAnual) * 100 : null;
      const gapResidualBruto = metaAnual > 0 ? metaAnual - (totalAnoComBacklog + funilTotalBruto) : null;
      const gapResidualPonderado = metaAnual > 0 ? metaAnual - (totalAnoComBacklog + funilTotalPonderado) : null;

      return {
        unidade,
        metaMes,
        realizadoMes,
        backlogPorMes,
        backlogRestante,
        totalMesMaisBacklog,
        semestre2ComBacklog,
        totalAnoComBacklog,
        metaAnual,
        atingimentoPct,
        funilBrutoPorMes,
        funilPonderadoPorMes,
        funilTotalBruto,
        funilTotalPonderado,
        gapResidualBruto,
        gapResidualPonderado
      };
    }), 'unidade');

    const projecoes = {
      mesesFechados: mesesFechadosCount,
      mesesRestantes,
      realizadoYtd: ytdPrincipal,
      runRateMensal,
      metaAnualTotal,
      metaRestanteAno,
      gapInicial: ytdPrincipal - metaAnualTotal,
      gapInicialPct,
      pipelineAberto: {
        qtdNegocios: pipelineRows.length,
        brutoTotal: pipelineBrutoTotal,
        ponderadoTotal: pipelinePonderadoTotal,
        negociosQuentesQtd,
        negociosQuentesBruto,
        quenteCurtoPrazoQtd,
        quenteCurtoPrazoBruto,
        janelaAnoBruto: pipelineCurtoAnoBruto,
        janelaAnoPonderado: pipelineCurtoAnoPonderado,
        porEtapa: Object.values(pipelinePorEtapaMap).sort((a, b) => b.valorPonderado - a.valorPonderado),
        porTemperatura: ['quente', 'morno', 'frio', 'sem_temperatura']
          .map(k => pipelinePorTempMap[k])
          .filter(t => t.temperatura !== 'sem_temperatura' || t.qtd > 0),
        porUnidade: sortByUnitOrder(Object.values(pipelinePorUnidadeMap), 'unidade').slice(0, 12),
        porUnidadePorTemperatura: Object.fromEntries(
          Object.entries(pipelineUnidadesPorTempMap).map(([k, uMap]) => [
            k,
            sortByUnitOrder(Object.values(uMap), 'unidade').slice(0, 12)
          ])
        ),
        negociosAbertos: negociosAbertosLista.sort((a, b) => b.valor - a.valor)
      },
      cenarios,
      cenarioBacklogFunil: {
        ano: year,
        mesRef: month,
        mesRefIso,
        mesesRestantes: mesesRestantesLista,
        unidades: cenarioBacklogFunilUnidades
      }
    };

    // --- Montagem 6: Funil de Vendas & Motivos de Perda ---
    const wonDeals = [];
    const lostRealMap = {};
    const lostClientMap = {};
    let lostRealQtd = 0;
    let lostRealVal = 0;
    let lostClientQtd = 0;
    let lostClientVal = 0;

    for (const d of closedDealsRows) {
      const val = toNumber(d.valor);
      const isWon = d.semantic_id === 'S' || String(d.stage_id || '').endsWith(':WON');
      if (isWon) {
        wonDeals.push(d);
      } else {
        const motivo = String(d.motivo_perda || 'Não informado').trim();
        const isClientCancel = isCanceladoOuDeclinado(`${motivo} ${d.negocio || ''}`);
        if (isClientCancel) {
          lostClientQtd += 1;
          lostClientVal += val;
          if (!lostClientMap[motivo]) lostClientMap[motivo] = { motivo, qtd: 0, valor: 0, categoria: 'Cancelamento / Orientativo / Cliente' };
          lostClientMap[motivo].qtd += 1;
          lostClientMap[motivo].valor += val;
        } else {
          lostRealQtd += 1;
          lostRealVal += val;
          if (!lostRealMap[motivo]) lostRealMap[motivo] = { motivo, qtd: 0, valor: 0, categoria: 'Perda Competitiva / Operacional' };
          lostRealMap[motivo].qtd += 1;
          lostRealMap[motivo].valor += val;
        }
      }
    }

    const wonValorTotal = wonDeals.reduce((s, d) => s + toNumber(d.valor), 0);
    const totalEncerradosCompetitivos = wonDeals.length + lostRealQtd;
    const totalEncerradosBruto = wonDeals.length + lostRealQtd + lostClientQtd;

    const funilPerdas = {
      resumo: {
        abertoQtd: pipelineRows.length,
        abertoValor: pipelineBrutoTotal,
        ganhosQtd: wonDeals.length,
        ganhosValor: wonValorTotal,
        perdasReaisQtd: lostRealQtd,
        perdasReaisValor: lostRealVal,
        canceladosClienteQtd: lostClientQtd,
        canceladosClienteValor: lostClientVal,
        taxaConversaoCompetitivaPct: totalEncerradosCompetitivos > 0 ? (wonDeals.length / totalEncerradosCompetitivos) * 100 : null,
        taxaConversaoBrutaPct: totalEncerradosBruto > 0 ? (wonDeals.length / totalEncerradosBruto) * 100 : null
      },
      funilAbertoPorEtapa: Object.values(pipelinePorEtapaMap).sort((a, b) => b.valorBruto - a.valorBruto),
      motivosPerdaReais: Object.values(lostRealMap).sort((a, b) => b.valor - a.valor || b.qtd - a.qtd),
      motivosCancelamentoCliente: Object.values(lostClientMap).sort((a, b) => b.valor - a.valor || b.qtd - a.qtd),
      tempoMedioEtapas: stageAvgRows.map(r => ({
        funil: r.nome_funil,
        etapa: r.nome_etapa,
        passagens: Number(r.passagens || 0),
        mediaDias: toNumber(r.media_dias)
      })),
      ultimosGanhos: wonDeals
        .filter(d => String(d.data_evento || '').slice(0, 7) === mesRefIso)
        .sort((a, b) => toNumber(b.valor) - toNumber(a.valor))
        .slice(0, 15)
        .map(d => ({
          id: d.id,
          negocio: d.negocio,
          cliente: d.cliente,
          executivo: d.executivo,
          unidade: d.unidade,
          valor: toNumber(d.valor),
          data: d.data_evento
        }))
    };

    // --- Montagem 7: Executivos (Contratos Protheus x Funil CRM x Equipamentos) ---
    const normExecKey = raw => {
      const s = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
      if (s.includes('CRISTIANO')) return 'CRISTIANO ASSIS';
      if (s.includes('BRUNO')) return 'BRUNO PESSOA';
      if (s.includes('FERNANDO')) return 'FERNANDO OLIVEIRA';
      if (s.includes('FABRICIO')) return 'FABRÍCIO MEDEIROS';
      if (s.includes('CRISTIANE')) return 'CRISTIANE LUCIO';
      if (s.includes('MARCIO')) return 'MARCIO FUNGHI';
      if (s.includes('THIAGO')) return 'THIAGO DO NASCIMENTO';
      if (s.includes('CORDEIRO')) return 'CORDEIRO GUINDASTES';
      return s || 'SEM EXECUTIVO';
    };

    const ctrItensAllMap = {};
    for (const it of rmrAgg.ctr_itens_all || []) {
      const kCtr = String(it.numero_contrato || '').trim();
      if (!kCtr) continue;
      if (!ctrItensAllMap[kCtr]) ctrItensAllMap[kCtr] = [];
      ctrItensAllMap[kCtr].push({
        codProduto: it.cod_produto,
        produto: it.produto,
        quantidade: toNumber(it.quantidade),
        valor: toNumber(it.valor_ytd)
      });
    }

    const dealItensMap = {};
    for (const pr of funilProdRows) {
      const did = String(pr.deal_id || '').trim();
      if (!did) continue;
      if (!dealItensMap[did]) dealItensMap[did] = [];
      dealItensMap[did].push({
        codProduto: 'CRM',
        produto: pr.produto,
        quantidade: toNumber(pr.quantidade),
        valor: toNumber(pr.valor_total)
      });
    }

    const execDetalheMap = {};
    const ensureExec = key => {
      if (!execDetalheMap[key]) {
        execDetalheMap[key] = {
          executivo: key,
          contratosValor: 0,
          contratosQtd: 0,
          funilValor: 0,
          funilQtd: 0,
          equipamentosMap: {},
          contratosList: []
        };
      }
      return execDetalheMap[key];
    };
    const ensureEquip = (exObj, prodRaw) => {
      const prod = String(prodRaw || 'Equipamento não especificado').trim();
      if (!exObj.equipamentosMap[prod]) {
        exObj.equipamentosMap[prod] = { produto: prod, emContratosValor: 0, emFunilValor: 0 };
      }
      return exObj.equipamentosMap[prod];
    };

    for (const c of backlogProtheusReal.contratos || []) {
      const k = normExecKey(c.responsavel);
      const ex = ensureExec(k);
      const val = toNumber(c.backlogReal);
      ex.contratosValor += val;
      ex.contratosQtd += 1;
      ex.contratosList.push({
        origem: 'Contrato Protheus',
        codigo: c.nrContrato,
        titulo: c.cliente,
        unidade: c.unidade,
        valor: val,
        itens: ctrItensAllMap[String(c.nrContrato || '').trim()] || []
      });
    }
    for (const it of rmrAgg.exec_itens || []) {
      const k = normExecKey(it.executivo);
      const ex = ensureExec(k);
      const eq = ensureEquip(ex, it.produto);
      eq.emContratosValor += toNumber(it.valor_ytd);
    }
    for (const deal of pipelineRows) {
      if (hasLiveBitrixC19 && !Object.prototype.hasOwnProperty.call(bitrixTempMap, String(deal.id))) continue;
      const val = toNumber(deal.valor);
      if (val <= 0) continue;
      const k = normExecKey(deal.executivo);
      const ex = ensureExec(k);
      ex.funilValor += val;
      ex.funilQtd += 1;
      ex.contratosList.push({
        origem: 'Funil CRM',
        codigo: `#${deal.id}`,
        titulo: `${deal.negocio} · ${deal.cliente}`,
        unidade: deal.unidade || '—',
        valor: val,
        itens: dealItensMap[String(deal.id || '').trim()] || []
      });
    }
    for (const pr of funilProdRows) {
      const val = toNumber(pr.valor_total);
      if (val <= 0) continue;
      const k = normExecKey(pr.executivo);
      const ex = ensureExec(k);
      const eq = ensureEquip(ex, pr.produto);
      eq.emFunilValor += val;
    }

    const executivosFunilRaw = Object.values(execDetalheMap)
      .filter(ex => (ex.contratosValor > 0 || ex.funilValor > 0) && isExecutivoComercialOficial(ex.executivo));

    const execTotContratos = executivosFunilRaw.reduce((s, e) => s + e.contratosValor, 0);
    const execTotFunil = executivosFunilRaw.reduce((s, e) => s + e.funilValor, 0);

    const executivosFunilList = executivosFunilRaw
      .map(ex => {
        const totalSobGestao = ex.contratosValor + ex.funilValor;
        const equipamentos = Object.values(ex.equipamentosMap)
          .map(eq => {
            const totEq = eq.emContratosValor + eq.emFunilValor;
            return {
              produto: eq.produto,
              emContratosValor: eq.emContratosValor,
              emContratosPct: totEq > 0 ? (eq.emContratosValor / totEq) * 100 : 0,
              emFunilValor: eq.emFunilValor,
              emFunilPct: totEq > 0 ? (eq.emFunilValor / totEq) * 100 : 0,
              totalValor: totEq
            };
          })
          .sort((a, b) => b.totalValor - a.totalValor)
          .slice(0, 25);
        const contratos = ex.contratosList
          .map(ct => ({
            ...ct,
            pctExec: totalSobGestao > 0 ? (ct.valor / totalSobGestao) * 100 : 0
          }))
          .sort((a, b) => b.valor - a.valor);
        return {
          executivo: ex.executivo,
          contratosValor: ex.contratosValor,
          contratosPct: execTotContratos > 0 ? (ex.contratosValor / execTotContratos) * 100 : 0,
          contratosQtd: ex.contratosQtd,
          funilValor: ex.funilValor,
          funilPct: execTotFunil > 0 ? (ex.funilValor / execTotFunil) * 100 : 0,
          funilQtd: ex.funilQtd,
          totalSobGestao,
          contratos,
          equipamentos
        };
      })
      .sort((a, b) => b.totalSobGestao - a.totalSobGestao);

    const executivosFunilDetalhe = {
      resumo: {
        totalContratos: execTotContratos,
        totalFunil: execTotFunil,
        totalSobGestao: execTotContratos + execTotFunil,
        ociosidadeDisponivel: false,
        ociosidadeObs: 'Ociosidade em R$ e % depende da liberação de stage_protheus.st9010 ou tabela de diária/valor da frota.'
      },
      executivos: executivosFunilList
    };

    const fresh = freshnessRes.rows[0] || {};

    // --- Montagem 8: Margem de Contribuição (Protheus SD2 · d2_ymargct Margens A, B e C no Mês Filtrado) ---
    let margemContribuicao = {
      resumo: { totalContratos: 0, contratosA: 0, valorA: 0, contratosB: 0, valorB: 0, contratosC: 0, valorC: 0, valorTotal: 0 },
      contratos: []
    };
    try {
      const contratosMargem = (margemRes?.rows || []).map(r => ({
        numeroContrato: r.numero_contrato,
        cliente: r.cliente || 'Cliente não identificado',
        unidade: r.unidade || 'Outras / Controladoria',
        executivo: r.executivo || 'Sem executivo',
        margem: r.margem,
        valorContrato: toNumber(r.valor_contrato),
        isInformakon: false
      }));
      let informakonQtd = 0;
      let informakonValor = 0;
      if (!incluirExpurgos) {
        const infMap = new Map();
        for (const it of (baseOficial.faturamentoInformakon || [])) {
          if (it.competencia !== mesRefIso) continue;
          const ctr = String(it.contrato || 'INFORMAKON').trim();
          const cli = String(it.cliente || 'Cliente não identificado').trim();
          const unid = String(it.unidade || 'Engenharia').trim();
          const key = `${ctr}|${cli}|${unid}`;
          if (!infMap.has(key)) {
            infMap.set(key, {
              numeroContrato: ctr,
              cliente: cli,
              unidade: unid,
              executivo: String(it.executivo || 'Engenharia (Informakon)').trim(),
              margem: String(it.margem || 'A').trim(),
              valorContrato: 0,
              isInformakon: true
            });
          }
          infMap.get(key).valorContrato += toNumber(it.valor);
        }
        for (const infRow of infMap.values()) {
          if (infRow.valorContrato > 0) {
            contratosMargem.push(infRow);
            informakonQtd += 1;
            informakonValor += infRow.valorContrato;
          }
        }
      }
      contratosMargem.sort((a, b) => b.valorContrato - a.valorContrato);
      const listA = contratosMargem.filter(c => c.margem === 'A');
      const listB = contratosMargem.filter(c => c.margem === 'B');
      const listC = contratosMargem.filter(c => c.margem === 'C');
      const valorA = listA.reduce((s, c) => s + c.valorContrato, 0);
      const valorB = listB.reduce((s, c) => s + c.valorContrato, 0);
      const valorC = listC.reduce((s, c) => s + c.valorContrato, 0);
      const faturamentoTotalMes = toNumber(executivoResumo?.mes?.valorPrincipal || 0);
      margemContribuicao = {
        resumo: {
          faturamentoTotalMes,
          totalContratos: contratosMargem.length,
          contratosA: listA.length,
          valorA,
          contratosB: listB.length,
          valorB,
          contratosC: listC.length,
          valorC,
          valorTotal: valorA + valorB + valorC,
          informakonQtd,
          informakonValor
        },
        contratos: contratosMargem
      };
    } catch (eMargem) {
      console.warn('Falha ao processar Margem de Contribuição:', eMargem.message);
    }

    // --- Montagem 9: Prazo Médio de Negociação & Novos Clientes Convertidos (já buscados em paralelo) ---
    let prazoNegociacao = {
      resumo: {
        mediaDiasGanhosYtd: null,
        qtdGanhosYtd: 0,
        mediaDiasGanhosMes: null,
        qtdGanhosMes: 0,
        mediaDiasPerdidosYtd: null,
        qtdPerdidosYtd: 0,
        mediaDiasAberto: null,
        qtdAberto: 0
      },
      porUnidade: [],
      porExecutivo: [],
      negocios: []
    };

    if (permBitrixDeal.canSelect) {
      try {
        const dealsPrazo = prazoRes?.rows || [];
        const ganhosMes = dealsPrazo.filter(r => r.semantic_id === 'S' && String(r.data_fechamento || '').slice(0, 7) === mesRefIso);
        const perdidosMes = dealsPrazo.filter(r => r.semantic_id === 'F' && String(r.data_fechamento || '').slice(0, 7) === mesRefIso);
        const abertos = dealsPrazo.filter(r => r.semantic_id === 'P');

        // Busca "Prazo de pagamento" (UF_CRM_1704897798747 / UF_CRM_1724245209) direto no Bitrix24 para os ganhos do mês
        const pagtoBitrixMap = {};
        if (ganhosMes.length > 0) {
          try {
            const webhook = process.env.BITRIX_WEBHOOK_URL || 'https://grupocordeiro.bitrix24.com.br/rest/15605/83aqgne7c875cvkz';
            const ids = ganhosMes.map(r => String(r.id));
            for (let i = 0; i < ids.length; i += 50) {
              const chunk = ids.slice(i, i + 50);
              const params = new URLSearchParams();
              for (const id of chunk) params.append('filter[ID][]', id);
              params.append('select[]', 'ID');
              params.append('select[]', 'UF_CRM_1704897798747');
              params.append('select[]', 'UF_CRM_1724245209');
              const bRes = await fetch(`${webhook.replace(/\/$/, '')}/crm.deal.list.json?${params.toString()}`, {
                signal: AbortSignal.timeout(5000)
              });
              if (bRes.ok) {
                const bData = await bRes.json();
                for (const d of (bData.result || [])) {
                  const txt = String(d.UF_CRM_1704897798747 || '').trim();
                  const numField = d.UF_CRM_1724245209 !== null && d.UF_CRM_1724245209 !== undefined && d.UF_CRM_1724245209 !== '' ? Number(d.UF_CRM_1724245209) : null;
                  const clean = txt.replace(/\d+\s*%/g, '');
                  const m = clean.match(/(\d+)\s*(?:dias?|ddl)/i) || clean.match(/\b(\d{1,3})\b/);
                  const parsed = m ? Number(m[1]) : (numField !== null && numField > 0 ? numField : null);
                  pagtoBitrixMap[String(d.ID)] = {
                    texto: txt || (parsed !== null ? `${parsed} dias` : 'Não informado'),
                    dias: parsed
                  };
                }
              }
            }
          } catch (ePagto) {
            console.warn('Falha ao buscar Prazo de Pagamento no Bitrix24:', ePagto.message);
          }
        }

        const numsPagto = ganhosMes
          .map(r => pagtoBitrixMap[String(r.id)]?.dias)
          .filter(v => v !== null && v !== undefined && !Number.isNaN(Number(v)));
        const mediaPagtoMes = numsPagto.length
          ? numsPagto.reduce((s, v) => s + Number(v), 0) / numsPagto.length
          : null;

        const avgDias = arr => (arr.length ? arr.reduce((s, r) => s + Number(r.dias_negociacao || 0), 0) / arr.length : null);

        const porUnidadeMap = {};
        for (const u of ORDEM_UNIDADES_RMR) {
          porUnidadeMap[u] = { unidade: u, qtdGanhos: 0, somaDiasGanhos: 0, qtdPerdidos: 0, somaDiasPerdidos: 0, qtdAbertos: 0, somaDiasAbertos: 0, valorGanhos: 0 };
        }
        for (const r of [...ganhosMes, ...perdidosMes, ...abertos]) {
          const u = r.unidade || 'Não informado';
          if (!porUnidadeMap[u]) {
            porUnidadeMap[u] = { unidade: u, qtdGanhos: 0, somaDiasGanhos: 0, qtdPerdidos: 0, somaDiasPerdidos: 0, qtdAbertos: 0, somaDiasAbertos: 0, valorGanhos: 0 };
          }
          const d = Number(r.dias_negociacao || 0);
          if (r.semantic_id === 'S') {
            porUnidadeMap[u].qtdGanhos += 1;
            porUnidadeMap[u].somaDiasGanhos += d;
            porUnidadeMap[u].valorGanhos += toNumber(r.valor);
          } else if (r.semantic_id === 'F') {
            porUnidadeMap[u].qtdPerdidos += 1;
            porUnidadeMap[u].somaDiasPerdidos += d;
          } else {
            porUnidadeMap[u].qtdAbertos += 1;
            porUnidadeMap[u].somaDiasAbertos += d;
          }
        }

        const porExecMap = {};
        for (const r of ganhosMes) {
          const ex = r.executivo || 'Sem executivo';
          if (!porExecMap[ex]) porExecMap[ex] = { executivo: ex, qtdGanhos: 0, somaDias: 0, valorGanhos: 0 };
          porExecMap[ex].qtdGanhos += 1;
          porExecMap[ex].somaDias += Number(r.dias_negociacao || 0);
          porExecMap[ex].valorGanhos += toNumber(r.valor);
        }

        prazoNegociacao = {
          resumo: {
            mediaDiasGanhosYtd: mediaPagtoMes,
            qtdGanhosYtd: ganhosMes.length,
            mediaDiasGanhosMes: mediaPagtoMes,
            qtdGanhosMes: ganhosMes.length,
            qtdComPrazoNumerico: numsPagto.length,
            mediaDiasPerdidosYtd: avgDias(perdidosMes),
            qtdPerdidosYtd: perdidosMes.length,
            mediaDiasPerdidosMes: avgDias(perdidosMes),
            qtdPerdidosMes: perdidosMes.length,
            mediaDiasAberto: avgDias(abertos),
            qtdAberto: abertos.length
          },
          porUnidade: sortByUnitOrder(Object.values(porUnidadeMap), 'unidade').map(u => ({
            unidade: u.unidade,
            qtdGanhos: u.qtdGanhos,
            mediaDiasGanhos: u.qtdGanhos > 0 ? u.somaDiasGanhos / u.qtdGanhos : null,
            qtdPerdidos: u.qtdPerdidos,
            mediaDiasPerdidos: u.qtdPerdidos > 0 ? u.somaDiasPerdidos / u.qtdPerdidos : null,
            qtdAbertos: u.qtdAbertos,
            mediaDiasAbertos: u.qtdAbertos > 0 ? u.somaDiasAbertos / u.qtdAbertos : null,
            valorGanhos: u.valorGanhos
          })),
          porExecutivo: Object.values(porExecMap)
            .map(e => ({
              executivo: e.executivo,
              qtdGanhos: e.qtdGanhos,
              mediaDiasGanhos: e.qtdGanhos > 0 ? e.somaDias / e.qtdGanhos : null,
              valorGanhos: e.valorGanhos
            }))
            .sort((a, b) => b.qtdGanhos - a.qtdGanhos || (a.mediaDiasGanhos || 0) - (b.mediaDiasGanhos || 0)),
          negocios: (() => {
            const knownContratos = [
              ...new Set([
                ...((protheusAggRes?.rows?.[0]?.contratos) || []).map(c => String(c.numero_contrato || '').trim()),
                ...((contratosOpResult?.[1]?.rows) || []).map(c => String(c.nr_contrato || '').trim())
              ].filter(c => c.length >= 4 && c !== 'SEM_CONTRATO'))
            ];
            const resolveContratoDeal = (negocio, id) => {
              const title = String(negocio || '');
              const matched = knownContratos.find(c => title.includes(c));
              if (matched) return matched;
              const m = title.match(/^\s*(?:CT|CONT\.?|CONTRATO)?\s*#?(\d{5,9})\b/i);
              if (m) return m[1];
              return `#${id}`;
            };
            const mapDealPrazo = (r, statusGrupo) => ({
              id: r.id,
              contrato: resolveContratoDeal(r.negocio, r.id),
              negocio: r.negocio,
              pipeline: r.pipeline || (String(r.category_id || '') === '4' ? 'Contratos / Operação' : 'Funil de Vendas'),
              fase: r.fase || r.stage_id || '—',
              vendedor: r.executivo,
              executivo: r.executivo,
              cliente: r.cliente,
              unidade: r.unidade,
              valor: toNumber(r.valor),
              statusGrupo,
              dataCriacao: r.data_criacao,
              dataFechamento: r.data_fechamento,
              diasNegociacao: Number(r.dias_negociacao || 0),
              prazoPagamentoTexto: pagtoBitrixMap[String(r.id)]?.texto || 'Não informado',
              prazoPagamentoDias: pagtoBitrixMap[String(r.id)]?.dias ?? null
            });
            return ganhosMes
              .sort((a, b) => toNumber(b.valor) - toNumber(a.valor))
              .slice(0, 100)
              .map(r => mapDealPrazo(r, 'Ganho'));
          })()
        };
      } catch (ePrazo) {
        console.warn('Falha ao consultar Prazo Médio de Negociação:', ePrazo.message);
      }
    }

    let novosClientes = {
      resumo: { qtdYtd: 0, faturamentoYtd: 0, qtdMes: 0, faturamentoMes: 0 },
      porUnidade: [],
      clientes: []
    };
    try {
      const priorMap = new Map();
      for (const pr of priorClientsRes?.rows || []) {
        const codCli = String(pr.cod_cliente || '').trim();
        if (codCli) priorMap.set(codCli, String(pr.ultima_emissao_ant || '').slice(0, 10));
      }

      const subtract12MonthsIso = iso => {
        const parts = String(iso || '').split('-').map(Number);
        if (parts.length !== 3 || !parts[0]) return '';
        const dt = new Date(Date.UTC(parts[0] - 1, parts[1] - 1, parts[2]));
        return dt.toISOString().slice(0, 10);
      };

      const rowsNovos = (rmrAgg.clientes_ano_novos || [])
        .map(r => {
          const codCli = String(r.cod_cliente || '').trim();
          const prim = String(r.primeira_emissao_ano || '').slice(0, 10);
          const ultimaAnt = priorMap.get(codCli) || null;
          const cutoff12m = subtract12MonthsIso(prim);
          const isNovo = !ultimaAnt || (cutoff12m && ultimaAnt < cutoff12m);
          if (!isNovo || !prim) return null;
          return {
            cliente: r.cliente,
            unidade: r.unidade || 'Não informado',
            executivo: r.executivo || 'Sem executivo',
            primeiraEmissao: prim,
            ultimaAntesAno: ultimaAnt,
            tipo: ultimaAnt ? 'Reativado (>12m)' : 'Novo na Base',
            noMesRef: prim.slice(0, 7) === mesRefIso,
            fatMes: toNumber(r.fat_mes),
            fatYtd: toNumber(r.fat_ytd),
            qtdNfsYtd: Number(r.qtd_nfs_ytd || 0)
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.fatYtd - a.fatYtd);

      const novosUnidMap = {};
      for (const u of ORDEM_UNIDADES_RMR) {
        novosUnidMap[u] = { unidade: u, qtdYtd: 0, fatYtd: 0, qtdMes: 0, fatMes: 0 };
      }
      for (const c of rowsNovos) {
        if (!novosUnidMap[c.unidade]) {
          novosUnidMap[c.unidade] = { unidade: c.unidade, qtdYtd: 0, fatYtd: 0, qtdMes: 0, fatMes: 0 };
        }
        novosUnidMap[c.unidade].qtdYtd += 1;
        novosUnidMap[c.unidade].fatYtd += c.fatYtd;
        if (c.noMesRef) {
          novosUnidMap[c.unidade].qtdMes += 1;
          novosUnidMap[c.unidade].fatMes += c.fatMes;
        }
      }

      const noMesList = rowsNovos
        .filter(c => c.noMesRef)
        .sort((a, b) => String(b.primeiraEmissao || '').localeCompare(String(a.primeiraEmissao || '')) || String(a.cliente || '').localeCompare(String(b.cliente || ''), 'pt-BR'));
      novosClientes = {
        resumo: {
          qtdYtd: rowsNovos.length,
          faturamentoYtd: rowsNovos.reduce((s, c) => s + c.fatYtd, 0),
          qtdMes: noMesList.length,
          faturamentoMes: noMesList.reduce((s, c) => s + c.fatMes, 0)
        },
        porUnidade: sortByUnitOrder(Object.values(novosUnidMap), 'unidade'),
        clientesMes: noMesList,
        clientes: noMesList
      };
    } catch (eNovos) {
      console.warn('Falha ao processar Novos Clientes Convertidos:', eNovos.message);
    }

    const responsePayload = {
      ok: true,
      geradoEm: new Date().toISOString(),
      parametros: { year, month, mesRefIso, escopo, incluirExpurgos },
      fontes: {
        faturamentoProtheus: 'stage_protheus.sd2010 (SD2 · NFs ativas sem duplicidade + executivo via fato_itens_vendas)',
        metasUnidades: 'comercial.indicador_unidade (ZI0/ZI1 · zi0_metric=000001 · ZI1_VLMALV)',
        metasExecutivos: 'comercial.dim_meta_vendedores (alvo anual deduplicado via MAX)',
        crmFunil: 'stage_bitrix.b_crm_deal + b_crm_deal_uf + b_crm_status + comercial.fato_negocios + dim_motivo_perda',
        apropriacaoCrm: 'comercial.fato_apropriacao_receita_mensal',
        referenciasPbix: [
          'Resultado Comercial - RMR OUT26 - 2026-11-05.pbix',
          'Dashboard Comercial - INBOX - 2026-10-30.pbix'
        ],
        observacaoReconciliacao: 'Regra fiscal PBIX aplica deduplicação multi-cliente, TES/CFOP comerciais, expurgo por CC/filial (CM Máquinas 421/121201, Central ADM 32*/330/101001, JVC 040401, ALSM 111101) e locação T&A (contrato 68673, série 4); vendedor 000050 em CC operacional permanece no faturamento. Faturamento Engenharia Informakon e Inadimplência fechada são integrados pela Base Oficial RMR.'
      },
      atualizacao: {
        protheusUltimaEmissao: fresh.max_emissao_protheus ? String(fresh.max_emissao_protheus).slice(0, 10) : null,
        protheusUltimaCarga: fresh.max_carga_protheus || null,
        bitrixUltimaModificacao: fresh.max_modify_bitrix || null,
        bitrixUltimaExtracao: fresh.max_extracao_bitrix || null
      },
      executivo: executivoResumo,
      serieMensal,
      metasVsRealizado: {
        unidades: unidadesComparativo,
        executivos: executivosComparativo
      },
      backlogMedicoes,
      inadimplencia,
      contratosClientes: {
        clientes: clientesRanking,
        contratosProtheus
      },
      projecoes,
      funilPerdas,
      executivosFunilDetalhe,
      margemContribuicao,
      prazoNegociacao,
      novosClientes
    };

    globalThis.__rmrResponseCache.set(cacheKey, { ts: Date.now(), payload: responsePayload });
    return res.status(200).json(responsePayload);
  } catch (error) {
    console.error('Falha ao consultar painel RMR Comercial:', error);
    return res.status(500).json({ ok: false, error: 'Não foi possível carregar os indicadores do RMR Comercial agora.' });
  }
}
