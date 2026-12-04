// Smart Notes UI – identical on the web panel and in the Android app
import { normalize, search, highlight, byDate, byPinThenDate, DEFAULT_PROVIDERS, uuid, faDate, faNum, kindsOf, KIND_FILTERS, DATE_FILTERS, inDateRange, buildTree, buildTimeline, onThisDay, topicStats, related, noteDate } from './core.js';
import { RemoteStore, LocalStore } from './store.js';
import { VERSION } from './version.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hl = (s, q) => highlight(esc(s), q).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); };
// copy that also works on http:// (navigator.clipboard only exists on https/localhost)
async function copyText(text, el) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch {}
  const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  t.remove(); if (!ok && el) { el.focus(); el.select?.(); }
  return ok;
}
const fmtDate = s => (s ? faDate(s) : '');

const isApp = !!window.Capacitor?.isNativePlatform?.() || (location.hostname === 'localhost' && location.protocol === 'https:' && !location.port);
const store = isApp ? new LocalStore() : new RemoteStore();
let notes = [];
let page = 'home';

// ------------------------------------------------------------ data
async function reload() {
  try { notes = (await store.all()).sort(byDate); } catch (e) { if (e.message !== 'auth') toast('خطا: ' + e.message); }
  reloadInfos(); reloadPlans();
  $('#cat-list').innerHTML = [...new Set(notes.map(n => n.category))].map(c => `<option value="${esc(c)}">`).join('');
  render();
}
function render() { if (page === 'home') renderHome(); if (page === 'table') renderTable(); if (page === 'browse') renderBrowse(); if (page === 'info') renderInfos(); if (page === 'infocats') renderInfoCats(); if (page === 'plans') renderPlans(); }

// ------------------------------------------------------------ navigation
// four sections at the bottom, each with its own sub-tabs at the top (v4.7)
const GROUPS = {
  memory: [['home', '🏠 خانه'], ['browse', '🌳 درختی'], ['table', '📋 جدول']],
  useful: [['info', '📎 همه'], ['infocats', '🗂️ دسته‌ها']],
  plans: [['plans:day', '☀️ امروز'], ['plans:week', 'یک هفته'], ['plans:month', 'یک ماه'], ['plans:month3', 'سه ماه'], ['plans:month6', 'شش ماه'], ['plans:year', 'یک سال'], ['plans:history', '🕘 History']],
  settings: [],
};
const groupOf = p => Object.keys(GROUPS).find(g => g === p || GROUPS[g].some(([id]) => id === p)) || 'memory';
let planView = 'day';
function go(p) {
  if (GROUPS[p]) p = localStorage.getItem('sn_sub_' + p) || GROUPS[p][0]?.[0] || p; // a section opens on its last sub-tab
  const g = groupOf(p);
  if (p.startsWith('plans:')) { planView = p.slice(6); page = 'plans'; } else page = p;
  if (GROUPS[g].length) localStorage.setItem('sn_sub_' + g, p);
  localStorage.setItem('sn_group', g);
  $$('.page').forEach(x => x.classList.toggle('active', x.id === 'page-' + page));
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.group === g));
  $('#subtabs').innerHTML = GROUPS[g].map(([id, label]) => `<button data-sub="${id}" class="${id === p ? 'active' : ''}">${label}</button>`).join('');
  $('#subtabs').hidden = !GROUPS[g].length;
  $$('#subtabs [data-sub]').forEach(b => b.onclick = () => go(b.dataset.sub));
  if (page === 'settings') loadSettings(); else render();
  if (page === 'plans') reloadPlans();
  window.scrollTo(0, 0);
}
$$('#tabs button').forEach(b => b.onclick = () => go(b.dataset.group));

