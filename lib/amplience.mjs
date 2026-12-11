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

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const backoff = (n) => Math.min(30_000, 1000 * 2 ** n) + Math.random() * 300;

/**
 * POST to the GraphQL API. Retries on rate limiting (429) and server errors (5xx), honouring
 * Retry-After, otherwise waiting 1 s, 2 s, 4 s ... Network errors are retried for queries only,
 * so a mutation is never sent twice. A non-JSON body (e.g. "Too Many Requests") becomes a clear error.
 */
async function postGql(token, query, variables, { retries = 6 } = {}) {
  const isMutation = /^\s*mutation\b/.test(query);
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(GQL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables })
      });
    } catch (e) {
      if (!isMutation && attempt < retries) { await sleep(backoff(attempt)); continue; }
      throw new Error(`GraphQL network error: ${e.cause?.code || e.message}`);
    }
    if ((r.status === 429 || r.status >= 500) && attempt < retries) {
      const ra = Number(r.headers.get('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : backoff(attempt));
      continue;
    }
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(`GraphQL HTTP ${r.status}: ${text.slice(0, 80)}`); }
    if (!r.ok && !j.data && !j.errors) throw new Error(`GraphQL HTTP ${r.status}`);
    return j;
  }
}

export async function gql(token, query, variables = {}) {
  const j = await postGql(token, query, variables);
  if (j.errors) {
    const e = new Error(j.errors.map(e => e.message).join('; '));
    e.details = j.errors.map(e => e.extensions).filter(Boolean);
    throw e;
  }
  return j.data;
}

const ASSET_FIELDS = 'id assetId assetRepositoryId name label published status thumbUrl thumbFile assetFolderId mimeType type updatedDate';
const SEARCH = `query($after:String, $first:Int, $type:AssetType){
  assetSearch(first:$first, after:$after, filters:{ status: ACTIVE, type: $type }){
    total
    pageInfo { hasNextPage endCursor }
    edges { node { ${ASSET_FIELDS} } }
  } }`;

export const ASSET_TYPES = ['IMAGE', 'VIDEO', 'SET', 'SPIN', 'DOCUMENT', 'TEXT'];
export const DEFAULT_TYPES = ['IMAGE', 'VIDEO'];

// All active assets of the given types, without metadata. One search per type, since the filter takes one type.
// Note: keyword must not be empty, so it is left out.
export async function listAssets(token, { pageSize = 50, maxPages = 1000, types = DEFAULT_TYPES } = {}) {
  const assets = [];
  const byType = {};
  let total = 0;
  for (const type of types) {
    let after = null;
    const start = assets.length;
    for (let page = 0; page < maxPages; page++) {
      const c = (await gql(token, SEARCH, { after, first: pageSize, type })).assetSearch;
      if (page === 0) { total += c.total; byType[type] = { total: c.total }; }
      assets.push(...c.edges.map((e) => e.node));
      if (!c.pageInfo.hasNextPage) break;
      after = c.pageInfo.endCursor;
    }
    if (byType[type]) byType[type].loaded = assets.length - start;
  }
  return { total, assets, byType };
}

/**
 * The Content Hub (DAM media hub) that belongs to a Dynamic Content hub, with its asset repositories.
 * assetSearch only searches the token's default media hub, so a hub's assets must be read through
 * its own repositories. Chain: DC hub settings -> DAM endpoint -> media hub with that tag.
 * Cached per hub and token for 10 minutes.
 */
