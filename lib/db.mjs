// Snapshot store, so the dashboard does not load every hub live from Amplience (60 requests per minute).
// Picks the backend that is configured:
//   DATABASE_URL / POSTGRES_URL                      -> Postgres (store-postgres.mjs, e.g. Neon)
//   BLOB_READ_WRITE_TOKEN / BLOB_STORE_ID (Vercel)   -> Vercel Blob, private store (store-blob.mjs)
// Neither: dbEnabled() is false and the dashboard loads live as before.
import * as pg from './store-postgres.mjs';
import * as blob from './store-blob.mjs';

const backend = () => (pg.enabled() ? pg : blob.enabled() ? blob : null);
export const dbEnabled = () => !!backend();
export const storeName = () => (pg.enabled() ? 'postgres' : blob.enabled() ? 'blob' : 'none');

export const getConfig = (...a) => backend().getConfig(...a);
export const listConfigs = (...a) => backend().listConfigs(...a);
export const startRun = (...a) => backend().startRun(...a);
export const finishRun = (...a) => backend().finishRun(...a);
export const saveSnapshot = (...a) => backend().saveSnapshot(...a);
export const loadSnapshot = (...a) => backend().loadSnapshot(...a);
export const markPublished = (...a) => backend().markPublished(...a);
export const lastRuns = (...a) => backend().lastRuns(...a);
