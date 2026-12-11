// Lists the metadata schemas and fields used on a hub, to find where the expiry date lives.
// Reads a sample of assets through the DAM REST API, which returns every schema of an asset.
// The REST host is only reachable from a machine with company DNS or VPN (not from Vercel).
// Usage: npm run find-schemas            (sample of 300 images and videos)
//        SAMPLE=1000 npm run find-schemas
import { loadEnv } from '../lib/env.mjs';
import { getToken, listAssets, getAssetMetadata } from '../lib/amplience.mjs';

const env = loadEnv();
const sample = Number(env.SAMPLE || 300);
const types = (env.ASSET_TYPES || 'IMAGE,VIDEO').split(',');
const damBase = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
const token = await getToken(env);

const perType = Math.ceil(sample / types.length);
const { assets } = await listAssets(token, { types, pageSize: 50, maxPages: Math.ceil(perType / 50) });
const picked = assets.slice(0, sample);
console.log(`Reading metadata of ${picked.length} assets through ${damBase} ...`);

// Date strings, or epoch timestamps in ms between 2000 and 2100 (DAM date fields are often stored that way).
const looksLikeDate = (v) => (typeof v === 'string' && (/^\d{4}-\d{2}-\d{2}/.test(v) || /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(v)))
  || (typeof v === 'number' && v > 946684800000 && v < 4102444800000);
const schemas = new Map();
let failed = 0, firstError = null, i = 0;

await Promise.all(Array.from({ length: 4 }, async () => {
  while (i < picked.length) {
    const a = picked[i++];
    try {
      const meta = await getAssetMetadata(token, a.assetId, damBase);
      for (const [name, values] of Object.entries(meta)) {
        const s = schemas.get(name) || { assets: 0, fields: new Map() };
        s.assets++;
        for (const [f, v] of Object.entries(values || {})) {
          const fs = s.fields.get(f) || { filled: 0, dates: 0, example: null };
          if (v !== null && v !== '' && !(Array.isArray(v) && !v.length)) { fs.filled++; fs.example ??= v; }
          if (looksLikeDate(v)) fs.dates++;
          s.fields.set(f, fs);
        }
        schemas.set(name, s);
      }
    } catch (e) {
      failed++; firstError ??= e.message;
    }
  }
}));

if (failed) console.log(`Metadata failed for ${failed} assets, e.g.: ${firstError}`);
if (failed === picked.length && /ENOTFOUND|network/i.test(firstError || '')) {
  console.log('The DAM REST host is not reachable from here. Connect to the VPN or company network and try again.');
}
if (!schemas.size) { console.log('No metadata schemas found on the sampled assets.'); process.exit(0); }

console.log(`\nSchemas on ${picked.length - failed} sampled assets (fields with date values marked *):\n`);
for (const [name, s] of [...schemas].sort((a, b) => b[1].assets - a[1].assets)) {
  console.log(`${name}  (${s.assets} assets)`);
  for (const [f, fs] of [...s.fields].sort((a, b) => b[1].dates - a[1].dates || b[1].filled - a[1].filled)) {
    const shown = typeof fs.example === 'number' && looksLikeDate(fs.example) ? `${fs.example} (${new Date(fs.example).toISOString().slice(0, 10)})` : JSON.stringify(fs.example);
    const ex = fs.example == null ? '' : `  e.g. ${String(shown).slice(0, 50)}`;
    console.log(`  ${fs.dates ? '*' : ' '} ${f.padEnd(28)} filled ${String(fs.filled).padStart(4)}${fs.dates ? `, dates ${fs.dates}` : ''}${ex}`);
  }
}
console.log('\nSet the schema and field in .env, e.g. EXPIRY_SCHEMA=<schema> EXPIRY_FIELD=<field>, then run npm run list-expiry.');
