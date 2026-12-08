import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import {
  CFOPS_RECEITA,
  TES_COMERCIAIS,
  motivoExpurgoSql,
  unidadeSql
} from './_fat_rules.js';

const PROTHEUS_LOOKBACK_DAYS = 90;
const CACHE_TTL_MS = 2 * 60 * 1000;

const ACTIVE_CONTRACT_STAGES = [
  'C4:UC_FOYMHF', // JURÍDICO - Análise do contrato
  'C4:UC_VHKW1X', // Elaborar contrato
  'C4:UC_JDNYZT', // Fechado - Enviar para Assinatura
  'C4:UC_RPFFJU', // Negocio Ganho
  'C4:UC_2ZQLVL'  // Em atendimento
];

const STAGE_LABELS = {
  'C4:UC_FOYMHF': 'Análise Jurídica',
  'C4:UC_VHKW1X': 'Elaborar Contrato',
  'C4:UC_JDNYZT': 'Enviar p/ Assinatura',
  'C4:UC_RPFFJU': 'Negócio Ganho',
  'C4:UC_2ZQLVL': 'Em Atendimento'
};

const STAGE_PRIORITY = {
  'C4:UC_2ZQLVL': 5,
  'C4:UC_RPFFJU': 4,
  'C4:UC_JDNYZT': 3,
  'C4:UC_VHKW1X': 2,
  'C4:UC_FOYMHF': 1
};

const SIGNATURE_PENDING_STAGES = new Set([
  'C4:UC_FOYMHF',
  'C4:UC_VHKW1X',
  'C4:UC_JDNYZT'
]);

const BITRIX_DEAL_SELECT = [
  'ID', 'TITLE', 'STAGE_ID', 'COMPANY_ID', 'ASSIGNED_BY_ID', 'OPPORTUNITY', 'DATE_MODIFY',
  'UF_CRM_1683726885', // Nº do contrato
  'UF_CRM_1705060456626', // Unidade responsável
  'UF_CRM_1757342596090', // Contrato Spot / Mensal / Chamado
  'UF_CRM_1704904017946', 'UF_CRM_1704904033370', // Previsão início/fim legado
  'UF_CRM_1713470874', 'UF_CRM_1713470907', // Início/fim legado 2
  'UF_CRM_1794938969189', // Tipo de Contrato (Contratual / Pedido de compra)
  'UF_CRM_1795008029033', // Vigência Inicial
  'UF_CRM_1795008143114', // Vigência Final
  'UF_CRM_1795008280665', // Contrato Assinado ?
  'UF_CRM_1795008431097', // Índice de Reajuste
  'UF_CRM_1796666974341', // Data do Índice de Reajuste
  'UF_CRM_1795008010146', // 1º Aditivo (PDF)
  'UF_CRM_1796666903538'  // 2º Aditivo (PDF)
];

let cachedPayload = null;
let cachedAt = 0;
let cachedEnumLabels = null;

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\s+/g, ' ').trim();
}

function normalizeCtrKey(val) {
  const raw = cleanStr(val);
  if (!raw) return '';
  if (/^(n[aã]o|s\/n|sem|na|-|—|\.+)$/i.test(raw)) return '';
  const suffix = raw.includes('.') ? raw.split('.').pop().trim() : raw;
  const cleaned = suffix.replace(/^0+(?=\d)/, '');
  return /\d{3,}/.test(cleaned) ? cleaned : '';
}

function extractContractKeyFromTitle(title) {
  const t = cleanStr(title);
  if (!t) return '';
  const zeroPadded = t.match(/\b0{2,}\d{3,6}\b/);
  if (zeroPadded) return normalizeCtrKey(zeroPadded[0]);
  const longCode = t.match(/\b(?:20\d{2}\.)?(\d{7,9})\b/);
  if (longCode) return normalizeCtrKey(longCode[1]);
  return '';
}

