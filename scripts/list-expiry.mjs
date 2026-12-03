// Prints the hub's real assets as a traffic light.
// Usage: npm run list-expiry
import { loadEnv } from '../lib/env.mjs';
import { getToken, fetchAssetsWithField } from '../lib/amplience.mjs';
import { classify } from '../lib/expiry.mjs';

const env = loadEnv();
const schema = env.EXPIRY_SCHEMA || 'hbrightsv1';
const field = env.EXPIRY_FIELD || '07rightsexpiry';
const types = (env.ASSET_TYPES || 'IMAGE,VIDEO').split(',');

const t0 = Date.now();
const { total, assets, source } = await fetchAssetsWithField(await getToken(env), { schema, field, types, damBase: (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '') });
const rows = assets.map(a => ({ ...a, ...classify(a.expiryRaw, new Date(), undefined, a.hasSchema) }));
const count = (z) => rows.filter(r => r.zone === z).length;

const errs = rows.filter(r => r.metadataError);
const repos = rows.reduce((m, r) => (m[r.assetRepositoryId] = (m[r.assetRepositoryId] || 0) + 1, m), {});
console.log('Assets per repository:', repos);
console.log('Metadata source:', source);
if (errs.length) console.log(`Metadata not readable for ${errs.length} assets, e.g.: ${errs[0].metadataError}`);
console.log(`${total} active assets (${types.join(', ')}) loaded in ${Date.now() - t0} ms (schema ${schema}, field ${field})\n`);
console.log(`Expired ${count('red')} | within 7 days ${count('orange')} | within 30 days ${count('yellow')} | valid ${count('green')} | not readable ${count('unclear')} | empty field ${count('empty')} | no schema ${count('noschema')}\n`);
for (const r of rows.filter(r => r.days !== null || r.zone === 'unclear').sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9))) {
  console.log(`${r.zone.padEnd(8)} ${String(r.days ?? '').padStart(5)}  ${String(r.expiryRaw).padEnd(12)} ${r.published ? 'pub  ' : 'unpub'}  ${r.name}`);
}
