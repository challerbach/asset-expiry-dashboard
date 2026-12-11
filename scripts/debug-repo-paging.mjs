// Debug: does paging through Repository.assets return every asset once? Is a known asset among them?
// Usage: npm run debug-repo-paging -- <knownAssetId>
import { loadEnv } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken, resolveContentHub, gql } from '../lib/amplience.mjs';

const env = loadEnv();
const hub = (env.DC_HUB_ID || '').toLowerCase();
const known = process.argv[2];
const token = await getToken(credentialsFor(hub) || env);
const ch = await resolveContentHub(token, hub);
for (const repo of ch.repositories) {
  const seen = [];
  let after = null, total = 0, pages = 0;
  for (; pages < 200; pages++) {
    const c = (await gql(token, `query($id:ID!,$after:String){ node(id:$id){ ... on AssetRepository { assets(first:50, after:$after){ total pageInfo { hasNextPage endCursor } edges { cursor node { assetId name type status } } } } } }`, { id: repo.id, after })).node.assets;
    total = c.total;
    seen.push(...c.edges.map((e) => e.node));
    if (pages < 3) console.log(`  ${repo.label} page ${pages + 1}: ${c.edges.length} items, hasNextPage ${c.pageInfo.hasNextPage}, endCursor ${c.pageInfo.endCursor}, first ${c.edges[0]?.node.name}`);
    if (!c.pageInfo.hasNextPage) break;
    after = c.pageInfo.endCursor;
  }
  const unique = new Set(seen.map((a) => a.assetId));
  console.log(`${repo.label}: total ${total}, pages ${pages + 1}, loaded ${seen.length}, unique ${unique.size}${known ? `, contains ${known}: ${unique.has(known)}` : ''}\n`);
}
