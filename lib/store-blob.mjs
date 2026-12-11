// Snapshot store on Vercel Blob (private store), used by lib/db.mjs when a Blob store is connected.
// Layout per hub:  asset-expiry/hubs/<hubId>/config.json   mapping, Content Hub and time of the last sync
//                  asset-expiry/hubs/<hubId>/assets.json   the assets of the last sync
//                  asset-expiry/hubs/<hubId>/runs.json     the last 50 sync runs
// Same functions and return shapes as store-postgres.mjs.
import { loadEnv } from './env.mjs';

const env = loadEnv();
const ROOT = 'asset-expiry/hubs';
// On Vercel the SDK finds its credentials itself (OIDC or BLOB_READ_WRITE_TOKEN). Locally the token
// comes from .env, which the SDK does not read, so it is passed explicitly.
const token = () => (process.env.VERCEL ? undefined : env.BLOB_READ_WRITE_TOKEN || undefined);
export const enabled = () => !!(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

let sdk = null;
const blob = async () => (sdk ??= await import('@vercel/blob'));

async function read(path) {
  const { get } = await blob();
  // useCache: false = the latest version, not a cached copy (sync results must show at once)
  const r = await get(path, { access: 'private', useCache: false, token: token() });
  if (!r || !r.stream) return null;
  return JSON.parse(await new Response(r.stream).text());
}

async function write(path, data) {
  const { put } = await blob();
  await put(path, JSON.stringify(data), {
    access: 'private', allowOverwrite: true, addRandomSuffix: false,
    contentType: 'application/json', cacheControlMaxAge: 60, token: token()
  });
}

const p = (hub, file) => `${ROOT}/${hub}/${file}`;

export async function getConfig(hub) {
  return read(p(hub, 'config.json'));
}

export async function listConfigs() {
  const { list } = await blob();
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix: `${ROOT}/`, cursor, token: token() });
    for (const b of r.blobs) if (b.pathname.endsWith('/config.json')) {
      const c = await read(b.pathname);
      if (c) out.push(c);
    }
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => String(a.synced_at || '').localeCompare(String(b.synced_at || '')));
}

// A run is written once it has finished; the id carries what is needed for that.
export async function startRun(hub, trigger) {
  return { hub, trigger, started_at: new Date().toISOString() };
}

export async function finishRun(id, { ok, total = null, metadataErrors = null, requests = null, rateLimited = null, ms = null, error = null }) {
  const runs = (await read(p(id.hub, 'runs.json'))) || [];
  runs.unshift({ hub_id: id.hub, trigger: id.trigger, started_at: id.started_at, finished_at: new Date().toISOString(),
    ok, total, metadata_errors: metadataErrors, requests, rate_limited: rateLimited, ms, error });
  await write(p(id.hub, 'runs.json'), runs.slice(0, 50));
}

export async function saveSnapshot(hub, { schema, field, types, contentHub, assets, syncedAt }) {
  const slim = assets.map((a) => ({
    id: a.id, assetId: a.assetId, name: a.name, label: a.label, type: a.type, mimeType: a.mimeType,
    status: a.status, published: !!a.published, thumbUrl: a.thumbUrl, thumbFile: a.thumbFile,
    folderId: a.folderId ?? a.assetFolderId ?? null, assetRepositoryId: a.assetRepositoryId,
    expiryRaw: a.expiryRaw == null ? null : String(a.expiryRaw), hasSchema: !!a.hasSchema,
    metadataError: a.metadataError || null, updatedDate: a.updatedDate || null
  }));
  // Assets first, then the config that points to them: a reader never sees a config without its assets.
  await write(p(hub, 'assets.json'), { synced_at: syncedAt, assets: slim });
  await write(p(hub, 'config.json'), {
    hub_id: hub, schema_name: schema, field_name: field, asset_types: types.join(','),
    content_hub: contentHub || null, synced_at: syncedAt, updated_at: new Date().toISOString()
  });
}

export async function loadSnapshot(hub) {
  return (await read(p(hub, 'assets.json')))?.assets || [];
}

export async function markPublished(hub, gqlId, published) {
  const snap = await read(p(hub, 'assets.json'));
  if (!snap) return;
  const a = snap.assets.find((x) => x.id === gqlId);
  if (!a || a.published === published) return;
  a.published = published;
  await write(p(hub, 'assets.json'), snap);
}

export async function lastRuns(hub, limit = 5) {
  return ((await read(p(hub, 'runs.json'))) || []).slice(0, limit);
}
