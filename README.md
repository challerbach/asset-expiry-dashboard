# Asset Expiry

Dynamic Content dashboard extension that shows which Amplience DAM assets lose their usage rights soon.
The expiry date comes from a field in the hub's own metadata schema, mapped per hub.
Expired and expiring assets get a staged take-down: unpublish, choose a replacement, and
swap the references in the content items that use the asset.

## Structure

| Path | Purpose |
|---|---|
| `public/` | Extension UI (`index.html`, `styles.css`, `app.js`, IBM Plex fonts) |
| `api/assets.js` | GET: all active assets with the raw value of the expiry field (60 s cache) |
| `api/unpublish.js` | POST `{ id }`: unpublish an asset |
| `api/usages.js` | GET `?assetId&name`: content items that reference the asset |
| `api/swap.js` | POST `{ itemId, expectedVersion, from, to }`: save a new version with references swapped |
| `api/publish.js` | POST `{ itemId }`: publish a content item |
| `lib/usage.mjs` | Find and swap references (image links and image URLs) |
| `lib/amplience.mjs` | Auth, GraphQL asset search, metadata through the DAM REST API, unpublish |
| `lib/expiry.mjs` | Date parser and zone rules |
| `scripts/` | Diagnostics and demo data, see below |

## Run locally

```bash
cp .env.example .env   # add AMPLIENCE_PAT
npm run dev            # http://localhost:3000
```

## Scripts

| Command | Purpose |
|---|---|
| `npm run list-expiry` | Zones in the console |
| `npm run set-expiry -- "<name>" YYYY-MM-DD [--apply]` | Set the expiry date on one asset |
| `npm run seed-demo [-- --apply]` | Spread demo dates across assets without the rights schema |
| `npm run find-usages -- "<name>"` | List the content items that use an asset (read only) |
| `npm run check-deployment` | Call the live API like the extension and summarise the answer |
| `npm run check-api`, `probe`, `probe-meta` | API exploration |
| `npm run inspect-asset -- <assetId>` | One asset with all metadata schemas and values (DAM REST) |
| `npm run find-schemas` | Metadata schemas and fields on a sample of assets (DAM REST) |
| `npm run which-hub` | Hubs the credentials reach, the user behind them, their default Content Hub |
| `probe-hub`, `probe-mediahub`, `probe-metadata-gql`, `debug-repo-*` | Diagnostics for the hub to Content Hub link |

Local scripts use the hub in `DC_HUB_ID`, its credentials (`AMPLIENCE_PAT_<hubId>` etc., else the unsuffixed ones)
and `EXPIRY_SCHEMA` / `EXPIRY_FIELD` from `.env`.

## Deploy to Vercel

One deployment serves every hub. Credentials and the extension key are stored per hub,
with the Dynamic Content hub ID as suffix:

| Variable | Value |
|---|---|
| `AMPLIENCE_PAT_<hubId>` | Personal access token for that hub (or `AMPLIENCE_CLIENT_ID_<hubId>` and `AMPLIENCE_CLIENT_SECRET_<hubId>`) |
| `EXTENSION_KEY_<hubId>` | Random key, the same value as `key` in the hub's installation parameters |

A key only opens its own hub. Unsuffixed `AMPLIENCE_PAT` / `EXTENSION_KEY` apply only to the hub in `DC_HUB_ID`.

### Add a hub

1. Create a key: `node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"`.
2. Add `AMPLIENCE_PAT_<hubId>` and `EXTENSION_KEY_<hubId>` in Vercel, then redeploy.
3. Set `DC_HUB_ID` and `EXTENSION_KEY_<hubId>` in your local `.env` and run
   `npm run register-extension -- https://asset-expiry-dashboard.vercel.app --apply`.
   Installation parameters: `{ "key": "<EXTENSION_KEY>", "schema": "<schema>", "field": "<field>", "soonDays": 7, "upcomingDays": 30, "assetTypes": ["IMAGE", "VIDEO"], "mediaEndpoint": "<endpoint>" }`.
   `assetTypes` limits the dashboard to these DAM types (IMAGE, VIDEO, SET, SPIN, DOCUMENT, TEXT); default images and videos.

For direct testing outside Dynamic Content: `https://asset-expiry-dashboard.vercel.app/?hub=<hubId>&key=<key>`.

## Zones

| Zone | Rule |
|---|---|
| Expired | Expiry date before today |
| Within 7 days | 0 to `soonDays` days |
| Within 30 days | up to `upcomingDays` days |
| Valid | later |
| Needs metadata | schema missing, field empty or date not readable |

## Swapping references

- Only Content Hub references count: Amplience image and video links, and Dynamic Media URLs on `amplience.net`.
  Images loaded from other servers are ignored, since the dashboard has no rights metadata for them.
- Usages are found with a content search for the asset name, then verified in each item's body.
- Links: `id` and `name` change; crop, focal point and endpoint stay. Dynamic Media URLs: only the name changes.
- Swapping saves a new version (with a version check). Publishing needs a separate click and is only offered
  when the item had no other unpublished changes before.

## Which assets a hub sees

`assetSearch` only searches the default Content Hub of the credentials, whatever hub the extension runs in.
So assets are read through the hub's own Content Hub: the hub settings name the DAM endpoint
(`settings.publishing.platforms.amplience_dam.endpoint`), the media hub with that tag gives the asset repositories,
and every repository and folder (recursively) is listed. Status and type are filtered in code.

The credentials need classic DAM access to that Content Hub. Media Hub roles alone are only enforced in the
Unified App and give "Forbidden" or "Unauthorized" through the API.

## Snapshot store

The GraphQL API allows 60 requests per minute per API key, and a full load of a hub takes
many of them (erquad: 18 requests, about 25 s). With a snapshot store the dashboard answers from a stored
snapshot instead. Two backends, behind `lib/db.mjs`:

- **Vercel Blob, private store** (connect the store to the project; locally `BLOB_READ_WRITE_TOKEN`):
  per hub `asset-expiry/hubs/<hubId>/config.json`, `assets.json`, `runs.json`.
- **Postgres** (`DATABASE_URL`, e.g. Neon): tables `hub_config`, `assets`, `sync_runs`, created automatically.
  Wins when both are configured.


- `/api/sync` (Vercel cron, every 15 minutes, protected by `CRON_SECRET`) refreshes every hub the dashboard
  has been opened in, one after another.
- `/api/assets` serves the snapshot in milliseconds. "Refresh" in the dashboard (`?fresh=1`), the first request
  of a hub and a changed mapping load live and store a new snapshot.
- Unpublishing updates the stored row right away.
- `npm run sync` takes a snapshot of `DC_HUB_ID` locally and lists the last runs.

Without a store everything works live as before.

## Known limits

- Loading walks every folder: about 19 s for 601 assets in 23 folders (erquad). Large hubs need a synced index.
- Asset search cannot filter on custom metadata, so every asset is loaded and its metadata read through GraphQL
  (aliased `node(id)` queries, 50 per request). About 6 to 8 s for 132 assets; large hubs need an index or cache.
- GraphQL answers "Forbidden" for `metadata(schemaName)` on an asset that does not have that schema; inside a
  list query this wipes the whole response, hence the aliased `node()` queries.
- The DAM REST host `dam-api-us1.amplience.net` is not publicly resolvable (ENOTFOUND on Vercel). Local scripts can
  use it with `USE_DAM_REST=1`.
- `EXTENSION_KEY` is demo protection only; customer rollouts need a real check of the Dynamic Content user.
- The chosen replacement is kept in the browser for now.
