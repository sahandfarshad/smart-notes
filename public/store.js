// Data layer. Same UI talks to either:
//  - RemoteStore: the web panel served by your server (/api)
//  - LocalStore : the Android app (offline, IndexedDB on the phone, AI called from the phone, optional sync with the server)
import { classifyText, classifyInfoTitle, listModels, testModel, uuid, newNote, mergeNotes, decodeSyncToken, DEFAULT_PROVIDERS } from './core.js';

// ---------------------------------------------------------------- remote (web panel)
export class RemoteStore {
  constructor() { this.kind = 'remote'; this.token = localStorage.getItem('sn_token') || ''; this.onAuth = () => {}; }
  async api(path, opts = {}) {
    const res = await fetch('/api' + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}) },
      body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
    });
    if (res.status === 401) { this.onAuth(); throw new Error('auth'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }
  async login(username, password) {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error);
    this.token = d.token; localStorage.setItem('sn_token', d.token);
  }
  logout() { localStorage.removeItem('sn_token'); this.token = ''; }
  all() { return this.api('/notes'); }
  add(raw) { return this.api('/notes', { method: 'POST', body: { raw } }); }
  update(uid, patch) { return this.api('/notes/' + uid, { method: 'PUT', body: patch }); }
  reclassify(uid) { return this.api('/notes/' + uid + '/reclassify', { method: 'POST' }); }
  remove(uid) { return this.api('/notes/' + uid, { method: 'DELETE' }); }
  getSettings() { return this.api('/settings'); }
  saveSettings(s) { return this.api('/settings', { method: 'PUT', body: s }); }
  listModels(provider) { return this.api('/ai/models', { method: 'POST', body: { provider } }).then(r => r.models); }
  testModel(provider, model) { return this.api('/ai/test', { method: 'POST', body: { provider, model } }); }
  exportAll(keys) { return this.api('/export' + (keys ? '?keys=1' : '')); }
  importAll(data, mode, importAi) { return this.api('/import', { method: 'POST', body: { ...data, mode, importAi } }); }
  syncToken() { return this.api('/sync/token'); }
  // plans (v4.7, never sent to the AI)
  plans() { return this.api('/plans'); }
  savePlan(p) { return this.api('/plans/' + encodeURIComponent(p.uid), { method: 'PUT', body: p }); }
  removePlan(uid) { return this.api('/plans/' + encodeURIComponent(uid), { method: 'DELETE' }); }
  // useful info (never sent to the AI)
  infos() { return this.api('/infos'); }
  saveInfo(i) { return this.api('/infos/' + encodeURIComponent(i.uid), { method: 'PUT', body: i }); }
  removeInfo(uid) { return this.api('/infos/' + encodeURIComponent(uid), { method: 'DELETE' }); }
  classifyInfo(uid) { return this.api('/infos/' + encodeURIComponent(uid) + '/classify', { method: 'POST' }); } // server sends only the title to the AI
  suggestInfoCategory(title) { return this.api('/infos/suggest', { method: 'POST', body: { title } }).then(r => r.category); }
  // files on cards (v4.6): streamed to the server with upload progress
  uploadFile(file, onProgress) { return xhrUpload('/api/files/' + uuid() + '?name=' + encodeURIComponent(file.name) + '&type=' + encodeURIComponent(file.type || ''), this.token, file, onProgress, () => this.onAuth()); }
  async fileUrl(f, inline) { return '/api/files/' + encodeURIComponent(f.id) + '?t=' + encodeURIComponent(this.token) + (inline ? '&inline=1' : ''); }
  regenerateSyncToken() { return this.api('/sync/token/regenerate', { method: 'POST' }); }
  // public share links (v4.8)
  shares(uid) { return this.api('/shares?uid=' + encodeURIComponent(uid)); }
  createShare(b) { return this.api('/shares', { method: 'POST', body: b }); }
  revokeShare(token) { return this.api('/shares/' + encodeURIComponent(token), { method: 'DELETE' }); }
}

function xhrUpload(url, token, file, onProgress, onAuth) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('PUT', url);
    if (token) x.setRequestHeader('Authorization', 'Bearer ' + token);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 401) { onAuth?.(); return reject(new Error('auth')); }
      x.status < 300 ? resolve(d) : reject(new Error(d.error || 'آپلود ناموفق بود (' + x.status + ')')); };
    x.onerror = () => reject(new Error('اتصال قطع شد')); x.send(file);
  });
}

// server replies must be JSON; an HTML page means a wrong address or an old server version
async function readJson(r, url) {
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error('پاسخ سرور نامعتبر است (' + url + '). سرور را با smartnotes › Update به نسخه ۳ به‌روز کنید'); }
}

