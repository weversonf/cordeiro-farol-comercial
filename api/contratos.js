import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAdminMaster } from './_auth.js';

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

export function buildContratosPayload() {
  const bitrixPortal = String(process.env.BITRIX_PORTAL_URL || 'https://grupocordeiro.bitrix24.com.br').trim().replace(/\/+$/, '');
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const planilha = JSON.parse(raw);
  const hojeIso = getTodayIsoFortaleza();

  const contratos = (planilha.contratos || []).map(row => {
    const faltamDias = diffDaysIso(row.dataFim, hojeIso);
    const vigenciaDias = diffDaysIso(row.dataFim, row.dataInicio);
    const statusPrazo = classifyStatusPrazo(faltamDias);
    const contratoAssinado = row.contratoAssinado || null;
    const assinaturaPendente =
      contratoAssinado !== null &&
      ['não', 'nao'].includes(String(contratoAssinado).trim().toLowerCase());
    const bitrixDealId = row.bitrixDealId ? String(row.bitrixDealId).trim() : null;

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
      dataAtualizacao: planilha.importadoEm || null,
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
    fonte: 'planilha_pgc_consolidada',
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
    return res.status(200).json(buildContratosPayload());
  } catch (error) {
    console.error('Falha ao carregar contratos da planilha:', error);
    return res.status(500).json({ ok: false, error: 'Não foi possível carregar os contratos da planilha agora.' });
  }
}
