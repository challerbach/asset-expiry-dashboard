/*
 * Asset Expiry dashboard extension.
 * Reads assets through /api/assets, classifies them by the mapped expiry field and offers
 * a staged take-down: unpublish, choose a replacement, swap references (stage 3, not built yet).
 */
{
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = (d) => `${fmtDate(d)}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
};

/* Configuration: mapping per hub. Installation parameters win, then local settings, then defaults. */
const cfg = Object.assign({ schema: 'hbrightsv1', field: '07rightsexpiry', soon: 7, upcoming: 30 }, store.get('expiryCfg', {}));
const qs = new URLSearchParams(location.search);
let key = qs.get('key') || '';
let hubId = qs.get('hub') || '';
let mediaEndpoint = qs.get('endpoint') || '';
let assetTypes = (qs.get('types') || 'IMAGE,VIDEO').split(',');
let sdk = null; // Dynamic Content extension SDK when embedded
let rows = [], loadedAt = null, metaIssue = null, tab = 'action', zone = null, q = '', openId = null, busy = false;
const replacements = store.get('expiryReplacements', {});
const usage = {}; // assetId -> { loading, error, items, sel: Set, results: {}, busy }
const log = [];

/* Classification (same rules as lib/expiry.mjs) */
function parseExpiry(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') { const d = new Date(raw); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  const s = String(raw).trim(); let m;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) return new Date(+m[1], m[2] - 1, +m[3]);
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) return new Date(+m[3], m[2] - 1, +m[1]);
  return null;
}
function classify(a) {
  if (a.metadataError) return { zone: 'unclear', days: null, date: null };
  if (!a.hasSchema) return { zone: 'noschema', days: null, date: null };
  const date = parseExpiry(a.expiryRaw);
  if (!date) return { zone: a.expiryRaw == null || a.expiryRaw === '' ? 'empty' : 'unclear', days: null, date: null };
  const t = new Date();
  const days = Math.round((date - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
  const zone = days < 0 ? 'red' : days <= cfg.soon ? 'orange' : days <= cfg.upcoming ? 'yellow' : 'green';
  return { zone, days, date };
}
const CARE = ['unclear', 'empty', 'noschema'];
const ZONE = {
  red: { label: 'Expired', cls: 'z-red', col: 'var(--z-red)' },
  orange: { label: () => `Within ${cfg.soon} days`, cls: 'z-orange', col: 'var(--z-orange)' },
  yellow: { label: () => `Within ${cfg.upcoming} days`, cls: 'z-yellow', col: 'var(--z-yellow)' },
  green: { label: 'Valid', cls: 'z-green', col: 'var(--z-green)' },
  care: { label: 'Needs metadata', cls: 'z-grey', col: 'var(--z-grey)' },
  unclear: { label: 'Not readable', cls: 'z-grey', col: 'var(--z-grey)' },
  empty: { label: 'No date', cls: 'z-grey', col: 'var(--z-grey)' },
  noschema: { label: 'No rights schema', cls: 'z-grey', col: 'var(--z-grey)' }
};
const zLabel = (z) => { const l = ZONE[z].label; return typeof l === 'function' ? l() : l; };
const inZone = (v, z) => (z === 'care' ? CARE.includes(v.zone) : v.zone === z);
const views = () => rows.map((a) => ({ a, ...classify(a) }));

const TABS = [
  { id: 'action', label: 'Action needed', test: (v) => (v.zone === 'red' && v.a.published) || v.zone === 'orange' },
  { id: 'dated', label: 'All with expiry date', test: (v) => !!v.date },
  { id: 'care', label: 'Needs metadata', test: (v) => CARE.includes(v.zone) }
];

function nextStep(v) {
  if (replacements[v.a.assetId]) return { text: 'Replacement chosen', cls: 'chip' };
  if (v.zone === 'red' && v.a.published) return { text: 'Unpublish', cls: 'chip chip--alert' };
  if (v.zone === 'red') return { text: 'Offline, replace', cls: 'chip' };
  if (v.zone === 'orange') return { text: 'Prepare replacement', cls: 'chip' };
  if (CARE.includes(v.zone)) return { text: 'Add expiry date', cls: 'chip' };
  return { text: '', cls: '' };
}
/* Preview: Dynamic Media for published assets (sharp, any size), DAM thumbnail as fallback. */
const DM = 'https://cdn.media.amplience.net';
const isVideo = (a) => a.type === 'VIDEO' || /^video\//.test(a.mimeType || '');
const dmBase = (a) => `${DM}/${isVideo(a) ? 'v' : 'i'}/${encodeURIComponent(mediaEndpoint)}/${encodeURIComponent(a.name)}`;
// Images: resized through Dynamic Media. Videos: the poster frame Dynamic Media generated.
const dmUrl = (a, w) => {
  if (!mediaEndpoint || !a.published) return '';
  if (isVideo(a)) return `${dmBase(a)}/thumbs/${a.thumbFile ? encodeURIComponent(a.thumbFile) : 'frame_0000'}`;
  return `${dmBase(a)}?w=${w}&fmt=auto&qlt=80`;
};
function thumb(a, cls, w = 120) {
  const src = dmUrl(a, w) || a.thumbUrl;
  if (!src) return `<span class="${cls} noimg"></span>`;
  const fb = a.thumbUrl && src !== a.thumbUrl ? ` data-fallback="${esc(a.thumbUrl)}"` : '';
  const img = `<img class="${cls}" src="${esc(src)}"${fb} alt="" loading="lazy">`;
  return isVideo(a) ? `<span class="vid">${img}<span class="vid__play" aria-label="Video">▶</span></span>` : img;
}

async function api(path, opt = {}) {
  const r = await fetch(path, { ...opt, headers: { 'Content-Type': 'application/json', ...(key ? { 'x-extension-key': key } : {}), ...(hubId ? { 'x-hub-id': hubId } : {}), ...(opt.headers || {}) } });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function load(fresh) {
  if (busy) return;
  busy = true; $('refBtn').disabled = true;
  try {
    const d = await api(`/api/assets?schema=${encodeURIComponent(cfg.schema)}&field=${encodeURIComponent(cfg.field)}&types=${encodeURIComponent(assetTypes.join(','))}${fresh ? '&fresh=1' : ''}`);
    rows = d.assets; loadedAt = new Date(d.loadedAt);
    metaIssue = d.metadataErrors ? `Metadata could not be read for ${d.metadataErrors} of ${d.total} assets (${d.metadataErrorSample}). They are listed under Needs metadata.` : null;
    const kinds = (d.types || assetTypes).map((t) => ({ IMAGE: 'images', VIDEO: 'videos', SET: 'sets', SPIN: 'spins', DOCUMENT: 'documents', TEXT: 'text files' }[t] || t.toLowerCase()));
    const label = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0];
    $('meta').textContent = `${d.total} ${label} · as of ${fmtTime(loadedAt)}`;
    render();
  } catch (e) {
    $('banner').innerHTML = `<div class="banner banner--error"><b>Assets could not be loaded.</b> ${esc(e.message)}</div>`;
    $('rows').innerHTML = '<tr><td colspan="6" class="empty">No data loaded.</td></tr>'; $('meta').textContent = 'Not loaded';
  } finally { busy = false; $('refBtn').disabled = false; }
}

function render() {
  const all = views();
  const n = (z) => all.filter((v) => inZone(v, z)).length;
  const live = all.filter((v) => v.zone === 'red' && v.a.published).length;

  $('banner').innerHTML = !loadedAt ? '' : live
    ? `<div class="banner banner--warn"><b>${live} expired ${live === 1 ? 'asset is' : 'assets are'} still published.</b> Unpublish or replace ${live === 1 ? 'it' : 'them'} first. ${n('orange')} more expire within ${cfg.soon} days.</div>`
    : `<div class="banner banner--info">No expired asset is published. ${n('orange')} expire within ${cfg.soon} days.</div>`;
  if (metaIssue) $('banner').innerHTML += `<div class="banner banner--error">${esc(metaIssue)}</div>`;

  const hint = { red: `${live} still published`, orange: 'Prepare replacements', yellow: 'Plan ahead', green: `Beyond ${cfg.upcoming} days`, care: 'No readable expiry date' };
  $('stats').innerHTML = ['red', 'orange', 'yellow', 'green', 'care'].map((z) => `
    <button class="stat" type="button" data-zone="${z}" aria-pressed="${zone === z}">
      <span class="stat__label"><span class="dot" style="background:${ZONE[z].col}"></span>${esc(zLabel(z))}</span>
      <span class="stat__value">${n(z)}</span><span class="stat__hint">${esc(hint[z])}</span></button>`).join('');

  $('tabs').innerHTML = TABS.map((t) => `<button class="tab" type="button" role="tab" data-tab="${t.id}" aria-selected="${tab === t.id && !zone}">${t.label} <span class="tab__count">(${all.filter(t.test).length})</span></button>`).join('')
    + (zone ? `<button class="tab" type="button" role="tab" aria-selected="true" data-zone="${zone}">${esc(zLabel(zone))} ✕</button>` : '');

  const test = zone ? (v) => inZone(v, zone) : TABS.find((t) => t.id === tab).test;
  const list = all.filter((v) => test(v) && (!q || v.a.name.toLowerCase().includes(q)))
    .sort((x, y) => (x.days ?? 1e9) - (y.days ?? 1e9) || x.a.name.localeCompare(y.a.name));

  $('rows').innerHTML = !loadedAt ? '<tr><td colspan="6" class="empty">Loading assets…</td></tr>' : list.length ? list.map((v) => {
    const s = nextStep(v);
    return `<tr class="row--click" data-id="${esc(v.a.assetId)}" tabindex="0">
      <td><div class="asset">${thumb(v.a, 'thumb', 96)}<span class="asset__name">${esc(v.a.name)}</span>${isVideo(v.a) ? ' <span class="chip">Video</span>' : ''}</div></td>
      <td class="num">${v.date ? fmtDate(v.date) : `<span class="muted">${esc(v.a.expiryRaw || '–')}</span>`}</td>
      <td class="num">${v.days ?? ''}</td>
      <td><span class="badge ${ZONE[v.zone].cls}">${esc(zLabel(v.zone))}</span></td>
      <td class="hide-sm"><span class="chip ${v.a.published ? 'chip--live' : 'chip--off'}">${v.a.published ? 'Published' : 'Not published'}</span></td>
      <td class="hide-sm">${s.text ? `<span class="${s.cls}">${s.text}</span>` : ''}</td></tr>`;
  }).join('') : `<tr><td colspan="6" class="empty">No assets in this view.</td></tr>`;

  draw();
  if (openId) openDrawer(openId);
}

/* Timeline: one square per asset, stacked per day */
const svg = $('strip');
function draw() {
  const W = svg.clientWidth, H = svg.clientHeight;
  if (!W) return;
  const dated = views().filter((v) => v.date);
  const lo = -30, hi = 90, ml = 4, mr = 4, mt = 18, mb = 24;
  const cw = (W - ml - mr) / (hi - lo + 1);
  const x = (d) => ml + (Math.max(lo, Math.min(hi, d)) - lo) * cw;
  const sq = Math.max(3, Math.min(12, cw - 1));
  let out = '';
  for (const [a, b, z] of [[lo, -1, 'red'], [0, cfg.soon, 'orange'], [cfg.soon + 1, cfg.upcoming, 'yellow'], [cfg.upcoming + 1, hi, 'green']]) {
    if (b >= a) out += `<rect x="${x(a)}" y="${mt}" width="${x(b) + cw - x(a)}" height="${H - mt - mb}" fill="${ZONE[z].col}" opacity=".07"/>`;
  }
  const stack = {};
  for (const v of dated) {
    const d = Math.max(lo, Math.min(hi, v.days));
    stack[d] = (stack[d] || 0) + 1;
    out += `<rect x="${x(d) + (cw - sq) / 2}" y="${H - mb - stack[d] * (sq + 2)}" width="${sq}" height="${sq}" rx="2" fill="${ZONE[v.zone].col}" ${v.a.published ? '' : 'fill-opacity=".35"'} data-id="${esc(v.a.assetId)}" style="cursor:pointer"><title>${esc(v.a.name)}: ${v.days} days${v.a.published ? '' : ', not published'}</title></rect>`;
  }
  const tx = x(0) + cw / 2;
  out += `<line x1="${tx}" x2="${tx}" y1="${mt - 8}" y2="${H - mb}" stroke="var(--ocean)" stroke-width="1.5"/><text x="${tx + 5}" y="${mt - 2}" style="fill:var(--ocean);font-weight:600">Today</text>`;
  const step = W < 520 ? 30 : 15;
  for (let d = lo; d <= hi; d += step) {
    if (!d) continue;
    const anchor = d === lo ? 'start' : d + step > hi ? 'end' : 'middle';
    const tx2 = anchor === 'start' ? x(d) : anchor === 'end' ? x(d) + cw : x(d) + cw / 2;
    out += `<text x="${tx2}" y="${H - 6}" text-anchor="${anchor}">${d > 0 ? '+' : ''}${d}</text>`;
  }
  svg.innerHTML = out;
}
const resizeObserver = new ResizeObserver(draw);
resizeObserver.observe(svg);

function openDrawer(id) {
  const a = rows.find((r) => r.assetId === id);
  if (!a) return;
  openId = id;
  const v = { a, ...classify(a) };
  const rep = replacements[id] && rows.find((r) => r.assetId === replacements[id]);
  const when = v.days == null ? '' : v.days < 0 ? `, ${-v.days} days ago` : v.days === 0 ? ', today' : `, in ${v.days} days`;
  $('drawer').innerHTML = `
    <div class="drawer__head"><div><span class="badge ${ZONE[v.zone].cls}">${esc(zLabel(v.zone))}${when}</span><h2 class="drawer__title" id="drTitle">${esc(a.name)}</h2></div>
      <button class="x" type="button" data-act="close" aria-label="Close">×</button></div>
    <div class="drawer__body">
      <button class="preview-btn" type="button" data-act="zoom" title="Show full size">${thumb(a, 'preview', 900)}</button>
      <dl class="kv">
        <dt>Expires</dt><dd>${v.date ? fmtDate(v.date) : esc(a.expiryRaw || 'Not maintained')}</dd>
        <dt>Published</dt><dd>${a.published ? 'Yes' : 'No'}</dd>
        <dt>Asset ID</dt><dd><code>${esc(a.assetId)}</code></dd>
      </dl>
      <div class="step"><h3 class="step__title"><span class="step__num">1</span>Unpublish</h3>
        ${a.published ? `<p>Removes the asset from delivery. Takes effect once the CDN cache expires.</p><button class="btn btn--danger btn--sm" type="button" data-act="unpub">Unpublish asset</button>` : `<p class="done">Not published</p>`}</div>
      <div class="step"><h3 class="step__title"><span class="step__num">2</span>Choose replacement</h3>
        ${rep ? `<div class="swap"><figure>${thumb(a, 'swap__img', 400)}<figcaption>Expiring</figcaption></figure><span class="swap__arrow" aria-hidden="true">→</span><figure>${thumb(rep, 'swap__img', 400)}<figcaption>${esc(rep.name)}</figcaption></figure></div><button class="btn btn--ghost btn--sm" type="button" data-act="pick">Choose another</button>` : `<p>Pick a valid, published asset from this hub.</p><button class="btn btn--primary btn--sm" type="button" data-act="pick">Choose replacement</button>`}</div>
      <div class="step"><h3 class="step__title"><span class="step__num">3</span>Swap references</h3>${usageHtml(a, rep)}</div>
    </div>`;
  $('drawer').hidden = false; $('scrim').hidden = false;
  if (!usage[id]) loadUsages(a);
}

const STATUS = { LATEST: ['Published', 'chip--live'], EARLY: ['Unpublished changes', 'chip--alert'], NONE: ['Never published', 'chip--off'], UNPUBLISHED: ['Unpublished', 'chip--off'] };

async function loadUsages(a) {
  const u = (usage[a.assetId] = { loading: true, items: [], sel: new Set(), results: {} });
  try {
    const d = await api(`/api/usages?assetId=${encodeURIComponent(a.assetId)}&name=${encodeURIComponent(a.name)}`);
    u.items = d.items; d.items.forEach((i) => u.sel.add(i.id));
  } catch (e) { u.error = e.message; }
  u.loading = false;
  if (openId === a.assetId) openDrawer(a.assetId);
}

function usageHtml(a, rep) {
  const u = usage[a.assetId];
  if (!u || u.loading) return '<p>Looking for content items that use this asset…</p>';
  if (u.error) return `<div class="banner banner--error">Usage could not be loaded: ${esc(u.error)}</div>`;
  if (!u.items.length) return '<p>No active content item in this hub references this asset through Content Hub.</p>';
  const rows = u.items.map((i) => {
    const r = u.results[i.id];
    const [st, stCls] = STATUS[i.publishingStatus] || [i.publishingStatus || 'Unknown', 'chip--off'];
    const kinds = Object.entries(i.refs.reduce((m, x) => { const k = x.kind === 'image-link' ? 'Amplience link' : 'Dynamic Media URL'; m[k] = (m[k] || 0) + 1; return m; }, {}))
      .map(([k, c]) => `<span class="chip">${esc(k)}${c > 1 ? ` ×${c}` : ''}</span>`).join(' ');
    let res = '';
    if (r?.error) res = `<div class="small t-error" style="color:var(--error)">${esc(r.error)}</div>`;
    else if (r?.published) res = `<div class="small done">Swapped and published</div>`;
    else if (r) res = `<div class="small"><span class="done">Saved as version ${r.version}.</span> ${r.publishable ? `<button class="btn btn--primary btn--sm" type="button" data-act="publishItem" data-item="${esc(i.id)}">Publish</button>` : `<span class="muted">${esc(r.note || '')}</span>`}</div>`;
    return `<label class="usage">
      <input type="checkbox" data-usage="${esc(i.id)}" ${u.sel.has(i.id) ? 'checked' : ''} ${r && !r.error ? 'disabled' : ''}>
      <span class="usage__body"><span class="usage__label">${esc(i.label)}${sdk?.applicationNavigator ? ` <button class="link-btn" type="button" data-act="openItem" data-item="${esc(i.id)}">Open</button>` : ''}</span>
        <span class="usage__meta"><span class="chip">${esc((i.schema || '').split('/').pop())}</span> <span class="chip ${stCls}">${st}</span> ${kinds}</span>${res}</span></label>`;
  }).join('');
  const pending = u.items.filter((i) => u.sel.has(i.id) && !(u.results[i.id] && !u.results[i.id].error));
  const toPublish = u.items.filter((i) => u.results[i.id]?.publishable && !u.results[i.id]?.published);
  return `<p>${u.items.length} content ${u.items.length === 1 ? 'item uses' : 'items use'} this asset.${rep ? ` References will point to <b>${esc(rep.name)}</b>.` : ''}</p>
    <div class="usages">${rows}</div>
    <div class="usage-actions">
      ${rep ? `<button class="btn btn--primary btn--sm" type="button" data-act="swap" ${pending.length && !u.busy ? '' : 'disabled'}>${u.busy ? 'Working…' : `Swap in ${pending.length} selected`}</button>` : '<span class="small muted">Choose a replacement first (step 2).</span>'}
      ${toPublish.length > 1 ? `<button class="btn btn--ghost btn--sm" type="button" data-act="publishAll">Publish all ${toPublish.length}</button>` : ''}
    </div>
    <p class="small muted" style="margin-top:8px">Swapping saves a new version. Items are only published when you click Publish; items with other unpublished changes are left for review in Dynamic Content.</p>`;
}

async function swapSelected(a) {
  const u = usage[a.assetId];
  const rep = rows.find((r) => r.assetId === replacements[a.assetId]);
  if (!u || !rep) return;
  u.busy = true; openDrawer(a.assetId);
  for (const i of u.items.filter((x) => u.sel.has(x.id) && !(u.results[x.id] && !u.results[x.id].error))) {
    try {
      u.results[i.id] = await api('/api/swap', { method: 'POST', body: JSON.stringify({ itemId: i.id, expectedVersion: i.version, from: { assetId: a.assetId, name: a.name }, to: { assetId: rep.assetId, name: rep.name } }) });
      note(`${i.label}: references swapped (version ${u.results[i.id].version})`);
    } catch (e) { u.results[i.id] = { error: e.message }; note(`${i.label}: swap failed`); }
    openDrawer(a.assetId);
  }
  u.busy = false; openDrawer(a.assetId);
}

async function publishOne(a, itemId) {
  const u = usage[a.assetId]; const i = u.items.find((x) => x.id === itemId);
  try { await api('/api/publish', { method: 'POST', body: JSON.stringify({ itemId }) }); u.results[itemId].published = true; note(`${i.label} published`); }
  catch (e) { u.results[itemId].error = `Publish failed: ${e.message}`; }
  openDrawer(a.assetId);
}

function closeDrawer() { $('drawer').hidden = true; $('scrim').hidden = true; openId = null; }

function dialog(title, body, actions) {
  $('dlg').innerHTML = `<div class="dlg__head"><h2 class="dlg__title">${title}</h2></div><div class="dlg__body">${body}</div><div class="dlg__actions">${actions}</div>`;
  $('dlgWrap').hidden = false;
  $('dlg').querySelector('input,button')?.focus();
}
const closeDialog = () => { $('dlgWrap').hidden = true; };
function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { e.hidden = true; }, 3200); }
function note(t) {
  const n = new Date();
  log.unshift(`${pad(n.getHours())}:${pad(n.getMinutes())} ${t}`);
  $('log').innerHTML = log.map((l) => `<li>${esc(l)}</li>`).join('');
  toast(t);
}

function settings() {
  dialog('Settings for this hub', `
    <div class="field"><label class="field__label" for="cs">Metadata schema</label><input class="input" id="cs" value="${esc(cfg.schema)}"></div>
    <div class="field"><label class="field__label" for="cf">Expiry date field</label><input class="input" id="cf" value="${esc(cfg.field)}"></div>
    <div class="row2">
      <div class="field"><label class="field__label" for="c1">Expiring soon (days)</label><input class="input" id="c1" type="number" min="1" max="60" value="${cfg.soon}"></div>
      <div class="field"><label class="field__label" for="c2">Upcoming (days)</label><input class="input" id="c2" type="number" min="2" max="180" value="${cfg.upcoming}"></div>
    </div>
    <p class="small muted">A later version suggests date fields from the hub's schemas automatically.</p>`,
  `<button class="btn btn--ghost" type="button" data-act="cancel">Cancel</button><button class="btn btn--primary" type="button" data-act="save">Save</button>`);
}
/* Rights check for a replacement: valid (green), published and the same media type. */
function replacementProblem(cand, cur) {
  if (!cand) return 'This asset is not in the dashboard (wrong type or not active).';
  if (cand.assetId === cur.assetId) return 'That is the asset being replaced.';
  if (isVideo(cand) !== isVideo(cur)) return `Choose ${isVideo(cur) ? 'a video' : 'an image'}, like the asset being replaced.`;
  const v = classify(cand);
  if (v.zone !== 'green') return v.zone === 'noschema' || v.zone === 'empty' || v.zone === 'unclear'
    ? 'It has no readable usage rights date, so it cannot be used as a replacement.'
    : `Its own usage rights ${v.zone === 'red' ? 'have expired' : `expire in ${v.days} days`}.`;
  if (!cand.published) return 'It is not published, so it would not be delivered.';
  return null;
}

