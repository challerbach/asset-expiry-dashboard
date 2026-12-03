// Third probe: which metadata schemas are attached to assets, and what does the expiry date look like?
// Usage: npm run probe-meta -- [search term] [schema name]
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';

const env = loadEnv();
const redact = makeRedactor(env);
const token = env.AMPLIENCE_PAT;
const DAM = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
const [kw = '', schemaArg = ''] = process.argv.slice(2);
const out = { ranAt: new Date().toISOString(), keyword: kw };
const H = { Authorization: `Bearer ${token}` };

async function gql(query, variables = {}) {
  const r = await fetch('https://api.amplience.net/graphql', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  return r.json();
}
async function rest(path) {
  const r = await fetch(DAM + path, { headers: H });
  const t = await r.text();
  try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t.slice(0, 300) }; }
}

async function main() {
  // Arguments of the metadata field
  const intro = await gql(`{ __type(name: "AssetSearchResult") { fields { name args { name type { name kind ofType { name } } } } } }`);
  out.metadataArgs = intro.data?.__type?.fields?.find(f => f.name === 'metadata')?.args;

  // Search assets without metadata
  const res = await gql(`query($kw:String){ assetSearch(keyword:$kw, first:10){ total edges{ node{ id assetId name published status } } } }`, { kw });
  if (res.errors) throw new Error('assetSearch: ' + res.errors[0].message);
  const nodes = res.data.assetSearch.edges.map(e => e.node);
  out.total = res.data.assetSearch.total;
  out.assets = nodes;
  console.log(`Matches: ${out.total}, checked: ${nodes.length}`);

  // Metadata through the REST API, which returns every schema of an asset
  out.rest = [];
  const schemas = new Set();
  for (const n of nodes.slice(0, 5)) {
    for (const p of [`/assets/${n.assetId}/metadata`, `/assets/${n.assetId}?select=meta`, `/metadata?q=PK.id:${n.assetId}`]) {
      const r = await rest(p);
      out.rest.push({ asset: n.name, path: p, ...r });
      JSON.stringify(r.body).replace(/"schema(?:Name)?":"([^"]+)"/g, (_, s) => schemas.add(s));
    }
  }
  if (schemaArg) schemas.add(schemaArg);
  out.schemasFound = [...schemas];
  console.log('Schemas found:', out.schemasFound.join(', ') || 'none');

  // Read the metadata through GraphQL for each schema found
  out.graphqlMetadata = {};
  for (const s of schemas) {
    const m = await gql(`query($kw:String,$s:String!){ assetSearch(keyword:$kw, first:10){ edges{ node{ name metadata(schemaName:$s){ edges{ node{ schemaName properties } } } } } } }`, { kw, s });
    out.graphqlMetadata[s] = m.errors ? { error: m.errors[0].message } : m.data.assetSearch.edges.map(e => ({ name: e.node.name, metadata: e.node.metadata.edges.map(x => x.node.properties) }));
    console.log(`${m.errors ? 'FAIL' : 'OK  '} Schema ${s}`);
  }
}

main()
  .catch(e => { out.fatal = e.message; console.error(e.message); })
  .finally(() => { writeFileSync('probe-output.json', redact(JSON.stringify(out, null, 2))); console.log('Result written to probe-output.json'); });
