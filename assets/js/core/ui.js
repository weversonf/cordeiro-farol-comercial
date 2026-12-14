/**
 * Farol Cordeiro Comercial — Core UI & Formatação
 * Helpers reutilizáveis de formatação, sanitização HTML, modais, toasts e links.
 */

function formatarDataHoraBr(valor) {
  if (!valor) return '—';
  const dt = new Date(valor);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatarMoeda(valor) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0
  }).format(Number(valor || 0));
}

function formatarMoedaCompleta(valor) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(Number(valor || 0));
}

function escaparHtml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatarDataBr(isoDate) {
  if (!isoDate) return '—';
  const [ano, mes, dia] = String(isoDate).slice(0, 10).split('-');
  if (!ano || !mes || !dia) return '—';
  return `${dia}/${mes}/${ano}`;
}

function preencherSelectFiltro(selectId, opcoes, rotuloPadrao) {
  const select = document.getElementById(selectId);
  if (!select) return;
  const valorAtual = select.value;
  select.innerHTML = `<option value="">${escaparHtml(rotuloPadrao)}</option>` +
    opcoes.map(op => `<option value="${escaparHtml(op)}">${escaparHtml(op)}</option>`).join('');
  if (opcoes.includes(valorAtual)) select.value = valorAtual;
}

function copiarLinkDireto(rotaOuUrl) {
  const destino = rotaOuUrl.startsWith('http')
    ? rotaOuUrl
    : `${window.location.origin}${rotaOuUrl.startsWith('/') ? '' : '/'}${rotaOuUrl}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(destino)
      .then(() => showToast(`Link copiado: ${destino}`, 'success'))
      .catch(() => showToast(`Link direto: ${destino}`, 'info'));
  } else {
    showToast(`Link direto: ${destino}`, 'info');
  }
}

function abrirModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('open');
}

function fecharModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

function showToast(mensagem, tipo = 'success') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast-item ${tipo}`;
  toast.innerHTML = `
    <i class="ph ${tipo === 'success' ? 'ph-check-circle' : 'ph-warning-circle'}" style="font-size:18px;"></i>
    <span>${mensagem}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 250);
  }, 4000);
}
