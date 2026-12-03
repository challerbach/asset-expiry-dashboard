// POST /api/publish  { itemId }   Publishes one content item.
import { send, readJson, guard } from '../lib/http.mjs';
import { getToken } from '../lib/amplience.mjs';
import { publishItem } from '../lib/usage.mjs';

export default async function handler(req, res) {
  const g = guard(req, res, 'POST');
  if (!g) return;
  try {
    const { itemId } = await readJson(req);
    if (!itemId) return send(res, 400, { error: 'itemId is required' });
    send(res, 200, await publishItem(await getToken(g.creds), itemId));
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