function parseIsoDate(val) {
  const s = cleanStr(val);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function protheusDateToIso(yyyymmdd) {
  const s = cleanStr(yyyymmdd);
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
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
  const t = Date.parse(`${targetIso}T00:00:00Z`);
  const b = Date.parse(`${baseIso}T00:00:00Z`);
  if (Number.isNaN(t) || Number.isNaN(b)) return null;
  return Math.round((t - b) / 86400000);
}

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

function inferUnitFromTitle(title) {
  const t = cleanStr(title).toUpperCase();
  if (!t) return 'Não informado';
  if (t.includes('WIND')) return 'Wind';
  if (t.includes('PEC')) return 'Pecém';
  if (t.includes('CLCP')) return 'Centro Logístico';
  if (t.includes('NORT')) return 'Norte';
  if (t.includes('TRANSP')) return 'Transportes';
  if (t.includes('ENG')) return 'Engenharia';
  return 'Não informado';
}

async function bitrixCall(hook, method, body = {}) {
  const res = await fetch(`${hook}/${method}.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) {
    throw new Error(`Bitrix HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.error) {
    throw new Error(json.error_description || json.error);
  }
  return json;
}

async function fetchBitrixActiveDealsLive(hook) {
  const fetchStage = async (stageId) => {
    const items = [];
    let start = 0;
    while (true) {
      const json = await bitrixCall(hook, 'crm.deal.list', {
        filter: { STAGE_ID: stageId },
        select: BITRIX_DEAL_SELECT,
        start
      });
      items.push(...(json.result || []));
      if (json.next === undefined || json.next === null) break;
      start = json.next;
    }
    return items;
  };

  const fieldsPromise = cachedEnumLabels
    ? Promise.resolve(cachedEnumLabels)
    : bitrixCall(hook, 'crm.deal.fields').then(res => {
        const map = new Map();
        const fields = res.result || {};
        for (const [key, def] of Object.entries(fields)) {
          if (Array.isArray(def?.items)) {
            const inner = new Map();
            for (const item of def.items) {
              inner.set(String(item.ID), cleanStr(item.VALUE));
            }
            map.set(key, inner);
          }
        }
        cachedEnumLabels = map;
        return map;
      });

  const [enumMap, ...stageBatches] = await Promise.all([
    fieldsPromise,
    ...ACTIVE_CONTRACT_STAGES.map(fetchStage)
  ]);

  return {
    deals: stageBatches.flat(),
    enumMap
  };
}

async function fetchDwSupportAndProtheus(corteProtheus) {
  const pool = getPool();

  const sd2Sql = `
    WITH sd_ctr AS MATERIALIZED (
      SELECT
        TRIM(COALESCE(sd_alias.d2_ynumctr, '')) AS nr_contrato,
        TRIM(COALESCE(sd_alias.d2_cliente, '')) AS cod_cliente,
        TRIM(COALESCE(sd_alias.d2_loja, '')) AS loja,
        TRIM(COALESCE(sd_alias.d2_filial, '')) AS cod_filial,
        TRIM(COALESCE(sd_alias.d2_doc, '')) AS numero_documento,
        TRIM(COALESCE(sd_alias.serie, '')) AS serie,
        TRIM(COALESCE(sd_alias.d2_cod::text, '')) AS cod_produto,
        TRIM(COALESCE(sd_alias.d2_emissao, '')) AS emissao,
        COALESCE(sd_alias.d2_total, 0)::numeric AS valor,
        ${unidadeSql('sd_alias')} AS unidade
      FROM (
        SELECT
          d2_ynumctr, d2_cliente, d2_loja, d2_filial, d2_doc,
          TRIM(COALESCE(d2_serie, '')) AS serie,
          d2_cod, d2_emissao, d2_total,
          TRIM(COALESCE(d2_tes, '')) AS tes,
          TRIM(COALESCE(d2_cf, '')) AS cfop,
          d2_ccusto AS cod_centro_custo,
          d2_ynumctr AS numero_contrato
        FROM stage_protheus.sd2010
        WHERE d2_emissao >= $1
          AND (d_e_l_e_t_ IS NULL OR d_e_l_e_t_ <> '*')
          AND d2_ynumctr <> ''
      ) sd_alias
      WHERE sd_alias.tes = ANY($2::text[])
        AND sd_alias.cfop = ANY($3::text[])
        AND ${motivoExpurgoSql('sd_alias')} IS NULL
    ),
    por_ctr AS MATERIALIZED (
      SELECT
        s.nr_contrato,
        (ARRAY_AGG(s.cod_cliente ORDER BY s.emissao DESC, s.valor DESC))[1] AS cod_cliente,
        (ARRAY_AGG(s.loja ORDER BY s.emissao DESC, s.valor DESC))[1] AS loja,
        (ARRAY_AGG(s.cod_filial ORDER BY s.emissao DESC, s.valor DESC))[1] AS ult_filial,
        (ARRAY_AGG(s.numero_documento ORDER BY s.emissao DESC, s.valor DESC))[1] AS ult_doc,
        (ARRAY_AGG(s.serie ORDER BY s.emissao DESC, s.valor DESC))[1] AS ult_serie,
        (ARRAY_AGG(s.cod_produto ORDER BY s.emissao DESC, s.valor DESC))[1] AS ult_produto,
        STRING_AGG(DISTINCT s.unidade, ', ' ORDER BY s.unidade) AS unidade,
        MIN(s.emissao) AS primeira_emissao,
        MAX(s.emissao) AS ultima_emissao,
        COUNT(DISTINCT (s.cod_filial || '|' || s.numero_documento || '|' || s.serie))::int AS qtd_nfs,
        COALESCE(SUM(s.valor), 0)::numeric AS valor_90d
      FROM sd_ctr s
      GROUP BY s.nr_contrato
    ),
    cli AS MATERIALIZED (
      SELECT DISTINCT ON (TRIM(cod_cliente), TRIM(loja))
        TRIM(cod_cliente) AS cod_cliente,
        TRIM(loja) AS loja,
        NULLIF(TRIM(nome_cliente), '') AS nome_cliente
      FROM comercial.dim_clientes
      WHERE TRIM(cod_cliente) IN (SELECT cod_cliente FROM por_ctr)
      ORDER BY TRIM(cod_cliente), TRIM(loja), data_modificacao DESC NULLS LAST, id DESC
    ),
    prod AS MATERIALIZED (
      SELECT DISTINCT ON (TRIM(cod_filial), TRIM(cod_produto))
        TRIM(cod_filial) AS cod_filial,
        TRIM(cod_produto) AS cod_produto,
        NULLIF(TRIM(nome_produto), '') AS nome_produto
      FROM comercial.dim_produtos_protheus
      WHERE TRIM(cod_produto) IN (SELECT ult_produto FROM por_ctr)
      ORDER BY TRIM(cod_filial), TRIM(cod_produto), data_modificacao DESC NULLS LAST, id DESC
    ),
    nf_vendedor AS MATERIALIZED (
      SELECT DISTINCT ON (
        TRIM(COALESCE(f.cod_filial, '')),
        TRIM(COALESCE(f.numero_documento, '')),
        TRIM(COALESCE(f.serie, ''))
      )
        TRIM(COALESCE(f.cod_filial, '')) AS cod_filial,
        TRIM(COALESCE(f.numero_documento, '')) AS numero_documento,
        TRIM(COALESCE(f.serie, '')) AS serie,
        TRIM(COALESCE(f.cod_vendedor, '')) AS cod_vendedor
      FROM comercial.fato_itens_vendas f
      WHERE f.emissao >= TO_DATE($1, 'YYYYMMDD')
        AND TRIM(COALESCE(f.numero_documento, '')) IN (SELECT ult_doc FROM por_ctr)
    ),
    vend_nome AS MATERIALIZED (
      SELECT DISTINCT ON (TRIM(COALESCE(v.cod_vendedor, '')))
        TRIM(COALESCE(v.cod_vendedor, '')) AS cod_vendedor,
        NULLIF(TRIM(v.nome_vendedor), '') AS nome_vendedor
      FROM comercial.dim_vendedor v
      ORDER BY TRIM(COALESCE(v.cod_vendedor, '')), v.id DESC
    )
    SELECT
      p.nr_contrato,
      p.unidade,
      p.primeira_emissao,
      p.ultima_emissao,
      p.qtd_nfs,
      p.valor_90d,
      COALESCE(c.nome_cliente, p.cod_cliente) AS cliente,
      COALESCE(pr.nome_produto, p.ult_produto) AS produto_principal,
      COALESCE(vn.nome_vendedor, NULLIF(fv.cod_vendedor, ''), 'Sem executivo') AS executivo
    FROM por_ctr p
    LEFT JOIN cli c ON c.cod_cliente = p.cod_cliente AND c.loja = p.loja
    LEFT JOIN prod pr ON pr.cod_filial = p.ult_filial AND pr.cod_produto = p.ult_produto
    LEFT JOIN nf_vendedor fv ON fv.cod_filial = p.ult_filial AND fv.numero_documento = p.ult_doc AND fv.serie = p.ult_serie
    LEFT JOIN vend_nome vn ON vn.cod_vendedor = fv.cod_vendedor
    ORDER BY p.ultima_emissao DESC
  `;

  const [sd2Res, compRes, userRes, closedC4Res, enumRes, syncRes] = await Promise.all([
    pool.query(sd2Sql, [corteProtheus, TES_COMERCIAIS, CFOPS_RECEITA]),
    pool.query(`SELECT "ID"::text AS id, NULLIF(TRIM("TITLE"), '') AS title FROM stage_bitrix.b_crm_company`),
    pool.query(`SELECT "ID"::text AS id, NULLIF(TRIM(CONCAT("NAME", ' ', COALESCE("LAST_NAME", ''))), '') AS nome FROM stage_bitrix.b_user`),
    pool.query(`
      SELECT
        d."ID"::text AS deal_id,
        d."STAGE_ID" AS stage_id,
        COALESCE(s."NAME", d."STAGE_ID") AS stage_nome,
        COALESCE(d."TITLE", '') AS title,
        COALESCE(ev_tipo."VALOR", '') AS tipo_legado
      FROM stage_bitrix.b_crm_deal d
      LEFT JOIN stage_bitrix.b_crm_status s ON s."STATUS_ID"::text = d."STAGE_ID"::text
      LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
      LEFT JOIN stage_bitrix.b_uf_enum_values ev_tipo
        ON ev_tipo."FIELD_NAME" = 'UF_CRM_1757342596090'
       AND ev_tipo."ITEM_ID"::text = uf."UF_CRM_1757342596090"::text
      WHERE d."CATEGORY_ID"::text = '4'
        AND d."STAGE_ID" IN ('C4:WON', 'C4:LOSE')
    `),
    pool.query(`
      SELECT "FIELD_NAME", "ITEM_ID"::text AS item_id, "VALOR"
      FROM stage_bitrix.b_uf_enum_values
      WHERE "FIELD_NAME" IN ('UF_CRM_1705060456626', 'UF_CRM_1757342596090', 'UF_CRM_1794938969189', 'UF_CRM_1795008280665')
    `),
    pool.query(`
      SELECT
        (SELECT MAX("DATE_MODIFY") FROM stage_bitrix.b_crm_deal) AS bitrix_modify,
        (SELECT MAX(atualizado_em) FROM stage_bitrix._controle_extracao WHERE tabela_banco IN ('b_crm_deal', 'b_crm_deal_uf')) AS bitrix_extracao,
        (SELECT MAX(TRIM(d2_emissao)) FROM stage_protheus.sd2010 WHERE (d_e_l_e_t_ IS NULL OR d_e_l_e_t_ <> '*') AND TRIM(COALESCE(d2_emissao, '')) ~ '^\\d{8}$') AS sd2_ultima_emissao
    `)
  ]);

  const companyMap = new Map(compRes.rows.map(r => [r.id, r.title]));
  const userMap = new Map(userRes.rows.map(r => [r.id, r.nome]));
  const dwEnumMap = new Map();
  for (const r of enumRes.rows) {
    if (!dwEnumMap.has(r.FIELD_NAME)) dwEnumMap.set(r.FIELD_NAME, new Map());
    dwEnumMap.get(r.FIELD_NAME).set(r.item_id, cleanStr(r.VALOR));
  }

  return {
    sd2Rows: sd2Res.rows,
    companyMap,
    userMap,
    closedC4Rows: closedC4Res.rows,
    dwEnumMap,
    sync: syncRes.rows[0] || {}
  };
}

async function fetchDwBitrixActiveDeals() {
  const pool = getPool();
  const ufColsRes = await pool.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'stage_bitrix' AND table_name = 'b_crm_deal_uf'
  `);
  const ufCols = new Set(ufColsRes.rows.map(r => r.column_name));
  const col = name => (ufCols.has(name) ? `uf."${name}"` : 'NULL::text');

  const res = await pool.query(`
    SELECT
      d."ID"::text AS "ID",
      d."TITLE" AS "TITLE",
      d."STAGE_ID" AS "STAGE_ID",
      d."COMPANY_ID"::text AS "COMPANY_ID",
      d."ASSIGNED_BY_ID"::text AS "ASSIGNED_BY_ID",
      d."OPPORTUNITY" AS "OPPORTUNITY",
      d."DATE_MODIFY" AS "DATE_MODIFY",
      ${col('UF_CRM_1683726885')} AS "UF_CRM_1683726885",
      ${col('UF_CRM_1705060456626')} AS "UF_CRM_1705060456626",
      ${col('UF_CRM_1757342596090')} AS "UF_CRM_1757342596090",
      ${col('UF_CRM_1704904017946')} AS "UF_CRM_1704904017946",
      ${col('UF_CRM_1704904033370')} AS "UF_CRM_1704904033370",
      ${col('UF_CRM_1713470874')} AS "UF_CRM_1713470874",
      ${col('UF_CRM_1713470907')} AS "UF_CRM_1713470907",
      ${col('UF_CRM_1794938969189')} AS "UF_CRM_1794938969189",
      ${col('UF_CRM_1795008029033')} AS "UF_CRM_1795008029033",
      ${col('UF_CRM_1795008143114')} AS "UF_CRM_1795008143114",
      ${col('UF_CRM_1795008280665')} AS "UF_CRM_1795008280665",
      ${col('UF_CRM_1795008431097')} AS "UF_CRM_1795008431097",
      ${col('UF_CRM_1796666974341')} AS "UF_CRM_1796666974341",
      ${col('UF_CRM_1795008010146')} AS "UF_CRM_1795008010146",
      ${col('UF_CRM_1796666903538')} AS "UF_CRM_1796666903538"
    FROM stage_bitrix.b_crm_deal d
    LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
    WHERE d."STAGE_ID" = ANY($1::text[])
  `, [ACTIVE_CONTRACT_STAGES]);

  return res.rows;
}

function resolveEnumValues(enumMap, dwEnumMap, fieldName, rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return [];
  const items = Array.isArray(rawVal)
    ? rawVal
    : String(rawVal).replace(/[^0-9,]/g, '').split(',').filter(Boolean);
  const fMap = enumMap?.get(fieldName) || dwEnumMap?.get(fieldName);
  if (!fMap) return [];
  return items.map(id => fMap.get(String(id).trim())).filter(Boolean);
}

function scoreBitrixCard(card) {
  let s = 0;
  if (card.hasNewFields) s += 200;
  if (card.dataFim) s += 40;
  if (card.indiceReajuste || card.dataReajuste) s += 30;
  if (card.tipoContrato && card.tipoContrato !== 'Não informado') s += 20;
  s += (STAGE_PRIORITY[card.stageId] || 0) * 5;
  if (card.bitrixDealId === card.ctrKey) s += 5;
  return s;
}

export async function buildContratosPayload({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedPayload && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedPayload;
  }

  const bitrixPortal = cleanStr(process.env.BITRIX_PORTAL_URL || 'https://grupocordeiro.bitrix24.com.br').replace(/\/+$/, '');
  const hook = cleanStr(process.env.BITRIX_HOOK).replace(/\/+$/, '');
  const hookValido = /^https:\/\/[^/]+\/rest\/\d+\/[A-Za-z0-9]+$/.test(hook);

  const hojeIso = getTodayIsoFortaleza();
  const corteProtheusIso = addDaysIso(hojeIso, -PROTHEUS_LOOKBACK_DAYS);
  const corteProtheus = corteProtheusIso.replace(/-/g, '');

  const dwPromise = fetchDwSupportAndProtheus(corteProtheus);
  const bitrixLivePromise = hookValido
    ? fetchBitrixActiveDealsLive(hook)
        .then(res => ({ live: true, deals: res.deals, enumMap: res.enumMap }))
        .catch(err => {
          console.warn('Falha ao consultar Bitrix ao vivo; usando fallback DW stage_bitrix:', err.message);
          return null;
        })
    : Promise.resolve(null);

  const [dw, bitrixLive] = await Promise.all([dwPromise, bitrixLivePromise]);

  let bitrixFonte = 'bitrix_live';
  let rawDeals = bitrixLive?.deals || null;
  const enumMap = bitrixLive?.enumMap || dw.dwEnumMap;

  if (!rawDeals) {
    bitrixFonte = 'stage_bitrix_dw';
    rawDeals = await fetchDwBitrixActiveDeals();
  }

  // Fallback para empresas novas que ainda não replicaram no DW (apenas se BITRIX_HOOK estiver ativo)
  const missingCompanyIds = hookValido
    ? [...new Set(rawDeals.map(d => cleanStr(d.COMPANY_ID)).filter(id => id && id !== '0' && !dw.companyMap.has(id)))].slice(0, 40)
    : [];
  if (missingCompanyIds.length) {
    try {
      const compRes = await bitrixCall(hook, 'crm.company.list', {
        filter: { ID: missingCompanyIds },
        select: ['ID', 'TITLE']
      });
      for (const c of compRes.result || []) {
        dw.companyMap.set(String(c.ID), cleanStr(c.TITLE));
      }
    } catch (err) {
      console.warn('Falha ao resolver empresas novas no Bitrix:', err.message);
    }
  }

  // Normaliza todos os deals ativos de C4 e agrupa por chave de contrato
  const bitrixGroups = new Map();

  for (const d of rawDeals) {
    const dealId = String(d.ID);
    const title = cleanStr(d.TITLE) || `Negócio #${dealId}`;
    const numCtrRaw = cleanStr(d.UF_CRM_1683726885);
    const ctrKey = normalizeCtrKey(numCtrRaw) || extractContractKeyFromTitle(title) || dealId;
    const displayId = normalizeCtrKey(numCtrRaw) ? numCtrRaw : dealId;

    const unidadesList = resolveEnumValues(enumMap, dw.dwEnumMap, 'UF_CRM_1705060456626', d.UF_CRM_1705060456626);
    const unidade = unidadesList.length ? unidadesList.join(', ') : inferUnitFromTitle(title);

    const tipoNovo = resolveEnumValues(enumMap, dw.dwEnumMap, 'UF_CRM_1794938969189', d.UF_CRM_1794938969189)[0] || '';
    const tipoLegado = resolveEnumValues(enumMap, dw.dwEnumMap, 'UF_CRM_1757342596090', d.UF_CRM_1757342596090)[0] || '';
    const tipoContrato = tipoLegado || tipoNovo || 'Não informado';

    const contratoAssinado = resolveEnumValues(enumMap, dw.dwEnumMap, 'UF_CRM_1795008280665', d.UF_CRM_1795008280665)[0] || null;
    const indiceReajuste = cleanStr(d.UF_CRM_1795008431097) || null;
    const dataReajuste = parseIsoDate(d.UF_CRM_1796666974341);

    const dataInicio =
      parseIsoDate(d.UF_CRM_1795008029033) ||
      parseIsoDate(d.UF_CRM_1704904017946) ||
      parseIsoDate(d.UF_CRM_1713470874) ||
      null;

    const dataFim =
      parseIsoDate(d.UF_CRM_1795008143114) ||
      parseIsoDate(d.UF_CRM_1704904033370) ||
      parseIsoDate(d.UF_CRM_1713470907) ||
      null;

    const aditivoPdf = Boolean(
      (Array.isArray(d.UF_CRM_1795008010146) ? d.UF_CRM_1795008010146.length : d.UF_CRM_1795008010146) ||
      (Array.isArray(d.UF_CRM_1796666903538) ? d.UF_CRM_1796666903538.length : d.UF_CRM_1796666903538)
    );

    const hasNewFields = Boolean(
      tipoNovo ||
      parseIsoDate(d.UF_CRM_1795008029033) ||
      parseIsoDate(d.UF_CRM_1795008143114) ||
      contratoAssinado ||
      indiceReajuste ||
      dataReajuste ||
      aditivoPdf
    );

    const card = {
      id: displayId,
      ctrKey,
      bitrixDealId: dealId,
      titulo: title,
      cliente: dw.companyMap.get(cleanStr(d.COMPANY_ID)) || 'Empresa não vinculada',
      consultor: dw.userMap.get(cleanStr(d.ASSIGNED_BY_ID)) || 'Sem executivo',
      unidade,
      tipoContrato,
      tipoNovo,
      tipoLegado,
      contratoAssinado,
      indiceReajuste,
      dataReajuste,
      aditivoPdf,
      hasNewFields,
      stageId: d.STAGE_ID,
      etapa: STAGE_LABELS[d.STAGE_ID] || d.STAGE_ID,
      valor: toNumber(d.OPPORTUNITY),
      dataInicio,
      dataFim,
      dateModify: cleanStr(d.DATE_MODIFY)
    };

    if (!bitrixGroups.has(ctrKey)) bitrixGroups.set(ctrKey, []);
    bitrixGroups.get(ctrKey).push(card);
  }

  // Indexa SD2 por chave normalizada
  const sd2ByKey = new Map();
  for (const r of dw.sd2Rows) {
    const key = normalizeCtrKey(r.nr_contrato) || cleanStr(r.nr_contrato);
    if (key && !sd2ByKey.has(key)) sd2ByKey.set(key, r);
  }

  const contratos = [];
  const usedSd2Keys = new Set();

  // 1. Consolida grupos do Bitrix (+ enriquecimento com Protheus SD2)
  for (const [ctrKey, group] of bitrixGroups.entries()) {
    group.sort((a, b) => scoreBitrixCard(b) - scoreBitrixCard(a) || b.dateModify.localeCompare(a.dateModify));
    const principal = { ...group[0] };
    const duplicadosBitrix = group.slice(1).map(c => c.bitrixDealId);

    // Herda campos contratuais preenchidos de cards irmãos caso o principal esteja vazio
    for (const sibling of group.slice(1)) {
      if (!principal.dataInicio && sibling.dataInicio) principal.dataInicio = sibling.dataInicio;
      if (!principal.dataFim && sibling.dataFim) principal.dataFim = sibling.dataFim;
      if (!principal.indiceReajuste && sibling.indiceReajuste) principal.indiceReajuste = sibling.indiceReajuste;
      if (!principal.dataReajuste && sibling.dataReajuste) principal.dataReajuste = sibling.dataReajuste;
      if (!principal.contratoAssinado && sibling.contratoAssinado) principal.contratoAssinado = sibling.contratoAssinado;
      if (!principal.aditivoPdf && sibling.aditivoPdf) principal.aditivoPdf = true;
    }

    const sd2Match = sd2ByKey.get(ctrKey) || null;
    if (sd2Match) usedSd2Keys.add(ctrKey);

    const faltamDias = diffDaysIso(principal.dataFim, hojeIso);
    const vigenciaDias = diffDaysIso(principal.dataFim, principal.dataInicio);
    const statusPrazo = classifyStatusPrazo(faltamDias);
    const assinaturaPendente =
      principal.contratoAssinado === 'Não'
        ? true
        : principal.contratoAssinado === 'Sim' || principal.contratoAssinado === 'Pedido de compra'
          ? false
          : SIGNATURE_PENDING_STAGES.has(principal.stageId);

    const ultimaEmissaoIso = sd2Match ? protheusDateToIso(sd2Match.ultima_emissao) : null;

    contratos.push({
      id: sd2Match && principal.id === principal.bitrixDealId && sd2Match.nr_contrato !== principal.id
        ? sd2Match.nr_contrato
        : principal.id,
      bitrixDealId: principal.bitrixDealId,
      duplicadosBitrix,
      titulo: principal.titulo,
      cliente: principal.cliente !== 'Empresa não vinculada'
        ? principal.cliente
        : (sd2Match?.cliente || principal.cliente),
      consultor: principal.consultor !== 'Sem executivo'
        ? principal.consultor
        : (sd2Match?.executivo || principal.consultor),
      unidade: principal.unidade !== 'Não informado'
        ? principal.unidade
        : (sd2Match?.unidade || principal.unidade),
      tipoContrato: principal.tipoContrato,
      contratoAssinado: principal.contratoAssinado,
      indiceReajuste: principal.indiceReajuste,
      dataReajuste: principal.dataReajuste,
      aditivoPdf: principal.aditivoPdf,
      stageId: principal.stageId,
      etapa: principal.etapa,
      equipamentos: sd2Match?.produto_principal || principal.titulo,
      valor: principal.valor,
      dataInicio: principal.dataInicio,
      dataFim: principal.dataFim,
      faltamDias,
      vigenciaDias,
      statusPrazo,
      assinaturaPendente,
      noBitrix: true,
      noProtheus: Boolean(sd2Match),
      origem: sd2Match ? 'bitrix_protheus' : 'bitrix',
      ultimaEmissaoProtheus: ultimaEmissaoIso,
      qtdNfsProtheus90d: sd2Match ? Number(sd2Match.qtd_nfs || 0) : 0,
      valorProtheus90d: sd2Match ? toNumber(sd2Match.valor_90d) : 0,
      dataAtualizacao: principal.dateModify || ultimaEmissaoIso,
      bitrixUrl: bitrixPortal
        ? `${bitrixPortal}/crm/deal/details/${encodeURIComponent(principal.bitrixDealId)}/`
        : null
    });
  }

  // 2. Contratos faturados no Protheus SD2 (90d) que NÃO estão nas 5 etapas ativas de C4
  const findClosedBitrixForCtr = (nrContrato) => {
    const key = normalizeCtrKey(nrContrato);
    if (!key || key.length < 4) return null;
    const matches = dw.closedC4Rows.filter(
      b => b.deal_id === key || b.title.toLowerCase().includes(key.toLowerCase())
    );
    if (!matches.length) return null;
    matches.sort((a, b) => (a.stage_id === 'C4:WON' ? -1 : 1) - (b.stage_id === 'C4:WON' ? -1 : 1));
    return matches[0];
  };

  let totalSomenteProtheus = 0;
  for (const sd of dw.sd2Rows) {
    const key = normalizeCtrKey(sd.nr_contrato) || cleanStr(sd.nr_contrato);
    if (!key || usedSd2Keys.has(key)) continue;
    totalSomenteProtheus += 1;

    const closedMatch = findClosedBitrixForCtr(sd.nr_contrato);
    const dealId = closedMatch ? String(closedMatch.deal_id) : null;
    const ultimaEmissaoIso = protheusDateToIso(sd.ultima_emissao);
    const etapaLabel = closedMatch
      ? `${closedMatch.stage_nome} (SD2 ativo)`
      : 'Faturado Protheus';

    contratos.push({
      id: sd.nr_contrato,
      bitrixDealId: dealId,
      duplicadosBitrix: [],
      titulo: sd.produto_principal || 'Faturamento Protheus (SD2)',
      cliente: sd.cliente || 'Cliente Protheus',
      consultor: sd.executivo || 'Sem executivo',
      unidade: sd.unidade || 'Não informado',
      tipoContrato: closedMatch?.tipo_legado || 'Protheus (SD2)',
      contratoAssinado: null,
      indiceReajuste: null,
      dataReajuste: null,
      aditivoPdf: false,
      stageId: closedMatch?.stage_id || null,
      etapa: etapaLabel,
      equipamentos: sd.produto_principal || '',
      valor: 0,
      dataInicio: null,
      dataFim: null,
      faltamDias: null,
      vigenciaDias: null,
      statusPrazo: 'sem_data',
      assinaturaPendente: false,
      noBitrix: false,
      noProtheus: true,
      origem: 'protheus',
      ultimaEmissaoProtheus: ultimaEmissaoIso,
      qtdNfsProtheus90d: Number(sd.qtd_nfs || 0),
      valorProtheus90d: toNumber(sd.valor_90d),
      dataAtualizacao: ultimaEmissaoIso,
      bitrixUrl: dealId && bitrixPortal
        ? `${bitrixPortal}/crm/deal/details/${encodeURIComponent(dealId)}/`
        : null
    });
  }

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

  const payload = {
    ok: true,
    geradoEm: new Date().toISOString(),
    fonte: `${bitrixFonte} + stage_protheus.sd2010`,
    bitrixFonte,
    protheusDisponivel: true,
    corteProtheusIso,
    origens: {
      totalBitrixCards: rawDeals.length,
      totalBitrixUnicos: bitrixGroups.size,
      totalProtheus90d: dw.sd2Rows.length,
      totalSomenteProtheus,
      totalDuplicadosBitrix: contratos.filter(c => c.duplicadosBitrix?.length).length
    },
    atualizacao: {
      bitrix: dw.sync.bitrix_modify || null,
      extracaoBitrix: dw.sync.bitrix_extracao || null,
      protheusUltimaEmissao: protheusDateToIso(dw.sync.sd2_ultima_emissao)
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

  cachedPayload = payload;
  cachedAt = Date.now();
  return payload;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  const user = await requireAdminMaster(req, res, { reportKey: 'contratos' });
  if (!user) return;

  try {
    const forceRefresh = req.query?.refresh === '1';
    const payload = await buildContratosPayload({ forceRefresh });
    return res.status(200).json(payload);
  } catch (error) {
    console.error('Falha ao carregar contratos (Bitrix + Protheus):', error);
    return res.status(500).json({ ok: false, error: 'Não foi possível carregar os contratos do Bitrix e Protheus agora.' });
  }
}
