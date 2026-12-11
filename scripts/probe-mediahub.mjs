// Follows the link from a Dynamic Content hub to its Content Hub (DAM):
// DC hub settings.publishing.platforms.amplience_dam.endpoint  ->  MediaHub with that tag
// -> its asset repositories and metadata schemas. Then checks that assetSearch can be limited to them.
// Usage: npm run probe-mediahub   (uses DC_HUB_ID from .env)
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';
import { getToken, gql } from '../lib/amplience.mjs';

const env = loadEnv();
const redact = makeRedactor(env);
const token = await getToken(env);
const out = {};
const log = (k, v) => { out[k] = v; console.log(`${k}:`, typeof v === 'string' ? v : JSON.stringify(v, null, 1).slice(0, 1500), '\n'); };

const hub = await (await fetch(`https://api.amplience.net/v2/content/hubs/${env.DC_HUB_ID}`, { headers: { Authorization: `Bearer ${token}` } })).json();
const endpoint = hub.settings?.publishing?.platforms?.amplience_dam?.endpoint;
log('dcHub', { name: hub.name, organizationId: hub.organizationId, damEndpoint: endpoint, assetManagement: hub.settings?.assetManagement });

const typeRef = (t) => t ? (t.kind === 'NON_NULL' ? `${typeRef(t.ofType)}!` : t.kind === 'LIST' ? `[${typeRef(t.ofType)}]` : t.name) : '?';
const T = `{ kind name ofType { kind name ofType { kind name ofType { kind name } } } }`;
const fieldsOf = async (n) => (await gql(token, `query($n:String!){ __type(name:$n){ fields { name args { name } type ${T} } inputFields { name type ${T} } enumValues { name } } }`, { n })).__type;
const scalarSel = async (n) => (await fieldsOf(n))?.fields?.filter((f) => !f.args.length && /SCALAR|ENUM/.test(JSON.stringify(f.type)) && !/OBJECT|LIST/.test(f.type.kind + f.type.ofType?.kind)).map((f) => f.name).join(' ');

// 1. Media hubs: first through the hub's own organisation, then everything the user can see.
// (Asking for each media hub's organisation fails as soon as one organisation is not readable.)
let mediaHubs = [];
const mh = await scalarSel('MediaHub');
const b64 = (x) => Buffer.from(x).toString('base64');
for (const id of [hub.organizationId, b64(`Organization:${hub.organizationId}`)]) {
  try {
    const d = await gql(token, `query($id:ID!){ organization(id:$id){ id name label mediaHubs { ${mh} } } }`, { id });
    mediaHubs = d.organization.mediaHubs.map((m) => ({ ...m, org: d.organization.label || d.organization.name }));
    log('orgMediaHubs', { orgIdForm: id, hubs: mediaHubs.map((m) => `${m.tag} | ${m.name} | ${m.id}`) });
    break;
  } catch (e) { log(`orgMediaHubs ${id}`, e.message.slice(0, 200)); }
}
if (!mediaHubs.length) {
  try {
    const d = await gql(token, `{ viewer { mediaHubs(first: 100) { edges { node { ${mh} } } } } }`);
    mediaHubs = d.viewer.mediaHubs.edges.map((e) => e.node);
    log('viewerMediaHubs', mediaHubs.map((m) => `${m.tag} | ${m.name} | ${m.id}`));
  } catch (e) { log('viewerMediaHubs', { error: e.message }); }
}

const target = mediaHubs.find((m) => m.tag === endpoint || m.name === endpoint);
log('match', target ? `${endpoint} -> ${target.id}` : `no media hub with tag "${endpoint}" visible`);

if (target) {
  // 2. Its repositories and metadata schemas
  try {
    const ar = await scalarSel('AssetRepository');
    const d = await gql(token, `query($id:ID!){ mediaHub(id:$id){ assetRepositories(first: 100) { edges { node { ${ar} } } } } }`, { id: target.id });
    out.repos = d.mediaHub.assetRepositories.edges.map((e) => e.node);
    log('repositories', out.repos.map((r) => `${r.label} | ${r.id}${r.isDefault ? ' (default)' : ''}`));
  } catch (e) { log('repositories', { error: e.message }); }
  try {
    const ms = await scalarSel('MetadataSchema');
    const d = await gql(token, `query($id:ID!){ mediaHub(id:$id){ metadataSchemas(first: 50) { edges { node { ${ms} } } } } }`, { id: target.id });
    log('metadataSchemas', d.mediaHub.metadataSchemas.edges.map((e) => e.node));
  } catch (e) { log('metadataSchemas', { error: e.message }); }
}

// 3. How assetSearch filters can name a repository
const ff = await fieldsOf('FilterFields');
log('FilterFields', ff?.inputFields?.map((f) => `${f.name}: ${typeRef(f.type)}`));
const repoField = ff?.inputFields?.find((f) => /repositor/i.test(f.name));
if (repoField) {
  let inner = repoField.type; while (inner.ofType) inner = inner.ofType;
  if (inner.kind === 'INPUT_OBJECT') log(`${inner.name}`, (await fieldsOf(inner.name))?.inputFields?.map((f) => `${f.name}: ${typeRef(f.type)}`));
}

// 4. Try a search limited to the first repository (several input shapes; the first that works wins)
if (out.repos?.length && repoField) {
  const rid = out.repos[0].id;
  const shapes = [{ [repoField.name]: out.repos.map((r) => r.id) }];
  for (const f of shapes) {
    try {
      const d = await gql(token, `query($f:FilterFields){ assetSearch(first: 3, filters: $f){ total edges { node { name assetRepositoryId } } } }`, { f: { status: 'ACTIVE', ...f } });
      log('searchInRepo', { filter: f, total: d.assetSearch.total, sample: d.assetSearch.edges.map((e) => e.node.name) });
      break;
    } catch (e) { log(`searchInRepo try ${JSON.stringify(f)}`, e.message.slice(0, 200)); }
  }
}

// 5. assetSearch seems scoped to the user's default media hub. What else reaches a repository's assets?
const full = async (n) => (await fieldsOf(n))?.fields?.map((f) => `${f.name}${f.args.length ? `(${f.args.map((a) => a.name).join(', ')})` : ''}: ${typeRef(f.type)}`);
log('type AssetRepository', await full('AssetRepository'));
log('type AssetFolder', await full('AssetFolder'));
if (out.repos?.length) {
  const types = {};
  for (const r of out.repos) {
    try {
      const t0 = Date.now();
      let after = null, n = 0, total = 0, sample = [];
      for (let page = 0; page < 200; page++) {
        const d = await gql(token, `query($id:ID!, $after:String){ node(id:$id){ ... on AssetRepository { assets(first: 50, after: $after) { total pageInfo { hasNextPage endCursor } edges { node { name type status } } } } } }`, { id: r.id, after });
        const c = d.node.assets;
        total = c.total; n += c.edges.length;
        for (const e of c.edges) { const k = `${e.node.type}/${e.node.status}`; types[k] = (types[k] || 0) + 1; }
        if (!sample.length) sample = c.edges.slice(0, 5).map((e) => `${e.node.type} ${e.node.status} ${e.node.name}`);
        if (!c.pageInfo.hasNextPage) break;
        after = c.pageInfo.endCursor;
      }
      log(`assets in ${r.label}`, { total, loaded: n, ms: Date.now() - t0, sample });
    } catch (e) { log(`assets in ${r.label}`, e.message.slice(0, 300)); }
  }
  log('assets by type/status', types);
}

writeFileSync('probe-mediahub-output.json', redact(JSON.stringify(out, null, 2)));
console.log('Written to probe-mediahub-output.json (no credentials).');