// ---------------------------------------------------------------- local (Android, offline)
function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('smart-notes', 3);
    r.onupgradeneeded = () => {
      const have = r.result.objectStoreNames;
      if (!have.contains('notes')) r.result.createObjectStore('notes', { keyPath: 'uid' });
      if (!have.contains('kv')) r.result.createObjectStore('kv');
      if (!have.contains('infos')) r.result.createObjectStore('infos', { keyPath: 'uid' }); // useful info: separate store, never given to the AI
      if (!have.contains('plans')) r.result.createObjectStore('plans', { keyPath: 'uid' }); // v4.7: plans and goals
    };
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
}
const tx = (db, store, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(store, mode); const out = fn(t.objectStore(store));
  t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out); t.onerror = () => reject(t.error);
});

export class LocalStore {
  constructor() { this.kind = 'local'; this.db = null; this.cache = null; }
  async init() { this.db = await idb(); this.cache = await tx(this.db, 'notes', 'readonly', s => s.getAll()); this.infoCache = await tx(this.db, 'infos', 'readonly', s => s.getAll()); this.planCache = await tx(this.db, 'plans', 'readonly', s => s.getAll()); }
  async kvGet(k, def) { const v = await tx(this.db, 'kv', 'readonly', s => s.get(k)); return v === undefined ? def : v; }
  kvSet(k, v) { return tx(this.db, 'kv', 'readwrite', s => s.put(v, k)); }
  async put(n) { n = JSON.parse(JSON.stringify(n)); await tx(this.db, 'notes', 'readwrite', s => s.put(n)); const i = this.cache.findIndex(x => x.uid === n.uid); i >= 0 ? (this.cache[i] = n) : this.cache.push(n); return n; }
  async replaceAll(list) { await tx(this.db, 'notes', 'readwrite', s => { s.clear(); list.forEach(n => s.put(n)); }); this.cache = JSON.parse(JSON.stringify(list)); }

  async all() { return this.cache.filter(n => !n.deleted); }
  async provider() {
    const st = await this.getSettings(true);
    return st.providers.find(p => p.id === st.activeProvider);
  }
  async classify(n) {
    try { Object.assign(n, await classifyText(await this.provider(), n.raw, this.cache)); }
    catch (e) { n.ai_status = navigator.onLine === false ? 'pending' : 'error'; n.ai_error = String(e.message || e); }
    n.updated_at = new Date().toISOString(); return this.put(n);
  }
  async add(raw) { const n = newNote(raw); await this.put(n); return this.classify(n); }
  async update(uid, patch) { const n = this.cache.find(x => x.uid === uid); Object.assign(n, patch, { updated_at: new Date().toISOString() }); return this.put(n); }
  async reclassify(uid) { return this.classify(this.cache.find(x => x.uid === uid)); }
  async remove(uid) { return this.update(uid, { deleted: 1 }); }
  /** classify notes saved while offline */
  async retryPending() {
    let done = 0;
    for (const n of this.cache.filter(x => !x.deleted && x.ai_status !== 'done')) { await this.classify(n); if (n.ai_status === 'done') done++; }
    return done;
  }