function setReplacement(cand) {
  replacements[openId] = cand.assetId; store.set('expiryReplacements', replacements);
  note(`Replacement chosen for ${rows.find((r) => r.assetId === openId).name}: ${cand.name}`);
  render();
}

/* Opens the native Amplience media browser through the extension connection. Officially the SDK offers
   it to field and editor extensions only, so the dialog keeps a way back to the built-in list. */
async function nativePicker() {
  const cur = rows.find((r) => r.assetId === openId);
  dialog('Choose replacement', `<p>The Amplience asset browser is opening. Pick a valid, published ${isVideo(cur) ? 'video' : 'image'}.</p>
    <p class="small muted">If nothing opens, use the list of valid assets instead.</p>`,
    `<button class="btn btn--ghost" type="button" data-act="listPicker">Use the list instead</button><button class="btn btn--ghost" type="button" data-act="cancel">Cancel</button>`);
  let link;
  try { link = await sdk.connection.request(isVideo(cur) ? 'media-video-get' : 'media-image-get', null, { timeout: false }); }
  catch { return; } // closed without choosing, or not supported: the dialog stays with its fallback
  if ($('dlgWrap').hidden) return; // the user moved on
  const chosen = Array.isArray(link) ? link[0] : link;
  const cand = rows.find((r) => r.assetId === chosen?.id) || null;
  const problem = replacementProblem(cand, cur);
  if (problem) {
    dialog('Replacement not allowed', `<p><b>${esc(chosen?.name || 'This asset')}</b> cannot replace ${esc(cur.name)}.</p><p>${esc(problem)}</p>`,
      `<button class="btn btn--ghost" type="button" data-act="listPicker">Use the list instead</button><button class="btn btn--primary" type="button" data-act="pick">Choose again</button>`);
    return;
  }
  closeDialog(); setReplacement(cand);
}

