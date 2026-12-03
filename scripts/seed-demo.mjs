// Seeds demo data: sets expiry dates on assets WITHOUT the rights schema, spread across all zones.
// Existing data is not touched. Without --apply it is a preview only.
// Usage: npm run seed-demo [-- --apply]
import { loadEnv } from '../lib/env.mjs';
import { getToken, gql, fetchAssetsWithField } from '../lib/amplience.mjs';

const env = loadEnv();
const schema = env.EXPIRY_SCHEMA || 'hbrightsv1';
const field = env.EXPIRY_FIELD || '07rightsexpiry';
const damBase = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
const apply = process.argv.includes('--apply');

// Days relative to today: 4 expired, 5 within 7 days, 7 within 30 days, 12 valid
const OFFSETS = [-21, -9, -3, -1, 0, 2, 3, 5, 7, 9, 12, 15, 18, 22, 26, 30, 38, 45, 60, 75, 90, 120, 150, 180, 240, 300, 365, 540];

const pad = n => String(n).padStart(2, '0');
const t = new Date();
const dateIn = d => { const x = new Date(t.getFullYear(), t.getMonth(), t.getDate() + d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };

const token = await getToken(env);
const { assets } = await fetchAssetsWithField(token, { schema, field, damBase });
const free = assets.filter(a => !a.hasSchema && !a.metadataError).sort((a, b) => a.name.localeCompare(b.name));
// spread evenly across the list so more than one campaign is affected
const step = Math.max(1, Math.floor(free.length / OFFSETS.length));
const plan = OFFSETS.slice(0, free.length).map((d, i) => ({ asset: free[i * step] || free[i], date: dateIn(d), days: d }));

console.log(`${free.length} assets without schema, ${plan.length} will be seeded:\n`);
for (const p of plan) console.log(`${String(p.days).padStart(4)}  ${p.date}  ${p.asset.name}`);
if (!apply) { console.log('\nPreview only. Run "npm run seed-demo -- --apply" to write.'); process.exit(0); }

let ok = 0;
for (const p of plan) {
  try {
    await gql(token, `mutation($i:UpdateAssetMetadataInput!){ updateAssetMetadata(input:$i){ id } }`,
      { i: { id: p.asset.id, metadataSchemaName: schema, metadata: JSON.stringify({ [field]: p.date }) } });
    ok++;
  } catch (e) { console.error(`Failed for ${p.asset.name}: ${e.message}`); }
}
console.log(`\n${ok} of ${plan.length} written. Check with: npm run list-expiry`);
