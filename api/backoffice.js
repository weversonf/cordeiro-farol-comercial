import fs from 'node:fs';
import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import { checkTableReadable, normalizeDealUnitSql, safeNumericDealSql } from './_dw.js';
import { REGRAS_PADRAO } from './_inad_rules.js';
import { queryInadimplencia } from './_inad_query.js';

const KARINE_BITRIX_ID = '5317';

const BACKOFFICE_SB_URL = (
  process.env.SUPABASE_BACKOFFICE_URL ||
  'https://fqtfegkxmptdutvtmmrs.supabase.co'
).replace(/\/+$/, '');

const BACKOFFICE_SB_KEY = process.env.SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY || '';

// Etapas da Categoria 4 (Vendas Geral) e Categoria 19 (Funil de Vendas)
const PROPOSTA_STAGES_C4 = new Set([
  'C4:NEW',
  'C4:PREPARATION',
  'C4:UC_PTGX4A',
  'C4:UC_3I7OLC',
  'C4:UC_MJVUDX',
  'C4:UC_9K4V7E',
  'C4:UC_14YH5M'
]);

const POS_FECHAMENTO_STAGES = new Set([
  'C4:UC_VHKW1X',
  'C4:UC_FOYMHF',
  'C4:UC_JDNYZT',
  'C4:UC_RPFFJU',
  'C4:UC_2ZQLVL',
  'C19:WON'
]);

const VALID_STATUS_TRIAGEM = new Set([
  'Na fila',
  'Em orçamento / minuta',
  'Aguardando Executivo',
  'Aguardando Financeiro',
  'Pronta p/ envio',
  'Concluída'
]);

const VALID_ATESTADO_STATUS = new Set([
  'pendente',
  'solicitado',
  'recebido',
  'nao_aplicavel'
]);

function normText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeClientKey(raw) {
  return normText(raw)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(LTDA|S\/A|SA|S\.A\.|EIRELI|ME|EPP|FILIAL|MATRIZ|DO BRASIL|BRASIL)\b/g, ' ')
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCnpj(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length === 14 ? digits : '';
}

function formatCnpj(digits) {
  const d = normalizeCnpj(digits);
  if (!d) return '';
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
}

function safeTimestampSql(col) {
  return `
    CASE
      WHEN NULLIF(TRIM(COALESCE(${col}::text, '')), '') IS NOT NULL
       AND TRIM(${col}::text) ~ '^\\d{4}-\\d{2}-\\d{2}'
      THEN ${col}::timestamptz
      ELSE NULL
    END
  `;
}

function loadContratosPlanilha() {
  try {
    const fileUrl = new URL('../data/contratos-planilha.json', import.meta.url);
    if (fs.existsSync(fileUrl)) {
      const parsed = JSON.parse(fs.readFileSync(fileUrl, 'utf8'));
      return Array.isArray(parsed?.contratos) ? parsed.contratos : [];
    }
  } catch {
    // Fallback vazio se snapshot da PGC não estiver presente
  }
  return [];
}

function classifyNps(notaRaw) {
  if (notaRaw === null || notaRaw === undefined || notaRaw === '') {
    return { nota: null, classificacao: 'Sem NPS', badgeType: 'neutral' };
  }
  const nota = Number(notaRaw);
  if (Number.isNaN(nota)) {
    return { nota: null, classificacao: 'Sem NPS', badgeType: 'neutral' };
  }
  if (nota >= 9) return { nota, classificacao: 'Promotor', badgeType: 'ok' };
  if (nota >= 7) return { nota, classificacao: 'Neutro', badgeType: 'warn' };
  return { nota, classificacao: 'Detrator', badgeType: 'danger' };
}

function suggestTemplate(unidade, titulo) {
  const u = normText(unidade);
  const t = normText(titulo);
  if (u.includes('WIND') || t.includes('EOLIC') || t.includes('AEROGERADOR') || t.includes('VESTAS')) {
    return 'Proposta Técnica -Wind.docx';
  }
  if (u.includes('NORTE') || t.includes('MINER') || t.includes('VALE') || t.includes('SALOBO') || t.includes('SOSSEGO')) {
    return 'Proposta Técnica -Mineração.docx';
  }
  if (u.includes('TRANSPORT') || t.includes('PRANCHA') || t.includes('INDIVISIVEL') || t.includes('CHESF')) {
    return 'Proposta Técnica - Modelo CHESF.docx';
  }
  return 'Proposta Técnica -Base.geral.docx';
}

