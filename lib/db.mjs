// Asset snapshot store (Postgres, e.g. Neon through the Vercel Marketplace).
// Active only when DATABASE_URL (or POSTGRES_URL) is set; without it the dashboard loads live as before.
// The driver is loaded lazily, so nothing breaks before `npm install` or without a database.
import { loadEnv } from './env.mjs';

const env = loadEnv();
const url = () => env.DATABASE_URL || env.POSTGRES_URL || '';
export const dbEnabled = () => !!url();

let sqlPromise = null;
async function sql() {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const { neon } = await import('@neondatabase/serverless');
      const s = neon(url());
      await ensureSchema(s);
      return s;
    })().catch((e) => { sqlPromise = null; throw e; });
  }
  return sqlPromise;
}
const q = async (text, params = []) => (await sql()).query(text, params);

async function ensureSchema(s) {
  // One statement per call (the HTTP driver runs single statements).
  await s.query(`CREATE TABLE IF NOT EXISTS hub_config (
    hub_id text PRIMARY KEY,
    schema_name text NOT NULL,
    field_name text NOT NULL,
    asset_types text NOT NULL,
    content_hub jsonb,
    synced_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await s.query(`CREATE TABLE IF NOT EXISTS assets (
    hub_id text NOT NULL,
    asset_id text NOT NULL,
    gql_id text NOT NULL,
    name text,
    label text,
    type text,
    mime_type text,
    status text,
    published boolean,
    thumb_url text,
    thumb_file text,
    folder_id text,
    repository_id text,
    expiry_raw text,
    has_schema boolean,
    metadata_error text,
    updated_date timestamptz,
    synced_at timestamptz NOT NULL,
    PRIMARY KEY (hub_id, asset_id)
  )`);
  await s.query(`CREATE TABLE IF NOT EXISTS sync_runs (
    id bigserial PRIMARY KEY,
    hub_id text NOT NULL,
    trigger text NOT NULL,
    started_at timestamptz NOT NULL,
    finished_at timestamptz,
    ok boolean,
    total integer,
    metadata_errors integer,
    requests integer,
    rate_limited integer,
    ms integer,
    error text
  )`);
}

/** Mapping and last sync of a hub, or null. */
export async function getConfig(hub) {
  const [r] = await q('SELECT * FROM hub_config WHERE hub_id = $1', [hub]);
  return r || null;
}

/** All hubs the cron job keeps in sync (registered by the dashboard's first request). */
export async function listConfigs() {
  return q('SELECT * FROM hub_config ORDER BY synced_at NULLS FIRST');
}

export async function startRun(hub, trigger) {
  const [r] = await q('INSERT INTO sync_runs (hub_id, trigger, started_at) VALUES ($1, $2, now()) RETURNING id', [hub, trigger]);
  return r.id;
}

export async function finishRun(id, { ok, total = null, metadataErrors = null, requests = null, rateLimited = null, ms = null, error = null }) {
  await q(`UPDATE sync_runs SET finished_at = now(), ok = $2, total = $3, metadata_errors = $4, requests = $5,
    rate_limited = $6, ms = $7, error = $8 WHERE id = $1`, [id, ok, total, metadataErrors, requests, rateLimited, ms, error]);
}

/**
 * Replaces a hub's snapshot: upserts all assets in one statement, removes assets that are gone,
 * and records the mapping it was taken with.
 */
export async function saveSnapshot(hub, { schema, field, types, contentHub, assets, syncedAt }) {
  const rows = assets.map((a) => ({
    asset_id: a.assetId, gql_id: a.id, name: a.name, label: a.label, type: a.type, mime_type: a.mimeType,
    status: a.status, published: !!a.published, thumb_url: a.thumbUrl, thumb_file: a.thumbFile,
    folder_id: a.folderId ?? a.assetFolderId ?? null, repository_id: a.assetRepositoryId,
    expiry_raw: a.expiryRaw == null ? null : String(a.expiryRaw), has_schema: !!a.hasSchema,
    metadata_error: a.metadataError || null, updated_date: a.updatedDate || null
  }));
  await q(`INSERT INTO assets (hub_id, asset_id, gql_id, name, label, type, mime_type, status, published, thumb_url,
      thumb_file, folder_id, repository_id, expiry_raw, has_schema, metadata_error, updated_date, synced_at)
    SELECT $1::text, r.asset_id, r.gql_id, r.name, r.label, r.type, r.mime_type, r.status, r.published, r.thumb_url,
      r.thumb_file, r.folder_id, r.repository_id, r.expiry_raw, r.has_schema, r.metadata_error, r.updated_date, $3::timestamptz
    FROM jsonb_to_recordset($2::jsonb) AS r(asset_id text, gql_id text, name text, label text, type text, mime_type text,
      status text, published boolean, thumb_url text, thumb_file text, folder_id text, repository_id text,
      expiry_raw text, has_schema boolean, metadata_error text, updated_date timestamptz)
    ON CONFLICT (hub_id, asset_id) DO UPDATE SET gql_id = EXCLUDED.gql_id, name = EXCLUDED.name, label = EXCLUDED.label,
      type = EXCLUDED.type, mime_type = EXCLUDED.mime_type, status = EXCLUDED.status, published = EXCLUDED.published,
      thumb_url = EXCLUDED.thumb_url, thumb_file = EXCLUDED.thumb_file, folder_id = EXCLUDED.folder_id,
      repository_id = EXCLUDED.repository_id, expiry_raw = EXCLUDED.expiry_raw, has_schema = EXCLUDED.has_schema,
      metadata_error = EXCLUDED.metadata_error, updated_date = EXCLUDED.updated_date, synced_at = EXCLUDED.synced_at`,
    [hub, JSON.stringify(rows), syncedAt]);
  await q('DELETE FROM assets WHERE hub_id = $1 AND synced_at < $2::timestamptz', [hub, syncedAt]);
  await q(`INSERT INTO hub_config (hub_id, schema_name, field_name, asset_types, content_hub, synced_at, updated_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, now())
    ON CONFLICT (hub_id) DO UPDATE SET schema_name = EXCLUDED.schema_name, field_name = EXCLUDED.field_name,
      asset_types = EXCLUDED.asset_types, content_hub = EXCLUDED.content_hub, synced_at = EXCLUDED.synced_at, updated_at = now()`,
    [hub, schema, field, types.join(','), JSON.stringify(contentHub || null), syncedAt]);
}

/** The stored snapshot in the shape fetchAssetsWithField returns. */
export async function loadSnapshot(hub) {
  const rows = await q('SELECT * FROM assets WHERE hub_id = $1 ORDER BY name', [hub]);
  return rows.map((r) => ({
    id: r.gql_id, assetId: r.asset_id, name: r.name, label: r.label, type: r.type, mimeType: r.mime_type,
    status: r.status, published: r.published, thumbUrl: r.thumb_url, thumbFile: r.thumb_file,
    folderId: r.folder_id, assetRepositoryId: r.repository_id, expiryRaw: r.expiry_raw,
    hasSchema: r.has_schema, metadataError: r.metadata_error, updatedDate: r.updated_date
  }));
}

/** Keeps the snapshot right after an action in the dashboard, until the next sync. */
export async function markPublished(hub, gqlId, published) {
  await q('UPDATE assets SET published = $3 WHERE hub_id = $1 AND gql_id = $2', [hub, gqlId, published]);
}

export async function lastRuns(hub, limit = 5) {
  return q('SELECT * FROM sync_runs WHERE hub_id = $1 ORDER BY id DESC LIMIT $2', [hub, limit]);
}
