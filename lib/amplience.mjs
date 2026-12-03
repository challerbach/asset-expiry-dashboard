// Access to the Amplience APIs. Server side only (Vercel function or local script).
const GQL = 'https://api.amplience.net/graphql';

export async function getToken(env) {
  if (env.AMPLIENCE_PAT) return env.AMPLIENCE_PAT;
  if (env.AMPLIENCE_CLIENT_ID && env.AMPLIENCE_CLIENT_SECRET) {
    const r = await fetch('https://auth.amplience.net/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.AMPLIENCE_CLIENT_ID, client_secret: env.AMPLIENCE_CLIENT_SECRET })
    });
    const j = await r.json();
    if (!j.access_token) throw new Error(`Authentication failed (HTTP ${r.status})`);
    return j.access_token;
  }
  throw new Error('No credentials configured');
}

export async function gql(token, query, variables = {}) {
  const r = await fetch(GQL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  const j = await r.json();
  if (j.errors) {
    const e = new Error(j.errors.map(e => e.message).join('; '));
    e.details = j.errors.map(e => e.extensions).filter(Boolean);
    throw e;
  }
  return j.data;
}

const SEARCH = `query($after:String, $first:Int){
  assetSearch(first:$first, after:$after, filters:{ status: ACTIVE }){
    total
    pageInfo { hasNextPage endCursor }
    edges { node {
      id assetId assetRepositoryId name label published status thumbUrl assetFolderId mimeType type updatedDate
    } }
  } }`;

// All active assets without metadata. Note: keyword must not be empty, so it is left out.
export async function listAssets(token, { pageSize = 50, maxPages = 1000 } = {}) {
  const assets = [];
  let after = null, total = 0;
  for (let page = 0; page < maxPages; page++) {
    const c = (await gql(token, SEARCH, { after, first: pageSize })).assetSearch;
    total = c.total;
    assets.push(...c.edges.map(e => e.node));
    if (!c.pageInfo.hasNextPage) break;
    after = c.pageInfo.endCursor;
  }
  return { total, assets };
}

// Metadata of one asset through the DAM REST API (returns every schema).
// Reason: metadata(schemaName) inside assetSearch returns "Forbidden" per asset on the demo hub.
export async function getAssetMetadata(token, assetId, damBase) {
  // Retries on rate limiting and server errors, with a growing pause.
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${damBase}/assets/${assetId}/metadata`, { headers: { Authorization: `Bearer ${token}` } });
    if ((r.status === 429 || r.status >= 500) && attempt < 3) {
      await new Promise((ok) => setTimeout(ok, 400 * 2 ** attempt));
      continue;
    }
    if (!r.ok) throw new Error(`Metadata ${assetId}: HTTP ${r.status}`);
    const j = await r.json();
    const out = {};
    for (const m of j.content?.metadata || []) {
      const v = m.variants?.find((x) => x.variantName === '*') || m.variants?.[0];
      out[m.schema] = v?.values || {};
    }
    return out;
  }
}

async function pool(items, size, fn) {
  const res = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const k = i++; res[k] = await fn(items[k], k).catch(e => ({ error: e.message })); }
  }));
  return res;
}

export async function fetchAssetsWithField(token, { schema, field, damBase, concurrency = 8 }) {
  const { total, assets } = await listAssets(token);
  const metas = await pool(assets, concurrency, a => getAssetMetadata(token, a.assetId, damBase));
  return {
    total,
    assets: assets.map((a, i) => ({
      ...a,
      folderId: a.assetFolderId,
      metadataError: metas[i]?.error || null,
      hasSchema: !metas[i]?.error && metas[i]?.[schema] !== undefined,
      expiryRaw: metas[i]?.error ? null : (metas[i]?.[schema]?.[field] ?? null)
    }))
  };
}

export async function unpublishAsset(token, id) {
  const d = await gql(token, `mutation($id:ID!){ unpublishAsset(input:{ id:$id }){ unpublishJobId } }`, { id });
  return d.unpublishAsset.unpublishJobId;
}
