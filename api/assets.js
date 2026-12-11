// GET /api/assets?schema=sgrightsv1&field=07rightsexpiry[&types=IMAGE,VIDEO][&fresh=1]   (header x-hub-id, x-extension-key)
// Returns all active assets with the raw value of the mapped expiry field.
// The traffic light is computed in the frontend, so thresholds change without a new request.
//
// With a database (DATABASE_URL): answers from the last snapshot, which the cron job (api/sync.js)
// refreshes. A live load (and a new snapshot) happens on ?fresh=1, on the first request of a hub,
// and when the mapping in the request differs from the snapshot's.
// Without a database: live load with a 60 s in-memory cache, as before.
import { send, authProblem, authorized, damBase, hubOf, credentialsFor } from '../lib/http.mjs';
import { getToken, fetchAssetsWithField, ASSET_TYPES, DEFAULT_TYPES } from '../lib/amplience.mjs';
import { dbEnabled, getConfig, loadSnapshot } from '../lib/db.mjs';
import { syncHub } from '../lib/sync.mjs';

const cache = new Map();
const TTL = 60_000;

const publicAsset = (a) => ({
  id: a.id, assetId: a.assetId, name: a.name, label: a.label, published: a.published,
  thumbUrl: a.thumbUrl, thumbFile: a.thumbFile, mimeType: a.mimeType, folderId: a.folderId, repositoryId: a.assetRepositoryId, type: a.type,
  expiryRaw: a.expiryRaw, hasSchema: a.hasSchema, metadataError: a.metadataError
});

function body({ hub, schema, field, types, assets, contentHub, source, loadedAt, ms, restErrorSample = null, extra = {} }) {
  const failed = assets.filter((a) => a.metadataError);
  return {
    hub, contentHub, schema, field, types, total: assets.length, metadataSource: source, restErrorSample,
    metadataErrors: failed.length, metadataErrorSample: failed[0]?.metadataError || null, loadedAt, ms,
    assets: assets.map(publicAsset), ...extra
  };
}

export default async function handler(req, res) {
  const hub = hubOf(req);
  if (!authorized(req, hub)) return send(res, 401, { error: authProblem(req, hub) });
  const creds = credentialsFor(hub);
  if (!creds) return send(res, 403, { error: `No credentials configured for hub ${hub || '(none)'}` });
  const url = new URL(req.url, 'http://x');
  const schema = url.searchParams.get('schema') || 'hbrightsv1';
  const field = url.searchParams.get('field') || '07rightsexpiry';
  const asked = (url.searchParams.get('types') || '').split(',').map((t) => t.trim().toUpperCase()).filter((t) => ASSET_TYPES.includes(t));
  const types = asked.length ? [...new Set(asked)] : DEFAULT_TYPES;
  const fresh = url.searchParams.has('fresh');
  const t0 = Date.now();

  try {
    if (dbEnabled()) {
      const cfg = await getConfig(hub);
      const sameMapping = cfg && cfg.schema_name === schema && cfg.field_name === field && cfg.asset_types === types.join(',');
      if (!fresh && sameMapping && cfg.synced_at) {
        const assets = await loadSnapshot(hub);
        return send(res, 200, body({ hub, schema, field, types, assets, contentHub: cfg.content_hub, source: 'database',
          loadedAt: new Date(cfg.synced_at).toISOString(), ms: Date.now() - t0, extra: { cached: true } }));
      }
      const r = await syncHub(hub, creds, { schema, field, types, damBase: damBase(), trigger: fresh ? 'refresh' : 'first-load' });
      return send(res, 200, body({ hub, schema, field, types, assets: r.assets, contentHub: r.contentHub, source: r.source,
        loadedAt: r.syncedAt, ms: Date.now() - t0, restErrorSample: r.restErrorSample, extra: { requests: r.stats.requests } }));
    }

    const key = `${hub}/${schema}/${field}/${types.join(',')}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL && !fresh) return send(res, 200, { ...hit.data, cached: true });
    const r = await fetchAssetsWithField(await getToken(creds), { hubId: hub, schema, field, damBase: damBase(), types });
    const data = body({ hub, schema, field, types, assets: r.assets, contentHub: r.contentHub, source: r.source,
      loadedAt: new Date().toISOString(), ms: Date.now() - t0, restErrorSample: r.restErrorSample });
    cache.set(key, { at: Date.now(), data });
    send(res, 200, data);
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
