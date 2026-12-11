// GET /api/assets?schema=hbrightsv1&field=07rightsexpiry[&fresh=1]   (header x-hub-id, x-extension-key)
// Returns all active assets with the raw value of the mapped expiry field.
// The traffic light is computed in the frontend, so thresholds change without a new request.
import { send, authProblem, authorized, damBase, hubOf, credentialsFor } from '../lib/http.mjs';
import { getToken, fetchAssetsWithField, ASSET_TYPES, DEFAULT_TYPES } from '../lib/amplience.mjs';

const cache = new Map();
const TTL = 60_000;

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
  const key = `${hub}/${schema}/${field}/${types.join(',')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL && !url.searchParams.has('fresh')) return send(res, 200, { ...hit.data, cached: true });
  try {
    const t0 = Date.now();
    const { total, assets, source, restErrorSample, contentHub } = await fetchAssetsWithField(await getToken(creds), { hubId: hub, schema, field, damBase: damBase(), types });
    const failed = assets.filter((a) => a.metadataError);
    const data = {
      hub, contentHub, schema, field, types, total, metadataSource: source, restErrorSample,
      metadataErrors: failed.length, metadataErrorSample: failed[0]?.metadataError || null, loadedAt: new Date().toISOString(), ms: Date.now() - t0,
      assets: assets.map((a) => ({
        id: a.id, assetId: a.assetId, name: a.name, label: a.label, published: a.published,
        thumbUrl: a.thumbUrl, thumbFile: a.thumbFile, mimeType: a.mimeType, folderId: a.folderId, repositoryId: a.assetRepositoryId, type: a.type,
        expiryRaw: a.expiryRaw, hasSchema: a.hasSchema, metadataError: a.metadataError
      }))
    };
    cache.set(key, { at: Date.now(), data });
    send(res, 200, data);
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
