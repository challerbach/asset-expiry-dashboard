// GET /api/usages?assetId=<uuid>&name=<asset name>   (header x-hub-id, x-extension-key)
// Content items in the hub that reference the asset, with the kind of each reference.
import { send, guard } from '../lib/http.mjs';
import { getToken } from '../lib/amplience.mjs';
import { findUsages } from '../lib/usage.mjs';

export default async function handler(req, res) {
  const g = guard(req, res, 'GET');
  if (!g) return;
  const url = new URL(req.url, 'http://x');
  const assetId = url.searchParams.get('assetId');
  const name = url.searchParams.get('name');
  if (!assetId || !name) return send(res, 400, { error: 'assetId and name are required' });
  try {
    const items = await findUsages(await getToken(g.creds), g.hub, { assetId, name });
    send(res, 200, { assetId, name, items });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
