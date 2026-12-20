# Distributed Lock Manager

Educational distributed coordination system that demonstrates Redis locking, lock expiry, lock renewal, fencing tokens, concurrent workers, inventory race conditions, and leader leases.

This project is technically real: locks are acquired and released in Redis, workers call the backend, inventory lives in PostgreSQL, and stale fencing tokens are rejected by database transactions. It is **not** a production-grade distributed lock service and it is **not** a consensus protocol.

## Problem statement

In a multi-worker system, two processes can read the same inventory row, both decide a purchase is possible, and both write. That race can oversell stock. A lock can reduce concurrent writers, but a lock with a timeout can expire while a slow worker is still running. When that happens, a second worker may enter the critical section. The storage layer still needs fencing tokens, transactions, and constraints.

This lab makes those failure modes visible and enforces the important checks in Redis and PostgreSQL rather than in the UI.

## Architecture

```mermaid
flowchart LR
  UI[React dashboard] -->|HTTP| API[Express API]
  UI -->|Socket.IO| API
  API --> Lock[Lock service]
  API --> Workers[Worker manager]
  API --> Inventory[Inventory service]
  API --> Lease[Leader lease service]
  Lock -->|SET NX PX / Lua| Redis[(Redis)]
  Lease -->|SET NX PX / Lua| Redis
  Lock --> Fence[Fencing counter]
  Inventory --> PG[(PostgreSQL)]
  Fence --> PG
  Workers --> Lock
  Workers --> Inventory
```

## Distributed locking

A lock is a Redis key `dlm:lock:{resourceId}`. The value is a unique ownership token. Metadata such as owner id and fencing token is stored beside the lock and given the same TTL.

### Redis `SET NX PX`

Acquisition uses one atomic command:

```text
SET dlm:lock:{resourceId} {ownershipToken} NX PX {ttlMs}
```

- `NX` succeeds only if the key does not exist.
- `PX` sets a millisecond TTL so a crashed holder cannot block the resource forever.
- Redis is the source of truth for whether the lock still exists.

### Ownership tokens

Every acquisition generates a 32-byte cryptographically random token (`crypto.randomBytes(32)`). Worker IDs such as `worker-a` are **never** used as ownership tokens. Release and renew require the token that was issued for that acquisition.

### Atomic Lua release and renewal

A naive `GET` followed by `DEL` can delete someone else's lock if the original TTL expired between the two commands. This project uses Lua scripts:

- Release deletes the lock only if the stored token matches.
- Renew extends the TTL only if the stored token matches.

Results are explicit: `ACQUIRED`, `ALREADY_LOCKED`, `EXPIRED`, `NOT_OWNER`, `RENEWED`, `RELEASED`.

### Lock expiry

TTL is configurable per request. Remaining TTL is read with `PTTL`. A background watcher also asks Redis whether known locks still exist. The frontend may display a countdown, but expiry is decided by Redis.

When a lock expires, another worker can acquire the same resource and receives a higher fencing token.

### Lock renewal

A holder can renew before expiry. Renewal fails with `NOT_OWNER` if another worker now holds the lock, and with `EXPIRED` if Redis already removed the key.

## Fencing tokens

Every successful acquisition increments a durable PostgreSQL counter for that resource. The counter does not reset when the Redis key expires.

Protected writes send the fencing token to PostgreSQL. Inside one transaction the database:

1. Locks the fencing row.
2. Rejects tokens lower than the highest accepted token.
3. Updates stock only if enough inventory remains.
4. Records the purchase.
5. Commits.

See [docs/fencing-tokens.md](docs/fencing-tokens.md) for assumptions during Redis data loss or failover.

## Leader leases

Three nodes compete for a time-bounded Redis lease. The holder can renew. If the leader becomes unavailable and stops renewing, the lease expires and another node can acquire it.

This is an educational lease demo. It is not Raft, Paxos, Zab, or any production consensus protocol. It does not provide membership changes, log replication, or linearizable cluster metadata.

## Race conditions and database protection

The inventory simulator has two modes:

- **Unsafe:** read stock, wait, then write `observedStock - quantity` with no lock and no transactional compare. Lost updates can report more successful purchases than the stock that actually disappeared.
- **Protected:** acquire the product lock, obtain a fencing token, open a PostgreSQL transaction, validate the token, update stock with `WHERE stock >= quantity`, insert the purchase, commit, then release the lock with the ownership token.

