/* Camada Offline-First (IndexedDB + Fila de Sincronização + Status) – Grupo Cordeiro */
(function (global) {
  "use strict";

  const DB_NAME = "gc_orcamentos_db";
  const DB_VER = 1;
  const STORES = ["base_cache", "orcamentos", "premissas_item", "historico_auditoria", "sync_queue"];
  const CACHE_ALERTA_MS = 7 * 24 * 60 * 60 * 1000;

  let dbPromise = null;
  let syncHandler = null;
  const listeners = new Set();

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in global)) {
        reject(new Error("IndexedDB não suportado neste navegador."));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        STORES.forEach((name) => {
          if (!db.objectStoreNames.contains(name)) {
            const store = db.createObjectStore(name, { keyPath: "id" });
            if (name === "historico_auditoria") {
              store.createIndex("ts", "ts", { unique: false });
              store.createIndex("sync_status", "sync_status", { unique: false });
            }
            if (name === "sync_queue") {
              store.createIndex("ts", "ts", { unique: false });
            }
          }
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function tx(storeName, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const store = t.objectStore(storeName);
      const req = fn(store);
      t.oncomplete = () => resolve(req && req.result !== undefined ? req.result : true);
      t.onerror = () => reject(t.error);
    });
  }

  async function getAll(storeName) {
    try { return await tx(storeName, "readonly", (s) => s.getAll()); } catch { return []; }
  }
  async function getOne(storeName, id) {
    try { return await tx(storeName, "readonly", (s) => s.get(id)); } catch { return null; }
  }
  async function putOne(storeName, obj) {
    try { return await tx(storeName, "readwrite", (s) => s.put(obj)); } catch { return false; }
  }
  async function deleteOne(storeName, id) {
    try { return await tx(storeName, "readwrite", (s) => s.delete(id)); } catch { return false; }
  }

  async function salvarBaseCache(dbObj, origem) {
    const record = { id: "atual", data: dbObj, origem: origem || "rede", syncedAt: Date.now() };
    await putOne("base_cache", record);
    notify();
    return record;
  }

  async function lerBaseCache() {
    return getOne("base_cache", "atual");
  }

  async function salvarOrcamento(q, enfileirar = true) {
    const reg = Object.assign({}, q, { updatedAt: Date.now(), sync_status: "pending" });
    await putOne("orcamentos", reg);
    if (enfileirar) await enfileirarSync("orcamento", reg.id, reg);
    return reg;
  }

  async function salvarPremissasItem(itemId, premissas) {
    const reg = { id: itemId, premissas, updatedAt: Date.now() };
    await putOne("premissas_item", reg);
    return reg;
  }

  async function registrarAuditoria(evento) {
    const id = "aud_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    const reg = Object.assign({ id, ts: Date.now(), sync_status: "pending" }, evento);
    await putOne("historico_auditoria", reg);
    await enfileirarSync("auditoria", id, reg);
    notify();
    return reg;
  }

  async function listarAuditoria(limite = 200) {
    const all = await getAll("historico_auditoria");
    return all.sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, limite);
  }

  async function enfileirarSync(tipo, refId, payload) {
    const id = tipo + ":" + refId;
    await putOne("sync_queue", { id, tipo, refId, payload, ts: Date.now() });
    notify();
    if (navigator.onLine) agendarSync();
  }

  let syncTimer = null;
  function agendarSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { sincronizarPendentes(); }, 800);
  }

  async function contarPendentes() {
    const q = await getAll("sync_queue");
    return q.length;
  }

  async function sincronizarPendentes() {
    if (!navigator.onLine) { notify(); return { synced: 0, pending: await contarPendentes() }; }
    const fila = await getAll("sync_queue");
    if (!fila.length) { notify(); return { synced: 0, pending: 0 }; }

    let syncedCount = 0;
    for (const item of fila) {
      let ok = false;
      if (typeof syncHandler === "function") {
        try { ok = await syncHandler(item); } catch { ok = false; }
      } else {
        try {
          const r = await fetch("/api/orcamentos-bitrix", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(item)
          });
          ok = r.ok;
        } catch { ok = false; }
      }

      if (ok) {
        await deleteOne("sync_queue", item.id);
        if (item.tipo === "auditoria") {
          const aud = await getOne("historico_auditoria", item.refId);
          if (aud) { aud.sync_status = "synced"; await putOne("historico_auditoria", aud); }
        } else if (item.tipo === "orcamento") {
          const orc = await getOne("orcamentos", item.refId);
          if (orc) { orc.sync_status = "synced"; await putOne("orcamentos", orc); }
        }
        syncedCount++;
      }
    }
    notify();
    return { synced: syncedCount, pending: await contarPendentes() };
  }

  async function getStatus() {
    const online = navigator.onLine;
    const pendentes = await contarPendentes();
    const base = await lerBaseCache();
    const syncedAt = base ? base.syncedAt : null;
    const desatualizada = syncedAt ? (Date.now() - syncedAt > CACHE_ALERTA_MS) : false;
    let estado = online ? "online" : "offline";
    if (online && pendentes > 0) estado = "sync_pending";
    return { online, estado, pendentes, syncedAt, desatualizada };
  }

  function onStatusChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  async function notify() {
    const st = await getStatus();
    listeners.forEach((fn) => { try { fn(st); } catch {} });
  }

  global.addEventListener("online", () => { notify(); sincronizarPendentes(); });
  global.addEventListener("offline", () => { notify(); });

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  global.GCOffline = {
    openDB,
    salvarBaseCache,
    lerBaseCache,
    salvarOrcamento,
    salvarPremissasItem,
    registrarAuditoria,
    listarAuditoria,
    sincronizarPendentes,
    getStatus,
    onStatusChange,
    setSyncHandler: (fn) => { syncHandler = fn; }
  };
})(window);
