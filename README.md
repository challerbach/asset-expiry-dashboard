# Asset Expiry

Dynamic Content dashboard extension that shows which Amplience DAM assets lose their usage rights soon.
The expiry date comes from a field in the hub's own metadata schema, mapped per hub.
Expired and expiring assets get a staged take-down: unpublish, choose a replacement, and
(stage 3, not built yet) swap the references in content items.

## Structure

| Path | Purpose |
|---|---|
| `public/` | Extension UI (`index.html`, `styles.css`, `app.js`, IBM Plex fonts) |
| `api/assets.js` | GET: all active assets with the raw value of the expiry field (60 s cache) |
| `api/unpublish.js` | POST `{ id }`: unpublish an asset |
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
| `npm run check-api`, `probe`, `probe-meta` | API exploration |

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
   Installation parameters: `{ "key": "<EXTENSION_KEY>", "schema": "<schema>", "field": "<field>", "soonDays": 7, "upcomingDays": 30 }`.

For direct testing outside Dynamic Content: `https://asset-expiry-dashboard.vercel.app/?hub=<hubId>&key=<key>`.

## Zones

| Zone | Rule |
|---|---|
| Expired | Expiry date before today |
| Within 7 days | 0 to `soonDays` days |
| Within 30 days | up to `upcomingDays` days |
| Valid | later |
| Needs metadata | schema missing, field empty or date not readable |

## Known limits

- Asset search cannot filter on custom metadata, so every asset is loaded and its metadata read through GraphQL
  (aliased `node(id)` queries, 50 per request). About 6 to 8 s for 132 assets; large hubs need an index or cache.
- GraphQL answers "Forbidden" for `metadata(schemaName)` on an asset that does not have that schema; inside a
  list query this wipes the whole response, hence the aliased `node()` queries.
- The DAM REST host `dam-api-us1.amplience.net` is not publicly resolvable (ENOTFOUND on Vercel). Local scripts can
  use it with `USE_DAM_REST=1`.
- `EXTENSION_KEY` is demo protection only; customer rollouts need a real check of the Dynamic Content user.
- The chosen replacement is kept in the browser for now.
