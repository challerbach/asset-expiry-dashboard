// Why does updateAssetMetadata fail? Prints the full error of each attempt. Writes only unchanged values,
// except with --try-new <assetId>, which writes the expiry date to that one asset.
// Usage: npm run probe-update -- <assetIdWithSchema> [--try-new <assetIdWithoutSchema>]
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken } from '../lib/amplience.mjs';

const env = loadEnv();
const args = process.argv.slice(2);
const withSchema = args[0];
const tryNew = args.includes('--try-new') ? args[args.indexOf('--try-new') + 1] : null;
const schema = env.EXPIRY_SCHEMA || 'sgrightsv1';
const field = env.EXPIRY_FIELD || '07rightsexpiry';
const hub = (env.DC_HUB_ID || '').toLowerCase();
const token = await getToken(credentialsFor(hub) || env);
const idOf = (u) => Buffer.from(`Asset:${u}`).toString('base64');
const out = {};
const post = async (name, query, variables) => {
  const r = await fetch('https://api.amplience.net/graphql', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const body = await r.json().catch(() => null);
  out[name] = { status: r.status, body };
  console.log(`\n${name}: HTTP ${r.status}\n${JSON.stringify(body, null, 1).slice(0, 1500)}`);
  return body;
};

// 1. What the mutation accepts
await post('UpdateAssetMetadataInput', `{ __type(name:"UpdateAssetMetadataInput"){ inputFields { name type { kind name ofType { kind name } } } } }`);

// 2. Current values of the asset that has the schema
const cur = await post('current values', `query($id:ID!,$s:String!){ node(id:$id){ ... on Asset { name metadata(schemaName:$s){ edges { node { properties } } } } } }`, { id: idOf(withSchema), s: schema });
const props = cur?.data?.node?.metadata?.edges?.[0]?.node?.properties || {};

const M = `mutation($i:UpdateAssetMetadataInput!){ updateAssetMetadata(input:$i){ id } }`;
// 3. Same expiry date only (unchanged value)
await post('write expiry only (unchanged)', M, { i: { id: idOf(withSchema), metadataSchemaName: schema, metadata: JSON.stringify({ [field]: props[field] }) } });
// 4. All current values (unchanged)
await post('write all values (unchanged)', M, { i: { id: idOf(withSchema), metadataSchemaName: schema, metadata: JSON.stringify(props) } });
// 4b. metadata as a JSON object instead of a string (the input type is the JSON scalar)
await post('write expiry only, as object (unchanged)', M, { i: { id: idOf(withSchema), metadataSchemaName: schema, metadata: { [field]: props[field] } } });
// 4c. The built-in-free path: which media hub is the default of these credentials?
await post('viewer media hubs', `{ viewer { mediaHubs(first: 20) { edges { node { name tag } } } } }`);
// 5. Optional: attach the schema with only the date to one asset without it
if (tryNew) await post('attach to new asset (date only)', M, { i: { id: idOf(tryNew), metadataSchemaName: schema, metadata: JSON.stringify({ [field]: '2027-06-30' }) } });

writeFileSync('probe-update-output.json', makeRedactor(env)(JSON.stringify(out, null, 2)));
console.log('\nWritten to probe-update-output.json');
