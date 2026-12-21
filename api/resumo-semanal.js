import { getPool, toNumber } from './_db.js';
import { requireAdminMaster } from './_auth.js';
import { checkTableReadable, normalizeDealUnitSql, safeNumericDealSql } from './_dw.js';

const DEFAULT_INICIO = '2026-06';
const DEFAULT_FIM = '2026-12';
const CACHE_TTL_MS = 3 * 60 * 1000;

const EXEC_CANONICO = {
  'CRISTIANO ASSIS': 'Cristiano Assis',
  'CRISTIANE LUCIO': 'Cristiane Lúcio',
  'CRISTIANE LÚCIO': 'Cristiane Lúcio',
  'BRUNO PESSOA': 'Bruno Pessoa',
  'FERNANDO OLIVEIRA': 'Fernando Oliveira',
  'FABRICIO MEDEIROS': 'Fabrício Medeiros',
  'FABRÍCIO MEDEIROS': 'Fabrício Medeiros',
  'MARCIO FUNGHI': 'Marcio Funghi',
  'MÁRCIO FUNGHI': 'Marcio Funghi',
  'THIAGO NASCIMENTO': 'Thiago Nascimento',
  'THIAGO DO NASCIMENTO': 'Thiago Nascimento',
  'FRANCISCO RAFAEL': 'Francisco Rafael',
  'MARIO MAIA': 'Mario Maia',
  'MÁRIO MAIA': 'Mario Maia',
  'ANDRE OLIVEIRA': 'André Oliveira',
  'ANDRÉ OLIVEIRA': 'André Oliveira',
  'WILSON JUNIOR': 'Wilson Junior'
};

function normalizarExecutivo(raw) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Sem executivo';
  const upper = clean.toUpperCase();
  if (EXEC_CANONICO[upper]) return EXEC_CANONICO[upper];
  const noAccents = upper.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (EXEC_CANONICO[noAccents]) return EXEC_CANONICO[noAccents];
  return clean
    .toLowerCase()
    .split(' ')
    .map(w => (w.length > 2 || !['da', 'de', 'do', 'dos', 'das', 'e'].includes(w)
      ? w.charAt(0).toUpperCase() + w.slice(1)
      : w))
    .join(' ');
}

