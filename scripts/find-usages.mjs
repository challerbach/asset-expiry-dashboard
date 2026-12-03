// Lists the content items that use an asset, without changing anything.
// Usage: npm run find-usages -- "<asset name>"
import { loadEnv } from '../lib/env.mjs';
import { getToken, gql } from '../lib/amplience.mjs';
import { findUsages } from '../lib/usage.mjs';

const env = loadEnv();
const name = process.argv[2];
if (!name) { console.error('Usage: npm run find-usages -- "<asset name>"'); process.exit(1); }
const token = await getToken(env);
const hit = (await gql(token, 'query($kw:String){ assetSearch(keyword:$kw, first:5){ edges{ node{ assetId name } } } }', { kw: name }))
  .assetSearch.edges.map((e) => e.node).find((n) => n.name === name);
if (!hit) { console.error('Asset not found'); process.exit(1); }
const t0 = Date.now();
const items = await findUsages(token, env.DC_HUB_ID, { assetId: hit.assetId, name });
console.log(`${items.length} content items use ${name} (${Date.now() - t0} ms)\n`);
for (const i of items) {
  console.log(`${i.label}  [${i.schema?.split('/').pop()}, ${i.publishingStatus}, v${i.version}]`);
  for (const r of i.refs) console.log(`   ${r.kind.padEnd(10)} ${r.host || ''}  ${r.path}`);
}
