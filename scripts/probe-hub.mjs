// Finds out how a Dynamic Content hub (DC_HUB_ID) links to its Content Hub (DAM), and how GraphQL
// can be pointed at that Content Hub. Writes probe-hub-output.json (no credentials) and prints a summary.
// Usage: npm run probe-hub
import { writeFileSync } from 'node:fs';
import { loadEnv, makeRedactor } from '../lib/env.mjs';
import { getToken, gql } from '../lib/amplience.mjs';

const env = loadEnv();
const redact = makeRedactor(env);
const token = await getToken(env);
const hubId = env.DC_HUB_ID;
const out = { hubId };
const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; } console.log(`${name}:`, JSON.stringify(out[name]).slice(0, 600), '\n'); };

// 1. The DC hub as the Management API sees it (settings may name the linked Content Hub)
await step('dcHub', async () => {
  const r = await fetch(`https://api.amplience.net/v2/content/hubs/${hubId}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  delete j._links;
  return { status: r.status, ...j };
});

// 2. Root query fields that look hub- or asset-related, with argument types
const typeRef = (t) => t ? (t.kind === 'NON_NULL' ? `${typeRef(t.ofType)}!` : t.kind === 'LIST' ? `[${typeRef(t.ofType)}]` : t.name) : '?';
const TYPE_Q = `query($n:String!){ __type(name:$n){ name fields { name args { name type { kind name ofType { kind name ofType { kind name } } } } type { kind name ofType { kind name ofType { kind name } } } } } }`;
const describe = async (n) => {
  const t = (await gql(token, TYPE_Q, { n })).__type;
  return t ? t.fields.map((f) => `${f.name}${f.args.length ? `(${f.args.map((a) => `${a.name}: ${typeRef(a.type)}`).join(', ')})` : ''}: ${typeRef(f.type)}`) : null;
};
await step('rootFields', async () => (await describe('Query')).filter((f) => /hub|asset|organi|viewer|media|cms/i.test(f)));

// 3. The types behind cmsHub, mediaHub, organization and viewer
const root = (await gql(token, TYPE_Q, { n: 'Query' })).__type.fields;
const retType = (name) => { const f = root.find((x) => x.name === name); let t = f?.type; while (t?.ofType) t = t.ofType; return t?.name; };
for (const q of ['cmsHub', 'mediaHub', 'organization', 'viewer']) {
  const tn = retType(q);
  if (tn) await step(`type_${q}_${tn}`, () => describe(tn));
}

// 4. Try to open the DC hub through GraphQL with the usual ID forms
const b64 = (s) => Buffer.from(s).toString('base64');
for (const id of [hubId, b64(`CmsHub:${hubId}`), b64(`Hub:${hubId}`), b64(`ContentHub:${hubId}`)]) {
  await step(`cmsHub ${id}`, async () => (await gql(token, `query($id:ID!){ cmsHub(id:$id){ __typename id } }`, { id })).cmsHub);
}

writeFileSync('probe-hub-output.json', redact(JSON.stringify(out, null, 2)));
console.log('Written to probe-hub-output.json (no credentials).');
