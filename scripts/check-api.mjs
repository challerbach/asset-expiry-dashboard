// Checks which Amplience APIs the credentials in .env can reach
// and writes schema and sample data to check-output.json.
// Credentials are never printed or stored.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

function loadEnv(file = '.env') {
  const env = { ...process.env };
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

const env = loadEnv();
const secrets = [env.AMPLIENCE_PAT, env.AMPLIENCE_CLIENT_SECRET].filter(Boolean);
const redact = (s) => secrets.reduce((t, x) => t.split(x).join('***'), String(s));
const DAM = (env.DAM_API_BASE || 'https://dam-api-us1.amplience.net/v1.5.0').replace(/\/$/, '');
const out = { ranAt: new Date().toISOString(), auth: null, checks: [] };

async function getToken() {
  if (env.AMPLIENCE_PAT) { out.auth = 'PAT'; return env.AMPLIENCE_PAT; }
  if (env.AMPLIENCE_CLIENT_ID && env.AMPLIENCE_CLIENT_SECRET) {
    const r = await fetch('https://auth.amplience.net/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.AMPLIENCE_CLIENT_ID, client_secret: env.AMPLIENCE_CLIENT_SECRET })
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) throw new Error(`OAuth failed: HTTP ${r.status}`);
    secrets.push(j.access_token);
    out.auth = 'client_credentials';
    return j.access_token;
  }
  throw new Error('Neither AMPLIENCE_PAT nor AMPLIENCE_CLIENT_ID/SECRET set in .env.');
}

async function call(name, url, token, init = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.headers || {}) } });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 2000); }
    const entry = { name, url, status: r.status, ms: Date.now() - t0, body };
    out.checks.push(entry);
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.status}  ${name}`);
    return entry;
  } catch (e) {
    out.checks.push({ name, url, error: e.message });
    console.log(`ERR       ${name}: ${e.message}`);
    return null;
  }
}

const gql = (token, query, name) => call(name, 'https://api.amplience.net/graphql', token, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query })
});

const INTRO = `{ __schema { queryType { fields { name args { name } } } mutationType { fields { name args { name } } }
  types { name kind fields { name type { name kind ofType { name kind ofType { name kind } } } } } } }`;

async function main() {
  const token = await getToken();
  console.log(`Auth: ${out.auth}\n`);

  // 1. Dynamic Content Management API
  await call('DC: Hubs', 'https://api.amplience.net/v2/content/hubs', token);

  // 2. GraphQL Asset Management API: schema overview
  const intro = await gql(token, INTRO, 'GraphQL: Introspection');
  if (intro?.body?.data?.__schema) {
    const s = intro.body.data.__schema;
    const rx = /asset|metadata|schema|publish|search|folder/i;
    intro.body = {
      queries: s.queryType?.fields?.map(f => `${f.name}(${f.args.map(a => a.name).join(', ')})`),
      mutations: s.mutationType?.fields?.filter(f => rx.test(f.name)).map(f => `${f.name}(${f.args.map(a => a.name).join(', ')})`),
      types: s.types.filter(t => rx.test(t.name) && !t.name.startsWith('__')).map(t => ({
        name: t.name, kind: t.kind,
        fields: t.fields?.map(f => `${f.name}: ${f.type.name || f.type.ofType?.name || f.type.ofType?.ofType?.name}`)
      }))
    };
  }
  await gql(token, '{ viewer { id } }', 'GraphQL: viewer');

  // 3. DAM REST API
  const list = await call('DAM: Assets (n=3)', `${DAM}/assets?n=3`, token);
  for (const p of ['/metadata/schemas', '/metadata', '/schemas', '/settings']) await call(`DAM: ${p}`, `${DAM}${p}`, token);
  const firstId = env.CHECK_ASSET_ID || list?.body?.content?.data?.[0]?.id || list?.body?.data?.[0]?.id;
  if (firstId) {
    await call('DAM: Asset Detail', `${DAM}/assets/${firstId}`, token);
    await call('DAM: Asset Metadata', `${DAM}/assets/${firstId}/metadata`, token);
    await call('DAM: asset with select=meta', `${DAM}/assets/${firstId}?select=meta`, token);
  } else {
    console.log('\nNo asset ID found. Optionally set CHECK_ASSET_ID in .env.');
  }
}

main()
  .catch(e => { out.fatal = e.message; console.error('\n' + e.message); })
  .finally(() => {
    writeFileSync('check-output.json', redact(JSON.stringify(out, null, 2)));
    console.log('\nResult written to check-output.json (no credentials).');
  });
