// Sets the expiry date on ONE asset. Without --apply it is a preview only.
// Usage: npm run set-expiry -- "<asset name>" 2026-12-05 [--apply]
import { loadEnv } from '../lib/env.mjs';
import { getToken, gql, getAssetMetadata } from '../lib/amplience.mjs';

const env = loadEnv();
const schema = env.EXPIRY_SCHEMA || 'hbrightsv1';
const field = env.EXPIRY_FIELD || '07rightsexpiry';
const damBase = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const [name, date] = args.filter(a => a !== '--apply');
if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
  console.error('Usage: npm run set-expiry -- "<asset name>" YYYY-MM-DD [--apply]');
  process.exit(1);
}

const token = await getToken(env);
const found = (await gql(token, `query($kw:String){ assetSearch(keyword:$kw, first:5){ edges{ node{ id assetId name } } } }`, { kw: name }))
  .assetSearch.edges.map(e => e.node).filter(n => n.name === name);
if (found.length !== 1) { console.error(`Expected exactly one asset with this name, found: ${found.length}`); process.exit(1); }
const a = found[0];

const before = await getAssetMetadata(token, a.assetId, damBase);
console.log(`Asset: ${a.name}`);
console.log(`Schema ${schema} before: ${before[schema] ? JSON.stringify(before[schema]) : 'not present'}`);
const next = { ...(before[schema] || {}), [field]: date };
console.log(`New: ${JSON.stringify(next)}`);

if (!apply) { console.log('\nPreview only. Add --apply to write.'); process.exit(0); }

try {
  await gql(token, `mutation($i:UpdateAssetMetadataInput!){ updateAssetMetadata(input:$i){ id } }`,
    { i: { id: a.id, metadataSchemaName: schema, metadata: JSON.stringify(next) } });
  console.log('\nWritten.');
} catch (e) {
  console.error('\nWrite failed:', e.message, JSON.stringify(e.details || '').slice(0, 400));
  process.exit(1);
}
const after = await getAssetMetadata(token, a.assetId, damBase);
console.log(`Schema ${schema} after: ${after[schema] ? JSON.stringify(after[schema]) : 'not present'}`);
