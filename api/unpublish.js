// POST /api/unpublish  { "id": "<GraphQL Asset-ID>" }
import { env, send, readJson, authorized } from '../lib/http.mjs';
import { getToken, unpublishAsset } from '../lib/amplience.mjs';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!authorized(req)) return send(res, 401, { error: 'Not authorised' });
  try {
    const { id } = await readJson(req);
    if (!id) return send(res, 400, { error: 'id is missing' });
    const jobId = await unpublishAsset(await getToken(env), id);
    send(res, 200, { ok: true, jobId });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
