// Calls the deployed API like the extension does and summarises the answer. Prints no secrets.
// Usage: npm run check-deployment [-- https://asset-expiry-dashboard.vercel.app]
import { loadEnv } from '../lib/env.mjs';

const env = loadEnv();
// Usage: npm run check-deployment [-- <url>] [-- --hub <hubId>]
const args = process.argv.slice(2);
const hubArg = args.includes('--hub') ? args[args.indexOf('--hub') + 1] : null;
const base = (args.find((a) => /^https?:\/\//.test(a)) || 'https://asset-expiry-dashboard.vercel.app').replace(/\/$/, '');
const hub = hubArg || env.DC_HUB_ID;
const key = env[`EXTENSION_KEY_${hub}`] || env.EXTENSION_KEY;
// With --hub the mapping of that hub can be given as --schema / --field; else .env, else the demo hub's
const schema = (args.includes('--schema') && args[args.indexOf('--schema') + 1]) || (hubArg ? 'hbrightsv1' : env.EXPIRY_SCHEMA || 'hbrightsv1');
const field = (args.includes('--field') && args[args.indexOf('--field') + 1]) || (hubArg ? '07rightsexpiry' : env.EXPIRY_FIELD || '07rightsexpiry');

const r = await fetch(`${base}/api/assets?schema=${schema}&field=${field}&fresh=1`, { headers: { 'x-hub-id': hub, 'x-extension-key': key } });
const j = await r.json().catch(() => ({}));
console.log(`HTTP ${r.status}`);
if (!r.ok) { console.log(j); process.exit(1); }
const a = j.assets || [];
console.log({
  hub: j.hub, contentHub: j.contentHub ? `${j.contentHub.endpoint} (${j.contentHub.repositories.join(', ')})` : '(not reported: old code or assetSearch)', schema: j.schema, field: j.field, total: j.total, ms: j.ms, cached: !!j.cached,
  metadataSource: j.metadataSource, restErrorSample: j.restErrorSample,
  metadataErrors: j.metadataErrors, metadataErrorSample: j.metadataErrorSample,
  withSchema: a.filter((x) => x.hasSchema).length,
  withExpiry: a.filter((x) => x.expiryRaw).length,
  withError: a.filter((x) => x.metadataError).length
});
const grace = a.find((x) => /Grace_Look4_Hero/.test(x.name));
console.log('Grace asset:', grace ? { assetId: grace.assetId, hasSchema: grace.hasSchema, expiryRaw: grace.expiryRaw, metadataError: grace.metadataError } : 'not in list');
console.log('Response has field metadataErrors (new code deployed):', 'metadataErrors' in j);
