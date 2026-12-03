// Registers (or updates) the Asset Expiry dashboard extension on the Dynamic Content hub,
// with its installation parameters, through the Content Management API.
// Adapted from audit-dashboard_v2/scripts/dashboard-extension.mjs. Preview unless --apply is given.
// Usage: npm run register-extension -- https://<your-app>.vercel.app [--apply]
import { loadEnv } from '../lib/env.mjs';
import { getToken } from '../lib/amplience.mjs';

const DC = 'https://api.amplience.net/v2/content';
const EXTENSION = { name: 'asset-expiry-dashboard', label: 'Asset Expiry', description: 'Shows DAM assets whose usage rights expire soon and supports taking them down.' };
// The extension calls only its own API functions, so it needs no Content Management API access yet.
// Stage 3 (swapping references) runs through the proxy as well.
const SETTINGS = { API: { READ: false, EDIT: false }, SANDBOX: { SAME_ORIGIN: true, MODALS: false, NAVIGATION: false, POPUPS: false, DOWNLOADS: false, FORMS: true } };

const env = loadEnv();
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const url = args.find((a) => /^https?:\/\//.test(a));
if (!url) { console.error('Usage: npm run register-extension -- https://<your-app>.vercel.app [--apply]'); process.exit(1); }
if (!env.DC_HUB_ID) { console.error('DC_HUB_ID missing in .env'); process.exit(1); }
const hubKey = env[`EXTENSION_KEY_${env.DC_HUB_ID}`] || env.EXTENSION_KEY;
if (!hubKey) { console.error(`Set EXTENSION_KEY_${env.DC_HUB_ID} (or EXTENSION_KEY) in .env first.`); process.exit(1); }

const params = {
  key: hubKey,
  schema: env.EXPIRY_SCHEMA || 'hbrightsv1',
  field: env.EXPIRY_FIELD || '07rightsexpiry',
  soonDays: 7,
  upcomingDays: 30,
  assetTypes: (env.ASSET_TYPES || 'IMAGE,VIDEO').split(','),
  // Dynamic Media endpoint for previews; defaults to the hub name (set MEDIA_ENDPOINT if it differs)
  mediaEndpoint: env.MEDIA_ENDPOINT || undefined
};

async function dc(token, method, path, body) {
  const r = await fetch(`${DC}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${j.errors?.map((e) => e.message).join('; ') || ''}`);
  return j;
}
const parse = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : s; } catch { return s; } };
const same = (a, b) => JSON.stringify(parse(a)) === JSON.stringify(parse(b));

const token = await getToken(env);
if (!params.mediaEndpoint) params.mediaEndpoint = (await dc(token, 'GET', `/hubs/${env.DC_HUB_ID}`)).name;
const list = (await dc(token, 'GET', `/hubs/${env.DC_HUB_ID}/extensions?size=100`))._embedded?.extensions ?? [];
const current = list.find((e) => e.name === EXTENSION.name) ?? list.find((e) => e.category === 'DASHBOARD' && e.url === url);
const wanted = { url, category: 'DASHBOARD', parameters: JSON.stringify(params), settings: JSON.stringify(SETTINGS) };
const shown = { ...params, key: '***' };

console.log(`Vercel needs for this hub: AMPLIENCE_PAT_${env.DC_HUB_ID} and EXTENSION_KEY_${env.DC_HUB_ID} (same value as below).\n`);
console.log(`Hub: ${env.DC_HUB_ID}\nURL: ${url}\nInstallation parameters: ${JSON.stringify(shown)}`);
if (!current) {
  console.log(`\nNot registered yet. Will create dashboard extension "${EXTENSION.label}".`);
  if (!apply) { console.log('Preview only. Add --apply to register.'); process.exit(0); }
  const created = await dc(token, 'POST', `/hubs/${env.DC_HUB_ID}/extensions`, { ...EXTENSION, ...wanted });
  console.log(`Registered "${created.label}" (${created.id}). Open the hub dashboard in Dynamic Content to see it.`);
} else {
  const changes = Object.entries(wanted).filter(([k, v]) => !same(current[k], v)).map(([k]) => k);
  if (!changes.length) { console.log(`\n"${current.label}" is up to date.`); process.exit(0); }
  console.log(`\n"${current.label}" exists; differs in: ${changes.join(', ')}.`);
  if (!apply) { console.log('Preview only. Add --apply to update.'); process.exit(0); }
  await dc(token, 'PATCH', `/extensions/${current.id}`, Object.fromEntries(changes.map((k) => [k, wanted[k]])));
  console.log(`Updated "${current.label}".`);
}