A distributed lock is not a substitute for database transactions and constraints. The lock coordinates writers. PostgreSQL still enforces `stock >= 0`, atomic updates, and fencing checks. If a lock expires, the database must still reject a stale writer.

## Project structure

```text
frontend/          React + Vite dashboard
backend/           Express API, lock service, workers, tests
docs/              Architecture and fencing notes
docker-compose.yml Redis, PostgreSQL, backend, frontend
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Redis and PostgreSQL connectivity |
| GET | `/api/workers` | Worker snapshots |
| POST | `/api/workers/:workerId/start` | Start Worker A, B, or C |
| POST | `/api/workers/:workerId/stop` | Stop a worker and release its lock if held |
| POST | `/api/workers/:workerId/crash` | Crash a worker without releasing its lock |
| POST | `/api/workers/:workerId/restart` | Restart a crashed or stopped worker |
| POST | `/api/workers/:workerId/acquire` | Worker acquires a resource lock |
| POST | `/api/workers/:workerId/release` | Worker releases its lock |
| POST | `/api/workers/:workerId/renew` | Worker renews its lock |
| POST | `/api/workers/:workerId/execute` | Worker runs a timed task |
| POST | `/api/locks/acquire` | Acquire a lock |
| POST | `/api/locks/release` | Release a lock with the ownership token |
| POST | `/api/locks/renew` | Renew a lock with the ownership token |
| GET | `/api/locks` | List live Redis locks |
| GET | `/api/locks/:resourceId` | Lock status and remaining TTL |
| GET | `/api/products` | List products |
| POST | `/api/products` | Create a product |
| POST | `/api/purchases/simulate` | Run unsafe or protected concurrent purchases |
| GET | `/api/leases` | Current leader lease |
| POST | `/api/leases/acquire` | Compete for leadership |
| POST | `/api/leases/renew` | Renew the leader lease |
| POST | `/api/leases/release` | Release the leader lease |
| GET | `/api/events` | Operation event log |
| GET | `/api/metrics` | Live dashboard metrics |

Additional lab endpoints used by the dashboard: `/api/experiments/expiry`, `/api/leases/simulate/start`, `/api/leases/unavailable`.

## Database

Migrations create:

- `products` with unique SKU and `stock >= 0`
- `purchases` with foreign keys and status checks
- `resource_fencing_tokens` with a durable monotonic counter
- `operation_events` for the audit log

Protected inventory updates validate the fencing token and change stock in the same transaction.

## Installation

Requirements:

- Node.js 20+
- Redis 7+
- PostgreSQL 16+
- Optional: Docker Compose

```bash
cp .env.example .env
npm install
```

Create the database user and database to match `DATABASE_URL`, or use Docker Compose.

## Local execution

Start Redis and PostgreSQL, then:

```bash
npm run dev:backend
npm run dev:frontend
```

- API: http://localhost:4000
- Dashboard: http://localhost:5173

The backend runs migrations and seeds products on startup.

## Docker

```bash
docker compose up --build
```

- Dashboard: http://localhost:8080
- API: http://localhost:4000

Named volumes persist Redis and PostgreSQL data. Health checks gate service startup. Do not commit `.env` files.

## Tests

Tests use reachable Redis and PostgreSQL from `REDIS_URL` and `DATABASE_URL`. If those services are not already running, the test harness starts a real Redis-compatible server and an embedded PostgreSQL instance. Tests are skipped only when infrastructure cannot be started; they do not invent passing results.

```bash
npm test
npm run typecheck
npm run lint
```

Covered behaviours include lock acquisition races, expiry, renewal, wrong-owner rejection, fencing increases, stale token rejection, worker crash/restart, protected inventory, and leader lease expiry.

## Known limitations

- Single Redis node, not Redlock.
- Workers run in one backend process; they are concurrent tasks, not separate machines.
- The lease simulator is educational and not a consensus protocol.
- Unsafe inventory mode is deliberately incorrect so the race is observable.
- Frontend timers never decide lock ownership.

## Production considerations

A production lock manager would need highly available Redis or a consensus store, durable fencing counters that cannot rewind, clock and pause tolerance, authentication, authorization, idempotent clients, metrics, and a clear story for failover. Fencing tokens help only if the protected resource actually checks them. Locks without storage-side checks are not enough after a pause or expiry.
