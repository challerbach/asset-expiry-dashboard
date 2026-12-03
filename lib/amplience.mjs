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
    let r;
    try {
      r = await fetch(`${damBase}/assets/${assetId}/metadata`, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      const c = e.cause;
      throw new Error(`Metadata ${assetId}: network error ${c?.code || ''} ${c?.message || e.message}`.trim());
    }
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

// GraphQL request that keeps partial data: some assets may fail while the rest succeed.
async function gqlPartial(token, query, variables) {
  const r = await fetch(GQL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  return r.json();
}

const BY_IDS = `query($ids:[ID!], $schema:String!){ assets(id:$ids){ edges{ node{ id
  metadata(schemaName:$schema){ edges{ node{ properties } } } } } } }`;

/**
 * Fallback: metadata of one schema through GraphQL. Returns Map id -> { props } | { error }.
 * An asset without the schema makes GraphQL answer "Forbidden", and because the field is non-null
 * that error wipes the whole batch. So: try 25 at a time, and for a failed batch ask per asset,
 * where "Forbidden" on its own means the asset has no such schema.
 */
async function metadataViaGraphql(token, ids, schema) {
  const out = new Map();
  const one = async (id) => {
    const j = await gqlPartial(token, BY_IDS, { ids: [id], schema }).catch((e) => ({ errors: [{ message: e.message }] }));
    const n = j.data?.assets?.edges?.[0]?.node;
    if (n) return { props: n.metadata?.edges?.[0]?.node.properties || null };
    const err = j.errors?.[0];
    if (err?.extensions?.code === 'FORBIDDEN' || /forbidden/i.test(err?.message || '')) return { props: null };
    return { error: `GraphQL metadata: ${err?.message || 'no data'}` };
  };
  for (let i = 0; i < ids.length; i += 25) {
    const batch = ids.slice(i, i + 25);
    const j = await gqlPartial(token, BY_IDS, { ids: batch, schema }).catch(() => ({}));
    const nodes = j.data?.assets?.edges?.map((e) => e.node) || [];
    if (nodes.length) {
      for (const n of nodes) out.set(n.id, { props: n.metadata?.edges?.[0]?.node.properties || null });
      continue;
    }
    const res = await pool(batch, 8, one);
    batch.forEach((id, k) => out.set(id, res[k]));
  }
  return out;
}

export async function fetchAssetsWithField(token, { schema, field, damBase, concurrency = 8 }) {
  const { total, assets } = await listAssets(token);
  // First choice: DAM REST, which returns every schema of an asset.
  const metas = await pool(assets, concurrency, (a) => getAssetMetadata(token, a.assetId, damBase));
  // Fallback for assets where REST failed: GraphQL by schema name.
  const failed = assets.filter((a, i) => metas[i]?.error);
  const viaGql = failed.length ? await metadataViaGraphql(token, failed.map((a) => a.id), schema) : new Map();
  return {
    total,
    source: failed.length ? (failed.length === assets.length ? 'graphql' : 'rest+graphql') : 'rest',
    restErrorSample: failed.length ? metas[assets.indexOf(failed[0])].error : null,
    assets: assets.map((a, i) => {
      const m = metas[i];
      if (!m?.error) {
        return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: m[schema] !== undefined, expiryRaw: m[schema]?.[field] ?? null };
      }
      const g = viaGql.get(a.id);
      if (g?.error) return { ...a, folderId: a.assetFolderId, metadataError: `${m.error}; ${g.error}`, hasSchema: false, expiryRaw: null };
      return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: !!g?.props, expiryRaw: g?.props?.[field] ?? null };
    })
  };
}

export async function unpublishAsset(token, id) {
  const d = await gql(token, `mutation($id:ID!){ unpublishAsset(input:{ id:$id }){ unpublishJobId } }`, { id });
  return d.unpublishAsset.unpublishJobId;
}
