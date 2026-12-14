/**
 * Farol Cordeiro Comercial — Core Partials Loader
 * Carrega os fragmentos HTML em paralelo antes da inicialização do portal.
 */
window.FarolPartials = {
  async loadAll() {
    const slots = Array.from(document.querySelectorAll('[data-partial]'));
    if (!slots.length) return;
    await Promise.all(
      slots.map(async (slot) => {
        const url = slot.getAttribute('data-partial');
        if (!url) return;
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) {
          throw new Error(`Falha ao carregar parcial ${url} (HTTP ${res.status})`);
        }
        slot.outerHTML = await res.text();
      })
    );
  }
};
