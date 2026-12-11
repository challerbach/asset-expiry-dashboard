// Takes a snapshot of one hub: loads all assets with the mapped expiry field live from Amplience
// and stores them. Used by the cron job (api/sync.js), by a manual refresh (api/assets.js ?fresh=1)
// and locally (npm run sync).
import { getToken, fetchAssetsWithField, gqlStats } from './amplience.mjs';
import { saveSnapshot, startRun, finishRun } from './db.mjs';

export async function syncHub(hub, creds, { schema, field, types, damBase, trigger = 'manual' }) {
  const runId = await startRun(hub, trigger);
  const before = gqlStats();
  const t0 = Date.now();
  try {
    const r = await fetchAssetsWithField(await getToken(creds), { hubId: hub, schema, field, types, damBase });
    const syncedAt = new Date().toISOString();
    await saveSnapshot(hub, { schema, field, types, contentHub: r.contentHub, assets: r.assets, syncedAt });
    const after = gqlStats();
    const stats = {
      ok: true, total: r.total, metadataErrors: r.assets.filter((a) => a.metadataError).length,
      requests: after.requests - before.requests, rateLimited: after.rateLimited - before.rateLimited, ms: Date.now() - t0
    };
    await finishRun(runId, stats);
    return { ...r, syncedAt, stats };
  } catch (e) {
    await finishRun(runId, { ok: false, ms: Date.now() - t0, error: e.message.slice(0, 1000) }).catch(() => {});
    throw e;
  }
}
