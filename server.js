// Smart Notes – server (web panel + API + sync for the Android app)
import express from 'express';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyText, classifyInfoTitle, newNote, mergeNotes, listModels, testModel, encodeSyncToken, UNCATEGORIZED, DEFAULT_PROVIDERS } from './public/core.js';
import { VERSION } from './public/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT_INTERNAL || process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const APP_USER = process.env.APP_USER || 'admin';
const APP_PASSWORD = process.env.APP_PASSWORD || '';
fs.mkdirSync(DATA_DIR, { recursive: true });
const FILES_DIR = path.join(DATA_DIR, 'files'); // v4.6: files attached to useful-info cards (never sent to the AI)
fs.mkdirSync(FILES_DIR, { recursive: true });
const MAX_FILE = 500 * 1024 * 1024;

// ---------------------------------------------------------------- database
const db = new Database(path.join(DATA_DIR, 'notes.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT, raw TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '${UNCATEGORIZED}', subcategory TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'note',
  fields TEXT NOT NULL DEFAULT '{}', tags TEXT NOT NULL DEFAULT '[]', event_date TEXT,
  ai_status TEXT NOT NULL DEFAULT 'pending', ai_error TEXT, deleted INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- "useful info" (v4.2): links, texts and images for everyday use. Kept in its own table and NEVER sent to the AI.
CREATE TABLE IF NOT EXISTS infos (
  uid TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '',
  ord REAL NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
-- "plans" (v4.7): today's plans and goals (1 week ... 1 year). An item goes to History once its date has passed. Never sent to the AI.
CREATE TABLE IF NOT EXISTS plans (
  uid TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'day', title TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '', time TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
`);
// migrate v1 databases
const cols = db.prepare('PRAGMA table_info(notes)').all().map(c => c.name);
if (!cols.includes('uid')) db.exec('ALTER TABLE notes ADD COLUMN uid TEXT');
if (!cols.includes('deleted')) db.exec('ALTER TABLE notes ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
if (!cols.includes('pinned')) db.exec('ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
for (const r of db.prepare('SELECT id FROM notes WHERE uid IS NULL').all()) db.prepare('UPDATE notes SET uid=? WHERE id=?').run(crypto.randomUUID(), r.id);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_uid ON notes(uid)');
// v4.5: several images per info card + a category (the AI only ever sees the card's title)
const icols = db.prepare('PRAGMA table_info(infos)').all().map(c => c.name);
if (!icols.includes('images')) { db.exec("ALTER TABLE infos ADD COLUMN images TEXT NOT NULL DEFAULT '[]'"); db.exec("UPDATE infos SET images=json_array(image) WHERE image<>''"); }
if (!icols.includes('category')) db.exec("ALTER TABLE infos ADD COLUMN category TEXT NOT NULL DEFAULT ''");
if (!icols.includes('files')) db.exec("ALTER TABLE infos ADD COLUMN files TEXT NOT NULL DEFAULT '[]'");
if (!icols.includes('pinned')) db.exec('ALTER TABLE infos ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0'); // v4.7.1: shown again at the top, stays in its category
// v4.8: public share links. One random 256-bit token = one item (a card's text, one image or one file). Nothing else is reachable.
db.exec(`CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, info_uid TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL DEFAULT '', hits INTEGER NOT NULL DEFAULT 0)`);
db.exec(`CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`);

const getSetting = (k, def) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : def; };
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v));
if (!getSetting('providers')) {
  setSetting('providers', [{ id: 'gemini', name: 'Gemini', kind: 'gemini', ...DEFAULT_PROVIDERS.gemini, apiKey: process.env.GEMINI_API_KEY || '' }]);
  setSetting('activeProvider', 'gemini');
}
if (!getSetting('aiUpdatedAt')) setSetting('aiUpdatedAt', new Date(0).toISOString());
if (!getSetting('syncKey')) setSetting('syncKey', crypto.randomBytes(24).toString('hex'));

const toRow = n => db.prepare('SELECT * FROM notes WHERE uid=?').get(n);
const parse = r => r && ({ uid: r.uid, raw: r.raw, title: r.title, summary: r.summary, category: r.category, subcategory: r.subcategory, type: r.type,
  fields: JSON.parse(r.fields || '{}'), tags: JSON.parse(r.tags || '[]'), event_date: r.event_date, ai_status: r.ai_status, ai_error: r.ai_error,
  deleted: r.deleted ? 1 : 0, pinned: r.pinned ? 1 : 0, created_at: r.created_at, updated_at: r.updated_at });
const upsert = db.prepare(`INSERT INTO notes(uid,raw,title,summary,category,subcategory,type,fields,tags,event_date,ai_status,ai_error,deleted,pinned,created_at,updated_at)
  VALUES(@uid,@raw,@title,@summary,@category,@subcategory,@type,@fields,@tags,@event_date,@ai_status,@ai_error,@deleted,@pinned,@created_at,@updated_at)
  ON CONFLICT(uid) DO UPDATE SET raw=excluded.raw,title=excluded.title,summary=excluded.summary,category=excluded.category,subcategory=excluded.subcategory,
  type=excluded.type,fields=excluded.fields,tags=excluded.tags,event_date=excluded.event_date,ai_status=excluded.ai_status,ai_error=excluded.ai_error,
  deleted=excluded.deleted,pinned=excluded.pinned,created_at=excluded.created_at,updated_at=excluded.updated_at`);
const s = v => (v == null ? '' : String(v));
function save(n) {
  upsert.run({ uid: s(n.uid) || crypto.randomUUID(), raw: s(n.raw), title: s(n.title), summary: s(n.summary), category: s(n.category) || UNCATEGORIZED,
    subcategory: s(n.subcategory), type: s(n.type) || 'note', fields: JSON.stringify(n.fields || {}), tags: JSON.stringify(n.tags || []),
    event_date: n.event_date || null, ai_status: s(n.ai_status) || 'done', ai_error: n.ai_error || null, deleted: n.deleted ? 1 : 0, pinned: n.pinned ? 1 : 0,
    created_at: s(n.created_at) || new Date().toISOString(), updated_at: s(n.updated_at) || new Date().toISOString() });
}
const allNotes = (withDeleted = false) => db.prepare(`SELECT * FROM notes ${withDeleted ? '' : 'WHERE deleted=0'} ORDER BY id DESC`).all().map(parse);
const activeProvider = () => getSetting('providers', []).find(p => p.id === getSetting('activeProvider'));
const KINDS = ['gemini', 'openai', 'anthropic'];
const cleanProvider = (p, prev) => ({ id: s(p.id) || crypto.randomUUID(), name: s(p.name) || 'AI', kind: KINDS.includes(p.kind) ? p.kind : 'openai',
  baseUrl: s(p.baseUrl), model: s(p.model), apiKey: p.apiKey ? s(p.apiKey) : (prev?.apiKey || '') });
/** AI settings incl. keys (only for the web session owner or the sync token holder) */
const getAi = () => ({ providers: getSetting('providers', []), activeProvider: getSetting('activeProvider'), updated_at: getSetting('aiUpdatedAt') });
function setAi(ai, keepOldKeys = false) {
  const old = getSetting('providers', []);
  setSetting('providers', (ai.providers || []).map(p => cleanProvider(p, keepOldKeys ? old.find(o => o.id === p.id) : null)));
  if (ai.activeProvider !== undefined) setSetting('activeProvider', s(ai.activeProvider));
  setSetting('aiUpdatedAt', s(ai.updated_at) || new Date().toISOString());
}
/** provider sent by the UI: if its key field is empty, use the saved key */
const withSavedKey = p => ({ ...cleanProvider(p || {}, getSetting('providers', []).find(o => o.id === p?.id)) });

// ---- useful info (no AI access: these functions are never used by classify())
const jsonArr = v => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const parseInfo = r => { if (!r) return r; const images = jsonArr(r.images); if (!images.length && r.image) images.push(r.image);
  return { uid: r.uid, title: r.title, text: r.text, images, image: images[0] || '', files: jsonArr(r.files), category: r.category || '', pinned: r.pinned ? 1 : 0, ord: r.ord, deleted: r.deleted ? 1 : 0, created_at: r.created_at, updated_at: r.updated_at }; };
const getInfo = uid => parseInfo(db.prepare('SELECT * FROM infos WHERE uid=?').get(uid));
const allInfos = (withDeleted = false) => db.prepare(`SELECT * FROM infos ${withDeleted ? '' : 'WHERE deleted=0'} ORDER BY ord, created_at DESC`).all().map(parseInfo);
const upsertInfo = db.prepare(`INSERT INTO infos(uid,title,text,image,images,files,category,pinned,ord,deleted,created_at,updated_at) VALUES(@uid,@title,@text,@image,@images,@files,@category,@pinned,@ord,@deleted,@created_at,@updated_at)
  ON CONFLICT(uid) DO UPDATE SET title=excluded.title,text=excluded.text,image=excluded.image,images=excluded.images,files=excluded.files,category=excluded.category,pinned=excluded.pinned,ord=excluded.ord,deleted=excluded.deleted,created_at=excluded.created_at,updated_at=excluded.updated_at`);
const IMG_OK = v => /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v);
const MAX_IMAGES = 20;
function saveInfo(i) {
  const now = new Date().toISOString();
  let images; const old = i.uid ? getInfo(i.uid) : null;
  if (Array.isArray(i.images)) images = i.images;
  else { // sent by an older app that only knows one image: keep the other images if its one image is still the first
    const one = s(i.image);
    images = old && old.images.length && (!one || old.images[0] === one) ? old.images : one ? [one] : [];
  }
  images = images.map(s).filter(IMG_OK).slice(0, MAX_IMAGES);
  // files: only metadata lives in the row; an older app that does not know "files" keeps the existing ones
  let files = Array.isArray(i.files) ? i.files : old?.files || [];
  files = files.filter(f => f && FILE_ID(f.id) && fileRow(f.id)).map(f => { const r = fileRow(f.id); return { id: r.id, name: r.name, size: r.size, type: r.type }; });
  if (i.deleted) { images = []; files = []; }
  upsertInfo.run({ uid: s(i.uid) || crypto.randomUUID(), title: s(i.title).slice(0, 300), text: s(i.text), image: images[0] || '', images: JSON.stringify(images), files: JSON.stringify(files),
    category: s(i.category).slice(0, 80), pinned: i.deleted ? 0 : ('pinned' in i ? (i.pinned ? 1 : 0) : old?.pinned ? 1 : 0), ord: Number(i.ord) || 0, deleted: i.deleted ? 1 : 0, created_at: s(i.created_at) || now, updated_at: s(i.updated_at) || now });
}
const FILE_ID = v => /^[A-Za-z0-9-]{8,64}$/.test(s(v));
const fileRow = id => db.prepare('SELECT * FROM files WHERE id=?').get(id);
/** remove files that no card uses any more (deleted card, removed from a card, or an upload whose card was never saved) */
function collectFiles(minAgeMs = 0) {
  const used = new Set(); for (const r of db.prepare('SELECT files FROM infos WHERE deleted=0').all()) for (const f of jsonArr(r.files)) used.add(f.id);
  const limit = new Date(Date.now() - minAgeMs).toISOString();
  for (const f of db.prepare('SELECT id, created_at FROM files').all()) {
    if (used.has(f.id) || f.created_at > limit) continue;
    try { fs.rmSync(path.join(FILES_DIR, f.id), { force: true }); } catch {}
    db.prepare('DELETE FROM files WHERE id=?').run(f.id);
  }
}
collectFiles(24 * 3600e3); setInterval(() => collectFiles(24 * 3600e3), 6 * 3600e3).unref();
/** keep the newer version of each incoming info; returns nothing */
// ---- plans
const PLAN_KINDS = ['day', 'week', 'month', 'month3', 'month6', 'year'];
const allPlans = (withDeleted = false) => db.prepare(`SELECT * FROM plans ${withDeleted ? '' : 'WHERE deleted=0'} ORDER BY date, time, created_at`).all();
const getPlan = uid => db.prepare('SELECT * FROM plans WHERE uid=?').get(uid);
const upsertPlan = db.prepare(`INSERT INTO plans(uid,kind,title,note,date,time,done,deleted,created_at,updated_at) VALUES(@uid,@kind,@title,@note,@date,@time,@done,@deleted,@created_at,@updated_at)
  ON CONFLICT(uid) DO UPDATE SET kind=excluded.kind,title=excluded.title,note=excluded.note,date=excluded.date,time=excluded.time,done=excluded.done,deleted=excluded.deleted,updated_at=excluded.updated_at`);
function savePlan(p) {
  const now = new Date().toISOString();
  upsertPlan.run({ uid: s(p.uid) || crypto.randomUUID(), kind: PLAN_KINDS.includes(p.kind) ? p.kind : 'day', title: s(p.title).slice(0, 500), note: s(p.note).slice(0, 20000),
    date: /^\d{4}-\d{2}-\d{2}$/.test(s(p.date)) ? s(p.date) : '', time: /^\d{2}:\d{2}$/.test(s(p.time)) ? s(p.time) : '',
    done: p.done ? 1 : 0, deleted: p.deleted ? 1 : 0, created_at: s(p.created_at) || now, updated_at: s(p.updated_at) || now });
}
const mergePlansIn = list => { for (const p of list) { if (!p || !p.uid) continue; const c = getPlan(p.uid); if (!c || s(p.updated_at) > s(c.updated_at)) savePlan(p); } };
const mergeInfosIn = list => { for (const i of list) { if (!i || !i.uid) continue; const c = db.prepare('SELECT updated_at FROM infos WHERE uid=?').get(i.uid); if (!c || s(i.updated_at) > s(c.updated_at)) saveInfo(i); } };

async function classify(uid) {
  const n = parse(toRow(uid)); if (!n) return;
  try { Object.assign(n, await classifyText(activeProvider(), n.raw, allNotes())); }
  catch (e) { n.ai_status = 'error'; n.ai_error = String(e.message || e); }
  n.updated_at = new Date().toISOString(); save(n);
}

// ---------------------------------------------------------------- app
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '100mb' }));
app.use('/api', (req, res, next) => { // CORS for the Android app
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const sessionToken = () => crypto.createHash('sha256').update(`smart-notes:${APP_USER}:${APP_PASSWORD}`).digest('hex');
const same = (a, b) => { const h = x => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
app.get('/api/info', (req, res) => res.json({ app: 'smart-notes', version: VERSION, auth: !!APP_PASSWORD }));
app.post('/api/login', (req, res) => {
  if (!APP_PASSWORD) return res.json({ token: '' });
  if (same(s(req.body?.username), APP_USER) && same(s(req.body?.password), APP_PASSWORD)) return res.json({ token: sessionToken() });
  res.status(401).json({ error: 'نام کاربری یا رمز اشتباه است' });
});
app.use('/api', (req, res, next) => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '') || (req.method === 'GET' && req.path.startsWith('/files/') ? s(req.query.t) : '');
  req.viaSync = !!t && same(t, getSetting('syncKey'));
  if (req.viaSync || !APP_PASSWORD || (t && same(t, sessionToken()))) return next();
  res.status(401).json({ error: 'auth' });
});

app.get('/api/notes', (req, res) => res.json(allNotes()));
app.post('/api/notes', async (req, res) => {
  const raw = s(req.body?.raw).trim();
  if (!raw) return res.status(400).json({ error: 'متن خالی است' });
  const n = newNote(raw); save(n); await classify(n.uid);
  res.json(parse(toRow(n.uid)));
});
app.put('/api/notes/:uid', (req, res) => {
  const n = parse(toRow(req.params.uid)); if (!n) return res.status(404).json({ error: 'not found' });
  const b = req.body || {};
  for (const k of ['raw', 'title', 'summary', 'category', 'subcategory', 'fields', 'tags', 'event_date', 'pinned']) if (b[k] !== undefined) n[k] = b[k];
  n.updated_at = new Date().toISOString(); save(n); res.json(parse(toRow(n.uid)));
});
app.post('/api/notes/:uid/reclassify', async (req, res) => { await classify(req.params.uid); res.json(parse(toRow(req.params.uid))); });
app.delete('/api/notes/:uid', (req, res) => {
  const n = parse(toRow(req.params.uid)); if (n) { n.deleted = 1; n.updated_at = new Date().toISOString(); save(n); }
  res.json({ ok: true });
});

// ---- useful info (web panel)
app.get('/api/infos', (req, res) => res.json(allInfos()));
app.put('/api/infos/:uid', (req, res) => {
  const b = req.body || {}; const old = getInfo(req.params.uid);
  if (b.image && !IMG_OK(s(b.image))) return res.status(400).json({ error: 'فرمت عکس پشتیبانی نمی‌شود' });
  saveInfo({ ...(old || {}), ...b, uid: req.params.uid, created_at: old?.created_at, updated_at: new Date().toISOString() });
  if (Array.isArray(b.files)) collectFiles(3600e3);
  res.json(getInfo(req.params.uid));
});
// AI category for a card: ONLY the title (and the existing category names) is sent, never the text or the images
app.post('/api/infos/:uid/classify', async (req, res) => {
  const i = getInfo(req.params.uid); if (!i) return res.status(404).json({ error: 'not found' });
  if (!i.title.trim()) return res.status(400).json({ error: 'کارت عنوان ندارد' });
  try {
    const cats = [...new Set(allInfos().map(x => x.category).filter(Boolean))];
    saveInfo({ ...i, category: await classifyInfoTitle(activeProvider(), i.title, cats), updated_at: new Date().toISOString() });
    res.json(getInfo(i.uid));
  } catch (e) { res.status(502).json({ error: String(e.message || e) }); }
});
app.post('/api/infos/suggest', async (req, res) => { // for a card that is not saved yet: title only
  const title = s(req.body?.title).trim(); if (!title) return res.status(400).json({ error: 'عنوان خالی است' });
  try { res.json({ category: await classifyInfoTitle(activeProvider(), title, [...new Set(allInfos().map(x => x.category).filter(Boolean))]) }); }
  catch (e) { res.status(502).json({ error: String(e.message || e) }); }
});
app.get('/api/plans', (req, res) => res.json(allPlans()));
app.put('/api/plans/:uid', (req, res) => {
  const old = getPlan(req.params.uid);
  savePlan({ ...(old || {}), ...(req.body || {}), uid: req.params.uid, created_at: old?.created_at, updated_at: new Date().toISOString() });
  res.json(getPlan(req.params.uid));
});
app.delete('/api/plans/:uid', (req, res) => {
  const p = getPlan(req.params.uid); if (p) savePlan({ ...p, deleted: 1, updated_at: new Date().toISOString() });
  res.json({ ok: true });
});
app.delete('/api/infos/:uid', (req, res) => {
  const i = getInfo(req.params.uid); if (i) { saveInfo({ ...i, deleted: 1, images: [], files: [], updated_at: new Date().toISOString() }); collectFiles(3600e3); }
  res.json({ ok: true });
});
// ---- files on cards (v4.6): any type, up to 500 MB, streamed to disk, never read by the AI
app.put('/api/files/:id', (req, res) => {
  const id = req.params.id; if (!FILE_ID(id)) return res.status(400).json({ error: 'bad id' });
  if (Number(req.headers['content-length'] || 0) > MAX_FILE) return res.status(413).json({ error: 'حداکثر حجم فایل ۵۰۰ مگابایت است' });
  const name = s(req.query.name).replace(/[\\/\0]/g, '_').slice(0, 200) || 'file', type = s(req.query.type).slice(0, 120);
  const tmp = path.join(FILES_DIR, id + '.part'); const out = fs.createWriteStream(tmp); let size = 0, failed = false;
  const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); fs.rmSync(tmp, { force: true }); if (!res.headersSent) res.status(code).json({ error: msg }); };
  req.on('data', c => { size += c.length; if (size > MAX_FILE) { fail(413, 'حداکثر حجم فایل ۵۰۰ مگابایت است'); req.destroy(); } });
  req.on('aborted', () => fail(400, 'aborted'));
  out.on('error', e => fail(500, String(e.message)));
  out.on('finish', () => {
    if (failed) return;
    fs.renameSync(tmp, path.join(FILES_DIR, id));
    db.prepare('INSERT INTO files(id,name,size,type,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,size=excluded.size,type=excluded.type')
      .run(id, name, size, type, new Date().toISOString());
    res.json({ id, name, size, type });
  });
  req.pipe(out);
});
app.get('/api/files/:id', (req, res) => {
  const f = FILE_ID(req.params.id) && fileRow(req.params.id); if (!f) return res.status(404).json({ error: 'not found' });
  sendStoredFile(res, f, !!req.query.inline);
});
// a stored file, served so that it can never run as a page on this site (sandbox + nosniff; risky types only as download)
const SAFE_INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|mp4|ogg|wav|webm))$/i;
function sendStoredFile(res, f, inline) {
  const type = SAFE_INLINE.test(f.type || '') ? f.type : 'application/octet-stream';
  res.setHeader('Content-Disposition', `${inline && type !== 'application/octet-stream' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // PDFs keep the browser's own viewer (it can't reach this page); everything else is sandboxed
  res.setHeader('Content-Security-Policy', type === 'application/pdf' ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'" : "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'");
  res.sendFile(path.join(FILES_DIR, f.id));
}

// ---- share links (v4.8): created only by the signed-in owner (or the app with the sync key)
const SHARE_TOKEN = v => /^[A-Za-z0-9_-]{43}$/.test(s(v));
const imgHash = d => crypto.createHash('sha256').update(s(d)).digest('hex').slice(0, 32);
const shareRow = t => SHARE_TOKEN(t) ? db.prepare('SELECT * FROM shares WHERE token=?').get(t) : null;
const shareOut = (r, base) => ({ token: r.token, uid: r.info_uid, kind: r.kind, ref: r.ref, label: r.label, created_at: r.created_at, expires_at: r.expires_at, hits: r.hits, url: base + '/s/' + r.token });
const baseUrl = req => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
// what a share points to right now (null when the card, the image or the file is gone)
function shareTarget(r) {
  const i = getInfo(r.info_uid); if (!i || i.deleted) return null;
  if (r.kind === 'text') return i.text ? { kind: 'text', title: i.title, text: i.text } : null;
  if (r.kind === 'image') { const d = i.images.find(x => imgHash(x) === r.ref); return d ? { kind: 'image', title: i.title, data: d } : null; }
  if (r.kind === 'file') { const f = i.files.find(x => x.id === r.ref) && fileRow(r.ref); return f ? { kind: 'file', title: i.title, file: f } : null; }
  return null;
}
const EXPIRY = { '1h': 3600e3, '1d': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, never: 0 };
app.get('/api/shares', (req, res) => {
  const uid = s(req.query.uid); const base = baseUrl(req);
  const rows = uid ? db.prepare('SELECT * FROM shares WHERE info_uid=? ORDER BY created_at DESC').all(uid) : db.prepare('SELECT * FROM shares ORDER BY created_at DESC').all();
  res.json(rows.filter(r => shareTarget(r)).map(r => shareOut(r, base)));
});
app.post('/api/shares', (req, res) => {
  const b = req.body || {}; const i = getInfo(s(b.uid)); if (!i || i.deleted) return res.status(404).json({ error: 'کارت روی سرور نیست؛ اول همگام‌سازی کنید' });
  const kind = s(b.kind); let ref = '', label = '';
  if (kind === 'text') { if (!i.text) return res.status(400).json({ error: 'کارت متن ندارد' }); label = 'متن'; }
  else if (kind === 'image') { const n = Number(b.n); const d = i.images[n]; if (!d) return res.status(404).json({ error: 'عکس پیدا نشد' }); ref = imgHash(d); label = 'عکس ' + (n + 1); }
  else if (kind === 'file') { const f = i.files.find(x => x.id === s(b.fileId)); if (!f) return res.status(404).json({ error: 'فایل پیدا نشد' }); ref = f.id; label = f.name; }
  else return res.status(400).json({ error: 'bad kind' });
  const ms = EXPIRY[s(b.expires)] ?? EXPIRY['7d'];
  const now = new Date();
  const r = { token: crypto.randomBytes(32).toString('base64url'), info_uid: i.uid, kind, ref, label: label.slice(0, 200), created_at: now.toISOString(), expires_at: ms ? new Date(now.getTime() + ms).toISOString() : '', hits: 0 };
  db.prepare('INSERT INTO shares(token,info_uid,kind,ref,label,created_at,expires_at,hits) VALUES(@token,@info_uid,@kind,@ref,@label,@created_at,@expires_at,@hits)').run(r);
  res.json(shareOut(r, baseUrl(req)));
});
app.delete('/api/shares/:token', (req, res) => { db.prepare('DELETE FROM shares WHERE token=?').run(s(req.params.token)); res.json({ ok: true }); });

// ---- sync (Android app, with the sync token): notes by uid, newest updated_at wins (deletes are tombstones), AI settings newest wins
app.get('/api/sync', (req, res) => res.json({ notes: allNotes(true), ai: getAi(), infos: allInfos(true), plans: allPlans(true), server_time: new Date().toISOString() }));
app.post('/api/sync', (req, res) => {
  const incoming = Array.isArray(req.body?.notes) ? req.body.notes.filter(n => n && n.uid) : [];
  db.transaction(() => {
    const cur = new Map(allNotes(true).map(n => [n.uid, n]));
    for (const n of incoming) { const c = cur.get(n.uid); if (!c || s(n.updated_at) > s(c.updated_at)) save(n); }
    const ai = req.body?.ai;
    if (ai && Array.isArray(ai.providers) && s(ai.updated_at) > s(getAi().updated_at)) setAi(ai);
    if (Array.isArray(req.body?.infos)) mergeInfosIn(req.body.infos);
    if (Array.isArray(req.body?.plans)) mergePlansIn(req.body.plans);
  })();
  // useful info is sent incrementally (images are big): the phone lists what it has (uid -> updated_at), we return only what is newer here
  const have = req.body?.infoIndex && typeof req.body.infoIndex === 'object' ? req.body.infoIndex : null;
  const infos = have ? allInfos(true).filter(i => !have[i.uid] || s(i.updated_at) > s(have[i.uid])) : allInfos(true);
  res.json({ notes: allNotes(true), ai: getAi(), infos, infoIndex: Object.fromEntries(allInfos(true).map(i => [i.uid, i.updated_at])), plans: allPlans(true), server_time: new Date().toISOString() });
});
app.get('/api/sync/token', (req, res) => {
  if (req.viaSync) return res.status(403).json({ error: 'forbidden' });
  const url = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  res.json({ token: encodeSyncToken(url, getSetting('syncKey')), url });
});
app.post('/api/sync/token/regenerate', (req, res) => {
  if (req.viaSync) return res.status(403).json({ error: 'forbidden' });
  setSetting('syncKey', crypto.randomBytes(24).toString('hex')); res.json({ ok: true });
});

// ---- settings
const mask = k => (k ? k.slice(0, 4) + '••••' + k.slice(-4) : '');
app.get('/api/settings', (req, res) => res.json({
  activeProvider: getSetting('activeProvider'), auth: !!APP_PASSWORD,
  providers: getSetting('providers', []).map(p => ({ ...p, apiKey: '', apiKeyMasked: mask(p.apiKey), hasKey: !!p.apiKey })),
}));
app.put('/api/settings', (req, res) => {
  const b = req.body || {};
  setAi({ providers: Array.isArray(b.providers) ? b.providers : getSetting('providers', []), activeProvider: b.activeProvider, updated_at: new Date().toISOString() }, true);
  res.json({ ok: true });
});
app.post('/api/ai/models', async (req, res) => {
  try { res.json({ models: await listModels(withSavedKey(req.body?.provider)) }); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
app.post('/api/ai/test', async (req, res) => res.json(await testModel(withSavedKey(req.body?.provider), s(req.body?.model))));

// ---- backup: notes (+ AI settings). import mode: merge (newest wins) or replace (everything else is deleted, also on synced phones)
app.get('/api/export', (req, res) => {
  const ai = getAi();
  if (req.query.keys !== '1') ai.providers = ai.providers.map(p => ({ ...p, apiKey: '' }));
  res.json({ app: 'smart-notes', version: 3, exported_at: new Date().toISOString(), notes: allNotes(true), ai, infos: allInfos(true), plans: allPlans(true) });
});
app.post('/api/import', (req, res) => {
  const b = req.body || {};
  const notes = (Array.isArray(b.notes) ? b.notes : []).filter(Boolean).map(n => ({ ...n, uid: n.uid || crypto.randomUUID() }));
  const now = new Date().toISOString();
  db.transaction(() => {
    if (b.mode === 'replace') {
      const keep = new Set(notes.map(n => n.uid));
      for (const n of allNotes(true)) if (!keep.has(n.uid) && !n.deleted) save({ ...n, deleted: 1, updated_at: now });
      notes.forEach(n => save({ ...n, updated_at: now }));
    } else mergeNotes(allNotes(true), notes).forEach(save);
    if (b.importAi && b.ai && Array.isArray(b.ai.providers)) setAi({ ...b.ai, updated_at: now }, true);
    if (Array.isArray(b.infos)) {
      const infos = b.infos.filter(i => i && i.uid);
      if (b.mode === 'replace') {
        const keep = new Set(infos.map(i => i.uid));
        for (const i of allInfos()) if (!keep.has(i.uid)) saveInfo({ ...i, deleted: 1, images: [], files: [], updated_at: now });
        infos.forEach(i => saveInfo({ ...i, updated_at: now }));
      } else mergeInfosIn(infos);
    }
    if (Array.isArray(b.plans)) {
      const plans = b.plans.filter(p => p && p.uid);
      if (b.mode === 'replace') {
        const keep = new Set(plans.map(p => p.uid));
        for (const p of allPlans()) if (!keep.has(p.uid)) savePlan({ ...p, deleted: 1, updated_at: now });
        plans.forEach(p => savePlan({ ...p, updated_at: now }));
      } else mergePlansIn(plans);
    }
  })();
  res.json({ imported: notes.length });
});

// ---- public share page (no login). Only the exact token opens its one item; wrong/expired/revoked tokens all look the same.
const badHits = new Map(); // ip -> [count, since]  (slows down guessing, although a 256-bit token can't be guessed)
setInterval(() => badHits.clear(), 3600e3).unref();
const shareEsc = v => s(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
app.get('/s/:token', (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY');
  const ip = req.ip || ''; const b = badHits.get(ip);
  if (b && b >= 30) return res.status(429).type('text/plain').send('Too many requests');
  const r = shareRow(req.params.token);
  const t = r && (!r.expires_at || r.expires_at > new Date().toISOString()) ? shareTarget(r) : null;
  if (!t) { badHits.set(ip, (b || 0) + 1); return res.status(404).type('text/plain').send('This link does not exist or has expired.'); }
  db.prepare('UPDATE shares SET hits=hits+1 WHERE token=?').run(r.token);
  const dl = req.query.dl === '1';
  if (t.kind === 'file') return sendStoredFile(res, t.file, !dl);
  if (t.kind === 'image') {
    const m = /^data:(image\/[a-z]+);base64,(.*)$/.exec(t.data); const buf = Buffer.from(m[2], 'base64');
    const ext = m[1].split('/')[1].replace('jpeg', 'jpg');
    res.setHeader('Content-Type', m[1]); res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Content-Disposition', `${dl ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent((t.title || 'image') + '.' + ext)}`);
    return res.send(buf);
  }
  if (req.query.raw === '1') { res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'"); return res.type('text/plain; charset=utf-8').send(t.text); }
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  res.type('html').send(`<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${shareEsc(t.title || 'Shared text')}</title>
<style nonce="${nonce}">body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#f1f5f9;color:#0f172a;display:flex;justify-content:center;padding:24px}
main{max-width:720px;width:100%;background:#fff;border-radius:18px;box-shadow:0 10px 30px rgba(15,23,42,.08);padding:22px}h1{font-size:1.15rem;margin:0 0 14px}
pre{white-space:pre-wrap;word-break:break-word;font:inherit;line-height:1.8;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin:0 0 14px}
button,a.b{font:inherit;border:0;border-radius:10px;padding:9px 16px;background:#2563eb;color:#fff;cursor:pointer;text-decoration:none;display:inline-block}a.b{background:#e2e8f0;color:#0f172a;margin-inline-start:8px}
@media(prefers-color-scheme:dark){body{background:#0b1220;color:#e2e8f0}main{background:#111a2e}pre{background:#0b1220;border-color:#1e293b}a.b{background:#1e293b;color:#e2e8f0}}</style></head>
<body><main><h1 dir="auto">${shareEsc(t.title || '')}</h1><pre id="t" dir="auto">${shareEsc(t.text)}</pre><button id="c" type="button">📋 کپی</button><a class="b" href="?raw=1" download="${shareEsc((t.title || 'text') + '.txt')}">⬇️ دریافت</a></main>
<script nonce="${nonce}">document.getElementById('c').onclick=async function(){try{await navigator.clipboard.writeText(document.getElementById('t').textContent);this.textContent='✅ کپی شد'}catch(e){var r=document.createRange();r.selectNodeContents(document.getElementById('t'));var s=getSelection();s.removeAllRanges();s.addRange(r)}}</script></body></html>`);
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log(`Smart Notes listening on :${PORT}`));
// v4.7.2: built-in HTTPS (certificate from certbot on the host, mounted read-only). Plain HTTP on PORT stays for the manager.
const SSL_CERT = process.env.SSL_CERT || '', SSL_KEY = process.env.SSL_KEY || '';
const SSL_PORT = Number(process.env.SSL_PORT_INTERNAL || 8443);
if (SSL_CERT && SSL_KEY) {
  const readTls = () => ({ cert: fs.readFileSync(SSL_CERT), key: fs.readFileSync(SSL_KEY) });
  try {
    const { createServer } = await import('node:https');
    const srv = createServer(readTls(), app);
    srv.listen(SSL_PORT, () => console.log(`Smart Notes HTTPS on :${SSL_PORT}`));
    let last = '';
    setInterval(() => { // pick up renewed certificates without a restart
      try { const t = readTls(); const sig = crypto.createHash('sha1').update(t.cert).digest('hex'); if (last && sig !== last) { srv.setSecureContext(t); console.log('TLS certificate reloaded'); } last = sig; } catch {}
    }, 6 * 3600e3).unref();
  } catch (e) { console.error('HTTPS disabled:', e.message); }
}
