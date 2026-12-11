// Why does GraphQL not return a schema that DAM REST shows? Tries the metadata field on one asset
// in several ways and prints the raw answers. Usage: npm run probe-metadata-gql -- <assetId> [schemaName]
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken } from '../lib/amplience.mjs';

const env = loadEnv();
const [assetId, schemaName = env.EXPIRY_SCHEMA || 'sgrightsv1'] = process.argv.slice(2);
const hub = (env.DC_HUB_ID || '').toLowerCase();
const token = await getToken(credentialsFor(hub) || env);
const id = Buffer.from(`Asset:${assetId}`).toString('base64');
const out = {};
const raw = async (name, query, variables) => {
  const r = await fetch('https://api.amplience.net/graphql', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  out[name] = { status: r.status, body: await r.json().catch(() => null) };
  console.log(`\n${name}: HTTP ${r.status}\n${JSON.stringify(out[name].body, null, 1).slice(0, 1500)}`);
};

// 1. The metadata field: arguments and return type
await raw('Asset.metadata definition', `{ __type(name:"Asset"){ fields { name args { name type { kind name ofType { kind name } } } type { kind name ofType { kind name } } } } }`);
const f = out['Asset.metadata definition'].body?.data?.__type?.fields?.filter((x) => /meta/i.test(x.name));
console.log('\nmetadata-like fields on Asset:', JSON.stringify(f));

// 2. As the dashboard asks today
await raw('metadata(schemaName)', `query($id:ID!,$s:String!){ node(id:$id){ ... on Asset { name metadata(schemaName:$s){ edges { node { schemaName properties } } } } } }`, { id, s: schemaName });
// 3. A built-in schema for comparison
await raw('metadata(schemaName: image)', `query($id:ID!){ node(id:$id){ ... on Asset { name metadata(schemaName:"image"){ edges { node { schemaName properties } } } } } }`, { id });
// 4. Through the assets() query instead of node()
await raw('assets(assetId) + metadata', `query($a:[String!],$s:String!){ assets(assetId:$a){ edges { node { name } } } node(id:"${id}"){ id } }`, { a: [assetId], s: schemaName });

writeFileSync('probe-metadata-gql-output.json', makeRedactor(env)(JSON.stringify(out, null, 2)));
console.log('\nWritten to probe-metadata-gql-output.json');
