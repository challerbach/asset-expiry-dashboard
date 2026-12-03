// POST /api/swap  { itemId, expectedVersion, from: { assetId, name }, to: { assetId, name } }
// Saves a new version of the content item with the references swapped. Does not publish.
import { send, readJson, guard } from '../lib/http.mjs';
import { getToken } from '../lib/amplience.mjs';
import { swapInItem } from '../lib/usage.mjs';

export default async function handler(req, res) {
  const g = guard(req, res, 'POST');
  if (!g) return;
  try {
    const { itemId, expectedVersion, from, to } = await readJson(req);
    if (!itemId || !from?.name || !to?.name || !to?.assetId) return send(res, 400, { error: 'itemId, from and to are required' });
    send(res, 200, await swapInItem(await getToken(g.creds), itemId, { from, to, expectedVersion }));
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
