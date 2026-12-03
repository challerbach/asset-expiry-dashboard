// GET /api/assets?schema=hbrightsv1&field=07rightsexpiry[&fresh=1]
// Returns all active assets with the raw value of the mapped expiry field.
// The traffic light is computed in the frontend, so thresholds change without a new request.
import { env, send, authorized, damBase } from '../lib/http.mjs';
import { getToken, fetchAssetsWithField } from '../lib/amplience.mjs';

const cache = new Map();
const TTL = 60_000;

export default async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { error: 'Not authorised' });
  const url = new URL(req.url, 'http://x');
  const schema = url.searchParams.get('schema') || env.EXPIRY_SCHEMA || 'hbrightsv1';
  const field = url.searchParams.get('field') || env.EXPIRY_FIELD || '07rightsexpiry';
  const key = `${schema}/${field}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL && !url.searchParams.has('fresh')) return send(res, 200, { ...hit.data, cached: true });
  try {
    const t0 = Date.now();
    const { total, assets } = await fetchAssetsWithField(await getToken(env), { schema, field, damBase: damBase() });
    const data = {
      schema, field, total, loadedAt: new Date().toISOString(), ms: Date.now() - t0,
      assets: assets.map(a => ({
        id: a.id, assetId: a.assetId, name: a.name, label: a.label, published: a.published,
        thumbUrl: a.thumbUrl, folderId: a.folderId, repositoryId: a.assetRepositoryId, type: a.type,
        expiryRaw: a.expiryRaw, hasSchema: a.hasSchema, metadataError: a.metadataError
      }))
    };
    cache.set(key, { at: Date.now(), data });
    send(res, 200, data);
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
