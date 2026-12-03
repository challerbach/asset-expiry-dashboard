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

const SEARCH = `query($after:String, $first:Int, $type:AssetType){
  assetSearch(first:$first, after:$after, filters:{ status: ACTIVE, type: $type }){
    total
    pageInfo { hasNextPage endCursor }
    edges { node {
      id assetId assetRepositoryId name label published status thumbUrl thumbFile assetFolderId mimeType type updatedDate
    } }
  } }`;

export const ASSET_TYPES = ['IMAGE', 'VIDEO', 'SET', 'SPIN', 'DOCUMENT', 'TEXT'];
export const DEFAULT_TYPES = ['IMAGE', 'VIDEO'];

// All active assets of the given types, without metadata. One search per type, since the filter takes one type.
// Note: keyword must not be empty, so it is left out.
export async function listAssets(token, { pageSize = 50, maxPages = 1000, types = DEFAULT_TYPES } = {}) {
  const assets = [];
  let total = 0;
  for (const type of types) {
    let after = null;
    for (let page = 0; page < maxPages; page++) {
      const c = (await gql(token, SEARCH, { after, first: pageSize, type })).assetSearch;
      if (page === 0) total += c.total;
      assets.push(...c.edges.map((e) => e.node));
      if (!c.pageInfo.hasNextPage) break;
      after = c.pageInfo.endCursor;
    }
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
      r = await fetch(`${damBase}/assets/${assetId}/metadata`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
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

/**
 * Fallback: metadata of one schema through GraphQL. Returns Map id -> { props } | { error }.
 * Each asset is its own aliased node(id) field. node() is nullable, so when an asset lacks the
 * schema ("Forbidden") only that alias comes back null instead of the whole response.
 * 50 assets per request.
 */
async function metadataViaGraphql(token, ids, schema) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const fields = batch.map((id, k) => `a${k}: node(id: ${JSON.stringify(id)}) { ... on Asset { metadata(schemaName: $schema) { edges { node { properties } } } } }`).join('\n');
    let j;
    try { j = await gqlPartial(token, `query($schema: String!) {\n${fields}\n}`, { schema }); } catch (e) { j = { errors: [{ message: e.message }] }; }
    const errByAlias = new Map((j.errors || []).filter((e) => e.path?.[0]).map((e) => [e.path[0], e]));
    batch.forEach((id, k) => {
      const node = j.data?.[`a${k}`];
      if (node) return out.set(id, { props: node.metadata?.edges?.[0]?.node.properties || null });
      const err = errByAlias.get(`a${k}`) || (j.data ? null : j.errors?.[0]);
      if (!err || err.extensions?.code === 'FORBIDDEN' || /forbidden/i.test(err.message || '')) return out.set(id, { props: null });
      out.set(id, { error: `GraphQL metadata: ${err.message}` });
    });
  }
  return out;
}

/**
 * Loads all active assets with the value of the mapped field.
 * Default: metadata through GraphQL (works everywhere). The DAM REST host is not publicly
 * resolvable (ENOTFOUND on Vercel), so REST is opt-in for local scripts with USE_DAM_REST=1.
 */
export async function fetchAssetsWithField(token, { schema, field, damBase, concurrency = 8, types }) {
  const { total, assets } = await listAssets(token, { types });
  const useRest = process.env.USE_DAM_REST === '1' && process.env.FORCE_GRAPHQL_METADATA !== '1';
  const metas = useRest
    ? await pool(assets, concurrency, (a) => getAssetMetadata(token, a.assetId, damBase))
    : assets.map(() => ({ error: 'REST not used' }));
  const failed = assets.filter((a, i) => metas[i]?.error);
  const viaGql = failed.length ? await metadataViaGraphql(token, failed.map((a) => a.id), schema) : new Map();
  return {
    total,
    source: !useRest ? 'graphql' : failed.length ? 'rest+graphql' : 'rest',
    restErrorSample: useRest && failed.length ? metas[assets.indexOf(failed[0])].error : null,
    assets: assets.map((a, i) => {
      const m = metas[i];
      if (!m?.error) {
        return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: m[schema] !== undefined, expiryRaw: m[schema]?.[field] ?? null };
      }
      const g = viaGql.get(a.id);
      if (g?.error) return { ...a, folderId: a.assetFolderId, metadataError: g.error, hasSchema: false, expiryRaw: null };
      return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: !!g?.props, expiryRaw: g?.props?.[field] ?? null };
    })
  };
}

export async function unpublishAsset(token, id) {
  const d = await gql(token, `mutation($id:ID!){ unpublishAsset(input:{ id:$id }){ unpublishJobId } }`, { id });
  return d.unpublishAsset.unpublishJobId;
}
