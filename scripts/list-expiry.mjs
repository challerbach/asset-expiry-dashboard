// Prints the hub's real assets as a traffic light.
// Usage: npm run list-expiry
import { loadEnv } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken, fetchAssetsWithField, gqlStats } from '../lib/amplience.mjs';
import { classify } from '../lib/expiry.mjs';

const env = loadEnv();
const schema = env.EXPIRY_SCHEMA || 'hbrightsv1';
const field = env.EXPIRY_FIELD || '07rightsexpiry';
const types = (env.ASSET_TYPES || 'IMAGE,VIDEO').split(',');

const t0 = Date.now();
// Credentials of the hub (AMPLIENCE_PAT_<hubId> etc.), falling back to the unsuffixed ones.
// HUB_SCOPE=0 loads through assetSearch instead (the token's default Content Hub), for comparison.
const hub = (env.DC_HUB_ID || '').toLowerCase();
const creds = credentialsFor(hub) || env;
const scoped = hub && env.HUB_SCOPE !== '0';
const { total, byType, byRepository, contentHub, assets, source } = await fetchAssetsWithField(await getToken(creds), { hubId: scoped ? hub : undefined, schema, field, types, damBase: (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '') });
const rows = assets.map(a => ({ ...a, ...classify(a.expiryRaw, new Date(), undefined, a.hasSchema, a.metadataError) }));
const count = (z) => rows.filter(r => r.zone === z).length;

const errs = rows.filter(r => r.metadataError);
const repos = rows.reduce((m, r) => (m[r.assetRepositoryId] = (m[r.assetRepositoryId] || 0) + 1, m), {});
if (contentHub) console.log(`Content Hub of hub ${hub}: ${contentHub.endpoint} (${contentHub.mediaHubName}), repositories: ${contentHub.repositories.join(', ')}`);
else console.log('Content Hub: default of these credentials (assetSearch)');
if (byRepository) console.log('Assets per repository (folders / all types and statuses / used):', Object.fromEntries(Object.entries(byRepository).map(([k, v]) => [k, `${v.folders} / ${v.total} / ${v.used}`])));
else console.log('Assets per repository:', repos);
console.log('Metadata source:', source);
if (errs.length) console.log(`Metadata not readable for ${errs.length} assets, e.g.: ${errs[0].metadataError}`);
for (const [type, t] of Object.entries(byType || {})) {
  if (t.loaded !== t.total) console.log(`WARNING: ${type}: search reports ${t.total} assets, but ${t.loaded} were loaded (paging stopped early?)`);
}
const st = gqlStats();
console.log(`GraphQL requests: ${st.requests}${st.rateLimited ? ` (${st.rateLimited} rate limited and retried)` : ''}`);
console.log(`${total} active assets (${types.join(', ')}) loaded in ${Date.now() - t0} ms (schema ${schema}, field ${field})\n`);
console.log(`Expired ${count('red')} | within 7 days ${count('orange')} | within 30 days ${count('yellow')} | valid ${count('green')} | not readable ${count('unclear')} | empty field ${count('empty')} | no schema ${count('noschema')}\n`);
if (rows.length && count('noschema') === rows.length) {
  console.log(`No asset has the schema "${schema}". This hub probably stores the expiry date elsewhere.`);
  console.log('Run "npm run find-schemas" to list the schemas and fields used on this hub, then set EXPIRY_SCHEMA and EXPIRY_FIELD in .env.\n');
}
for (const r of rows.filter(r => r.days !== null || r.zone === 'unclear').sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9))) {
  console.log(`${r.zone.padEnd(8)} ${String(r.days ?? '').padStart(5)}  ${String(r.expiryRaw).padEnd(12)} ${r.published ? 'pub  ' : 'unpub'}  ${r.name}`);
}