/* The classic Dynamic Content app (app.amplience.net) opens the media browser for dashboards; the new
   UI (nextgen.amplience.net) does not, so there the built-in list opens straight away. */
const hostApp = () => { try { return new URL(sdk?.locationHref || document.referrer || '').host; } catch { return ''; } };
const nativeBrowserAvailable = () => !!sdk?.connection && !/^nextgen\./i.test(hostApp());

function picker() {
  if (nativeBrowserAvailable()) { nativePicker(); return; }
  listPicker();
}

function listPicker(filter = '') {
  const cur = rows.find((r) => r.assetId === openId);
  const ok = views().filter((v) => v.zone === 'green' && v.a.published && v.a.assetId !== openId && isVideo(v.a) === isVideo(cur))
    .sort((x, y) => x.a.name.localeCompare(y.a.name));
  const f = filter.toLowerCase();
  const shown = ok.filter((v) => !f || v.a.name.toLowerCase().includes(f));
  dialog('Choose replacement', `<p class="small muted">Valid, published ${isVideo(cur) ? 'videos' : 'images'} with usage rights beyond ${cfg.upcoming} days (${ok.length}).</p>
    <input class="input" id="pickQ" type="search" placeholder="Search by name" value="${esc(filter)}" aria-label="Search replacements" style="margin-bottom:12px">
    <div class="pick">${shown.length ? shown.map((v) => `<button type="button" data-pick="${esc(v.a.assetId)}">${thumb(v.a, '', 300)}<span class="pick__name">${esc(v.a.name)}</span><span class="pick__meta">Until ${fmtDate(v.date)}</span></button>`).join('') : '<p class="small muted">No matching assets.</p>'}</div>`,
  `<button class="btn btn--ghost" type="button" data-act="cancel">Cancel</button>`);
  const q = $('pickQ');
  q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  q.oninput = () => listPicker(q.value);
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-zone],[data-tab],[data-id],[data-act],[data-pick]');
  if (!t) { if (e.target.id === 'scrim') closeDrawer(); if (e.target.id === 'dlgWrap') closeDialog(); return; }
  if (t.dataset.zone) { zone = zone === t.dataset.zone ? null : t.dataset.zone; render(); return; }
  if (t.dataset.tab) { tab = t.dataset.tab; zone = null; render(); return; }
  if (t.dataset.pick) { closeDialog(); setReplacement(rows.find((r) => r.assetId === t.dataset.pick)); return; }
  if (t.dataset.id && !t.dataset.act) { openDrawer(t.dataset.id); return; }
  const a = rows.find((r) => r.assetId === openId);
  switch (t.dataset.act) {
    case 'close': closeDrawer(); break;
    case 'cancel': closeDialog(); break;
    case 'unpub':
      dialog('Unpublish asset?', `<p><b>${esc(a.name)}</b> will be removed from delivery. Pages that still use it will show no image until the reference is swapped.</p>`,
        `<button class="btn btn--ghost" type="button" data-act="cancel">Cancel</button><button class="btn btn--danger" type="button" data-act="unpubOk">Unpublish</button>`);
      break;
    case 'unpubOk':
      t.disabled = true; t.textContent = 'Unpublishing…';
      try {
        const r = await api('/api/unpublish', { method: 'POST', body: JSON.stringify({ id: a.id }) });
        a.published = false; closeDialog(); note(`${a.name} unpublished (job ${r.jobId})`); render();
      } catch (err) { closeDialog(); note(`Unpublish failed: ${err.message}`); }
      break;
    case 'pick': picker(); break;
    case 'listPicker': listPicker(); break;
    case 'openItem': e.preventDefault(); sdk?.applicationNavigator?.openContentItem({ id: t.dataset.item }); break;
    case 'zoom':
      dialog(esc(a.name), `<div class="zoom">${isVideo(a) && a.published && mediaEndpoint
          ? `<video class="zoom__img" controls autoplay muted playsinline poster="${esc(dmUrl(a))}"><source src="${esc(dmBase(a))}/mp4_720p" type="video/mp4"><source src="${esc(dmBase(a))}/webm_720p" type="video/webm"></video>`
          : thumb(a, 'zoom__img', 1600)}</div><p class="small muted">${a.published ? 'Delivered through Dynamic Media.' : 'Not published: showing the DAM thumbnail if there is one.'}</p>`,
        `<button class="btn btn--ghost" type="button" data-act="cancel">Close</button>`);
      break;
    case 'swap': swapSelected(a); break;
    case 'publishItem': publishOne(a, t.dataset.item); break;
    case 'publishAll':
      for (const i of usage[a.assetId].items.filter((x) => usage[a.assetId].results[x.id]?.publishable && !usage[a.assetId].results[x.id]?.published)) await publishOne(a, i.id);
      break;
    case 'save': {
      const changed = cfg.schema !== $('cs').value.trim() || cfg.field !== $('cf').value.trim();
      cfg.schema = $('cs').value.trim(); cfg.field = $('cf').value.trim();
      cfg.soon = Math.max(1, +$('c1').value || 7); cfg.upcoming = Math.max(cfg.soon + 1, +$('c2').value || 30);
      store.set('expiryCfg', cfg); closeDialog(); note('Settings saved');
      if (changed) load(true); else render();
      break;
    }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('dlgWrap').hidden) closeDialog(); else closeDrawer(); }
  if (e.key === 'Enter' && e.target.matches('tr[data-id]')) openDrawer(e.target.dataset.id);
});
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  if (img.dataset.fallback) { const f = img.dataset.fallback; delete img.dataset.fallback; img.src = f; }
  else img.classList.add('broken');
}, true);
document.addEventListener('change', (e) => {
  const id = e.target.dataset?.usage;
  if (!id || !openId) return;
  const u = usage[openId];
  if (e.target.checked) u.sel.add(id); else u.sel.delete(id);
  openDrawer(openId);
});
$('cfgBtn').onclick = settings;
$('refBtn').onclick = () => load(true);
$('q').oninput = (e) => { q = e.target.value.toLowerCase(); render(); };

/* Embedded in Dynamic Content: initialise the SDK and read installation parameters */
async function boot() {
  if (window.parent !== window) {
    try {
      const { init } = await import('https://cdn.jsdelivr.net/npm/dc-extensions-sdk@2/+esm');
      sdk = await Promise.race([init(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 3000))]);
      hubId = sdk.hub?.id ?? sdk.hubId ?? hubId;
      mediaEndpoint = sdk.params?.installation?.mediaEndpoint || mediaEndpoint || sdk.hub?.name || '';
      if (Array.isArray(sdk.params?.installation?.assetTypes) && sdk.params.installation.assetTypes.length) assetTypes = sdk.params.installation.assetTypes;
      const p = sdk.params?.installation || {};
      if (p.key) key = p.key;
      if (!store.get('expiryCfg', null)) {
        if (p.schema) cfg.schema = p.schema;
        if (p.field) cfg.field = p.field;
        if (p.soonDays) cfg.soon = +p.soonDays;
        if (p.upcomingDays) cfg.upcoming = +p.upcomingDays;
      }
    } catch (e) { console.warn('Dynamic Content SDK not available', e); }
  }
  render();
  load(false);
}
boot();
}