  // ---- plans
  async plans() { return this.planCache.filter(p => !p.deleted); }
  async putPlan(p) { p = JSON.parse(JSON.stringify(p)); await tx(this.db, 'plans', 'readwrite', s => s.put(p)); const k = this.planCache.findIndex(x => x.uid === p.uid); k >= 0 ? (this.planCache[k] = p) : this.planCache.push(p); return p; }
  async savePlan(p) { const old = this.planCache.find(x => x.uid === p.uid); const now = new Date().toISOString(); return this.putPlan({ ...(old || {}), ...p, created_at: old?.created_at || now, updated_at: now }); }
  async removePlan(uid) { const p = this.planCache.find(x => x.uid === uid); if (p) await this.savePlan({ ...p, deleted: 1 }); }
  async mergePlans(list) { for (const p of list || []) { if (!p?.uid) continue; const c = this.planCache.find(x => x.uid === p.uid); if (!c || String(p.updated_at) > String(c.updated_at)) await this.putPlan(p); } }
  // ---- useful info (separate store; classify() only ever sees this.cache = notes)
  async infos() { return this.infoCache.filter(i => !i.deleted); }
  async putInfo(i) { i = JSON.parse(JSON.stringify(i)); await tx(this.db, 'infos', 'readwrite', s => s.put(i)); const k = this.infoCache.findIndex(x => x.uid === i.uid); k >= 0 ? (this.infoCache[k] = i) : this.infoCache.push(i); return i; }
  async saveInfo(i) {
    const old = this.infoCache.find(x => x.uid === i.uid); const now = new Date().toISOString();
    return this.putInfo({ ...(old || {}), ...i, created_at: old?.created_at || now, updated_at: now });
  }
  async removeInfo(uid) { const i = this.infoCache.find(x => x.uid === uid); if (i) await this.saveInfo({ ...i, deleted: 1, image: '', images: [] }); }
  infoCategories() { return [...new Set(this.infoCache.filter(i => !i.deleted).map(i => i.category).filter(Boolean))]; }
  // only the title goes to the AI
  async suggestInfoCategory(title) { return classifyInfoTitle(await this.provider(), title, this.infoCategories()); }
  // files live on the server: the app can open them once it is connected; uploading from the app comes in the app update
  async uploadFile(file, onProgress) { // v4.7.3: straight from the phone to your server (sync key), never to the AI
    const s = await this.server(); if (!s) throw new Error('برای افزودن فایل، اول اپ را به سرور وصل کنید (تنظیمات)');
    return xhrUpload(s.url + '/api/files/' + uuid() + '?name=' + encodeURIComponent(file.name) + '&type=' + encodeURIComponent(file.type || ''), s.key, file, onProgress);
  }
  async fileUrl(f, inline) { const s = await this.server(); return s ? s.url + '/api/files/' + encodeURIComponent(f.id) + '?t=' + encodeURIComponent(s.key) + (inline ? '&inline=1' : '') : ''; }
  // public share links live on the server (v4.8): the app needs a connected server
  async srv(path, opts = {}) {
    const s = await this.server(); if (!s) throw new Error('برای لینک اشتراک، اپ باید به سرور وصل باشد (تنظیمات)');
    let r; try { r = await fetch(s.url + '/api' + path, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.key }, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
    catch { throw new Error('سرور در دسترس نیست'); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('خطای سرور ' + r.status)); return d;
  }
  async shares(uid) { return (await this.server()) ? this.srv('/shares?uid=' + encodeURIComponent(uid)) : []; }
  async createShare(b) { await this.sync().catch(() => {}); return this.srv('/shares', { method: 'POST', body: b }); } // the card must be on the server first
  revokeShare(token) { return this.srv('/shares/' + encodeURIComponent(token), { method: 'DELETE' }); }
  async classifyInfo(uid) {
    const i = this.infoCache.find(x => x.uid === uid); if (!i) throw new Error('not found');
    return this.saveInfo({ ...i, category: await this.suggestInfoCategory(i.title) });
  }
  async mergeInfos(list) { for (const i of list || []) { if (!i?.uid) continue; const c = this.infoCache.find(x => x.uid === i.uid); if (!c || String(i.updated_at) > String(c.updated_at)) await this.putInfo(i); } }

  async getAi() {
    return {
      providers: await this.kvGet('providers', [{ id: 'gemini', name: 'Gemini', kind: 'gemini', ...DEFAULT_PROVIDERS.gemini, apiKey: '' }]),
      activeProvider: await this.kvGet('activeProvider', 'gemini'),
      updated_at: await this.kvGet('aiUpdatedAt', new Date(0).toISOString()),
    };
  }
  async setAi(ai) {
    await this.kvSet('providers', (ai.providers || []).map(p => ({ id: p.id, name: p.name, kind: p.kind, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey || '' })));
    await this.kvSet('activeProvider', ai.activeProvider || '');
    await this.kvSet('aiUpdatedAt', ai.updated_at || new Date().toISOString());
  }
  async getSettings(withKeys = false) {
    const { providers, activeProvider } = await this.getAi();
    if (withKeys) return { providers, activeProvider };
    return { activeProvider, auth: false, providers: providers.map(p => ({ ...p, apiKey: '', hasKey: !!p.apiKey, apiKeyMasked: p.apiKey ? p.apiKey.slice(0, 4) + '••••' + p.apiKey.slice(-4) : '' })) };
  }
  async saveSettings(st) {
    const old = (await this.getAi()).providers;
    await this.setAi({ providers: st.providers.map(p => ({ ...p, apiKey: p.apiKey || old.find(o => o.id === p.id)?.apiKey || '' })),
      activeProvider: st.activeProvider, updated_at: new Date().toISOString() });
    return { ok: true };
  }
  async withKey(p) { const o = (await this.getAi()).providers.find(x => x.id === p.id); return { ...p, apiKey: p.apiKey || o?.apiKey || '' }; }
  async listModels(p) { return listModels(await this.withKey(p)); }
  async testModel(p, model) { return testModel(await this.withKey(p), model); }
  async exportAll(keys) {
    const ai = await this.getAi();
    if (!keys) ai.providers = ai.providers.map(p => ({ ...p, apiKey: '' }));
    return { app: 'smart-notes', version: 3, exported_at: new Date().toISOString(), notes: this.cache, ai, infos: this.infoCache, plans: this.planCache };
  }
  async importAll(data, mode, importAi) {
    const now = new Date().toISOString();
    const incoming = (data.notes || []).filter(Boolean).map(n => ({ ...n, uid: n.uid || uuid() }));
    if (mode === 'replace') {
      const keep = new Set(incoming.map(n => n.uid));
      const gone = this.cache.filter(n => !keep.has(n.uid)).map(n => ({ ...n, deleted: 1, updated_at: now }));
      await this.replaceAll([...gone, ...incoming.map(n => ({ ...n, updated_at: now }))]);
    } else await this.replaceAll(mergeNotes(this.cache, incoming));
    if (importAi && data.ai?.providers) {
      const old = (await this.getAi()).providers;
      await this.setAi({ ...data.ai, providers: data.ai.providers.map(p => ({ ...p, apiKey: p.apiKey || old.find(o => o.id === p.id)?.apiKey || '' })), updated_at: now });
    }
    if (Array.isArray(data.infos)) {
      const infos = data.infos.filter(i => i && i.uid);
      if (mode === 'replace') {
        const keep = new Set(infos.map(i => i.uid));
        for (const i of this.infoCache) if (!keep.has(i.uid) && !i.deleted) await this.putInfo({ ...i, deleted: 1, image: '', images: [], updated_at: now });
        for (const i of infos) await this.putInfo({ ...i, updated_at: now });
      } else await this.mergeInfos(infos);
    }
    if (Array.isArray(data.plans)) {
      const plans = data.plans.filter(p => p && p.uid);
      if (mode === 'replace') {
        const keep = new Set(plans.map(p => p.uid));
        for (const p of this.planCache) if (!keep.has(p.uid) && !p.deleted) await this.putPlan({ ...p, deleted: 1, updated_at: now });
        for (const p of plans) await this.putPlan({ ...p, updated_at: now });
      } else await this.mergePlans(plans);
    }
    return { imported: incoming.length };
  }

  // ---- server connection
  async server() { const s = await this.kvGet('server', null); return s && s.url && s.key ? s : null; }
  async connect(token) {
    const { url, key } = decodeSyncToken(token);
    let r;
    try { r = await fetch(url + '/api/sync', { headers: { Authorization: 'Bearer ' + key } }); } catch { throw new Error('سرور در دسترس نیست: ' + url); }
    if (r.status === 401) throw new Error('توکن پذیرفته نشد');
    if (!r.ok) throw new Error('سرور در دسترس نیست');
    const remote = await readJson(r, url);
    // first connection: AI settings come from the server, notes of both sides are merged
    if (remote.ai?.providers) await this.setAi(remote.ai);
    await this.replaceAll(mergeNotes(this.cache, remote.notes || []));
    await this.mergeInfos(remote.infos); await this.mergePlans(remote.plans);
    await this.kvSet('server', { url, key, lastSync: null });
    await this.kvSet('infoServerIndex', remote.infos ? Object.fromEntries(remote.infos.map(i => [i.uid, i.updated_at])) : {});
    return { url, ...(await this.sync()) };
  }
  async disconnect() { await this.kvSet('server', null); }
  /** two-way sync: every note by uid, newest version wins (deletes too); AI settings: newest wins */
  async sync() {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      const srv = await this.server(); if (!srv) throw new Error('به سروری وصل نیستید');
      let r;
      try {
        // useful info goes incrementally: only items the server doesn't have yet (or has older), plus an index so it sends back only what we lack
        const sIdx = await this.kvGet('infoServerIndex', {});
        const infos = this.infoCache.filter(i => !sIdx[i.uid] || String(i.updated_at) > String(sIdx[i.uid]));
        const infoIndex = Object.fromEntries(this.infoCache.map(i => [i.uid, i.updated_at]));
        r = await fetch(srv.url + '/api/sync', { method: 'POST', headers: { Authorization: 'Bearer ' + srv.key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ notes: this.cache, ai: await this.getAi(), infos, infoIndex, plans: this.planCache }) });
      } catch { throw new Error('سرور در دسترس نیست'); }
      if (r.status === 401) throw new Error('توکن باطل شده؛ توکن جدید را وارد کنید');
      if (!r.ok) throw new Error('همگام‌سازی ناموفق بود');
      const remote = await readJson(r, srv.url);
      await this.replaceAll(mergeNotes(this.cache, remote.notes || []));
      if (remote.infos) await this.mergeInfos(remote.infos);
      if (remote.plans) await this.mergePlans(remote.plans);
      if (remote.infoIndex) await this.kvSet('infoServerIndex', remote.infoIndex);
      const mine = await this.getAi();
      if (remote.ai?.providers && String(remote.ai.updated_at) > String(mine.updated_at)) await this.setAi(remote.ai);
      srv.lastSync = new Date().toISOString(); await this.kvSet('server', srv);
      return { count: this.cache.filter(n => !n.deleted).length };
    })();
    try { return await this.syncing; } finally { this.syncing = null; }
  }
}
