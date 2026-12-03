// Why does an asset have no preview? Prints publish state and tries the preview URLs. No secrets printed.
// Usage: npm run check-preview -- "<asset name>"
import { loadEnv } from '../lib/env.mjs';
import { getToken, gql } from '../lib/amplience.mjs';

const env = loadEnv();
const name = process.argv[2];
if (!name) { console.error('Usage: npm run check-preview -- "<asset name>"'); process.exit(1); }
const token = await getToken(env);
const n = (await gql(token, `query($kw:String){ assetSearch(keyword:$kw, first:10){ edges{ node{
  id assetId name label filename published status lastPublishStatus lastPublishDate lastSuccessfulPublishStatus
  thumbUrl thumbFile file assetRepositoryId mimeType } } } }`, { kw: name })).assetSearch.edges.map((e) => e.node).find((x) => x.name === name);
if (!n) { console.error('Asset not found'); process.exit(1); }
console.log({ ...n, id: undefined });
const endpoints = [...new Set([env.MEDIA_ENDPOINT, 'christiandemo', 'democore320'].filter(Boolean))];
const tries = [
  ...endpoints.map((e) => [`Dynamic Media (${e})`, `https://cdn.media.amplience.net/i/${e}/${encodeURIComponent(n.name)}.json`, {}]),
  ['DAM thumbnail, no auth', n.thumbUrl, {}],
  ['DAM thumbnail, with token', n.thumbUrl, { Authorization: `Bearer ${token}` }]
];
for (const [label, url, headers] of tries) {
  if (!url) continue;
  try {
    const r = await fetch(url, { headers, redirect: 'manual' });
    console.log(`${String(r.status).padEnd(4)} ${label}  ${r.headers.get('content-type') || ''}`);
  } catch (e) { console.log(`ERR  ${label}  ${e.cause?.code || e.message}`); }
}