const hubCache = new Map();
export async function resolveContentHub(token, dcHubId) {
  const key = `${dcHubId}/${token.slice(-12)}`;
  const hit = hubCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.value;

  const r = await fetch(`https://api.amplience.net/v2/content/hubs/${dcHubId}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`Dynamic Content hub ${dcHubId}: HTTP ${r.status}`);
  const hub = await r.json();
  const endpoint = hub.settings?.publishing?.platforms?.amplience_dam?.endpoint;
  if (!endpoint) throw new Error(`Hub ${hub.name || dcHubId} has no linked Content Hub (settings.publishing.platforms.amplience_dam.endpoint)`);

  let mediaHubs = [];
  if (hub.organizationId) {
    try {
      const id = Buffer.from(`Organization:${hub.organizationId}`).toString('base64');
      mediaHubs = (await gql(token, `query($id:ID!){ organization(id:$id){ mediaHubs { id name tag } } }`, { id })).organization?.mediaHubs || [];
    } catch { /* not readable with these credentials: fall back to the viewer's media hubs */ }
  }
  if (!mediaHubs.some((m) => m.tag === endpoint)) {
    const d = await gql(token, `{ viewer { mediaHubs(first: 100) { edges { node { id name tag } } } } }`);
    mediaHubs = d.viewer?.mediaHubs?.edges?.map((e) => e.node) || [];
  }
  const mh = mediaHubs.find((m) => m.tag === endpoint);
  if (!mh) throw new Error(`Content Hub "${endpoint}" of hub ${hub.name} is not visible to these credentials`);

  const repos = (await gql(token, `query($id:ID!){ mediaHub(id:$id){ assetRepositories(first: 100) { edges { node { id label isDefault } } } } }`, { id: mh.id }))
    .mediaHub.assetRepositories.edges.map((e) => e.node);
  const value = { hubName: hub.name, endpoint, mediaHubId: mh.id, mediaHubName: mh.name, repositories: repos };
  hubCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * All active assets of the given types in the given repositories.
 * Repository.assets only returns assets at the repository's top level, not those inside folders
 * (seen on erquad, 11 Dec 2026). So every folder is walked as well (assetFolders, then children
 * recursively) and its assets are added. Duplicates are removed by assetId.
 * Neither connection has filters, so status and type are checked here. Same node fields as assetSearch.
 */
async function pageAll(token, query, id, pick, pageSize = 50) {
  const items = [];
  let after = null;
  for (let page = 0; page < 2000; page++) {
    const c = pick(await gql(token, query, { id, after, first: pageSize }));
    if (!c) break;
    items.push(...c.edges.map((e) => e.node));
    if (!c.pageInfo.hasNextPage) break;
    after = c.pageInfo.endCursor;
  }
  return items;
}

const REPO_ASSETS = `query($id:ID!, $after:String, $first:Int){ node(id:$id){ ... on AssetRepository {
  assets(first:$first, after:$after){ pageInfo { hasNextPage endCursor } edges { node { ${ASSET_FIELDS} } } } } } }`;
const REPO_FOLDERS = `query($id:ID!, $after:String, $first:Int){ node(id:$id){ ... on AssetRepository {
  assetFolders(first:$first, after:$after){ pageInfo { hasNextPage endCursor } edges { node { id label } } } } } }`;
const FOLDER_ASSETS = `query($id:ID!, $after:String, $first:Int){ node(id:$id){ ... on AssetFolder {
  assets(first:$first, after:$after){ pageInfo { hasNextPage endCursor } edges { node { ${ASSET_FIELDS} } } } } } }`;
const FOLDER_CHILDREN = `query($id:ID!){ node(id:$id){ ... on AssetFolder { children { id label } } } }`;

export async function listAssetsInRepositories(token, repositories, { types = DEFAULT_TYPES } = {}) {
  const byId = new Map();
  const byRepository = {};
  for (const repo of repositories) {
    const found = new Map();
    const add = (nodes) => { for (const n of nodes) if (n?.assetId && !found.has(n.assetId)) found.set(n.assetId, n); };
    try {
      add(await pageAll(token, REPO_ASSETS, repo.id, (d) => d.node?.assets));
      // Walk all folders breadth-first
      const queue = await pageAll(token, REPO_FOLDERS, repo.id, (d) => d.node?.assetFolders);
      const seenFolders = new Set();
      while (queue.length) {
        const f = queue.shift();
        if (!f?.id || seenFolders.has(f.id)) continue;
        seenFolders.add(f.id);
        // The folder service answers 404 for a folder without children (and possibly without assets):
        // treat that as empty instead of failing the whole load.
        const empty404 = (e) => { if (/status code: "?404/.test(e.message)) return null; throw e; };
        add((await pageAll(token, FOLDER_ASSETS, f.id, (d) => d.node?.assets).catch(empty404)) || []);
        const kids = (await gql(token, FOLDER_CHILDREN, { id: f.id }).catch(empty404))?.node?.children || [];
        queue.push(...kids);
      }
      byRepository[repo.label] = { folders: seenFolders.size, total: found.size };
    } catch (e) {
      if (/forbidden/i.test(e.message)) throw new Error(`No permission to read assets in repository "${repo.label}". The credentials see this Content Hub but lack classic DAM access to it (Media Hub roles alone are not enough for the API).`);
      throw e;
    }
    let used = 0;
    for (const n of found.values()) {
      if (n.status !== 'ACTIVE' || !types.includes(n.type) || byId.has(n.assetId)) continue;
      // Normalise the ID to the Asset ID, which node(), unpublishAsset and updateAssetMetadata expect.
      byId.set(n.assetId, { ...n, id: Buffer.from(`Asset:${n.assetId}`).toString('base64') });
      used++;
    }
    byRepository[repo.label].used = used;
  }
  const assets = [...byId.values()];
  return { total: assets.length, assets, byRepository };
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
  return postGql(token, query, variables);
}

/**
 * Fallback: metadata of one schema through GraphQL. Returns Map id -> { props } | { error }.
 * Each asset is its own aliased node(id) field. node() is nullable, so when an asset lacks the
 * schema ("Forbidden") only that alias comes back null instead of the whole response.
 * 50 assets per request.
 */
// node(id) needs the Asset ID ("Asset:<uuid>" in Base64). Repository.assets returns IDs of another
// type, which node() resolves to a non-Asset, so the metadata fragment silently came back empty.
const nodeIdOf = (assetUuid) => Buffer.from(`Asset:${assetUuid}`).toString('base64');

async function metadataViaGraphql(token, ids, schema) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const fields = batch.map((id, k) => `a${k}: node(id: ${JSON.stringify(nodeIdOf(id))}) { __typename ... on Asset { metadata(schemaName: $schema) { edges { node { properties } } } } }`).join('\n');
    let j;
    try { j = await gqlPartial(token, `query($schema: String!) {\n${fields}\n}`, { schema }); } catch (e) { j = { errors: [{ message: e.message }] }; }
    const errByAlias = new Map((j.errors || []).filter((e) => e.path?.[0]).map((e) => [e.path[0], e]));
    batch.forEach((id, k) => {
      const node = j.data?.[`a${k}`];
      if (node && !node.metadata) return out.set(id, { error: `GraphQL metadata: node is ${node.__typename}, not Asset` });
      if (node) return out.set(id, { props: node.metadata.edges?.[0]?.node.properties || null });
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
export async function fetchAssetsWithField(token, { schema, field, damBase, concurrency = 8, types, hubId }) {
  // With a hub: read its own Content Hub's repositories. Without: assetSearch (token's default media hub).
  let contentHub = null, total, assets, byType, byRepository;
  if (hubId) {
    contentHub = await resolveContentHub(token, hubId);
    ({ total, assets, byRepository } = await listAssetsInRepositories(token, contentHub.repositories, { types }));
  } else {
    ({ total, assets, byType } = await listAssets(token, { types }));
  }
  const useRest = process.env.USE_DAM_REST === '1' && process.env.FORCE_GRAPHQL_METADATA !== '1';
  const metas = useRest
    ? await pool(assets, concurrency, (a) => getAssetMetadata(token, a.assetId, damBase))
    : assets.map(() => ({ error: 'REST not used' }));
  const failed = assets.filter((a, i) => metas[i]?.error);
  const viaGql = failed.length ? await metadataViaGraphql(token, failed.map((a) => a.assetId), schema) : new Map();
  return {
    total,
    byType,
    byRepository,
    contentHub: contentHub && { endpoint: contentHub.endpoint, mediaHubName: contentHub.mediaHubName, repositories: contentHub.repositories.map((r) => r.label) },
    source: !useRest ? 'graphql' : failed.length ? 'rest+graphql' : 'rest',
    restErrorSample: useRest && failed.length ? metas[assets.indexOf(failed[0])].error : null,
    assets: assets.map((a, i) => {
      const m = metas[i];
      if (!m?.error) {
        return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: m[schema] !== undefined, expiryRaw: m[schema]?.[field] ?? null };
      }
      const g = viaGql.get(a.assetId);
      if (g?.error) return { ...a, folderId: a.assetFolderId, metadataError: g.error, hasSchema: false, expiryRaw: null };
      return { ...a, folderId: a.assetFolderId, metadataError: null, hasSchema: !!g?.props, expiryRaw: g?.props?.[field] ?? null };
    })
  };
}

export async function unpublishAsset(token, id) {
  const d = await gql(token, `mutation($id:ID!){ unpublishAsset(input:{ id:$id }){ unpublishJobId } }`, { id });
  return d.unpublishAsset.unpublishJobId;
}
