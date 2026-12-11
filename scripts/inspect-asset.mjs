// Shows one asset with all its metadata schemas and values, to see how a hub stores the expiry date.
// Usage: npm run inspect-asset -- <assetId (UUID)>
// Uses the credentials of DC_HUB_ID (AMPLIENCE_PAT_<hubId> etc.), else the unsuffixed ones.
import { loadEnv } from '../lib/env.mjs';
import { credentialsFor } from '../lib/http.mjs';
import { getToken, gql, getAssetMetadata } from '../lib/amplience.mjs';

const env = loadEnv();
const assetId = process.argv[2];
if (!assetId) { console.log('Usage: npm run inspect-asset -- <assetId>'); process.exit(1); }
const hub = (env.DC_HUB_ID || '').toLowerCase();
const token = await getToken(credentialsFor(hub) || env);
const damBase = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');

try {
  const d = await gql(token, `query($a:[String!]){ assets(assetId:$a){ edges { node { id assetId name type status published assetRepositoryId } } } }`, { a: [assetId] });
  console.log('Asset:', d.assets.edges[0]?.node || 'not found through GraphQL');
} catch (e) { console.log('GraphQL asset lookup:', e.message); }

try {
  const meta = await getAssetMetadata(token, assetId, damBase);
  console.log('\nMetadata schemas and values (DAM REST):');
  for (const [schema, values] of Object.entries(meta)) {
    console.log(`\n${schema}`);
    for (const [k, v] of Object.entries(values || {})) {
      const date = typeof v === 'number' && v > 946684800000 && v < 4102444800000 ? `  (= ${new Date(v).toISOString()})` : '';
      console.log(`  ${k.padEnd(28)} ${JSON.stringify(v).slice(0, 80)} [${Array.isArray(v) ? 'array' : typeof v}]${date}`);
    }
  }
} catch (e) { console.log('\nDAM REST metadata:', e.message); }