// ------------------------------------------------------------ page 1: add + instant search
function item(n, q) {
  const fields = Object.entries(n.fields || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
  const warn = n.ai_status === 'error' ? `<div class="warn">⚠️ دسته‌بندی نشد: ${esc(aiErr(n.ai_error))} <button class="retry" data-retry="${esc(n.uid)}">🔄 تلاش دوباره</button></div>`
    : n.ai_status === 'pending' ? `<div class="warn">⏳ منتظر اینترنت برای دسته‌بندی <button class="retry" data-retry="${esc(n.uid)}">🔄 تلاش دوباره</button></div>` : '';
  return `<div class="item" data-uid="${esc(n.uid)}">
    <div class="path">${hl(n.category, q)}${n.subcategory ? ' › ' + hl(n.subcategory, q) : ''} · ${esc(fmtDate(n.event_date || n.created_at))}</div>
    <div class="title">${n.pinned ? '📌 ' : ''}${hl(n.title, q)}</div>
    <div class="snip">${hl(fields || n.raw, q)}</div>
    ${q ? `<div class="tags">${(n.tags || []).map(t => `<span class="tag">${hl(t, q)}</span>`).join('')}</div>` : ''}
    ${warn}</div>`;
}
// AI errors in plain words (Google blocks Gemini for some countries, e.g. Iran IPs)
function aiErr(e) {
  e = String(e || '');
  if (/location is not supported|unsupported.*(country|region|location)|not available in your country/i.test(e)) return 'سرویس هوش مصنوعی از این کشور در دسترس نیست (محدودیت گوگل). VPN را روشن کنید و «تلاش دوباره» را بزنید.';
  return e;
}
const failedNotes = () => notes.filter(n => n.ai_status && n.ai_status !== 'done');
let retrying = false;
async function retryAi(uids) {
  if (retrying) return; retrying = true; let ok = 0;
  toast(`🤖 دسته‌بندی دوباره ${faNum(uids.length)} یادداشت…`);
  try {
    for (const uid of uids) { try { const r = await store.reclassify(uid); if (r?.ai_status === 'done') ok++; } catch (e) { if (e.message === 'auth') break; } }
    toast(ok ? `✅ ${faNum(ok)} از ${faNum(uids.length)} یادداشت دسته‌بندی شد` : '⚠️ باز هم نشد؛ اتصال یا VPN را بررسی کنید');
  } finally { retrying = false; }
  await reload(); autoSync();
}
// filters (date range + kind of information) and recent searches
const filt = { date: 'all', kinds: new Set() };
function renderFilters() {
  $('#filters').innerHTML = `<select id="f-date">${Object.entries(DATE_FILTERS).map(([k, v]) => `<option value="${k}" ${filt.date === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` +
    Object.entries(KIND_FILTERS).map(([k, v]) => `<button data-kind="${k}" class="${filt.kinds.has(k) ? 'active' : ''}">${v}</button>`).join('') +
    (filt.date !== 'all' || filt.kinds.size ? '<button data-clear>✕ حذف فیلترها</button>' : '');
  $('#f-date').onchange = e => { filt.date = e.target.value; renderFilters(); renderHome(); };
  $$('#filters [data-kind]').forEach(b => b.onclick = () => { const k = b.dataset.kind; filt.kinds.has(k) ? filt.kinds.delete(k) : filt.kinds.add(k); renderFilters(); renderHome(); });
  const c = $('#filters [data-clear]'); if (c) c.onclick = () => { filt.date = 'all'; filt.kinds.clear(); renderFilters(); renderHome(); };
}
const filtered = list => list.filter(n => inDateRange(n, filt.date) && [...filt.kinds].every(k => kindsOf(n).has(k)));
const recent = () => { try { return JSON.parse(localStorage.getItem('sn_recent') || '[]'); } catch { return []; } };
function rememberSearch(q) {
  q = q.trim(); if (q.length < 2) return;
  const r = recent().filter(x => x !== q && !q.startsWith(x)); r.unshift(q); localStorage.setItem('sn_recent', JSON.stringify(r.slice(0, 8)));
}
function renderRecent() {
  const r = recent(); const show = !$('#q1').value.trim() && r.length;
  $('#recent').innerHTML = show ? '<span class="hint" style="margin:0 2px">🕘</span>' + r.map(x => `<button data-q="${esc(x)}">${esc(x)}</button>`).join('') + '<button data-clear-recent title="پاک کردن">✕</button>' : '';
  $$('#recent [data-q]').forEach(b => b.onclick = () => { $('#q1').value = b.dataset.q; renderHome(); });
  const c = $('#recent [data-clear-recent]'); if (c) c.onclick = () => { localStorage.removeItem('sn_recent'); renderRecent(); };
}
const section = (title, list, q) => list.length ? `<div class="sec">${title}</div>` + list.map(n => item(n, q)).join('') : '';
function renderHome() {
  const q = $('#q1').value; const active = q.trim() || filt.date !== 'all' || filt.kinds.size;
  let html = '';
  if (active) {
    const res = filtered(q.trim() ? search(notes, q, 2000) : notes.slice().sort(byPinThenDate)).slice(0, 150);
    $('#count1').textContent = `${faNum(res.length)} نتیجه`;
    html = res.map(n => item(n, q)).join('');
  } else {
    const pinned = notes.filter(n => n.pinned).sort(byDate);
    const ago = onThisDay(notes);
    $('#count1').textContent = notes.length ? '' : 'هنوز چیزی ثبت نشده. اولین یادداشتت رو بنویس 👆';
    html = section('📌 سنجاق‌شده‌ها', pinned, '') + section('📆 همین روزها در سال‌های قبل', ago, '') +
      section('🕑 آخرین‌ها', notes.filter(n => !n.pinned).slice(0, 15), '');
  }
  const failed = failedNotes();
  if (failed.length && !active) html = `<div class="banner">⚠️ ${faNum(failed.length)} یادداشت دسته‌بندی نشده <button data-retry-all class="primary">🔄 تلاش دوباره همه</button></div>` + html;
  $('#results1').innerHTML = html;
  $$('#results1 .item').forEach(el => el.onclick = e => { if (e.target.tagName !== 'A' && !e.target.closest('[data-retry]')) openEditor(el.dataset.uid); });
  $$('#results1 [data-retry]').forEach(b => b.onclick = e => { e.stopPropagation(); retryAi([b.dataset.retry]); });
  const ra = $('#results1 [data-retry-all]'); if (ra) ra.onclick = () => retryAi(failedNotes().map(n => n.uid));
  renderRecent();
}
let recentT;
$('#q1').addEventListener('input', () => { renderHome(); clearTimeout(recentT); recentT = setTimeout(() => rememberSearch($('#q1').value), 1500); });
$('#q1').addEventListener('keydown', e => { if (e.key === 'Enter') rememberSearch($('#q1').value); });

// ------------------------------------------------------------ browse: tree + timeline + topic card
let view = 'tree'; const openNodes = new Set();
$$('.seg button').forEach(b => b.onclick = () => { view = b.dataset.view; $$('.seg button').forEach(x => x.classList.toggle('active', x === b)); renderBrowse(); });
$('#q3').addEventListener('input', () => renderBrowse());
function renderBrowse() {
  const q = $('#q3').value; const list = q.trim() ? search(notes, q, 5000) : notes;
  const open = k => (q.trim() || openNodes.has(k) ? 'open' : '');
  let html = '';
  if (view === 'tree') {
    const tree = buildTree(list);
    html = tree.map(c => `<details class="node" data-k="c:${esc(c.name)}" ${open('c:' + c.name)}>
      <summary><span class="nname">📁 ${hl(c.name, q)}</span><span class="ncount">${faNum(c.count)}</span><span class="nlast">${fmtDate(c.last)}</span>
        <button class="ninfo" data-topic="${esc(c.name)}" title="کارت موضوع">ℹ️</button></summary>
      ${c.subs.map(s => s.name ? `<details class="node sub" data-k="s:${esc(c.name)}/${esc(s.name)}" ${open('s:' + c.name + '/' + s.name)}>
          <summary><span class="nname">📂 ${hl(s.name, q)}</span><span class="ncount">${faNum(s.count)}</span><span class="nlast">${fmtDate(s.last)}</span>
            <button class="ninfo" data-topic="${esc(c.name)}" data-sub="${esc(s.name)}" title="کارت موضوع">ℹ️</button></summary>
          ${s.notes.map(n => leaf(n, q)).join('')}</details>` : s.notes.map(n => leaf(n, q)).join('')).join('')}
    </details>`).join('');
  } else {
    const tl = buildTimeline(list);
    html = tl.map((y, i) => `<details class="node" data-k="y:${y.year}" ${open('y:' + y.year) || (i === 0 && ![...openNodes].some(k => k.startsWith('y:')) ? 'open' : '')}>
      <summary><span class="nname">🗓️ ${faNum(y.year)}</span><span class="ncount">${faNum(y.count)}</span></summary>
      ${y.months.map(m => `<div class="month">${m.name} ${faNum(y.year)} <span class="hint">(${faNum(m.notes.length)})</span></div>${m.notes.map(n => leaf(n, q, true)).join('')}`).join('')}
    </details>`).join('');
  }
  $('#browse').innerHTML = html || '<p class="hint">چیزی پیدا نشد.</p>';
  $$('#browse details').forEach(d => d.ontoggle = () => { if (!q.trim()) d.open ? openNodes.add(d.dataset.k) : openNodes.delete(d.dataset.k); });
  $$('#browse .leaf').forEach(el => el.onclick = e => { if (e.target.tagName !== 'A') openEditor(el.dataset.uid); });
  $$('#browse [data-topic]').forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); openTopic(b.dataset.topic, b.dataset.sub); });
}
const leaf = (n, q, withPath) => `<div class="leaf" data-uid="${esc(n.uid)}"><span class="ldate">${fmtDate(noteDate(n))}</span>
  <span>${n.pinned ? '📌 ' : ''}${hl(n.title, q)}${withPath ? ` <span class="lpath">· ${esc(n.category)}${n.subcategory ? ' › ' + esc(n.subcategory) : ''}</span>` : ''}</span></div>`;

function openTopic(category, subcategory) {
  const t = topicStats(notes, category, subcategory);
  if (!subcategory && t.subs.length > 1) t.every = null; // the usual interval only makes sense for one kind of event
  const next = t.every && t.last ? new Date(Date.parse(t.last) + t.every * 864e5).toISOString().slice(0, 10) : null;
  const latest = Object.entries(t.latest);
  $('#topic-body').innerHTML = `<h3>${esc(category)}${subcategory ? ' › ' + esc(subcategory) : ''}</h3>
    <div class="stats">
      <div><b>${faNum(t.list.length)}</b><span>یادداشت</span></div>
      <div><b>${t.last ? fmtDate(t.last) : '—'}</b><span>آخرین بار${t.daysSince != null ? ` (${faNum(t.daysSince)} روز پیش)` : ''}</span></div>
      ${t.every ? `<div><b>هر ~${faNum(t.every)} روز</b><span>فاصله معمول${next ? ` · بعدی حدود ${fmtDate(next)}` : ''}</span></div>` : ''}
      <div><b>${t.first ? fmtDate(t.first) : '—'}</b><span>اولین بار</span></div>
    </div>
    ${latest.length ? `<div class="sec">آخرین مقدارها</div><table class="kv">${latest.map(([k, v]) => `<tr data-uid="${esc(v.uid)}"><th>${esc(k)}</th><td>${hl(v.value, '')}</td><td class="nowrap hint">${fmtDate(v.date)}</td></tr>`).join('')}</table>` : ''}
    ${!subcategory && t.subs.length ? `<div class="chips sub">${t.subs.map(s => `<button data-tsub="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
    <div class="sec">همه یادداشت‌ها</div>${t.list.map(n => leaf(n, '')).join('')}`;
  $$('#topic-body .leaf, #topic-body tr[data-uid]').forEach(el => el.onclick = () => { $('#topic').close(); openEditor(el.dataset.uid); });
  $$('#topic-body [data-tsub]').forEach(b => b.onclick = e => { e.preventDefault(); openTopic(category, b.dataset.tsub); });
  if (!$('#topic').open) $('#topic').showModal();
}
const grow = () => { const t = $('#raw'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px'; };
$('#raw').addEventListener('input', grow);
async function save() {
  const raw = $('#raw').value.trim(); if (!raw) return $('#raw').focus();
  const btn = $('#save'); btn.disabled = true; btn.textContent = '⏳';
  try {
    const n = await store.add(raw);
    $('#raw').value = ''; grow();
    toast(n.ai_status === 'done' ? `✅ ${n.category}${n.subcategory ? ' › ' + n.subcategory : ''}` : '✅ ذخیره شد (بدون دسته‌بندی)');
    await reload(); autoSync();
  } catch (e) { if (e.message !== 'auth') toast('خطا: ' + e.message); }
  finally { btn.disabled = false; btn.textContent = 'ثبت'; }
}
$('#save').onclick = save;
$('#raw').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); });

// ------------------------------------------------------------ useful info: everyday links, texts, images and files
// Tab "کاربردی": strictly by the time each card was added (newest first); the AI changes nothing here.
// Tab "دسته‌ها": the same cards grouped by category. Only a card's TITLE is ever sent to the AI, never its text, images or files.
let infos = [], icat = null;
const imgsOf = i => (Array.isArray(i.images) && i.images.length ? i.images : i.image ? [i.image] : []);
const filesOf = i => (Array.isArray(i.files) ? i.files : []);
async function reloadInfos() {
  try { infos = (await store.infos()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); }
  catch (e) { if (e.message !== 'auth') toast('خطا: ' + e.message); }
  if (page === 'info') renderInfos(); if (page === 'infocats') renderInfoCats();
}
const firstUrl = t => (String(t || '').match(/https?:\/\/[^\s<>"']+/) || [])[0];
const NO_CAT = '__none';
const infoCats = () => [...new Set(infos.map(i => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fa'));
const fmtSize = n => (n >= 1048576 ? faNum((n / 1048576).toFixed(n >= 104857600 ? 0 : 1)) + ' مگابایت' : faNum(Math.max(1, Math.round(n / 1024))) + ' کیلوبایت');
const matchInfo = (i, q) => q.split(' ').every(w => normalize(i.title + ' ' + i.text + ' ' + (i.category || '') + ' ' + filesOf(i).map(f => f.name).join(' ')).includes(w));
function infoCard(i, showCat) {
  const url = firstUrl(i.text), imgs = imgsOf(i), files = filesOf(i);
  const pin = files.length ? `<span class="ipin" title="${esc(files.map(f => f.name).join('، '))}">📎 ${faNum(files.length)}</span>` : '';
  const media = imgs.length
    ? `<div class="imedia" data-act="view"><img src="${esc(imgs[0])}" alt="" loading="lazy" />${imgs.length > 1 ? `<span class="icount">🖼️ ${faNum(imgs.length)}</span>` : ''}${pin}</div>`
    : i.text ? `<div class="imedia itextbox" data-act="copy" title="برای کپی بزنید"><div>${esc(i.text)}</div>${pin}</div>`
    : files.length ? `<div class="imedia ifilebox" data-act="view"><b>📄</b><div>${esc(files[0].name)}</div>${pin}</div>`
    : `<div class="imedia itextbox" data-act="edit"><div>📝</div></div>`;
  return `<div class="icard${i.pinned ? ' pinned' : ''}" data-uid="${esc(i.uid)}">
    ${media}
    <div class="ibody" data-act="${i.text ? 'copy' : 'view'}">
      <div class="ititle">${esc(i.title || (i.text ? i.text.split('\n')[0] : files[0]?.name || 'بدون عنوان'))}</div>
      <div class="imeta">${showCat && i.category ? `<span class="icat">${esc(i.category)}</span>` : ''}${imgs.length && i.text ? `<span class="itext">${esc(i.text)}</span>` : `<span class="idate">${esc(fmtDate(i.created_at))}</span>`}</div>
    </div>
    <div class="iacts">
      ${i.text ? '<button data-act="copy" class="primary" title="کپی">📋<span class="bl cl"> کپی</span></button>' : ''}
      ${url ? '<button data-act="open" title="باز کردن لینک">🔗<span class="bl"> باز</span></button>' : ''}
      ${imgs.length === 1 && !files.length ? '<button data-act="img">🖼️ کپی عکس</button>' : ''}
      ${imgs.length > 1 || files.length ? '<button data-act="view">👁️ همه</button>' : ''}
      <span class="grow"></span><button data-act="pin" class="pinbtn${i.pinned ? ' on' : ''}" title="${i.pinned ? 'برداشتن از پرکاربردها' : 'سنجاق در بالا (در دسته‌اش هم می‌ماند)'}">📌</button><button data-act="edit" title="ویرایش">✏️</button>
    </div></div>`;
}
function bindInfoCards(root) {
  root.querySelectorAll('[data-act]').forEach(el => el.onclick = async e => {
    e.stopPropagation();
    const i = infos.find(x => x.uid === el.closest('.icard').dataset.uid); if (!i) return;
    const act = el.dataset.act;
    if (act === 'copy') toast(await copyText(i.text) ? '✅ کپی شد' + (i.title ? ': ' + i.title : '') : 'کپی نشد');
    else if (act === 'open') window.open(firstUrl(i.text), '_blank', 'noopener');
    else if (act === 'view') openInfoView(i);
    else if (act === 'img') copyImage(i, imgsOf(i)[0], 0);
    else if (act === 'edit') openInfoEditor(i);
    else if (act === 'pin') {
      try { await store.saveInfo({ ...i, pinned: i.pinned ? 0 : 1 }); toast(i.pinned ? 'از پرکاربردها برداشته شد' : '📌 به پرکاربردها اضافه شد'); await reloadInfos(); autoSync(); }
      catch (err) { toast('خطا: ' + err.message); }
    }
  });
}
const EMPTY_INFO = 'چیزهایی که هر روز لازم دارید (لینک، شماره کارت، آدرس، عکس کارت ملی، فایل…) را اینجا بگذارید تا با یک لمس کپی یا باز شوند. 🔒 متن، عکس و فایل‌ها هیچ‌وقت برای هوش مصنوعی فرستاده نمی‌شوند.';
// pinned cards are shown a second time at the top; the card itself stays where it is (time order / its category)
function pinnedBlock(list) {
  const p = list.filter(i => i.pinned); if (!p.length) return '';
  return `<div class="pinned-wrap"><div class="igroup-h">📌 پرکاربردها<span class="ncount">${faNum(p.length)}</span></div><div class="infos">${p.map(i => infoCard(i, true)).join('')}</div></div>`;
}
function renderInfos() {
  const q = normalize($('#qi').value);
  const list = q ? infos.filter(i => matchInfo(i, q)) : infos;
  $('#infos').innerHTML = (list.length ? pinnedBlock(list) : '') + (list.map(i => infoCard(i, false)).join('') || `<p class="hint">${infos.length ? 'چیزی پیدا نشد.' : EMPTY_INFO}</p>`);
  bindInfoCards($('#infos'));
}
$('#qi').addEventListener('input', renderInfos);
function renderInfoCats() {
  const q = normalize($('#qc').value);
  const list = q ? infos.filter(i => matchInfo(i, q)) : infos;
  const cats = infoCats().filter(c => list.some(i => i.category === c)), none = list.filter(i => !i.category);
  if (icat && icat !== NO_CAT && !cats.includes(icat)) icat = null;
  $('#ichips').innerHTML = list.length ? `<button data-ic="" class="${!icat ? 'active' : ''}">همه (${faNum(list.length)})</button>` +
    cats.map(c => `<button data-ic="${esc(c)}" class="${icat === c ? 'active' : ''}">${esc(c)} (${faNum(list.filter(i => i.category === c).length)})</button>`).join('') +
    (none.length ? `<button data-ic="${NO_CAT}" class="${icat === NO_CAT ? 'active' : ''}">بدون دسته (${faNum(none.length)})</button>` : '') : '';
  $$('#ichips [data-ic]').forEach(b => b.onclick = () => { icat = b.dataset.ic || null; renderInfoCats(); });
  $('#icat-ai').hidden = !infos.some(i => !i.category && i.title);
  const groups = [...cats.map(c => [c, list.filter(i => i.category === c)]), ...(none.length ? [[NO_CAT, none]] : [])]
    .filter(([c]) => !icat || icat === c);
  $('#icats').innerHTML = (icat ? '' : pinnedBlock(list)) + groups.map(([c, l]) => `<div class="igroup"><div class="igroup-h">${c === NO_CAT ? 'بدون دسته' : '📁 ' + esc(c)}<span class="ncount">${faNum(l.length)}</span></div>
    <div class="infos">${l.map(i => infoCard(i, false)).join('')}</div></div>`).join('') || `<p class="hint">${infos.length ? 'چیزی پیدا نشد.' : EMPTY_INFO}</p>`;
  bindInfoCards($('#icats'));
}
$('#qc').addEventListener('input', renderInfoCats);
$('#icat-ai').onclick = e => classifyInfos(infos.filter(i => !i.category && i.title), e.currentTarget);
async function classifyInfos(list, btn) {
  if (!list.length) return;
  const label = btn?.textContent; if (btn) btn.disabled = true; let ok = 0, err = '';
  for (const i of list) {
    if (btn) btn.textContent = `🤖 ${faNum(ok + 1)} از ${faNum(list.length)}…`;
    try { await store.classifyInfo(i.uid); ok++; } catch (e) { err = e.message; break; }
  }
  if (btn) { btn.disabled = false; btn.textContent = label; }
  toast(err ? '❌ ' + aiErr(err) : `✅ ${faNum(ok)} کارت دسته‌بندی شد`);
  await reloadInfos(); autoSync();
}

// images are shrunk on the device before saving (max 1800px, JPEG) so sync stays light
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1800, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('عکس خوانده نشد')); };
    img.src = url;
  });
}
const dataUrlToBlob = async d => (await fetch(d)).blob();
async function pngBlob(d) {
  const img = new Image(); img.src = d; await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0);
  return new Promise(r => c.toBlob(r, 'image/png'));
}
const fileName = (i, n) => (i.title || 'image').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) + (n ? '-' + (n + 1) : '') + '.jpg';
async function shareImage(i, d, n) {
  if (isApp) {
    try {
      const name = 'info-' + Date.now() + '.jpg';
      const r = await native('Filesystem', 'writeFile', { path: name, data: d.split(',')[1], directory: 'CACHE' });
      await native('Share', 'share', { title: i.title || '', files: [r.uri] });
    } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('اشتراک ممکن نشد'); }
    return;
  }
  try { const f = new File([await dataUrlToBlob(d)], fileName(i, n), { type: 'image/jpeg' }); if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f], title: i.title || '' }); } catch {}
  const a = document.createElement('a'); a.href = d; a.download = fileName(i, n); a.click(); toast('⬇️ عکس دانلود شد');
}
async function copyImage(i, d, n) {
  try {
    if (navigator.clipboard?.write && window.ClipboardItem && window.isSecureContext) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(d) })]); return toast('✅ عکس کپی شد؛ هر جا خواستید Paste کنید');
    }
  } catch {}
  shareImage(i, d, n); // no image clipboard here (http or Android WebView): share sheet / download instead
}
let viewing = null;
async function openFile(f) {
  const url = await store.fileUrl(f); if (!url) return toast('برای باز کردن فایل، اپ باید به سرور وصل باشد');
  if (isApp) { window.open(url, '_system'); return; }
  const a = document.createElement('a'); a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
}
function openInfoView(i) {
  viewing = i; const imgs = imgsOf(i), files = filesOf(i);
  $('#iv-title').textContent = i.title || '';
  $('#iv-body').innerHTML = (i.text ? `<div class="ivtext" dir="auto">${esc(i.text)}</div><div class="row"><button type="button" data-iv="copytext" class="primary">📋 کپی متن</button>${firstUrl(i.text) ? '<button type="button" data-iv="open">🔗 باز کردن</button>' : ''}<button type="button" data-iv="link" data-k="text" title="لینک عمومی برای این متن">🌐 لینک</button></div>` : '') +
    (files.length ? `<div class="filelist">${files.map((f, n) => `<div class="fileitem"><span class="fi-ic">📎</span><span class="fi-name" dir="auto">${esc(f.name)}</span><span class="fi-size">${fmtSize(f.size)}</span><button type="button" data-iv="file" data-n="${n}" class="primary">⬇️ دریافت</button><button type="button" data-iv="link" data-k="file" data-n="${n}" title="لینک عمومی برای این فایل">🌐</button></div>`).join('')}</div>` : '') +
    imgs.map((d, n) => `<figure class="ivimg"><img src="${esc(d)}" alt="" /><button type="button" data-iv="rmimg" data-n="${n}" class="ivrm" title="حذف این عکس">🗑️</button><div class="row">${imgs.length > 1 ? `<span class="hint">${faNum(n + 1)} از ${faNum(imgs.length)}</span>` : ''}<button type="button" data-iv="copy" data-n="${n}">📋 کپی عکس</button><button type="button" data-iv="share" data-n="${n}">📤 اشتراک / ذخیره</button><button type="button" data-iv="link" data-k="image" data-n="${n}" title="لینک عمومی برای این عکس">🌐 لینک</button></div></figure>`).join('') +
    '<div id="iv-shares"></div>';
  loadShares(i);
  $$('#iv-body [data-iv]').forEach(b => b.onclick = async e => {
    e.preventDefault(); const n = Number(b.dataset.n || 0), act = b.dataset.iv;
    if (act === 'copytext') toast(await copyText(i.text) ? '✅ کپی شد' : 'کپی نشد');
    else if (act === 'open') window.open(firstUrl(i.text), '_blank', 'noopener');
    else if (act === 'file') openFile(files[n]);
    else if (act === 'link') openShareDialog(i, b.dataset.k, n, files[n]);
    else if (act === 'rmimg') {
      if (!confirm(`عکس ${faNum(n + 1)} حذف شود؟`)) return;
      const rest = imgs.filter((_, k) => k !== n);
      try {
        const saved = await store.saveInfo({ ...i, images: rest, image: rest[0] || '' });
        toast('🗑️ عکس حذف شد'); await reloadInfos(); autoSync();
        const fresh = infos.find(x => x.uid === i.uid) || saved || { ...i, images: rest, image: rest[0] || '' };
        const y = $('#iv-body').scrollTop; openInfoView(fresh); $('#iv-body').scrollTop = y; // stay in the viewer
      } catch (err) { toast('خطا: ' + err.message); }
    }
    else if (act === 'copy') copyImage(i, imgs[n], n); else shareImage(i, imgs[n], n);
  });
  if (!$('#info-view').open) $('#info-view').showModal();
}
// ---- public share links (v4.8): one link = one text, image or file of a card; nothing else on the server is reachable
const EXP_FA = { '1h': '۱ ساعت', '1d': '۱ روز', '7d': '۷ روز', '30d': '۳۰ روز', never: 'بدون انقضا' };
const shareLeft = s => { if (!s.expires_at) return 'بدون انقضا'; const ms = new Date(s.expires_at) - Date.now(); if (ms <= 0) return 'منقضی شده';
  const h = ms / 3600e3; return h < 24 ? `${faNum(Math.max(1, Math.round(h)))} ساعت مانده` : `${faNum(Math.round(h / 24))} روز مانده`; };
async function loadShares(i) {
  const box = $('#iv-shares'); if (!box) return; let list = [];
  try { list = await store.shares(i.uid); } catch { return; }
  if (viewing?.uid !== i.uid || !$('#iv-shares')) return;
  list = list.filter(s => !s.expires_at || new Date(s.expires_at) > Date.now());
  $('#iv-shares').innerHTML = list.length ? `<div class="shares"><div class="sh-h">🌐 لینک‌های عمومی این کارت</div>${list.map(s => `<div class="sh-item" data-t="${esc(s.token)}"><span class="sh-l" dir="auto">${esc(s.label)}</span><span class="sh-m">${shareLeft(s)} · ${faNum(s.hits)} بازدید</span><button type="button" data-sh="copy">📋</button><button type="button" data-sh="del" class="danger" title="لغو لینک">✕</button></div>`).join('')}</div>` : '';
  $$('#iv-shares [data-sh]').forEach(b => b.onclick = async e => {
    e.preventDefault(); const s = list.find(x => x.token === b.closest('.sh-item').dataset.t); if (!s) return;
    if (b.dataset.sh === 'copy') toast(await copyText(s.url) ? '✅ لینک کپی شد' : 'کپی نشد');
    else if (confirm('این لینک لغو شود؟ کسی که آن را دارد دیگر نمی‌تواند باز کند.')) { try { await store.revokeShare(s.token); toast('لینک لغو شد'); loadShares(i); } catch (err) { toast('خطا: ' + err.message); } }
  });
}
let shareReq = null;
function openShareDialog(i, kind, n, file) {
  shareReq = { uid: i.uid, kind, n, fileId: file?.id, info: i };
  $('#sh-what').textContent = kind === 'text' ? 'متن کارت «' + (i.title || '') + '»' : kind === 'image' ? `عکس ${faNum(n + 1)} از «${i.title || ''}»` : `فایل «${file?.name || ''}»`;
  $('#sh-result').hidden = true; $('#sh-make').hidden = false; $('#sh-exp').disabled = false; $('#sh-url').value = '';
  $('#share-dlg').showModal();
}
$('#sh-make').onclick = async e => {
  e.preventDefault(); if (!shareReq) return; const b = $('#sh-make'); b.disabled = true;
  try {
    const s = await store.createShare({ uid: shareReq.uid, kind: shareReq.kind, n: shareReq.n, fileId: shareReq.fileId, expires: $('#sh-exp').value });
    $('#sh-url').value = s.url; $('#sh-result').hidden = false; $('#sh-make').hidden = true; $('#sh-exp').disabled = true;
    $('#sh-note').textContent = 'هر کس این لینک را داشته باشد فقط همین مورد را می‌بیند · ' + EXP_FA[$('#sh-exp').value];
    if (await copyText(s.url)) toast('✅ لینک ساخته و کپی شد');
    if (viewing?.uid === shareReq.uid) loadShares(shareReq.info);
  } catch (err) { toast('خطا: ' + err.message); } finally { b.disabled = false; }
};
$('#sh-copy').onclick = async e => { e.preventDefault(); toast(await copyText($('#sh-url').value) ? '✅ لینک کپی شد' : 'کپی نشد'); };
$('#sh-send').onclick = async e => { e.preventDefault(); const url = $('#sh-url').value; try { if (navigator.share) await navigator.share({ url }); else toast(await copyText(url) ? '✅ لینک کپی شد' : 'کپی نشد'); } catch {} };

$('#info-view').addEventListener('close', () => {
  const a = $('#info-view').returnValue, i = viewing; viewing = null; $('#info-view').returnValue = '';
  if (i && a === 'edit') openInfoEditor(i);
});

let infoEditing = null, infoImages = [], infoFiles = [], uploads = 0;
function renderGallery() {
  $('#info-gallery').innerHTML = infoImages.map((d, n) => `<div class="gthumb"><img src="${esc(d)}" alt="" /><button type="button" data-rm="${n}" class="danger" title="حذف عکس">✕</button>${n ? `<button type="button" data-first="${n}" class="gfirst" title="عکس اول کارت">⭐</button>` : ''}</div>`).join('');
  $$('#info-gallery [data-rm]').forEach(b => b.onclick = e => { e.preventDefault(); infoImages.splice(Number(b.dataset.rm), 1); renderGallery(); });
  $$('#info-gallery [data-first]').forEach(b => b.onclick = e => { e.preventDefault(); const [d] = infoImages.splice(Number(b.dataset.first), 1); infoImages.unshift(d); renderGallery(); });
}
function renderFileList() {
  $('#info-filelist').innerHTML = infoFiles.map((f, n) => `<div class="fileitem${f.uploading ? ' up' : ''}"><span class="fi-ic">📎</span><span class="fi-name" dir="auto">${esc(f.name)}</span>
    <span class="fi-size">${f.uploading ? faNum(Math.round((f.progress || 0) * 100)) + '٪' : fmtSize(f.size)}</span>${f.uploading ? `<span class="fi-bar"><i style="width:${Math.round((f.progress || 0) * 100)}%"></i></span>` : `<button type="button" data-rmf="${n}" class="danger" title="حذف فایل">✕</button>`}</div>`).join('');
  $$('#info-filelist [data-rmf]').forEach(b => b.onclick = e => { e.preventDefault(); infoFiles.splice(Number(b.dataset.rmf), 1); renderFileList(); });
}
// existing categories as tappable chips (a datalist hides every other option once the field has a value)
function renderCatPick() {
  const f = $('#info-form'), cur = f.category.value.trim(), cats = infoCats();
  $('#info-catpick').innerHTML = cats.length ? '<span class="hint">دسته‌های موجود:</span>' + cats.map(c => `<button type="button" data-cat="${esc(c)}" class="${c === cur ? 'active' : ''}">${esc(c)}</button>`).join('')
    + (cur ? '<button type="button" data-cat="" class="clear" title="بدون دسته">✕ بدون دسته</button>' : '') : '';
  $$('#info-catpick [data-cat]').forEach(b => b.onclick = e => { e.preventDefault(); f.category.value = b.dataset.cat; renderCatPick(); });
}
$('#info-form').category.addEventListener('input', renderCatPick);
function openInfoEditor(i) {
  infoEditing = i || { uid: uuid() }; const f = $('#info-form');
  $('#info-head').textContent = i ? 'ویرایش' : 'افزودن به اطلاعات کاربردی';
  f.title.value = i?.title || ''; f.text.value = i?.text || ''; f.category.value = i?.category || (page === 'infocats' && icat && icat !== NO_CAT ? icat : '');
  $('#info-cats').innerHTML = infoCats().map(c => `<option value="${esc(c)}"></option>`).join('');
  renderCatPick();
  infoImages = i ? [...imgsOf(i)] : []; renderGallery();
  infoFiles = i ? filesOf(i).map(x => ({ ...x })) : []; renderFileList();
  $('#info-addfile-l').hidden = false; // v4.7.3: the app uploads too (needs a connected server)
  $('#info-del').hidden = !i;
  $('#info-editor').returnValue = ''; $('#info-editor').showModal();
  if (!i) setTimeout(() => f.title.focus(), 50);
}
$('#info-add').onclick = () => openInfoEditor(null);
async function takeImages(files) {
  files = [...files].filter(f => f && f.type.startsWith('image/')); if (!files.length) return false;
  for (const f of files) { try { infoImages.push(await shrinkImage(f)); } catch (e) { toast('❌ ' + e.message); } }
  if (infoImages.length > 20) { infoImages = infoImages.slice(0, 20); toast('حداکثر ۲۰ عکس در هر کارت'); }
  renderGallery(); return true;
}
$('#info-file').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; await takeImages(fs); };
const MAX_FILE = 500 * 1024 * 1024;
$('#info-addfile').onchange = async e => {
  const list = [...e.target.files]; e.target.value = '';
  for (const file of list) {
    if (file.size > MAX_FILE) { toast(`❌ «${file.name}» بزرگ‌تر از ۵۰۰ مگابایت است`); continue; }
    const item = { name: file.name, size: file.size, uploading: true, progress: 0 }; infoFiles.push(item); renderFileList(); uploads++;
    store.uploadFile(file, p => { item.progress = p; renderFileList(); })
      .then(r => Object.assign(item, r, { uploading: false }))
      .catch(err => { infoFiles.splice(infoFiles.indexOf(item), 1); toast('❌ ' + file.name + ': ' + err.message); })
      .finally(() => { uploads--; renderFileList(); });
  }
};
$('#info-editor').addEventListener('paste', async e => {
  const fs = [...(e.clipboardData?.items || [])].filter(x => x.type.startsWith('image/')).map(x => x.getAsFile());
  if (fs.length) { e.preventDefault(); await takeImages(fs); }
});
// buttons that keep the dialog open
$('#info-paste').onclick = async e => {
  e.preventDefault();
  try {
    const got = [];
    for (const it of await navigator.clipboard.read()) { const t = it.types.find(x => x.startsWith('image/')); if (t) got.push(new File([await it.getType(t)], 'p', { type: t })); }
    if (got.length) return void await takeImages(got);
    toast('عکسی در کلیپ‌بورد نیست');
  } catch { toast('اینجا چسباندن مستقیم ممکن نیست؛ «افزودن عکس» را بزنید' + (isApp ? '' : ' یا Ctrl+V')); }
};
$('#info-suggest').onclick = async e => {
  e.preventDefault(); const f = $('#info-form'), b = e.currentTarget, title = f.title.value.trim();
  if (!title) return toast('اول عنوان را بنویسید؛ فقط عنوان برای هوش مصنوعی فرستاده می‌شود');
  b.disabled = true; b.textContent = '…';
  try { f.category.value = await store.suggestInfoCategory(title); renderCatPick(); } catch (err) { toast('❌ ' + aiErr(err.message)); }
  finally { b.disabled = false; b.textContent = '🤖 پیشنهاد'; }
};
// don't close the editor while files are still uploading
$('#info-form').addEventListener('submit', e => {
  if (uploads > 0 && e.submitter?.value === 'save') { e.preventDefault(); toast('⏳ صبر کنید تا آپلود فایل‌ها تمام شود'); }
});
$('#info-editor').addEventListener('cancel', e => { if (uploads > 0) { e.preventDefault(); toast('⏳ آپلود فایل در جریان است'); } });
$('#info-editor').addEventListener('close', async () => {
  const a = $('#info-editor').returnValue, f = $('#info-form'), i = infoEditing; infoEditing = null;
  if (!i || !a || a === 'cancel') return;
  try {
    if (a === 'save') {
      const files = infoFiles.filter(x => x.id && !x.uploading).map(({ id, name, size, type }) => ({ id, name, size, type }));
      const item = { uid: i.uid, title: f.title.value.trim(), text: f.text.value.trim(), category: f.category.value.trim(), images: infoImages, image: infoImages[0] || '', files, ord: i.ord || 0 };
      if (!item.title && !item.text && !item.images.length && !files.length) return toast('چیزی برای ذخیره نیست');
      await store.saveInfo(item); toast('✅ ذخیره شد');
      if (!item.category && item.title) { await reloadInfos(); return classifyInfos([item]); } // only the title goes to the AI (for the "دسته‌ها" tab)
    } else if (a === 'delete') { if (!confirm('حذف شود؟')) return; await store.removeInfo(i.uid); toast('حذف شد'); }
    await reloadInfos(); autoSync();
  } catch (e) { toast('خطا: ' + e.message); }
});

// ------------------------------------------------------------ page 2: search + table
let cat = null, sub = null;
function renderTable() {
  const q = $('#q2').value;
  const found = q.trim() ? search(notes, q, 5000) : notes;
  const cats = {};
  for (const n of found) { (cats[n.category] ||= { c: 0, subs: {} }).c++; if (n.subcategory) cats[n.category].subs[n.subcategory] = (cats[n.category].subs[n.subcategory] || 0) + 1; }
  if (cat && !cats[cat]) { cat = null; sub = null; }
  $('#chips').innerHTML = `<button data-c="" class="${!cat ? 'active' : ''}">همه (${found.length})</button>` +
    Object.entries(cats).sort((a, b) => b[1].c - a[1].c).map(([c, v]) => `<button data-c="${esc(c)}" class="${cat === c ? 'active' : ''}">${esc(c)} (${v.c})</button>`).join('');
  const subs = cat ? Object.entries(cats[cat].subs) : [];
  $('#subchips').innerHTML = subs.length ? `<button data-s="" class="${!sub ? 'active' : ''}">همه</button>` + subs.map(([s, c]) => `<button data-s="${esc(s)}" class="${sub === s ? 'active' : ''}">${esc(s)} (${c})</button>`).join('') : '';
  $$('#chips button').forEach(b => b.onclick = () => { cat = b.dataset.c || null; sub = null; renderTable(); });
  $$('#subchips button').forEach(b => b.onclick = () => { sub = b.dataset.s || null; renderTable(); });

  const rows = found.filter(n => (!cat || n.category === cat) && (!sub || n.subcategory === sub));
  $('#count2').textContent = `${rows.length} مورد`;
  const fieldCols = cat ? [...new Set(rows.flatMap(n => Object.keys(n.fields || {})))].slice(0, 6) : [];
  const head = `<tr><th>عنوان</th>${cat ? '' : '<th>دسته</th>'}${fieldCols.length ? fieldCols.map(c => `<th>${esc(c)}</th>`).join('') : '<th>جزئیات</th>'}<th>تاریخ</th></tr>`;
  const body = rows.map(n => `<tr data-uid="${esc(n.uid)}"><td>${hl(n.title, q)}</td>
    ${cat ? '' : `<td class="nowrap">${hl(n.category, q)}${n.subcategory ? ' › ' + hl(n.subcategory, q) : ''}</td>`}
    ${fieldCols.length ? fieldCols.map(c => `<td>${hl(n.fields?.[c] ?? '', q)}</td>`).join('') : `<td>${hl(Object.entries(n.fields || {}).map(([k, v]) => k + ': ' + v).join(' · ') || n.raw, q)}</td>`}
    <td class="nowrap">${esc(fmtDate(n.event_date || n.created_at))}</td></tr>`).join('');
  $('#table').innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
  $$('#table tbody tr').forEach(tr => tr.onclick = e => { if (e.target.tagName !== 'A') openEditor(tr.dataset.uid); });
}
$('#q2').addEventListener('input', renderTable);

// ------------------------------------------------------------ editor
let editing = null;
function openEditor(uid) {
  editing = notes.find(n => n.uid === uid); if (!editing) return;
  const f = $('#edit-form');
  f.raw.value = editing.raw; f.title.value = editing.title; f.category.value = editing.category; f.subcategory.value = editing.subcategory || '';
  f.event_date.value = editing.event_date || ''; f.tags.value = (editing.tags || []).join(', ');
  f.fields.value = Object.entries(editing.fields || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  $('#pin-btn').textContent = editing.pinned ? '📌 برداشتن سنجاق' : '📌 سنجاق';
  const rel = related(notes, editing);
  $('#related').innerHTML = rel.length ? '<div class="sec">🔗 یادداشت‌های مرتبط</div>' + rel.map(n => `<button class="relbtn" value="open:${esc(n.uid)}" formnovalidate>${esc(fmtDate(noteDate(n)))} · ${esc(n.title)}</button>`).join('') : '';
  $('#editor').showModal();
}
$('#editor').addEventListener('close', async () => {
  const action = $('#editor').returnValue, f = $('#edit-form'), n = editing; editing = null;
  if (!n) return;
  try {
    if (action === 'save') {
      const fields = {}; f.fields.value.split('\n').forEach(l => { const i = l.indexOf(':'); if (i > 0) fields[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
      await store.update(n.uid, { raw: f.raw.value, title: f.title.value, category: f.category.value, subcategory: f.subcategory.value,
        event_date: f.event_date.value || null, tags: f.tags.value.split(/[,،]/).map(s => s.trim()).filter(Boolean), fields });
      toast('ذخیره شد');
    } else if (action === 'pin') {
      await store.update(n.uid, { pinned: n.pinned ? 0 : 1 }); toast(n.pinned ? 'سنجاق برداشته شد' : '📌 سنجاق شد');
    } else if (action.startsWith('open:')) {
      setTimeout(() => openEditor(action.slice(5)), 50); return;
    } else if (action === 'ai') {
      if (f.raw.value !== n.raw) await store.update(n.uid, { raw: f.raw.value });
      toast('🤖 …'); const r = await store.reclassify(n.uid); toast(r.ai_status === 'done' ? `✅ ${r.category}` : '⚠️ ' + aiErr(r.ai_error));
    } else if (action === 'copy') {
      toast(await copyText(n.raw) ? '✅ کپی شد' : 'کپی نشد');
      return;
    } else if (action === 'delete') {
      if (!confirm('حذف شود؟')) return;
      await store.remove(n.uid); toast('حذف شد');
    } else return;
    await reload(); autoSync();
  } catch (e) { toast('خطا: ' + e.message); }
});

// ------------------------------------------------------------ settings
let settings = { providers: [] };
// providerId -> { list, filter, onlyOk, tests: { model: {status, ms, error} } }; kept in localStorage so the cards stay after reopening
const modelState = (() => { try { return JSON.parse(localStorage.getItem('sn_models') || '{}'); } catch { return {}; } })();
const saveModels = () => { try { const keep = {}; for (const [k, v] of Object.entries(modelState)) if (v.list) keep[k] = { list: v.list, onlyOk: v.onlyOk, tests: Object.fromEntries(Object.entries(v.tests || {}).filter(([, t]) => t.status !== 'testing')) }; localStorage.setItem('sn_models', JSON.stringify(keep)); } catch {} };
async function loadSettings() {
  try { settings = await store.getSettings(); } catch { return; }
  renderProviders();
  // key saved but no cards yet -> fetch the list automatically
  settings.providers.filter(p => p.hasKey && !modelState[p.id]).forEach(p => fetchModels(p));
  $('#logout').hidden = !settings.auth;
  $('#version').textContent = (isApp ? 'اپ اندروید' : 'پنل وب') + ' · Smart Notes v' + VERSION;
  if (!isApp) {
    $('#server-web').hidden = false;
    fetch('/api/info').then(r => r.json()).then(i => $('#version').textContent = 'پنل وب · Smart Notes v' + i.version).catch(() => {});
    store.syncToken().then(r => $('#sync-token').value = r.token).catch(() => {});
  } else {
    $('#server-app').hidden = false;
    const srv = await store.server();
    $('#server-off').hidden = !!srv; $('#server-on').hidden = !srv;
    if (srv) { $('#server-url').textContent = srv.url; $('#last-sync').textContent = srv.lastSync ? new Date(srv.lastSync).toLocaleString('fa-IR') : '—'; }
  }
}
const KIND_LABEL = { gemini: 'Gemini', openai: 'OpenAI-compatible', anthropic: 'Anthropic-compatible' };
const msg = t => $('#settings-msg').textContent = t;
async function persist(note) {
  try { await store.saveSettings(settings); settings = await store.getSettings(); if (note) msg(note); autoSync(); return true; }
  catch (e) { msg('❌ ' + e.message); return false; }
}
function modelCards(p) {
  const st = modelState[p.id];
  if (!st) return '';
  if (st.loading) return '<p class="hint">⏳ در حال دریافت فهرست مدل‌ها…</p>';
  if (st.error) return `<p class="hint" style="color:var(--danger)">❌ ${esc(st.error)}</p>`;
  const f = (st.filter || '').toLowerCase();
  const list = st.list.filter(m => (!f || (m.id + ' ' + m.name).toLowerCase().includes(f)) && (!st.onlyOk || st.tests[m.id]?.status === 'ok'));
  const okCount = Object.values(st.tests).filter(t => t.status === 'ok').length;
  return `<div class="models-tools">
      <input type="search" data-mfilter placeholder="فیلتر مدل‌ها…" value="${esc(st.filter || '')}" dir="ltr" />
      <button data-testall>🧪 تست همه</button>
      <label class="check" style="margin:0"><input type="checkbox" data-onlyok ${st.onlyOk ? 'checked' : ''} /> فقط سالم‌ها (${okCount})</label>
    </div>
    <p class="hint">${st.list.length} مدل · روی هر کارت بزنید تا تست شود</p>
    <div class="models">${list.map(m => {
      const t = st.tests[m.id] || {}; const sel = p.model === m.id;
      const status = t.status === 'testing' ? '⏳ در حال تست…' : t.status === 'ok' ? `✅ کار می‌کند · ${(t.ms / 1000).toFixed(1)} ثانیه` : t.status === 'bad' ? '❌ ' + esc(t.error) : sel ? '⭐ انتخاب فعلی' : 'برای تست بزنید';
      return `<div class="mcard ${t.status === 'ok' ? 'ok' : t.status === 'bad' ? 'bad' : ''} ${sel ? 'selected' : ''}" data-model="${esc(m.id)}">
        <div class="mid">${esc(m.id)}</div>${m.name && m.name !== m.id ? `<div class="mname">${esc(m.name)}</div>` : ''}
        <div class="mst">${status}</div>
        ${t.status === 'ok' && !sel ? '<button class="primary" data-pick>✔ انتخاب این مدل</button>' : sel ? '<div class="mst">⭐ مدل فعال این سرویس</div>' : ''}
      </div>`;
    }).join('')}</div>`;
}
function renderProviders() {
  $('#providers').innerHTML = settings.providers.map((p, i) => `<div class="provider" data-i="${i}">
    <div class="prov-head">
      <input type="radio" name="active" value="${esc(p.id)}" ${p.id === settings.activeProvider ? 'checked' : ''} title="سرویس فعال" />
      <input data-k="name" value="${esc(p.name)}" placeholder="نام" />
      <select data-k="kind">${Object.keys(KIND_LABEL).map(k => `<option value="${k}" ${p.kind === k ? 'selected' : ''}>${KIND_LABEL[k]}</option>`).join('')}</select>
      <button data-del class="danger" title="حذف">✕</button>
    </div>
    <input data-k="apiKey" type="password" dir="ltr" autocomplete="off" placeholder="${p.hasKey ? 'کلید ذخیره شده ' + esc(p.apiKeyMasked) + ' (برای تغییر، کلید جدید بنویسید)' : 'API Key'}" value="${esc(p.apiKey || '')}" />
    <details><summary>تنظیمات پیشرفته (آدرس سرویس)</summary><input data-k="baseUrl" value="${esc(p.baseUrl)}" placeholder="Base URL" dir="ltr" /></details>
    <div class="cur-model">مدل: <b dir="ltr">${esc(p.model || 'انتخاب نشده')}</b></div>
    <div class="row" style="margin:4px 0"><button data-models class="primary">${modelState[p.id]?.list ? '🔄 به‌روزرسانی فهرست مدل‌ها' : '🔎 دریافت مدل‌ها'}</button></div>
    <div data-cards>${modelCards(p)}</div>
  </div>`).join('');
  $$('#providers .provider').forEach(el => {
    const p = settings.providers[el.dataset.i];
    el.querySelectorAll('[data-k]').forEach(inp => inp.oninput = () => {
      p[inp.dataset.k] = inp.value;
      if (inp.dataset.k === 'kind') { Object.assign(p, DEFAULT_PROVIDERS[inp.value], { model: '' }); delete modelState[p.id]; saveModels(); renderProviders(); }
    });
    el.querySelector('[name=active]').onchange = e => { settings.activeProvider = e.target.value; persist('✅ سرویس فعال تغییر کرد'); };
    el.querySelector('[data-del]').onclick = () => { if (!confirm('این سرویس حذف شود؟')) return; settings.providers.splice(+el.dataset.i, 1); persist('حذف شد').then(renderProviders); };
    el.querySelector('[data-models]').onclick = () => fetchModels(p);
    bindCards(el, p);
  });
}
function rerenderCards(p) {
  const el = $$('#providers .provider').find(x => settings.providers[x.dataset.i]?.id === p.id); if (!el) return;
  const box = el.querySelector('[data-cards]'); const f = box.querySelector('[data-mfilter]'); const focus = f && document.activeElement === f;
  box.innerHTML = modelCards(p); el.querySelector('.cur-model b').textContent = p.model || 'انتخاب نشده';
  bindCards(el, p);
  if (focus) { const nf = box.querySelector('[data-mfilter]'); nf.focus(); nf.setSelectionRange(nf.value.length, nf.value.length); }
}
function bindCards(el, p) {
  const st = modelState[p.id]; if (!st || !st.list) return;
  const f = el.querySelector('[data-mfilter]'); if (f) f.oninput = () => { st.filter = f.value; rerenderCards(p); };
  const o = el.querySelector('[data-onlyok]'); if (o) o.onchange = () => { st.onlyOk = o.checked; rerenderCards(p); saveModels(); };
  const ta = el.querySelector('[data-testall]'); if (ta) ta.onclick = () => testAll(p);
  el.querySelectorAll('.mcard').forEach(c => c.onclick = async e => {
    const id = c.dataset.model;
    if (e.target.matches('[data-pick]')) return pick(p, id);
    if (st.tests[id]?.status === 'testing') return;
    await testOne(p, id);
  });
}
async function fetchModels(p) {
  modelState[p.id] = { loading: true, tests: modelState[p.id]?.tests || {} }; rerenderCards(p);
  try {
    const list = await store.listModels({ ...p });
    modelState[p.id] = { list, tests: modelState[p.id].tests, filter: '', onlyOk: false };
    if (p.apiKey) await persist('✅ کلید ذخیره شد'); // key worked -> keep it
    if (!list.length) modelState[p.id].error = 'مدلی پیدا نشد';
  } catch (e) { modelState[p.id] = { error: e.message + (p.kind === 'gemini' && !isApp ? ' (اگر سرور در ایران است، گوگل ممکن است IP آن را مسدود کند)' : ''), tests: {} }; }
  saveModels(); renderProviders();
}
async function testOne(p, id) {
  const st = modelState[p.id]; st.tests[id] = { status: 'testing' }; rerenderCards(p);
  try { const r = await store.testModel({ ...p }, id); st.tests[id] = r.ok ? { status: 'ok', ms: r.ms } : { status: 'bad', error: r.error }; }
  catch (e) { st.tests[id] = { status: 'bad', error: e.message }; }
  rerenderCards(p); saveModels();
}
async function testAll(p) {
  const st = modelState[p.id]; const f = (st.filter || '').toLowerCase();
  const queue = st.list.filter(m => !f || (m.id + ' ' + m.name).toLowerCase().includes(f)).map(m => m.id).filter(id => st.tests[id]?.status !== 'testing');
  const worker = async () => { while (queue.length) await testOne(p, queue.shift()); };
  await Promise.all([worker(), worker(), worker()]);
  msg(`✅ تست تمام شد: ${Object.values(st.tests).filter(t => t.status === 'ok').length} مدل سالم`);
}
async function pick(p, id) {
  p.model = id; settings.activeProvider = settings.activeProvider || p.id;
  if (await persist(`✅ مدل ${id} انتخاب و ذخیره شد`)) { const keep = modelState[p.id]; settings.providers.forEach(x => { if (x.id === p.id) x.model = id; }); modelState[p.id] = keep; renderProviders(); }
}
$('#add-provider').onclick = () => { settings.providers.push({ id: uuid(), name: 'سرویس جدید', kind: 'openai', ...DEFAULT_PROVIDERS.openai, model: '', apiKey: '' }); renderProviders(); };
$('#save-settings').onclick = () => persist('✅ ذخیره شد').then(ok => ok && renderProviders());

// web: sync token
$('#copy-token').onclick = async () => {
  const b = $('#copy-token'); const ok = await copyText($('#sync-token').value, $('#sync-token'));
  b.textContent = ok ? '✅ کپی شد' : '❌ کپی نشد'; b.classList.toggle('primary', ok); toast(ok ? '✅ توکن کپی شد' : 'کپی نشد؛ توکن انتخاب شده، Ctrl+C بزنید');
  clearTimeout(b.t); b.t = setTimeout(() => { b.textContent = 'کپی'; b.classList.remove('primary'); }, 2500);
};
$('#regen-token').onclick = async () => { if (!confirm('توکن قبلی باطل شود؟ اپ‌های متصل باید دوباره وصل شوند.')) return; await store.regenerateSyncToken(); loadSettings(); toast('توکن جدید ساخته شد'); };
// app: server connection
$('#paste-clip').onclick = async () => { try { $('#paste-token').value = (await navigator.clipboard.readText()).trim(); } catch { toast('با نگه داشتن انگشت روی کادر، Paste را بزنید'); $('#paste-token').focus(); } };
$('#connect').onclick = async () => {
  const b = $('#connect'); b.disabled = true; b.textContent = '⏳';
  try { const r = await store.connect($('#paste-token').value.replace(/\s+/g, '')); toast(`✅ وصل شد · ${r.count} یادداشت`); $('#paste-token').value = ''; await reload(); loadSettings(); updateBadge(); }
  catch (e) { toast('❌ ' + e.message); } finally { b.disabled = false; b.textContent = 'اتصال'; }
};
$('#go-connect').onclick = () => { go('settings'); setTimeout(() => $('#paste-token').focus(), 300); };
$('#disconnect').onclick = async () => { if (confirm('اتصال قطع شود؟ یادداشت‌های گوشی می‌مانند.')) { await store.disconnect(); loadSettings(); updateBadge(); } };
$('#sync-now').onclick = async () => {
  const b = $('#sync-now'); b.disabled = true;
  try { const r = await store.sync(); toast(`✅ همگام شد (${r.count} یادداشت)`); await reload(); loadSettings(); updateBadge(); }
  catch (e) { toast('❌ ' + e.message); updateBadge(true); } finally { b.disabled = false; }
};
async function autoSync() {
  if (!isApp || !(await store.server())) return;
  try {
    await store.sync(); notes = (await store.all()).sort(byDate); await reloadInfos(); render(); updateBadge();
    if (page === 'settings' && !document.querySelector('#providers :focus')) { const keep = JSON.stringify(settings); const fresh = await store.getSettings(); if (JSON.stringify(fresh) !== keep && !Object.keys(modelState).length) { settings = fresh; renderProviders(); } }
  } catch { updateBadge(true); }
}
async function updateBadge(failed) {
  const b = $('#sync-badge');
  if (!isApp) { b.hidden = true; $('#connect-banner').hidden = true; return; }
  const srv = await store.server();
  $('#connect-banner').hidden = !!srv;
  b.hidden = false; b.textContent = !srv ? 'آفلاین' : failed ? '⚠️ همگام نشد' : '🟢 متصل به سرور';
}

// ------------------------------------------------------------ backup & restore
const native = (plugin, method, opts) => window.Capacitor?.Plugins?.[plugin]?.[method] ? window.Capacitor.Plugins[plugin][method](opts) : window.Capacitor.nativePromise(plugin, method, opts);
$('#export').onclick = async () => {
  const data = await store.exportAll($('#exp-keys').checked); const json = JSON.stringify(data, null, 2);
  const name = 'smart-notes-backup-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.json';
  if (isApp) {
    try {
      const r = await native('Filesystem', 'writeFile', { path: name, data: json, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
      toast('✅ در پوشه Documents ذخیره شد');
      try { await native('Share', 'share', { title: name, files: [r.uri] }); } catch {}
      return;
    } catch (e) { $('#export-fallback').hidden = false; $('#export-text').value = json; return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name; a.click();
  toast('✅ فایل پشتیبان دانلود شد');
};
$('#copy-export').onclick = async () => toast(await copyText($('#export-text').value, $('#export-text')) ? '✅ کپی شد' : 'کپی نشد؛ متن انتخاب شده، دستی کپی کنید');
$('#import').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data.notes)) throw new Error('فایل پشتیبان معتبر نیست');
    const mode = document.querySelector('[name=imp-mode]:checked').value;
    if (mode === 'replace' && !confirm(`همه یادداشت‌های فعلی پاک و ${data.notes.length} یادداشت فایل جایگزین شود؟`)) return;
    const r = await store.importAll(data, mode, $('#imp-ai').checked);
    toast(`✅ ${r.imported} یادداشت بازیابی شد`); await reload(); loadSettings(); autoSync();
  } catch (err) { toast('❌ ' + err.message); }
};
$('#logout').onclick = () => { store.logout(); location.reload(); };

// ------------------------------------------------------------ plans (v4.7): today + goals; a passed date moves an item to History
let plans = [];
const PLAN_LABEL = { day: 'برنامه‌های امروز', week: 'اهداف یک‌هفته‌ای', month: 'اهداف یک‌ماهه', month3: 'اهداف سه‌ماهه', month6: 'اهداف شش‌ماهه', year: 'اهداف یک‌ساله', history: 'History' };
const PLAN_KIND_SHORT = { day: 'امروز', week: 'یک هفته', month: 'یک ماه', month3: 'سه ماه', month6: 'شش ماه', year: 'یک سال' };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayYmd = () => ymd(new Date());
function defaultDate(kind) { // the end of the period, counted from today
  const d = new Date();
  if (kind === 'week') d.setDate(d.getDate() + 7);
  else if (kind === 'month') d.setMonth(d.getMonth() + 1);
  else if (kind === 'month3') d.setMonth(d.getMonth() + 3);
  else if (kind === 'month6') d.setMonth(d.getMonth() + 6);
  else if (kind === 'year') d.setFullYear(d.getFullYear() + 1);
  return ymd(d);
}
const WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه', 'شنبه'];
const jalaliOf = s => (s ? WEEKDAYS[new Date(s + 'T12:00').getDay()] + ' ' + faDate(s + 'T12:00:00') : '');
const daysLeft = s => Math.round((new Date(s + 'T12:00') - new Date(todayYmd() + 'T12:00')) / 864e5);
const isPast = p => p.date && p.date < todayYmd();
async function reloadPlans() {
  try { plans = await store.plans(); } catch (e) { if (e.message !== 'auth') toast('خطا: ' + e.message); }
  if (page === 'plans') renderPlans();
}
function planRow(p, showKind) {
  const left = p.date && !isPast(p) && p.kind !== 'day' ? daysLeft(p.date) : null;
  const when = [p.date ? jalaliOf(p.date) : '', p.time ? '⏰ ' + faNum(p.time) : ''].filter(Boolean).join(' · ');
  return `<div class="plan${p.done ? ' done' : ''}" data-uid="${esc(p.uid)}">
    <button class="pcheck" data-pact="done" title="انجام شد">${p.done ? '✓' : ''}</button>
    <div class="pbody" data-pact="edit">
      <div class="ptitle">${esc(p.title)}</div>
      ${p.note ? `<div class="pnote">${esc(p.note)}</div>` : ''}
      <div class="pmeta">${showKind ? `<span class="pkind">${PLAN_KIND_SHORT[p.kind] || ''}</span>` : ''}${when ? `<span>${esc(when)}</span>` : ''}${left !== null ? `<span class="pleft">${left === 0 ? 'امروز' : faNum(left) + ' روز مانده'}</span>` : ''}</div>
    </div></div>`;
}
function renderPlans() {
  const v = planView, today = todayYmd();
  $('#plan-head').textContent = PLAN_LABEL[v];
  $('#plan-quick').hidden = v === 'history';
  const q = $('#plan-quick');
  if (v !== 'history' && q.dataset.v !== v) { q.dataset.v = v; q.date.value = v === 'day' ? today : defaultDate(v); q.time.value = ''; }
  $('#plan-datehint').textContent = v === 'history' ? '' : q.date.value ? 'تاریخ: ' + jalaliOf(q.date.value) : '';
  let html = '';
  if (v === 'history') {
    const past = plans.filter(isPast).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    $('#plan-sub').textContent = past.length ? `${faNum(past.filter(p => p.done).length)} از ${faNum(past.length)} انجام شده` : '';
    const byDay = {}; past.forEach(p => (byDay[p.date] ||= []).push(p));
    html = Object.entries(byDay).map(([d, l]) => `<div class="igroup"><div class="igroup-h">${esc(jalaliOf(d))}<span class="ncount">${faNum(l.filter(p => p.done).length)}/${faNum(l.length)}</span></div><div class="plist">${l.map(p => planRow(p, true)).join('')}</div></div>`).join('')
      || '<p class="hint">هنوز چیزی در History نیست. برنامه‌هایی که تاریخشان بگذرد اینجا می‌آیند.</p>';
  } else {
    const list = plans.filter(p => p.kind === v && !isPast(p)).sort((a, b) => (a.done - b.done) || (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
    $('#plan-sub').textContent = list.length ? `${faNum(list.filter(p => p.done).length)} از ${faNum(list.length)} انجام شده` : '';
    html = list.length ? `<div class="plist">${list.map(p => planRow(p, false)).join('')}</div>`
      : `<p class="hint">${v === 'day' ? 'برای امروز برنامه‌ای ثبت نشده.' : 'هدفی در این بازه ثبت نشده.'} از کادر بالا اضافه کنید؛ وقتی تاریخش بگذرد به History می‌رود.</p>`;
  }
  $('#plans').innerHTML = html;
  $$('#plans [data-pact]').forEach(el => el.onclick = async () => {
    const p = plans.find(x => x.uid === el.closest('.plan').dataset.uid); if (!p) return;
    if (el.dataset.pact === 'done') { await store.savePlan({ ...p, done: p.done ? 0 : 1 }); await reloadPlans(); autoSync(); }
    else openPlanEditor(p);
  });
}
$('#plan-quick').date.addEventListener('input', () => { const d = $('#plan-quick').date.value; $('#plan-datehint').textContent = d ? 'تاریخ: ' + jalaliOf(d) : ''; });
$('#plan-quick').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, title = f.title.value.trim(); if (!title) return;
  const p = { uid: uuid(), kind: planView, title, note: '', date: f.date.value || (planView === 'day' ? todayYmd() : defaultDate(planView)), time: f.time.value, done: 0 };
  try { await store.savePlan(p); f.title.value = ''; f.time.value = ''; await reloadPlans(); autoSync(); if (isPast(p)) toast('تاریخش گذشته؛ به History رفت'); }
  catch (err) { toast('خطا: ' + err.message); }
});
let planEditing = null;
function openPlanEditor(p) {
  planEditing = p; const f = $('#plan-form');
  f.title.value = p.title; f.note.value = p.note || ''; f.kind.value = p.kind; f.date.value = p.date || ''; f.time.value = p.time || ''; f.done.checked = !!p.done;
  $('#plan-ejal').textContent = p.date ? jalaliOf(p.date) : '';
  $('#plan-editor').returnValue = ''; $('#plan-editor').showModal();
}
$('#plan-form').date.addEventListener('input', e => $('#plan-ejal').textContent = e.target.value ? jalaliOf(e.target.value) : '');
$('#plan-editor').addEventListener('close', async () => {
  const a = $('#plan-editor').returnValue, f = $('#plan-form'), p = planEditing; planEditing = null;
  if (!p || !a || a === 'cancel') return;
  try {
    if (a === 'save') await store.savePlan({ ...p, title: f.title.value.trim(), note: f.note.value.trim(), kind: f.kind.value, date: f.date.value, time: f.time.value, done: f.done.checked ? 1 : 0 });
    else if (a === 'delete') { if (!confirm('حذف شود؟')) return; await store.removePlan(p.uid); toast('حذف شد'); }
    await reloadPlans(); autoSync();
  } catch (e) { toast('خطا: ' + e.message); }
});
// a new day: today's plans move to History by themselves
let lastDay = todayYmd();
setInterval(() => { if (todayYmd() !== lastDay) { lastDay = todayYmd(); $('#plan-quick').dataset.v = ''; if (page === 'plans') renderPlans(); } }, 60000);

// ------------------------------------------------------------ font: system (like ChatGPT) or Vazirmatn, remembered
$$('input[name=font]').forEach(r => { r.checked = r.value === document.documentElement.dataset.font; r.onchange = () => { document.documentElement.dataset.font = r.value; localStorage.setItem('sn_font', r.value); }; });

// ------------------------------------------------------------ version + theme (last choice is remembered)
$$('.ver').forEach(e => e.textContent = 'v' + VERSION);
function setTheme(t) {
  document.documentElement.dataset.theme = t; localStorage.setItem('sn_theme', t);
  $('#theme-btn').textContent = t === 'dark' ? '☀️' : '🌙';
  document.querySelector('meta[name="theme-color"]').content = t === 'dark' ? '#0b1220' : '#f4f7fb';
}
setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
$('#theme-btn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// ------------------------------------------------------------ login (web panel): a login page alone, nothing of the app behind it
function showLogin() {
  document.body.classList.add('locked'); document.body.classList.remove('booting');
  $('#login-screen').hidden = false; $$('dialog[open]').forEach(d => d.close());
  setTimeout(() => ($('#username').value ? $('#password') : $('#username')).focus(), 50);
}
store.onAuth = showLogin;
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault(); const b = e.submitter || $('#login-form button'); b.disabled = true; $('#login-msg').textContent = '';
  try {
    await store.login($('#username').value, $('#password').value);
    $('#password').value = ''; $('#login-screen').hidden = true; document.body.classList.remove('locked');
    await reload(); updateBadge();
  } catch (err) { $('#login-msg').textContent = err.message; }
  finally { b.disabled = false; }
});

// ------------------------------------------------------------ app PIN lock (v4.9): offline, phone only.
// Stored as PBKDF2-SHA256 (random salt) in localStorage; never synced. Wrong tries => growing wait.
const PIN_ON = isApp || localStorage.getItem('sn_pin_dev') === '1';
const pinRec = () => { try { return JSON.parse(localStorage.getItem('sn_pin') || 'null'); } catch { return null; } };
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function pinHash(pin, salt) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(atob(salt), c => c.charCodeAt(0)), iterations: 150000 }, k, 256));
}
async function pinSave(pin) { const salt = b64(crypto.getRandomValues(new Uint8Array(16))); localStorage.setItem('sn_pin', JSON.stringify({ salt, hash: await pinHash(pin, salt) })); }
async function pinCheck(pin) { const r = pinRec(); return !!r && (await pinHash(pin, r.salt)) === r.hash; }
const pinWait = () => Math.max(0, Number(localStorage.getItem('sn_pin_until') || 0) - Date.now());
let pinMode = null, pinBuf = '', pinFirst = '', pinDone = null, pinTimer = null;
function pinDraw() {
  $$('#pin-dots i').forEach((d, k) => d.classList.toggle('on', k < pinBuf.length));
  const w = pinWait(); $$('#pin-pad button:not(.pin-x)').forEach(b => b.disabled = w > 0);
  if (w > 0) { $('#pin-msg').textContent = `تلاش زیاد؛ ${faNum(Math.ceil(w / 1000))} ثانیه صبر کنید`; clearTimeout(pinTimer); pinTimer = setTimeout(pinDraw, 1000); }
  else if (/صبر کنید/.test($('#pin-msg').textContent)) $('#pin-msg').textContent = '';
}
// mode: unlock | verify (before change/remove) | set
function pinOpen(mode, done) {
  pinMode = mode; pinBuf = ''; pinFirst = ''; pinDone = done;
  $('#pin-title').textContent = mode === 'set' ? 'کد جدید' : 'کد ورود';
  $('#pin-hint').textContent = mode === 'set' ? 'یک کد ۴ رقمی انتخاب کنید' : mode === 'verify' ? 'کد فعلی را وارد کنید' : 'کد ۴ رقمی را وارد کنید';
  $('#pin-cancel').style.visibility = mode === 'unlock' ? 'hidden' : 'visible';
  $('#pin-msg').textContent = ''; $$('dialog[open]').forEach(d => { if (mode === 'unlock') d.close(); });
  $('#pin-screen').hidden = false; document.body.classList.add('pinlocked'); pinDraw();
}
function pinClose() { $('#pin-screen').hidden = true; document.body.classList.remove('pinlocked'); pinMode = null; pinBuf = ''; }
function pinShake(msg) { $('#pin-msg').textContent = msg; const d = $('#pin-dots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake'); pinBuf = ''; pinDraw(); }
async function pinFull() {
  const pin = pinBuf;
  if (pinMode === 'set') {
    if (!pinFirst) { pinFirst = pin; pinBuf = ''; $('#pin-hint').textContent = 'همان کد را دوباره وارد کنید'; return pinDraw(); }
    if (pin !== pinFirst) { pinFirst = ''; $('#pin-hint').textContent = 'یک کد ۴ رقمی انتخاب کنید'; return pinShake('دو کد یکی نبود؛ دوباره'); }
    await pinSave(pin); const d = pinDone; pinClose(); toast('🔒 کد ورود تنظیم شد'); d?.(true); return;
  }
  if (await pinCheck(pin)) { localStorage.removeItem('sn_pin_fails'); localStorage.removeItem('sn_pin_until'); const d = pinDone; pinClose(); d?.(true); return; }
  const f = Number(localStorage.getItem('sn_pin_fails') || 0) + 1; localStorage.setItem('sn_pin_fails', f);
  if (f >= 5) localStorage.setItem('sn_pin_until', Date.now() + Math.min(30000 * 2 ** (f - 5), 3600e3)); // 30s, 1m, 2m … max 1h
  pinShake('کد اشتباه است');
}
function pinKey(k) {
  if (!pinMode) return;
  if (k === 'cancel') { if (pinMode !== 'unlock') { const d = pinDone; pinClose(); d?.(false); } return; }
  if (k === 'del') { pinBuf = pinBuf.slice(0, -1); return pinDraw(); }
  if (pinWait() > 0 || pinBuf.length >= 4 || !/^\d$/.test(k)) return;
  pinBuf += k; pinDraw(); if (pinBuf.length === 4) setTimeout(pinFull, 120);
}
$$('#pin-pad button').forEach(b => b.onclick = e => { e.preventDefault(); pinKey(b.dataset.k || b.textContent.trim()); });
document.addEventListener('keydown', e => { if (!pinMode) return; if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === 'Backspace') pinKey('del'); else if (e.key === 'Escape') pinKey('cancel'); });
const pinLock = () => { if (PIN_ON && pinRec() && pinMode !== 'unlock') pinOpen('unlock'); };
let pinHiddenAt = 0;
if (PIN_ON) document.addEventListener('visibilitychange', () => {
  if (!pinRec()) return;
  const after = Number(localStorage.getItem('sn_pin_after') ?? 60);
  if (document.hidden) { pinHiddenAt = Date.now(); if (after === 0) pinLock(); }
  else if (pinHiddenAt && Date.now() - pinHiddenAt >= after * 1000) pinLock();
});
function pinSettings() {
  if (!PIN_ON) return; $('#pin-settings').hidden = false; const on = !!pinRec();
  $('#pin-state').textContent = on ? '✅ قفل فعال است' : 'قفل خاموش است';
  $('#pin-set').hidden = on; $('#pin-change').hidden = !on; $('#pin-remove').hidden = !on; $('#pin-after-row').hidden = !on;
  $('#pin-after').value = localStorage.getItem('sn_pin_after') ?? '60';
}
$('#pin-after').onchange = () => { localStorage.setItem('sn_pin_after', $('#pin-after').value); toast('ذخیره شد'); };
$('#pin-set').onclick = e => { e.preventDefault(); pinOpen('set', () => { go('settings'); pinSettings(); }); };
$('#pin-change').onclick = e => { e.preventDefault(); pinOpen('verify', ok => ok ? pinOpen('set', () => pinSettings()) : null); };
$('#pin-remove').onclick = e => { e.preventDefault(); pinOpen('verify', ok => { if (!ok) return; ['sn_pin', 'sn_pin_fails', 'sn_pin_until'].forEach(k => localStorage.removeItem(k)); toast('🔓 کد ورود حذف شد'); pinSettings(); }); };
pinSettings();

// ------------------------------------------------------------ boot
(async () => {
  if (isApp) {
    await store.init();
    window.addEventListener('online', async () => { const n = await store.retryPending(); if (n) { toast(`🤖 ${n} یادداشت دسته‌بندی شد`); reload(); } autoSync(); });
  } else {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
    // signed out: show only the login page, don't even draw the app behind it
    const info = await fetch('/api/info').then(r => r.json()).catch(() => ({}));
    if (info.auth && !store.token) showLogin();
  }
  pinLock(); // phone: PIN first (offline)
  renderFilters(); go(localStorage.getItem('sn_group') || 'memory');
  if (!document.body.classList.contains('locked')) { await reload(); updateBadge(); }
  document.body.classList.remove('booting');
  if (isApp) { autoSync(); store.retryPending().then(n => n && reload()); }
  const locked = () => document.body.classList.contains('locked');
  document.addEventListener('visibilitychange', () => { if (document.hidden || locked()) return; isApp ? autoSync() : reload(); });
  setInterval(() => { if (document.hidden || locked() || $('#editor').open || $('#info-editor').open || $('#plan-editor').open) return; isApp ? autoSync() : reload(); }, isApp ? 60000 : 30000);
})();