function calcularDiasUteis(inicioIso, fimIso) {
  if (!inicioIso || !fimIso) return null;
  const s = Date.parse(`${String(inicioIso).slice(0, 10)}T00:00:00Z`);
  const e = Date.parse(`${String(fimIso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e)) return null;
  if (e <= s) return 0;
  let count = 0;
  for (let t = s + 86400000; t <= e; t += 86400000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

function todayFortalezaIso() {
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

async function fetchBackofficePersistenceMap() {
  if (!BACKOFFICE_SB_KEY) {
    return {
      disponivel: false,
      motivo: 'Variável SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY não configurada no servidor (consulta DW operando normalmente em modo leitura).',
      map: new Map()
    };
  }

  try {
    const res = await fetch(`${BACKOFFICE_SB_URL}/rest/v1/cards_controle?select=*`, {
      headers: {
        apikey: BACKOFFICE_SB_KEY,
        Authorization: `Bearer ${BACKOFFICE_SB_KEY}`,
        'Accept-Profile': 'backoffice'
      }
    });

    if (!res.ok) {
      const txt = await res.text();
      return {
        disponivel: false,
        motivo: `Tabela backoffice.cards_controle indisponível via Data API (${res.status}). Verifique Exposed schemas = backoffice em fqtfegkxmptdutvtmmrs. Detalhe: ${txt.slice(0, 140)}`,
        map: new Map()
      };
    }

    const rows = await res.json();
    const map = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
      map.set(String(r.deal_id), r);
    }
    return { disponivel: true, motivo: null, map };
  } catch (err) {
    return {
      disponivel: false,
      motivo: `Falha ao conectar em backoffice.cards_controle: ${err.message}`,
      map: new Map()
    };
  }
}

async function upsertBackofficeCard(payload, userEmail) {
  if (!BACKOFFICE_SB_KEY) {
    return {
      ok: false,
      status: 503,
      error: 'Configure SUPABASE_BACKOFFICE_SERVICE_ROLE_KEY no servidor (.env.local / Vercel) para gravar em backoffice.cards_controle.'
    };
  }

  const dealId = Number(payload?.deal_id);
  if (!Number.isInteger(dealId) || dealId <= 0) {
    return { ok: false, status: 400, error: 'deal_id inválido.' };
  }

  const row = {
    deal_id: dealId,
    atualizado_por: String(userEmail || '').trim().toLowerCase() || 'backoffice@cordeiro'
  };

  if (payload.cnpj !== undefined) {
    row.cnpj = normalizeCnpj(payload.cnpj) || null;
  }
  if (payload.status_triagem !== undefined) {
    const st = String(payload.status_triagem || '').trim();
    if (!VALID_STATUS_TRIAGEM.has(st)) {
      return { ok: false, status: 400, error: 'status_triagem inválido.' };
    }
    row.status_triagem = st;
  }
  if (payload.nota_triagem !== undefined) {
    const nota = String(payload.nota_triagem ?? '').trim();
    row.nota_triagem = nota || null;
  }
  if (payload.contrato_assinado_em !== undefined) {
    row.contrato_assinado_em = payload.contrato_assinado_em || null;
  }
  if (payload.folha_rosto_em !== undefined) {
    row.folha_rosto_em = payload.folha_rosto_em || null;
  }
  if (payload.contrato_protheus !== undefined) {
    const c = String(payload.contrato_protheus ?? '').trim();
    row.contrato_protheus = c || null;
  }
  if (payload.protheus_cadastrado_em !== undefined) {
    row.protheus_cadastrado_em = payload.protheus_cadastrado_em || null;
  }
  if (payload.numero_as_umov !== undefined) {
    const asNum = String(payload.numero_as_umov ?? '').trim();
    row.numero_as_umov = asNum || null;
  }
  if (payload.as_umov_aberta_em !== undefined) {
    row.as_umov_aberta_em = payload.as_umov_aberta_em || null;
  }
  if (payload.atestado_status !== undefined) {
    const at = String(payload.atestado_status || '').trim();
    if (!VALID_ATESTADO_STATUS.has(at)) {
      return { ok: false, status: 400, error: 'atestado_status inválido.' };
    }
    row.atestado_status = at;
  }

  const res = await fetch(`${BACKOFFICE_SB_URL}/rest/v1/cards_controle?on_conflict=deal_id`, {
    method: 'POST',
    headers: {
      apikey: BACKOFFICE_SB_KEY,
      Authorization: `Bearer ${BACKOFFICE_SB_KEY}`,
      'Content-Type': 'application/json',
      'Content-Profile': 'backoffice',
      'Accept-Profile': 'backoffice',
      Prefer: 'resolution=merge-duplicates,return=representation'
    },
    body: JSON.stringify(row)
  });

  if (!res.ok) {
    const errTxt = await res.text();
    return {
      ok: false,
      status: 502,
      error: `Erro ao gravar em backoffice.cards_controle (${res.status}): ${errTxt.slice(0, 220)}`
    };
  }

  const saved = await res.json();
  return {
    ok: true,
    status: 200,
    record: Array.isArray(saved) ? saved[0] : saved
  };
}

function addClientIndex(map, nameRaw, value, { replace = false } = {}) {
  const key = normalizeClientKey(nameRaw);
  if (!key) return;
  if (replace || !map.has(key)) {
    map.set(key, value);
  }
}

function lookupClientIndex(map, nameRaw) {
  const key = normalizeClientKey(nameRaw);
  if (!key) return null;
  if (map.has(key)) return map.get(key);
  if (key.length >= 6) {
    for (const [k, v] of map.entries()) {
      if (k.length >= 6 && (k.includes(key) || key.includes(k))) {
        return v;
      }
    }
  }
  return null;
}

export default async function handler(req, res) {
  const user = await requireAdminMaster(req, res, { reportKey: 'backoffice' });
  if (!user) return;

  if (req.method === 'POST') {
    try {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      const result = await upsertBackofficeCard(body || {}, user.email);
      if (!result.ok) {
        return res.status(result.status).json({ ok: false, error: result.error });
      }
      return res.status(200).json({ ok: true, record: result.record });
    } catch (err) {
      console.error('Erro POST /api/backoffice:', err);
      return res.status(500).json({ ok: false, error: 'Erro interno ao salvar controle do Backoffice.' });
    }
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  try {
    const pool = getPool();
    const todayIso = todayFortalezaIso();

    const [
      permDeal,
      permAct,
      permProd,
      permTempoEtapa,
      permSe1010,
      permDimClientes,
      permFat,
      permMedicoes,
      permNps,
      persistencia
    ] = await Promise.all([
      checkTableReadable(pool, 'stage_bitrix', 'b_crm_deal'),
      checkTableReadable(pool, 'stage_bitrix', 'b_crm_act'),
      checkTableReadable(pool, 'stage_bitrix', 'b_crm_product_row'),
      checkTableReadable(pool, 'comercial', 'fato_tempo_etapa_negocio'),
      checkTableReadable(pool, 'stage_protheus', 'se1010'),
      checkTableReadable(pool, 'comercial', 'dim_clientes'),
      checkTableReadable(pool, 'comercial', 'faturamento_bruto'),
      checkTableReadable(pool, 'comercial', 'protheus_gold_medicoes_pendentes'),
      checkTableReadable(pool, 'comercial', 'pesquisa_nps'),
      fetchBackofficePersistenceMap()
    ]);

    if (!permDeal.canSelect) {
      return res.status(503).json({
        ok: false,
        error: 'Sem permissão de leitura em stage_bitrix.b_crm_deal no DW.'
      });
    }

    const unitSql = normalizeDealUnitSql('d', 'uf');
    const oppSql = safeNumericDealSql('d."OPPORTUNITY"');
    const lastActTsSql = `COALESCE(
      ${safeTimestampSql('d."LAST_ACTIVITY_TIME"')},
      ${safeTimestampSql('d."MOVED_TIME"')},
      ${safeTimestampSql('d."DATE_MODIFY"')},
      ${safeTimestampSql('d."DATE_CREATE"')}
    )`;

    const buildDealsSelectSql = (extraWhereSql, limitNum = 250) => `
      SELECT
        d."ID"::text AS id,
        d."CATEGORY_ID"::text AS category_id,
        d."STAGE_ID"::text AS stage_id,
        d."STAGE_SEMANTIC_ID"::text AS semantic_id,
        COALESCE(st."NAME", d."STAGE_ID"::text) AS stage_name,
        COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS title,
        d."COMPANY_ID"::text AS company_id,
        COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Empresa não vinculada') AS company,
        COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS exec,
        ${unitSql} AS unit,
        ${oppSql}::numeric AS value,
        LEFT(COALESCE(
          NULLIF(TRIM(uf."UF_CRM_1713470874"::text), ''),
          NULLIF(TRIM(uf."UF_CRM_1704904017946"::text), ''),
          ''
        ), 10) AS data_prevista_inicio,
        LEFT(COALESCE(
          NULLIF(TRIM(uf."UF_CRM_1713470907"::text), ''),
          NULLIF(TRIM(uf."UF_CRM_1704904033370"::text), ''),
          ''
        ), 10) AS data_prevista_fim,
        LEFT(COALESCE(d."DATE_CREATE"::text, ''), 10) AS date_create,
        LEFT(COALESCE(d."MOVED_TIME"::text, d."CLOSEDATE"::text, d."DATE_MODIFY"::text, ''), 10) AS moved_date,
        GREATEST(0, ROUND((EXTRACT(EPOCH FROM (NOW() - ${lastActTsSql})) / 3600.0)::numeric, 0))::int AS horas_sem_atualizacao,
        COALESCE(uf."UF_CRM_1728564413961"::text, '') AS temperatura_raw
      FROM stage_bitrix.b_crm_deal d
      LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
      LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
      LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
      LEFT JOIN stage_bitrix.b_crm_status st
        ON st."STATUS_ID"::text = d."STAGE_ID"::text
       AND st."ENTITY_ID" = ('DEAL_STAGE_' || d."CATEGORY_ID"::text)
      WHERE d."CATEGORY_ID" IN ('4', '19')
        AND d."STAGE_ID" NOT IN ('C4:WON', 'C4:LOSE', 'C19:LOSE')
        AND COALESCE(d."TITLE", '') NOT ILIKE '%ORÇAMENTO ORIENTATIVO%'
        AND COALESCE(d."TITLE", '') NOT ILIKE '%ORCAMENTO ORIENTATIVO%'
        AND (${extraWhereSql})
      ORDER BY d."ID"::bigint DESC
      LIMIT ${limitNum}
    `;

    const propostaStagesList = Array.from(PROPOSTA_STAGES_C4).map(s => `'${s}'`).join(',');
    const posStagesList = Array.from(POS_FECHAMENTO_STAGES).map(s => `'${s}'`).join(',');
    const karineOpenTaskSql = `EXISTS (
      SELECT 1
      FROM stage_bitrix.b_crm_act act
      WHERE act."OWNER_TYPE_ID"::text = '2'
        AND act."OWNER_ID"::text = d."ID"::text
        AND act."RESPONSIBLE_ID"::text = $1
        AND COALESCE(act."COMPLETED", 'N') = 'N'
    )`;

    const [
      filaDealsRes,
      posDealsRes,
      actsKarineRes,
      productsRes,
      tempoEtapaRes,
      inadRes,
      dimClientesRes,
      fat12mRes,
      medicoesRes,
      npsRes,
      bitrixSyncRes
    ] = await Promise.all([
      pool.query(
        buildDealsSelectSql(`d."STAGE_ID" IN (${propostaStagesList}) OR (${karineOpenTaskSql} AND d."STAGE_ID" NOT IN (${posStagesList}))`, 250),
        [KARINE_BITRIX_ID]
      ),
      pool.query(
        buildDealsSelectSql(`d."STAGE_ID" IN (${posStagesList}) AND (COALESCE(${safeTimestampSql('d."MOVED_TIME"')}, ${safeTimestampSql('d."CLOSEDATE"')}, ${safeTimestampSql('d."DATE_MODIFY"')}, ${safeTimestampSql('d."DATE_CREATE"')}) >= (NOW() - INTERVAL '180 days') OR ${karineOpenTaskSql})`, 250),
        [KARINE_BITRIX_ID]
      ),

      permAct.canSelect
        ? pool.query(`
            SELECT
              act."OWNER_ID"::text AS deal_id,
              COUNT(*) FILTER (WHERE COALESCE(act."COMPLETED", 'N') = 'N')::int AS abertas,
              MAX(act."SUBJECT") FILTER (WHERE COALESCE(act."COMPLETED", 'N') = 'N') AS ultima_assunto,
              MAX(LEFT(COALESCE(act."DEADLINE"::text, ''), 10)) FILTER (WHERE COALESCE(act."COMPLETED", 'N') = 'N') AS prazo_tarefa
            FROM stage_bitrix.b_crm_act act
            WHERE act."OWNER_TYPE_ID"::text = '2'
              AND act."RESPONSIBLE_ID"::text = $1
            GROUP BY 1
          `, [KARINE_BITRIX_ID]).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permProd.canSelect
        ? pool.query(`
            SELECT
              pr."OWNER_ID"::text AS deal_id,
              ARRAY_AGG(
                DISTINCT COALESCE(NULLIF(TRIM(pr."PRODUCT_NAME"), ''), NULLIF(TRIM(pr."ORIGINAL_PRODUCT_NAME"), ''), 'Equipamento')
              ) AS produtos
            FROM stage_bitrix.b_crm_product_row pr
            WHERE pr."OWNER_TYPE" = 'D'
            GROUP BY 1
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permTempoEtapa.canSelect
        ? pool.query(`
            SELECT DISTINCT ON (id_negocio::text)
              id_negocio::text AS deal_id,
              id_etapa,
              LEFT(data_entrada::text, 10) AS data_entrada
            FROM comercial.fato_tempo_etapa_negocio
            WHERE id_etapa IN ('4:C4:UC_RPFFJU', '4:C4:UC_JDNYZT', '4:C4:UC_2ZQLVL', '19:C19:WON')
            ORDER BY id_negocio::text, data_entrada DESC NULLS LAST
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permSe1010.canSelect
        ? queryInadimplencia(pool, {
            filiais: null,
            corte: todayIso,
            regras: REGRAS_PADRAO
          }).catch(() => null)
        : Promise.resolve(null),

      permDimClientes.canSelect
        ? pool.query(`
            SELECT DISTINCT ON (TRIM(COALESCE(cod_cliente, '')))
              TRIM(COALESCE(cod_cliente, '')) AS cod_cliente,
              NULLIF(TRIM(nome_cliente), '') AS nome_cliente,
              REGEXP_REPLACE(COALESCE(cnpj::text, ''), '[^0-9]', '', 'g') AS cnpj
            FROM comercial.dim_clientes
            WHERE NULLIF(TRIM(COALESCE(nome_cliente, '')), '') IS NOT NULL
            ORDER BY TRIM(COALESCE(cod_cliente, '')), data_modificacao DESC NULLS LAST, id DESC
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permFat.canSelect
        ? pool.query(`
            SELECT
              TRIM(COALESCE(cod_cliente::text, '')) AS cod_cliente,
              MAX(NULLIF(TRIM(nome_completo), '')) AS nome_cliente,
              MAX(REGEXP_REPLACE(COALESCE(cnpj::text, ''), '[^0-9]', '', 'g')) AS cnpj,
              ROUND(COALESCE(SUM(COALESCE(valor_bruto, 0)), 0)::numeric, 2) AS faturamento_12m,
              MAX(LEFT(data_emissao::text, 10)) AS ultima_nf
            FROM comercial.faturamento_bruto
            WHERE data_emissao >= (CURRENT_DATE - INTERVAL '365 days')
            GROUP BY 1
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permMedicoes.canSelect
        ? pool.query(`
            SELECT
              TRIM(COALESCE(numero_contrato, '')) AS numero_contrato,
              MAX(NULLIF(TRIM(cliente), '')) AS cliente,
              MAX(REGEXP_REPLACE(COALESCE(cnpj::text, ''), '[^0-9]', '', 'g')) AS cnpj,
              MAX(NULLIF(TRIM(situacao), '')) AS situacao,
              MAX(NULLIF(TRIM(modalidade), '')) AS modalidade,
              MAX(LEFT(COALESCE(dt_inicio::text, ''), 10)) AS dt_inicio,
              MAX(COALESCE(valor_global, 0))::numeric AS valor_global
            FROM comercial.protheus_gold_medicoes_pendentes
            WHERE NULLIF(TRIM(COALESCE(numero_contrato, '')), '') IS NOT NULL
            GROUP BY 1
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      permNps.canSelect
        ? pool.query(`
            SELECT
              COALESCE(NULLIF(TRIM(empresa), ''), NULLIF(TRIM(cliente), '')) AS empresa,
              nota,
              mes,
              unidade,
              feedback,
              observacao,
              created_at
            FROM comercial.pesquisa_nps
            WHERE COALESCE(NULLIF(TRIM(empresa), ''), NULLIF(TRIM(cliente), '')) IS NOT NULL
            ORDER BY created_at DESC NULLS LAST, id DESC
          `).catch(() => ({ rows: [] }))
        : Promise.resolve({ rows: [] }),

      pool.query(`
        SELECT MAX(LEFT(COALESCE("DATE_MODIFY"::text, ''), 19)) AS max_bitrix
        FROM stage_bitrix.b_crm_deal
      `).catch(() => ({ rows: [] }))
    ]);

    // Índices por cliente normalizado e CNPJ
    const actsMap = new Map(actsKarineRes.rows.map(r => [String(r.deal_id), r]));
    const prodMap = new Map(productsRes.rows.map(r => [String(r.deal_id), (r.produtos || []).filter(Boolean)]));
    const ganhoEtapaMap = new Map(tempoEtapaRes.rows.map(r => [String(r.deal_id), r.data_entrada]));

    const cnpjByName = new Map();
    for (const r of dimClientesRes.rows) {
      const cnpj = normalizeCnpj(r.cnpj);
      if (cnpj) addClientIndex(cnpjByName, r.nome_cliente, cnpj);
    }

    const fatByCnpj = new Map();
    const fatByName = new Map();
    for (const r of fat12mRes.rows) {
      const cnpj = normalizeCnpj(r.cnpj);
      const item = { faturamento12m: toNumber(r.faturamento_12m), ultimaNf: r.ultima_nf || null };
      if (cnpj) {
        const prev = fatByCnpj.get(cnpj);
        fatByCnpj.set(cnpj, {
          faturamento12m: (prev?.faturamento12m || 0) + item.faturamento12m,
          ultimaNf: [prev?.ultimaNf, item.ultimaNf].filter(Boolean).sort().pop() || null
        });
        addClientIndex(cnpjByName, r.nome_cliente, cnpj);
      }
      addClientIndex(fatByName, r.nome_cliente, item);
    }

    const inadByName = new Map();
    for (const t of inadRes?.titulos || []) {
      const key = normalizeClientKey(t.cliente);
      if (!key) continue;
      const atraso = diffDaysIso(todayIso, t.vencimento_real) || 0;
      const prev = inadByName.get(key) || { saldoVencido: 0, qtdTitulos: 0, maxAtrasoDias: 0 };
      prev.saldoVencido += toNumber(t.saldo_inadimplente);
      prev.qtdTitulos += 1;
      if (atraso > prev.maxAtrasoDias) prev.maxAtrasoDias = atraso;
      inadByName.set(key, prev);
    }

    const contratosByCnpj = new Map();
    const contratosByName = new Map();
    const contratosByNum = new Map();
    for (const m of medicoesRes.rows) {
      const cnpj = normalizeCnpj(m.cnpj);
      contratosByNum.set(m.numero_contrato, m);
      if (cnpj) {
        if (!contratosByCnpj.has(cnpj)) contratosByCnpj.set(cnpj, []);
        contratosByCnpj.get(cnpj).push(m);
        addClientIndex(cnpjByName, m.cliente, cnpj);
      }
      const key = normalizeClientKey(m.cliente);
      if (key) {
        if (!contratosByName.has(key)) contratosByName.set(key, []);
        contratosByName.get(key).push(m);
      }
    }

    const pgcPlanilhaByName = new Map();
    for (const c of loadContratosPlanilha()) {
      const key = normalizeClientKey(c.cliente);
      if (!key) continue;
      if (!pgcPlanilhaByName.has(key)) pgcPlanilhaByName.set(key, []);
      pgcPlanilhaByName.get(key).push(c);
    }

    const npsByName = new Map();
    for (const n of npsRes.rows) {
      addClientIndex(npsByName, n.empresa, {
        ...classifyNps(n.nota),
        mes: n.mes || '—',
        unidade: n.unidade || '',
        feedback: n.feedback || n.observacao || 'Sem comentário registrado.'
      });
    }

    const dealRowsById = new Map();
    for (const r of [...filaDealsRes.rows, ...posDealsRes.rows]) {
      if (!dealRowsById.has(String(r.id))) dealRowsById.set(String(r.id), r);
    }

    const filaPropostas = [];
    const posFechamento = [];

    for (const d of dealRowsById.values()) {
      const dealIdStr = String(d.id);
      const saved = persistencia.map.get(dealIdStr) || null;
      const act = actsMap.get(dealIdStr) || null;
      const products = prodMap.get(dealIdStr) || [];
      const cnpj = normalizeCnpj(saved?.cnpj) || lookupClientIndex(cnpjByName, d.company) || '';

      const inad = lookupClientIndex(inadByName, d.company) || { saldoVencido: 0, qtdTitulos: 0, maxAtrasoDias: 0 };
      const fat = (cnpj && fatByCnpj.get(cnpj)) || lookupClientIndex(fatByName, d.company) || { faturamento12m: 0, ultimaNf: null };
      const nps = lookupClientIndex(npsByName, d.company) || { nota: null, classificacao: 'Sem NPS', badgeType: 'neutral', mes: '—', feedback: 'Cliente sem resposta recente de NPS.' };
      const contratosMed = (cnpj && contratosByCnpj.get(cnpj)) || lookupClientIndex(contratosByName, d.company) || [];
      const contratosPgc = lookupClientIndex(pgcPlanilhaByName, d.company) || [];

      const hasDates = Boolean(d.data_prevista_inicio && d.data_prevista_fim);
      const hasValue = toNumber(d.value) > 0;
      const hasProducts = products.length > 0;

      const isPosStage = POS_FECHAMENTO_STAGES.has(d.stage_id);
      const isPropostaStage = PROPOSTA_STAGES_C4.has(d.stage_id) || (!isPosStage && Boolean(act?.abertas > 0));

      const matchedContratoProtheus = contratosMed.find(c =>
        d.title.includes(c.numero_contrato) || (saved?.contrato_protheus && saved.contrato_protheus === c.numero_contrato)
      ) || contratosMed[0] || null;

      const ganhoEm = ganhoEtapaMap.get(dealIdStr) || d.moved_date || null;
      const diasUteisDesdeGanho = calcularDiasUteis(ganhoEm, todayIso);
      const atrasoOrigemDias = (d.data_prevista_inicio && ganhoEm && d.data_prevista_inicio < ganhoEm)
        ? diffDaysIso(d.data_prevista_inicio, ganhoEm)
        : null;

      const itemBase = {
        id: Number(d.id),
        categoryId: d.category_id,
        stageId: d.stage_id,
        stage: d.stage_name,
        title: d.title,
        companyId: d.company_id,
        company: d.company,
        cnpj,
        cnpjFormatted: formatCnpj(cnpj),
        unit: d.unit,
        exec: d.exec,
        value: toNumber(d.value),
        hoursInQueue: Number(d.horas_sem_atualizacao || 0),
        dateCreate: d.date_create || null,
        movedDate: d.moved_date || null,
        temTarefaKarine: Boolean(act && act.abertas > 0),
        tarefaKarineAssunto: act?.ultima_assunto || null,
        statusBackoffice: saved?.status_triagem || 'Na fila',
        notaTriagem: saved?.nota_triagem || '',
        atualizadoPor: saved?.atualizado_por || null,
        atualizadoEm: saved?.atualizado_em || null,
        protheus: {
          saldoVencido: Number(inad.saldoVencido.toFixed(2)),
          qtdTitulosVencidos: inad.qtdTitulos,
          maxAtrasoDias: inad.maxAtrasoDias,
          status: inad.saldoVencido > 0
            ? (inad.maxAtrasoDias > 15 ? 'Vencido' : 'Vencido leve')
            : (fat.faturamento12m > 0 ? 'Em dia' : 'Sem histórico 12m'),
          badgeType: inad.saldoVencido > 0
            ? (inad.maxAtrasoDias > 15 ? 'danger' : 'warn')
            : (fat.faturamento12m > 0 ? 'ok' : 'info'),
          faturamento12m: Number(fat.faturamento12m.toFixed(2)),
          ultimaNf: fat.ultimaNf,
          contratosAtivosQtd: Math.max(contratosMed.length, contratosPgc.length),
          contratoPrincipal: matchedContratoProtheus
            ? `${matchedContratoProtheus.numero_contrato} (${matchedContratoProtheus.situacao || 'Protheus'})`
            : (contratosPgc[0] ? `${contratosPgc[0].id} (PGC)` : 'Sem contrato dedicado mapeado')
        },
        nps,
        sop: {
          hasDates,
          startDate: d.data_prevista_inicio || null,
          endDate: d.data_prevista_fim || null,
          hasValue,
          hasProducts,
          products,
          templateSuggested: suggestTemplate(d.unit, d.title)
        },
        posControle: {
          ganhoEm,
          diasUteisDesdeGanho,
          atrasoOrigemDias,
          contratoAssinadoEm: saved?.contrato_assinado_em || null,
          folhaRostoEm: saved?.folha_rosto_em || null,
          contratoProtheus: saved?.contrato_protheus || matchedContratoProtheus?.numero_contrato || '',
          protheusCadastradoEm: saved?.protheus_cadastrado_em || matchedContratoProtheus?.dt_inicio || null,
          protheusAutoDetectado: Boolean(matchedContratoProtheus),
          numeroAsUmov: saved?.numero_as_umov || '',
          asUmovAbertaEm: saved?.as_umov_aberta_em || null,
          atestadoStatus: saved?.atestado_status || 'pendente'
        }
      };

      if (isPosStage) {
        // Mantém em Pós-Fechamento cards recentes (180d) ou com tarefa aberta ou já salvos no controle
        const ageDays = diffDaysIso(todayIso, itemBase.movedDate || itemBase.dateCreate);
        if (ageDays === null || ageDays <= 180 || itemBase.temTarefaKarine || saved) {
          posFechamento.push(itemBase);
        }
      } else if (isPropostaStage) {
        filaPropostas.push(itemBase);
      }
    }

    // Cálculo do termômetro de Eficiência ADM no mês corrente (dos itens em Pós-Fechamento do mês ou recentes)
    const totalPos = posFechamento.length || 0;
    const calcRate = (count) => totalPos > 0 ? Number(((count / totalPos) * 100).toFixed(1)) : 0;
    const assinadosOk = posFechamento.filter(x => Boolean(x.posControle.contratoAssinadoEm)).length;
    const folhaOk = posFechamento.filter(x => Boolean(x.posControle.folhaRostoEm)).length;
    const protheusOk = posFechamento.filter(x => Boolean(x.posControle.protheusCadastradoEm || x.posControle.contratoProtheus)).length;
    const asOk = posFechamento.filter(x => Boolean(x.posControle.asUmovAbertaEm || x.posControle.numeroAsUmov)).length;
    const atestadoOk = posFechamento.filter(x => x.posControle.atestadoStatus === 'recebido').length;
    const eficienciaAdmMedia = totalPos > 0
      ? Number(((calcRate(assinadosOk) + calcRate(folhaOk) + calcRate(protheusOk) + calcRate(asOk) + calcRate(atestadoOk)) / 5).toFixed(1))
      : 0;

    return res.status(200).json({
      ok: true,
      consultadoEm: new Date().toISOString(),
      atualizacao: {
        bitrixUltimaModificacao: bitrixSyncRes.rows[0]?.max_bitrix || null
      },
      persistencia: {
        disponivel: persistencia.disponivel,
        motivo: persistencia.motivo
      },
      resumo: {
        filaTotal: filaPropostas.length,
        valorFila: filaPropostas.reduce((acc, x) => acc + x.value, 0),
        parado48h: filaPropostas.filter(x => x.hoursInQueue > 48).length,
        alertasRisco: filaPropostas.filter(x => x.protheus.saldoVencido > 0 || x.nps.classificacao === 'Detrator').length,
        incompletosSop: filaPropostas.filter(x => !x.sop.hasDates || !x.sop.hasValue || !x.sop.hasProducts).length,
        comTarefaKarine: filaPropostas.filter(x => x.temTarefaKarine).length,
        posTotal: posFechamento.length,
        posPendentesAs: posFechamento.filter(x => !x.posControle.numeroAsUmov && !x.posControle.asUmovAbertaEm).length,
        eficienciaAdmMedia
      },
      filaPropostas,
      posFechamento
    });
  } catch (err) {
    console.error('Erro GET /api/backoffice:', err);
    return res.status(500).json({ ok: false, error: 'Falha ao consultar dados do Backoffice no DW.' });
  }
}
