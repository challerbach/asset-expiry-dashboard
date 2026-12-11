// Shows which hubs the credentials in .env reach, and which Content Hub (DAM) the assets come from.
// Usage: npm run which-hub
import { loadEnv } from '../lib/env.mjs';
import { getToken, gql, listAssets } from '../lib/amplience.mjs';

const env = loadEnv();
const token = await getToken(env);
console.log(`Credentials: ${env.AMPLIENCE_PAT ? 'personal access token (AMPLIENCE_PAT)' : 'client ID and secret'}`);
console.log(`DC_HUB_ID in .env: ${env.DC_HUB_ID || '(not set)'}\n`);

// 1. Dynamic Content hubs these credentials can open
try {
  const r = await fetch('https://api.amplience.net/v2/content/hubs?size=100', { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  const hubs = j._embedded?.hubs || [];
  console.log(`Dynamic Content hubs (${hubs.length}):`);
  for (const h of hubs) console.log(`  ${h.id === env.DC_HUB_ID ? '>' : ' '} ${h.name.padEnd(28)} ${String(h.label || '').padEnd(30)} ${h.id}`);
  if (!hubs.length) console.log(`  none (HTTP ${r.status})`);
} catch (e) { console.log('Dynamic Content hubs: ' + e.message); }

// Scalar fields of a GraphQL type, found by introspection, so no field names are guessed.
async function scalars(type) {
  const t = (await gql(token, `query($n:String!){ __type(name:$n){ fields { name args { name } type { kind name ofType { kind name } } } } }`, { n: type })).__type;
  return (t?.fields || []).filter((f) => !f.args.length && [f.type.kind, f.type.ofType?.kind].includes('SCALAR')).map((f) => f.name);
}
async function objectFields(type) {
  const t = (await gql(token, `query($n:String!){ __type(name:$n){ fields { name args { name } type { kind name ofType { kind name } } } } }`, { n: type })).__type;
  return (t?.fields || []).filter((f) => !f.args.length && (f.type.kind === 'OBJECT' || f.type.ofType?.kind === 'OBJECT')).map((f) => ({ name: f.name, type: f.type.name || f.type.ofType.name }));
}

// 2. The user behind the token
try {
  const vt = (await gql(token, '{ viewer { __typename } }')).viewer?.__typename;
  if (vt) {
    const f = await scalars(vt);
    if (f.length) console.log('\nGraphQL viewer:', (await gql(token, `{ viewer { ${f.join(' ')} } }`)).viewer);
  }
} catch (e) { console.log('\nGraphQL viewer: ' + e.message); }

// 3. Asset repositories of the assets the dashboard sees, with their parent (media hub / organisation)
try {
  const { assets } = await listAssets(token, { types: ['IMAGE', 'VIDEO'] });
  const repos = assets.reduce((m, a) => m.set(a.assetRepositoryId, (m.get(a.assetRepositoryId) || 0) + 1), new Map());
  console.log(`\nAsset repositories (${repos.size}) of ${assets.length} images and videos:`);
  for (const [id, n] of repos) {
    try {
      const tn = (await gql(token, `query($id:ID!){ node(id:$id){ __typename } }`, { id })).node?.__typename;
      if (!tn) { console.log(`  ${n} assets -> ${id}: not readable`); continue; }
      const own = await scalars(tn);
      const parents = (await objectFields(tn)).filter((o) => /hub|organi[sz]ation|account|client/i.test(o.name));
      let sel = own.join(' ');
      for (const p of parents) { const ps = await scalars(p.type); if (ps.length) sel += ` ${p.name} { ${ps.join(' ')} }`; }
      const node = (await gql(token, `query($id:ID!){ node(id:$id){ ... on ${tn} { ${sel} } } }`, { id })).node;
      console.log(`  ${n} assets ->`, JSON.stringify(node));
    } catch (e) { console.log(`  ${n} assets -> ${Buffer.from(id, 'base64').toString()}: ${e.message}`); }
  }
} catch (e) { console.log('\nAsset repositories: ' + e.message); }
