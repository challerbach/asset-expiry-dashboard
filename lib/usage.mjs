// Stage 3: find where an asset is used in Dynamic Content and swap the references.
// Only Content Hub references count, because only those carry the asset's rights metadata:
//   image-link / video-link: { _meta: { schema: ".../image-link" }, id, name, endpoint, defaultHost }
//   url: a Dynamic Media URL on an amplience.net host whose path segment equals the asset name,
//        e.g. https://cdn.media.amplience.net/i/<endpoint>/<name>
// Images loaded from other servers (e.g. a retailer's own image server) are ignored: a matching
// file name there says nothing about the Content Hub asset or its rights.
const DC = 'https://api.amplience.net/v2/content';

async function dc(token, method, path, body) {
  const r = await fetch(`${DC}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${j.errors?.map((e) => e.message).join('; ') || ''}`.trim());
  return j;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const urlRe = (name) => new RegExp(`^(https?://(?:[a-z0-9-]+\\.)*amplience\\.net/[^\\s]*/)${escapeRe(name)}(?=$|[?#./])`, 'i');
const isImageLink = (o) => o && typeof o === 'object' && (String(o._meta?.schema || '').endsWith('/image-link') || (o.id && o.endpoint && o.defaultHost));

/** Walks a content body and returns every reference to the asset, with a JSON path. */
export function findRefs(body, { assetId, name }) {
  const refs = [];
  const re = name ? urlRe(name) : null;
  (function walk(v, path) {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, [...path, i]));
    if (v && typeof v === 'object') {
      if (isImageLink(v) && (v.id === assetId || (name && v.name === name))) {
        refs.push({ kind: 'image-link', path: path.join('/'), endpoint: v.endpoint, host: v.defaultHost });
        return;
      }
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
      return;
    }
    if (typeof v === 'string' && re && re.test(v)) {
      refs.push({ kind: 'url', path: path.join('/'), host: new URL(v).host, value: v });
    }
  })(body, []);
  return refs;
}

/** Content items in the hub that reference the asset. Search by name, then verify in each body. */
export async function findUsages(token, hubId, { assetId, name }) {
  const query = `text:"${name.replace(/"/g, '')}" status:"ACTIVE"`;
  const ids = [];
  for (let page = 0; page < 10; page++) {
    const j = await dc(token, 'POST', `/hubs/${hubId}/content-items/facet?query=${encodeURIComponent(query)}&page=${page}&size=100`,
      { returnEntities: true, fields: [{ facetAs: 'ENUM', field: 'schema' }] });
    const items = j._embedded?.['content-items'] || [];
    ids.push(...items.map((i) => i.id));
    if (!j.page || page + 1 >= j.page.totalPages) break;
  }
  const out = [];
  for (const id of ids) {
    const item = await dc(token, 'GET', `/content-items/${id}`);
    const refs = findRefs(item.body, { assetId, name });
    if (!refs.length) continue;
    out.push({
      id: item.id, label: item.label, schema: item.body?._meta?.schema, version: item.version,
      publishingStatus: item.publishingStatus, lastPublishedVersion: item.lastPublishedVersion ?? null,
      locale: item.locale ?? null, refs: refs.map(({ value, ...r }) => r)
    });
  }
  return out;
}

/**
 * Replaces every reference to `from` with `to` in one content item and saves a new version.
 * image-link: id and name change, crop, focal point and endpoint stay.
 * url: only the file name segment changes, the host stays.
 * Returns whether the item may be published from the dashboard: only if nothing else was unpublished before.
 */
export async function swapInItem(token, itemId, { from, to, expectedVersion }) {
  const item = await dc(token, 'GET', `/content-items/${itemId}`);
  if (expectedVersion && item.version !== expectedVersion) {
    throw new Error(`Item changed since it was listed (version ${item.version}, expected ${expectedVersion}). Reload and try again.`);
  }
  const before = item.publishingStatus;
  const re = urlRe(from.name);
  let changes = 0;
  const body = JSON.parse(JSON.stringify(item.body));
  (function walk(v) {
    if (Array.isArray(v)) { v.forEach((x, i) => { if (typeof x === 'string' && re.test(x)) { v[i] = x.replace(re, `$1${to.name}`); changes++; } else walk(x); }); return; }
    if (v && typeof v === 'object') {
      if (isImageLink(v) && (v.id === from.assetId || v.name === from.name)) { v.id = to.assetId; v.name = to.name; changes++; return; }
      for (const [k, x] of Object.entries(v)) {
        if (typeof x === 'string' && re.test(x)) { v[k] = x.replace(re, `$1${to.name}`); changes++; } else walk(x);
      }
    }
  })(body);
  if (!changes) return { id: itemId, changes: 0, version: item.version, publishable: false, note: 'No reference found any more' };
  const saved = await dc(token, 'PATCH', `/content-items/${itemId}`, { body, version: item.version, label: item.label });
  return {
    id: itemId, changes, version: saved.version, previousStatus: before,
    publishable: before === 'LATEST',
    note: before === 'LATEST' ? null : before === 'EARLY' ? 'Had other unpublished changes before, publish in Dynamic Content after review' : 'Was never published, publish in Dynamic Content when ready'
  };
}

export async function publishItem(token, itemId) {
  await dc(token, 'POST', `/content-items/${itemId}/publish`);
  return { id: itemId, published: true };
}
