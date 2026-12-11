// Takes a snapshot of the hub in DC_HUB_ID into the store (Vercel Blob or Postgres), like the cron job does,
// and prints the last sync runs. Usage: npm run sync
import { loadEnv } from '../lib/env.mjs';
import { credentialsFor, damBase } from '../lib/http.mjs';
import { dbEnabled, lastRuns, storeName } from '../lib/db.mjs';
import { syncHub } from '../lib/sync.mjs';

const env = loadEnv();
if (!dbEnabled()) { console.log('Set BLOB_READ_WRITE_TOKEN (Vercel Blob store) or DATABASE_URL (Postgres) in .env first.'); process.exit(1); }
console.log(`Store: ${storeName()}`);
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
