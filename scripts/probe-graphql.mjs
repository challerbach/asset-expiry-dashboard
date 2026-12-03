// Second probe: filter options of assetSearch and real metadata from the hub.
// Writes probe-output.json, without credentials.
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';

const env = loadEnv();
const redact = makeRedactor(env);
const token = env.AMPLIENCE_PAT;
if (!token) { console.error('AMPLIENCE_PAT missing in .env'); process.exit(1); }
const out = { ranAt: new Date().toISOString() };

async function gql(name, query, variables = {}) {
  const r = await fetch('https://api.amplience.net/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  });
  const j = await r.json().catch(() => ({ raw: 'no JSON response' }));
  console.log(`${j.errors ? 'FAIL' : 'OK  '} ${r.status}  ${name}${j.errors ? ': ' + j.errors[0]?.message : ''}`);
  return j;
}

const TYPE = 'name kind ofType { name kind ofType { name kind ofType { name kind } } }';
const INTRO = `{ __schema {
  queryType { fields { name args { name type { ${TYPE} } } type { ${TYPE} } } }
  mutationType { fields { name args { name type { ${TYPE} } } type { ${TYPE} } } }
  types { name kind
    fields { name args { name type { ${TYPE} } } type { ${TYPE} } }
    inputFields { name type { ${TYPE} } }
    enumValues { name } } } }`;

const base = (t) => { while (t?.ofType) t = t.ofType; return t?.name; };
const show = (t) => !t ? '?' : t.kind === 'NON_NULL' ? show(t.ofType) + '!' : t.kind === 'LIST' ? `[${show(t.ofType)}]` : t.name;

async function main() {
  // 1. Types reachable from assetSearch and the (un)publish mutations
  const intro = await gql('Introspection', INTRO);
  const s = intro.data.__schema;
  const byName = Object.fromEntries(s.types.map(t => [t.name, t]));
  const roots = [
    ...s.queryType.fields.filter(f => ['assetSearch', 'assets', 'asset'].includes(f.name)),
    ...s.mutationType.fields.filter(f => /^(un)?publishAssets?$|^updateAssetMetadata$/.test(f.name))
  ];
  out.operations = roots.map(f => ({ name: f.name, args: f.args.map(a => `${a.name}: ${show(a.type)}`), returns: show(f.type) }));
  const seen = new Set(), queue = roots.flatMap(f => [...f.args.map(a => base(a.type)), base(f.type)]);
  while (queue.length) {
    const n = queue.shift();
    if (!n || seen.has(n) || n.startsWith('__') || !byName[n] || byName[n].kind === 'SCALAR') continue;
    seen.add(n);
    const t = byName[n];
    for (const f of [...(t.inputFields || []), ...(t.fields || [])]) queue.push(base(f.type));
  }
  out.types = [...seen].map(n => {
    const t = byName[n];
    return { name: n, kind: t.kind,
      fields: (t.inputFields || t.fields || []).map(f => `${f.name}: ${show(f.type)}`),
      enum: t.enumValues?.map(e => e.name) };
  });

  // 2. Real assets with metadata
  const kw = process.argv[2] || '';
  if (kw) console.log(`Searching for: ${kw}`);
  const q = `query($first:Int, $kw:String!){ assetSearch(keyword: $kw, first: $first) {
    edges { node { id assetId name label published status createdDate
      metadata { edges { node { schemaName properties } } } } } } }`;
  let res = await gql('Assets with metadata', q, { first: 25, kw });
  if (res.errors && !kw) res = await gql('Assets with metadata (keyword *)', q, { first: 25, kw: '*' });
  out.assets = res;
  const props = {};
  for (const e of res.data?.assetSearch?.edges || []) for (const m of e.node.metadata?.edges || []) {
    const p = (props[m.node.schemaName] ||= {});
    for (const [k, v] of Object.entries(m.node.properties || {})) (p[k] ||= new Set()).add(JSON.stringify(v).slice(0, 60));
  }
  out.metadataSummary = Object.fromEntries(Object.entries(props).map(([s, p]) =>
    [s, Object.fromEntries(Object.entries(p).map(([k, v]) => [k, [...v].slice(0, 5)]))]));
  console.log('\nMetadata schemas found:', Object.keys(out.metadataSummary).join(', ') || 'none');
}

main()
  .catch(e => { out.fatal = e.message; console.error(e.message); })
  .finally(() => { writeFileSync('probe-output.json', redact(JSON.stringify(out, null, 2))); console.log('Result written to probe-output.json'); });
