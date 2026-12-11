// GET /api/sync   Cron job (vercel.json): refreshes the snapshot of every hub the dashboard has been opened in.
// Vercel sends "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set; other callers are refused.
// Hubs run one after another, so the 60 requests per minute limit is shared fairly.
import { send, damBase, credentialsFor } from '../lib/http.mjs';
import { loadEnv } from '../lib/env.mjs';
import { dbEnabled, listConfigs } from '../lib/db.mjs';
import { syncHub } from '../lib/sync.mjs';

const env = loadEnv();

export default async function handler(req, res) {
  const secret = env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return send(res, 401, { error: 'Not authorised' });
  if (!dbEnabled()) return send(res, 200, { skipped: 'No snapshot store configured (Vercel Blob or DATABASE_URL)' });
  const results = [];
  for (const cfg of await listConfigs()) {
    const creds = credentialsFor(cfg.hub_id);
    if (!creds) { results.push({ hub: cfg.hub_id, error: 'No credentials configured' }); continue; }
    try {
      const r = await syncHub(cfg.hub_id, creds, {
        schema: cfg.schema_name, field: cfg.field_name, types: cfg.asset_types.split(','), damBase: damBase(), trigger: 'cron'
      });
      results.push({ hub: cfg.hub_id, total: r.total, ...r.stats });
    } catch (e) {
      results.push({ hub: cfg.hub_id, error: e.message });
    }
  }
  send(res, 200, { results });
}
