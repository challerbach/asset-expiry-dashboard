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

1. Connect the repository to Vercel (no framework, output `public`, functions in `api/`).
2. Set environment variables: `AMPLIENCE_PAT`, `EXPIRY_SCHEMA`, `EXPIRY_FIELD`, `EXTENSION_KEY`.
3. Register a dashboard extension in Dynamic Content with the Vercel URL and installation parameters
   `{ "key": "<EXTENSION_KEY>", "schema": "hbrightsv1", "field": "07rightsexpiry", "soonDays": 7, "upcomingDays": 30 }`.

## Zones

| Zone | Rule |
|---|---|
| Expired | Expiry date before today |
| Within 7 days | 0 to `soonDays` days |
| Within 30 days | up to `upcomingDays` days |
| Valid | later |
| Needs metadata | schema missing, field empty or date not readable |

## Known limits

- Asset search cannot filter on custom metadata, so metadata is read per asset through REST.
  About 3 to 5 s for 132 assets; large hubs need an index or cache.
- `metadata(schemaName)` inside `assetSearch` returns "Forbidden" per asset (to be clarified internally).
- `EXTENSION_KEY` is demo protection only; customer rollouts need a real check of the Dynamic Content user.
- The chosen replacement is kept in the browser for now.
