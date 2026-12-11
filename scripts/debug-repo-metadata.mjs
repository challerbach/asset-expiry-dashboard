// Debug: the first assets of the hub's repositories as Repository.assets returns them, and the raw
// GraphQL metadata answer for them (plus one known asset). Writes debug-repo-metadata-output.json.
// Usage: npm run debug-repo-metadata -- [knownAssetId]
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken, resolveContentHub } from '../lib/amplience.mjs';

const env = loadEnv();
const hub = (env.DC_HUB_ID || '').toLowerCase();
const schema = env.EXPIRY_SCHEMA || 'sgrightsv1';
const known = process.argv[2];
const token = await getToken(credentialsFor(hub) || env);
const post = async (query, variables) => (await fetch('https://api.amplience.net/graphql', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) })).json();
const out = {};

const ch = await resolveContentHub(token, hub);
const repo = ch.repositories.find((r) => r.label === 'Assets') || ch.repositories[0];
out.repo = repo;
const list = await post(`query($id:ID!){ node(id:$id){ __typename ... on AssetRepository { assets(first: 5){ edges { node { __typename id assetId name type status } } } } } }`, { id: repo.id });
out.repoAssets = list;
const nodes = list.data?.node?.assets?.edges?.map((e) => e.node) || [];
console.log('Repository.assets sample:', JSON.stringify(nodes, null, 1));

const b64 = (s) => Buffer.from(s).toString('base64');
const ids = [...nodes.map((n) => n.assetId), known].filter(Boolean);
const fields = ids.map((a, k) => `a${k}: node(id: "${b64(`Asset:${a}`)}") { __typename ... on Asset { name metadata(schemaName: $s) { edges { node { schemaName properties } } } } }`).join('\n');
out.metadata = await post(`query($s:String!){\n${fields}\n}`, { s: schema });
console.log('\nMetadata answer:', JSON.stringify(out.metadata, null, 1).slice(0, 4000));

writeFileSync('debug-repo-metadata-output.json', makeRedactor(env)(JSON.stringify(out, null, 2)));
console.log('\nWritten to debug-repo-metadata-output.json');
