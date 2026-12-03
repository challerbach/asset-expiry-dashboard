// Small helpers so the same handlers run on Vercel and in the local dev server.
// One deployment serves several hubs: credentials and the extension key are stored per hub
// as environment variables with the Dynamic Content hub ID as suffix, e.g.
//   AMPLIENCE_PAT_6a5a546845e1d3334d6639aa, EXTENSION_KEY_6a5a546845e1d3334d6639aa
// (or AMPLIENCE_CLIENT_ID_<hub> / AMPLIENCE_CLIENT_SECRET_<hub> instead of a PAT).
// Unsuffixed variables apply only to the hub in DC_HUB_ID (and to local development).
import { loadEnv } from './env.mjs';

export const env = loadEnv();

export function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}

/** Hub ID from the request (header set by the extension, or ?hub= for direct testing). */
export function hubOf(req) {
  const h = req.headers['x-hub-id'] || new URL(req.url, 'http://x').searchParams.get('hub') || env.DC_HUB_ID || '';
  return /^[a-f0-9]{24}$/i.test(h) ? h.toLowerCase() : '';
}

/** Value for a hub: suffixed variable first, unsuffixed only for the default hub. */
function forHub(name, hub) {
  if (hub && env[`${name}_${hub}`]) return env[`${name}_${hub}`];
  if (!hub || hub === (env.DC_HUB_ID || '').toLowerCase()) return env[name];
  return undefined;
}

/** Credentials for a hub, in the shape getToken() expects; null if the hub is not configured. */
export function credentialsFor(hub) {
  const c = {
    AMPLIENCE_PAT: forHub('AMPLIENCE_PAT', hub),
    AMPLIENCE_CLIENT_ID: forHub('AMPLIENCE_CLIENT_ID', hub),
    AMPLIENCE_CLIENT_SECRET: forHub('AMPLIENCE_CLIENT_SECRET', hub)
  };
  return c.AMPLIENCE_PAT || (c.AMPLIENCE_CLIENT_ID && c.AMPLIENCE_CLIENT_SECRET) ? c : null;
}

/**
 * The request must carry the extension key of exactly this hub, so a key from one hub
 * never opens another hub's data. Demo-level protection: customer rollouts should verify
 * the Dynamic Content user instead.
 */
export function authorized(req, hub) {
  if (env.DEV_NO_AUTH === '1') return true;
  const expected = forHub('EXTENSION_KEY', hub);
  return !!expected && req.headers['x-extension-key'] === expected;
}

/** Explains a failed authorisation without revealing any secret. */
export function authProblem(req, hub) {
  const sent = req.headers['x-extension-key'];
  const expected = forHub('EXTENSION_KEY', hub);
  if (!hub) return 'Not authorised: no hub ID received from the extension';
  if (!expected) return `Not authorised: no EXTENSION_KEY_${hub} configured on the server (add it and redeploy)`;
  if (!sent) return `Not authorised: the extension sent no key for hub ${hub} (check the installation parameter "key")`;
  return `Not authorised: the key sent does not match EXTENSION_KEY_${hub} (${sent.length} vs ${expected.length} characters)`;
}

export const damBase = () => (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');

/**
 * Common checks for every handler: method, hub authorisation and credentials.
 * Returns { hub, creds } or null after sending the error response.
 */
export function guard(req, res, method) {
  if (method && req.method !== method) { send(res, 405, { error: `${method} only` }); return null; }
  const hub = hubOf(req);
  if (!authorized(req, hub)) { send(res, 401, { error: authProblem(req, hub) }); return null; }
  const creds = credentialsFor(hub);
  if (!creds) { send(res, 403, { error: `No credentials configured for hub ${hub || '(none)'}` }); return null; }
  return { hub, creds };
}
