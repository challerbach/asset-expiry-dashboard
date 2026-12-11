// POST /api/unpublish  { "id": "<GraphQL asset ID>" }   (header x-hub-id, x-extension-key)
import { send, authProblem, readJson, authorized, hubOf, credentialsFor } from '../lib/http.mjs';
import { getToken, unpublishAsset } from '../lib/amplience.mjs';
import { dbEnabled, markPublished } from '../lib/db.mjs';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const hub = hubOf(req);
  if (!authorized(req, hub)) return send(res, 401, { error: authProblem(req, hub) });
  const creds = credentialsFor(hub);
  if (!creds) return send(res, 403, { error: `No credentials configured for hub ${hub || '(none)'}` });
  try {
    const { id } = await readJson(req);
    if (!id) return send(res, 400, { error: 'id is missing' });
    const jobId = await unpublishAsset(await getToken(creds), id);
    // Keep the stored snapshot in step until the next sync
    if (dbEnabled()) await markPublished(hub, id, false).catch(() => {});
    send(res, 200, { ok: true, jobId });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