function classificarMacroMotivo(motivoRaw) {
  const m = String(motivoRaw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (m.includes('preco') || m.includes('mob-desmob')) return 'Preço / Comercial';
  if (m.includes('indisponiv') || m.includes('frota') || m.includes('manutencao')) return 'Frota / Disponibilidade';
  if (m.includes('inviabilidade') || m.includes('especificacao') || m.includes('escopo')) return 'Técnico / Escopo';
  if (m.includes('declinado') || m.includes('nao apresentou')) return 'Declínio / Não Ofertado';
  return 'Outros Motivos';
}

function isExcluidoCanceladoCliente(idMotivoPerda, textoLivre) {
  const idLow = String(idMotivoPerda || '').trim().toLowerCase();
  const txtLow = String(textoLivre || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (idLow === 'cancelado pelo cliente' || idLow.includes('(cancelado pelo cliente)')) {
    return true;
  }
  if (txtLow.includes('limpeza crm')) {
    return true;
  }
  return false;
}

function parseMesParam(val, fallback) {
  const s = String(val || '').trim();
  return /^\d{4}-\d{2}$/.test(s) ? s : fallback;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Método não permitido.' });
  }

  const user = await requireAdminMaster(req, res, { reportKey: 'resumo-semanal' });
  if (!user) return;

  let inicio = parseMesParam(req.query?.inicio, DEFAULT_INICIO);
  let fim = parseMesParam(req.query?.fim, DEFAULT_FIM);
  if (inicio > fim) {
    [inicio, fim] = [fim, inicio];
  }

  const forceRefresh = req.query?.refresh === '1';
  const cacheKey = `${inicio}|${fim}`;
  if (!globalThis.__resumoSemanalCache) globalThis.__resumoSemanalCache = new Map();
  const cached = !forceRefresh ? globalThis.__resumoSemanalCache.get(cacheKey) : null;
  if (cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
    return res.status(200).json(cached.payload);
  }

  try {
    const pool = getPool();
    const [permFn, permDmp] = await Promise.all([
      checkTableReadable(pool, 'comercial', 'fato_negocios'),
      checkTableReadable(pool, 'comercial', 'dim_motivo_perda')
    ]);

    const unitSql = normalizeDealUnitSql('d', 'uf');
    const oppSql = safeNumericDealSql('d."OPPORTUNITY"');

    const sql = `
      SELECT
        d."ID"::text AS id,
        d."CATEGORY_ID"::text AS category_id,
        d."STAGE_ID"::text AS stage_id,
        COALESCE(NULLIF(TRIM(d."TITLE"), ''), 'Sem título') AS negocio,
        COALESCE(NULLIF(TRIM(c."TITLE"), ''), 'Cliente não identificado') AS cliente,
        COALESCE(NULLIF(TRIM(CONCAT(u."NAME", ' ', COALESCE(u."LAST_NAME", ''))), ''), 'Sem executivo') AS executivo_raw,
        NULLIF(TRIM(u."PERSONAL_PHOTO"::text), '') AS executivo_foto,
        ${unitSql} AS unidade,
        ${oppSql} AS valor,
        LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, d."DATE_MODIFY"::text, ''), 10) AS data_evento,
        LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, ''), 7) AS mes_iso,
        ${permFn.canSelect ? "NULLIF(TRIM(fn.id_motivo_perda), '')" : 'NULL::text'} AS id_motivo_perda,
        ${permFn.canSelect && permDmp.canSelect
          ? "COALESCE(NULLIF(TRIM(dmp.motivo_perda), ''), NULLIF(TRIM(fn.id_motivo_perda), ''), 'Não informado')"
          : (permFn.canSelect ? "COALESCE(NULLIF(TRIM(fn.id_motivo_perda), ''), 'Não informado')" : "'Não informado'")} AS motivo_oficial,
        NULLIF(TRIM(uf."UF_CRM_1728564440301"::text), '') AS justificativa_bitrix
      FROM stage_bitrix.b_crm_deal d
      LEFT JOIN stage_bitrix.b_crm_deal_uf uf ON uf."ID"::text = d."ID"::text
      LEFT JOIN stage_bitrix.b_user u ON u."ID"::text = d."ASSIGNED_BY_ID"::text
      LEFT JOIN stage_bitrix.b_crm_company c ON c."ID"::text = d."COMPANY_ID"::text
      ${permFn.canSelect ? 'LEFT JOIN comercial.fato_negocios fn ON fn.id_negocio::text = d."ID"::text' : ''}
      ${permFn.canSelect && permDmp.canSelect ? 'LEFT JOIN comercial.dim_motivo_perda dmp ON dmp.id_motivo_perda = fn.id_motivo_perda' : ''}
      WHERE d."CATEGORY_ID" IN ('4', '19')
        AND (d."STAGE_SEMANTIC_ID" = 'F' OR d."STAGE_ID" LIKE '%:LOSE')
        AND LEFT(COALESCE(d."CLOSEDATE"::text, d."MOVED_TIME"::text, ''), 7) BETWEEN $1 AND $2
        AND TRIM(CONCAT(COALESCE(u."NAME", ''), ' ', COALESCE(u."LAST_NAME", ''))) NOT ILIKE '%Weverson%'
      ORDER BY data_evento DESC, valor DESC, d."ID" DESC
    `;

    const result = await pool.query(sql, [inicio, fim]);

    const deals = [];
    const excluidosPorMotivo = {};
    const executivoFotos = {};
    let excluidosQtd = 0;
    let excluidosValor = 0;

    for (const r of result.rows) {
      const valor = toNumber(r.valor);
      const motivoOficial = String(r.motivo_oficial || 'Não informado').trim();
      const idMotivo = String(r.id_motivo_perda || '').trim();
      const justificativa = String(r.justificativa_bitrix || '').trim();

      if (isExcluidoCanceladoCliente(idMotivo || motivoOficial, justificativa)) {
        excluidosQtd += 1;
        excluidosValor += valor;
        const keyExcl = justificativa.toLowerCase().includes('limpeza crm')
          ? 'Limpeza CRM'
          : motivoOficial;
        if (!excluidosPorMotivo[keyExcl]) {
          excluidosPorMotivo[keyExcl] = { motivo: keyExcl, qtd: 0, valor: 0 };
        }
        excluidosPorMotivo[keyExcl].qtd += 1;
        excluidosPorMotivo[keyExcl].valor += valor;
        continue;
      }

      const executivo = normalizarExecutivo(r.executivo_raw);
      const rawFoto = String(r.executivo_foto || '').trim();
      if (rawFoto && /^https?:\/\//i.test(rawFoto) && !executivoFotos[executivo]) {
        executivoFotos[executivo] = encodeURI(rawFoto);
      }
      const unidade = String(r.unidade || 'Não informado').trim() || 'Não informado';
      const macroMotivo = classificarMacroMotivo(motivoOficial);

      deals.push({
        id: String(r.id),
        categoryId: String(r.category_id || ''),
        stageId: String(r.stage_id || ''),
        negocio: String(r.negocio || 'Sem título'),
        cliente: String(r.cliente || 'Cliente não identificado'),
        executivo,
        unidade,
        motivo: motivoOficial,
        macroMotivo,
        valor,
        dataEvento: String(r.data_evento || ''),
        mesIso: String(r.mes_iso || ''),
        justificativa: justificativa || '—'
      });
    }

    const totalQtd = deals.length;
    const totalValor = deals.reduce((s, d) => s + d.valor, 0);
    const meses = Array.from(new Set(deals.map(d => d.mesIso).filter(Boolean))).sort();
    const executivos = Array.from(new Set(deals.map(d => d.executivo))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const unidades = Array.from(new Set(deals.map(d => d.unidade))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const motivos = Array.from(new Set(deals.map(d => d.motivo))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const macroMotivos = Array.from(new Set(deals.map(d => d.macroMotivo))).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const payload = {
      ok: true,
      atualizadoEm: new Date().toISOString(),
      parametros: {
        inicio,
        fim,
        criterioExclusao: 'dim_motivo_perda (sem cancelados pelo cliente, orientativos, licitações e limpeza CRM)'
      },
      resumo: {
        totalQtd,
        totalValor,
        ticketMedio: totalQtd > 0 ? totalValor / totalQtd : 0,
        excluidosQtd,
        excluidosValor,
        excluidosDetalhe: Object.values(excluidosPorMotivo).sort((a, b) => b.qtd - a.qtd),
        qtdExecutivos: executivos.length,
        qtdUnidades: unidades.length,
        qtdMotivos: motivos.length
      },
      dimensoes: {
        meses,
        executivos,
        executivoFotos,
        unidades,
        motivos,
        macroMotivos
      },
      deals
    };

    globalThis.__resumoSemanalCache.set(cacheKey, { ts: Date.now(), payload });
    return res.status(200).json(payload);
  } catch (err) {
    console.error('Erro em /api/resumo-semanal:', err);
    return res.status(500).json({ ok: false, error: 'Erro ao consultar oportunidades perdidas no DW.' });
  }
}
