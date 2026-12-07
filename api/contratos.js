import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import {
  CFOPS_RECEITA,
  TES_COMERCIAIS,
  motivoExpurgoSql,
  unidadeSql
} from './_fat_rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = fs.existsSync(path.join(process.cwd(), 'data', 'contratos-planilha.json'))
  ? path.join(process.cwd(), 'data', 'contratos-planilha.json')
  : path.resolve(__dirname, '..', 'data', 'contratos-planilha.json');
const PROTHEUS_LOOKBACK_DAYS = 90;
const ACTIVE_C4_STAGES = new Set([
  'C4:UC_FOYMHF',
  'C4:UC_VHKW1X',
  'C4:UC_JDNYZT',
  'C4:UC_RPFFJU',
  'C4:UC_2ZQLVL'
]);

function normalizeCtrKey(val) {
  const raw = String(val || '').trim();
  if (!raw) return '';
  const suffix = raw.includes('.') ? raw.split('.').pop().trim() : raw;
  return suffix.replace(/^0+(?=\d)/, '');
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function protheusDateToIso(yyyymmdd) {
  const s = String(yyyymmdd || '').trim();
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

async function fetchProtheusContractsAndBitrix(corteIso) {
  const corteProtheus = corteIso.replace(/-/g, '');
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

  const bitrixSql = `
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
      AND d."STAGE_ID" <> 'C4:LOSE'
  `;

  const [sd2Res, bitrixRes] = await Promise.all([
    pool.query(sd2Sql, [corteProtheus, TES_COMERCIAIS, CFOPS_RECEITA]),
    pool.query(bitrixSql)
  ]);

  return {
    sd2Rows: sd2Res.rows,
    bitrixRows: bitrixRes.rows
  };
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

export async function buildContratosPayload() {
  const bitrixPortal = String(process.env.BITRIX_PORTAL_URL || 'https://grupocordeiro.bitrix24.com.br').trim().replace(/\/+$/, '');
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const planilha = JSON.parse(raw);
  const hojeIso = getTodayIsoFortaleza();
  const corteProtheusIso = addDaysIso(hojeIso, -PROTHEUS_LOOKBACK_DAYS);

    let protheusDisponivel = true;
    let sd2Rows = [];
    let bitrixRows = [];
    try {
      const dw = await fetchProtheusContractsAndBitrix(corteProtheusIso);
      sd2Rows = dw.sd2Rows || [];
      bitrixRows = dw.bitrixRows || [];
    } catch (dwErr) {
      protheusDisponivel = false;
      console.warn('Falha ao consultar contratos do Protheus SD2; exibindo apenas planilha:', dwErr.message);
    }

    const sd2ByKey = new Map();
    for (const r of sd2Rows) {
      const key = normalizeCtrKey(r.nr_contrato);
      if (key && !sd2ByKey.has(key)) sd2ByKey.set(key, r);
    }

    const findBitrixForCtr = (nrContrato) => {
      const key = normalizeCtrKey(nrContrato);
      if (!key || key.length < 4) return null;
      const matches = bitrixRows.filter(b => b.deal_id === key || b.title.toLowerCase().includes(key.toLowerCase()));
      if (!matches.length) return null;
      matches.sort((a, b) => {
        const score = x => (x.deal_id === key ? 100 : 0) + (ACTIVE_C4_STAGES.has(x.stage_id) ? 50 : 0) + (x.stage_id === 'C4:UC_2ZQLVL' ? 10 : 0);
        return score(b) - score(a);
      });
      return matches[0];
    };

    const planilhaKeys = new Set();
    const contratos = (planilha.contratos || []).map(row => {
      const faltamDias = diffDaysIso(row.dataFim, hojeIso);
      const vigenciaDias = diffDaysIso(row.dataFim, row.dataInicio);
      const statusPrazo = classifyStatusPrazo(faltamDias);
      const contratoAssinado = row.contratoAssinado || null;
      const assinaturaPendente =
        contratoAssinado !== null &&
        ['não', 'nao'].includes(String(contratoAssinado).trim().toLowerCase());
      const bitrixDealId = row.bitrixDealId ? String(row.bitrixDealId).trim() : null;
      const key = normalizeCtrKey(row.id);
      if (key) planilhaKeys.add(key);
      const sd2Match = key ? sd2ByKey.get(key) : null;

      return {
        id: row.id,
        bitrixDealId,
        titulo: row.titulo,
        cliente: row.cliente,
        consultor: row.consultor,
        unidade: row.unidade,
        tipoContrato: row.tipoContrato || 'Não informado',
        contratoAssinado,
        indiceReajuste: row.indiceReajuste || null,
        dataReajuste: row.dataReajuste || extractDataReajuste(row.observacao) || null,
        observacao: row.observacao || null,
        aditivoPdf: null,
        stageId: null,
        etapa: row.etapa || 'Em andamento',
        equipamentos: row.equipamentos || '',
        valor: Number(row.valor || 0),
        dataInicio: row.dataInicio || null,
        dataFim: row.dataFim || null,
        faltamDias,
        vigenciaDias,
        statusPrazo,
        assinaturaPendente,
        emPlanilha: true,
        noProtheus: Boolean(sd2Match),
        origem: sd2Match ? 'planilha_protheus' : 'planilha',
        ultimaEmissaoProtheus: sd2Match ? protheusDateToIso(sd2Match.ultima_emissao) : null,
        qtdNfsProtheus90d: sd2Match ? Number(sd2Match.qtd_nfs || 0) : 0,
        valorProtheus90d: sd2Match ? toNumber(sd2Match.valor_90d) : 0,
        dataAtualizacao: planilha.importadoEm || null,
        bitrixUrl: bitrixDealId && bitrixPortal
          ? `${bitrixPortal}/crm/deal/details/${encodeURIComponent(bitrixDealId)}/`
          : null
      };
    });

    let totalSomenteProtheus = 0;
    for (const sd of sd2Rows) {
      const key = normalizeCtrKey(sd.nr_contrato);
      if (!key || planilhaKeys.has(key)) continue;
      totalSomenteProtheus += 1;

      const bitrixMatch = findBitrixForCtr(sd.nr_contrato);
      const dealId = bitrixMatch ? String(bitrixMatch.deal_id) : null;
      const ultimaEmissaoIso = protheusDateToIso(sd.ultima_emissao);

      contratos.push({
        id: sd.nr_contrato,
        bitrixDealId: dealId,
        titulo: sd.produto_principal || 'Faturamento Protheus (SD2)',
        cliente: sd.cliente || 'Cliente Protheus',
        consultor: sd.executivo || 'Sem executivo',
        unidade: sd.unidade || 'Não informado',
        tipoContrato: bitrixMatch?.tipo_legado || 'Protheus (SD2)',
        contratoAssinado: null,
        indiceReajuste: null,
        dataReajuste: null,
        observacao: ultimaEmissaoIso
          ? `Faturado no Protheus (últ. NF ${ultimaEmissaoIso}, ${Number(sd.qtd_nfs || 0)} NF(s) em 90d)`
          : null,
        aditivoPdf: null,
        stageId: bitrixMatch?.stage_id || null,
        etapa: bitrixMatch?.stage_nome || 'Faturado Protheus',
        equipamentos: sd.produto_principal || '',
        valor: 0,
        dataInicio: null,
        dataFim: null,
        faltamDias: null,
        vigenciaDias: null,
        statusPrazo: 'sem_data',
        assinaturaPendente: false,
        emPlanilha: false,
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

  return {
    ok: true,
    geradoEm: new Date().toISOString(),
    fonte: protheusDisponivel ? 'planilha_pgc_consolidada + stage_protheus.sd2010' : 'planilha_pgc_consolidada',
    protheusDisponivel,
    corteProtheusIso,
    origens: {
      totalPlanilha: (planilha.contratos || []).length,
      totalProtheus90d: sd2Rows.length,
      totalSomenteProtheus
    },
    camposNovosSincronizados: {},
    atualizacao: {
      planilha: planilha.dataReferenciaPlanilha || null,
      importadoEm: planilha.importadoEm || null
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
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  const user = await requireAdminMaster(req, res, { reportKey: 'contratos' });
  if (!user) return;

  try {
    const payload = await buildContratosPayload();
    return res.status(200).json(payload);
  } catch (error) {
    console.error('Falha ao carregar contratos:', error);
    return res.status(500).json({ ok: false, error: 'Não foi possível carregar os contratos agora.' });
  }
}
