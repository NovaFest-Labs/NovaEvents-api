
# NovaEvents API

[![CI](https://github.com/NovaFest-Labs/NovaEvents-api/actions/workflows/ci.yml/badge.svg)](https://github.com/NovaFest-Labs/NovaEvents-api/actions/workflows/ci.yml)

Off-chain API for NovaEvents — notifications, indexing, and media for the Stellar event ticketing platform.

## API Documentation

The full API is documented as an OpenAPI 3.0 spec in [`openapi.yaml`](./openapi.yaml).

When the server is running, an interactive Swagger UI is served at:

```
GET /api/docs
```

e.g. [http://localhost:3001/api/docs](http://localhost:3001/api/docs)

### Endpoints at a glance

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Service health check (RPC reachability, uptime) |
| `GET` | `/api/admin` | Admin / operator info |
| `GET` | `/api/events` | List all events (queries contract directly) |
| `GET` | `/api/events/:id` | Get a single event (live RPC) |
| `GET` | `/api/events/:id/organizer` | Get event organizer |
| `GET` | `/api/events/:id/status` | Get event status |
| `GET` | `/api/events/:id/tiers` | Get ticket tiers |
| `GET` | `/api/events/:id/ticket-count` | Get total ticket count |
| `GET` | `/api/events/:id/sponsorships` | Get sponsorships |
| `GET` | `/api/events/:id/payouts` | Get sponsor payouts |
| `GET` | `/api/events/:id/sponsors/:address/share` | Get a sponsor's revenue share |
| `GET` | `/api/events/:id/tickets/:ticketId` | Get a ticket |
| `POST` | `/api/events/:id/tickets/:ticketId/notify` | Send ticket purchase confirmation email |
| `POST` | `/api/events/:id/image` | Upload event cover image (organizer auth required) |
| `GET` | `/api/docs` | Swagger UI (interactive API docs) |

---

## Background indexer (SQLite)

The API runs a background indexer that polls the on-chain contract and writes a JSON snapshot of each event into a local SQLite database.

- DB: a local SQLite file (default `./data/index.db`) is created automatically.
- Indexer: a background process polls the on-chain contract and writes a JSON payload per event into the `events_index` table.
- Default poll interval: every 30 seconds (configurable with `INDEX_SYNC_INTERVAL_MS`).
- Startup: the indexer is enabled by default; set `INDEXER_DISABLED=1` to disable it.

> **Note:** `GET /api/events` currently queries the contract directly (via parallel RPC calls) and does **not** read from the SQLite index. The index is written by the background indexer but is not yet wired into any read path. This means list responses always reflect live on-chain state at the cost of N+1 RPC calls per request.

Event cover-image URLs are also stored in the `event_images` table in this
SQLite database. Multiple API instances can safely update image URLs when they
share the same database on a filesystem that supports SQLite locking. Avoid
sharing the database over network filesystems without reliable SQLite locking.
Existing `data/event-images.json` files are imported on first access.

The CI workflow runs the test suite with V8 coverage and uploads the HTML and
machine-readable coverage reports as the `test-coverage` artifact on each run.

Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `INDEX_DB_PATH` | `./data/index.db` | File path for the SQLite index database |
| `INDEX_SYNC_INTERVAL_MS` | `30000` | Poll interval for the background indexer, in milliseconds |
| `INDEXER_DISABLED` | unset | Set to `1` or `true` to disable the indexer on startup |
| `SHUTDOWN_TIMEOUT_MS` | `30000` | Milliseconds to wait for in-flight requests to finish on SIGTERM/SIGINT before force-closing remaining sockets |

## Docker

The repo ships with a multi-stage `Dockerfile` that produces a slim production image.

### Build the image

```bash
docker build -t novaevents-api .
```

### Run the container

Copy `.env.example` to `.env`, fill in your values, then:

```bash
docker run --rm \
  --env-file .env \
  -p 3001:3001 \
  novaevents-api
```

The API will be available at [http://localhost:3001](http://localhost:3001).

To persist the SQLite index across container restarts, mount a volume for the
`data/` directory:

```bash
docker run --rm \
  --env-file .env \
  -p 3001:3001 \
  -v "$(pwd)/data:/app/data" \
  novaevents-api
```

### Required environment variables

The server exits on startup (`process.exit(1)`) if any of these are missing —
including the S3 credentials, which are required for image uploads to work
at all, not optional.

| Variable | Description |
|----------|-------------|
| `STELLAR_RPC_URL` | Soroban RPC endpoint (e.g. `https://soroban-testnet.stellar.org`) |
| `NOVA_EVENTS_CONTRACT_ID` | NovaEvents contract address on Stellar |
| `S3_BUCKET_NAME` | S3-compatible bucket name for event cover images |
| `S3_ACCESS_KEY_ID` | S3-compatible access key ID |
| `S3_SECRET_ACCESS_KEY` | S3-compatible secret access key |

### Optional environment variables

See [`.env.example`](./.env.example) for the full list of optional variables
(S3 region/endpoint for non-AWS providers, email settings, indexer tuning, etc.).

> **Never pass secrets via `docker build --build-arg`** — use `--env-file` or
> your orchestrator's secrets manager at runtime.
