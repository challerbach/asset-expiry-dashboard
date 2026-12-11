// Takes a snapshot of the hub in DC_HUB_ID into the database (DATABASE_URL), like the cron job does,
// and prints the last sync runs. Usage: npm run sync
import { loadEnv } from '../lib/env.mjs';
import { credentialsFor, damBase } from '../lib/http.mjs';
import { dbEnabled, lastRuns } from '../lib/db.mjs';
import { syncHub } from '../lib/sync.mjs';

const env = loadEnv();
if (!dbEnabled()) { console.log('Set DATABASE_URL in .env first (e.g. from the Neon integration in Vercel).'); process.exit(1); }
const hub = (env.DC_HUB_ID || '').toLowerCase();
const creds = credentialsFor(hub) || env;
const r = await syncHub(hub, creds, {
  schema: env.EXPIRY_SCHEMA || 'hbrightsv1', field: env.EXPIRY_FIELD || '07rightsexpiry',
  types: (env.ASSET_TYPES || 'IMAGE,VIDEO').split(','), damBase: damBase(), trigger: 'script'
});
console.log(`Hub ${hub}: ${r.total} assets stored from ${r.contentHub?.endpoint ?? 'default Content Hub'} at ${r.syncedAt}`);
console.log(`${r.stats.requests} GraphQL requests, ${r.stats.rateLimited} rate limited, ${r.stats.ms} ms, ${r.stats.metadataErrors} metadata errors\n`);
console.log('Last sync runs:');
for (const x of await lastRuns(hub)) console.log(`  ${new Date(x.started_at).toISOString()}  ${x.trigger.padEnd(10)} ${x.ok ? 'ok   ' : 'FAIL '} ${x.total ?? ''} assets, ${x.requests ?? ''} requests, ${x.ms ?? ''} ms ${x.error ?? ''}`);
