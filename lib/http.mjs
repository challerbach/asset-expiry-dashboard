// Small helpers so the same handlers run on Vercel and in the local dev server.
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

// Simple protection for the demo: a shared key in a header.
// Replace with a real check of the Dynamic Content user for customer rollouts.
export function authorized(req) {
  if (!env.EXTENSION_KEY || env.DEV_NO_AUTH === '1') return true;
  return req.headers['x-extension-key'] === env.EXTENSION_KEY;
}

export const damBase = () => (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
