# Real-Time Driver Allocation System

A production-grade NestJS backend implementing real-time ride-driver matching with geo-based discovery, atomic concurrency control, automatic retry logic, and WebSocket notifications.

**Tech Stack:** NestJS · PostgreSQL (TypeORM) · Redis (ioredis) · BullMQ · Socket.IO

---

## Table of Contents

- [Setup](#setup)
- [Environment Variables](#environment-variables)
- [System Architecture](#system-architecture)
- [Ride Lifecycle & State Machine](#ride-lifecycle--state-machine)
- [API Endpoints](#api-endpoints)
- [WebSocket Events](#websocket-events)
- [Concurrency Handling](#concurrency-handling)
- [High Throughput & Scalability](#high-throughput--scalability)
- [Timeout & Retry Logic](#timeout--retry-logic)
- [Idempotency](#idempotency)
- [Concurrency Simulation](#concurrency-simulation)
- [Assumptions & Trade-offs](#assumptions--trade-offs)

---

## Setup

### Using Docker (recommended)

```bash
cp .env.example .env
docker-compose up --build
```

### Running locally (requires local Postgres + Redis)

```bash
cp .env.example .env
# Edit .env with your local Postgres/Redis connection details
npm install
npm run start
```

The app starts on `http://localhost:3000` (or the configured `PORT`).

---

## Environment Variables

| Variable       | Description                  | Default     |
|----------------|------------------------------|-------------|
| `DATABASE_URL` | PostgreSQL connection string | —           |
| `REDIS_HOST`   | Redis server hostname        | `localhost` |
| `REDIS_PORT`   | Redis server port            | `6379`      |
| `PORT`         | Application listen port      | `3000`      |

---

## System Architecture

```
┌─────────────┐       HTTP        ┌──────────────────────────────────────────────┐
│  Rider App  │ ──────────────▶   │              NestJS Server                   │
└─────────────┘                   │                                              │
                                  │  ┌──────────────┐    ┌───────────────────┐   │
┌─────────────┐    WebSocket      │  │ RideController│───▶│ AllocationService │   │
│ Driver Apps │ ◀─────────────    │  └──────────────┘    └────────┬──────────┘   │
└─────────────┘   (Socket.IO)     │                               │              │
                                  │  ┌──────────────┐             │              │
                                  │  │DriverController│           │              │
                                  │  └──────────────┘             │              │
                                  │                               │              │
                                  │  ┌─────────────────┐          │              │
                                  │  │  NotifyGateway   │◀─────────┘              │
                                  │  │  (Socket.IO)     │                         │
                                  │  └─────────────────┘                         │
                                  └──────────┬────────────────────┬──────────────┘
                                             │                    │
                              ┌──────────────▼──┐          ┌──────▼──────┐
                              │      Redis       │          │  PostgreSQL  │
                              │                  │          │              │
                              │ • GEO index      │          │ • Drivers    │
                              │ • Lua locks      │          │ • Rides      │
                              │ • Notified SETs  │          │              │
                              │ • BullMQ queues  │          │              │
                              └──────────────────┘          └──────────────┘
```

### Module Breakdown

| Module           | Responsibility                                                    |
|------------------|-------------------------------------------------------------------|
| `DriverModule`   | Driver CRUD, location updates, availability management            |
| `RideModule`     | Ride creation, status management, lifecycle tracking              |
| `AllocationModule` | Geo search, driver notification, lock acquisition, retry logic  |
| `NotifyGateway`  | WebSocket connections, real-time event emission to drivers/riders |
| `RedisModule`    | Global ioredis client provider                                   |

---

## Ride Lifecycle & State Machine

```
              POST /rides
                  │
                  ▼
            ┌──────────┐
            │ REQUESTED │
            └─────┬─────┘
                  │ startAllocation()
                  ▼
            ┌───────────┐
        ┌──▶│ SEARCHING  │◀──────────────────┐
        │   └──────┬─────┘                    │
        │          │                          │
        │          ├── driver accepts ──▶ ┌──────────┐
        │          │   (Lua lock wins)    │ ASSIGNED  │
        │          │                      └──────────┘
        │          │
        │          └── 30s timeout (BullMQ job fires)
        │                    │
        │                    ├── retryCount < 2 → increment, re-search
        │                    │                    next batch of drivers
        │                    │
        │                    └── retryCount >= 2
        │                              │
        │                              ▼
        │                        ┌───────────┐
        │                        │  TIMEOUT   │
        │                        └───────────┘
        │
        └── retry loop (new batch of drivers)
```

| State       | Meaning                                              |
|-------------|------------------------------------------------------|
| `REQUESTED` | Ride created, allocation not yet started              |
| `SEARCHING` | GEORADIUS query executed, drivers notified via socket |
| `ASSIGNED`  | One driver won the Lua lock, ride is matched          |
| `TIMEOUT`   | Max retries exhausted, no driver accepted             |

---

## API Endpoints

| Method | Path                        | Body                                         | Description                  |
|--------|-----------------------------|----------------------------------------------|------------------------------|
| PATCH  | `/drivers/:id/location`     | `{ "lat": number, "lng": number }`           | Update driver GPS location   |
| PATCH  | `/drivers/:id/availability` | `{ "available": boolean }`                   | Set driver availability      |
| POST   | `/rides`                    | `{ "riderId": string, "lat": number, "lng": number }` | Create ride + start allocation |
| POST   | `/rides/:id/accept`         | `{ "driverId": string }`                     | Driver accepts a ride        |
| GET    | `/rides/:id`                | —                                            | Get ride details             |

---

## WebSocket Events

Connect to namespace `/notify` with auth: `{ driverId: "<uuid>" }`.

| Event                    | Direction       | Payload                                       | Description                            |
|--------------------------|-----------------|-----------------------------------------------|----------------------------------------|
| `ride:request`           | Server → Driver | `{ rideId, riderId }`                         | Notifies driver of a nearby ride       |
| `ride:assigned`          | Server → All    | `{ rideId, driverId }` / `{ rideId, winnerId }` | Broadcast: ride accepted               |
| `ride:timeout`           | Server → Rider  | `{ rideId }`                                  | No driver accepted after all retries   |
| `driver:join-rider-room` | Client → Server | `{ riderId }`                                 | Join rider's notification room         |

---

## Concurrency Handling

This is the most critical aspect of the system. When multiple drivers tap "Accept" on the same ride at the exact same millisecond, the system guarantees that **exactly one driver** is assigned.

### The Mechanism: Redis Lua Atomic Lock

The core of concurrency control is a **Redis Lua script** that executes atomically inside Redis's single-threaded event loop:

```lua
local key = KEYS[1]
local driver = ARGV[1]
local ttl = tonumber(ARGV[2])
if redis.call('SET', key, driver, 'NX', 'EX', ttl) then
  return 1
else
  return 0
end
```

- **`SET ... NX`**: Sets the key **only if it does not already exist** (atomic compare-and-set).
- **`EX ttl`**: Auto-expires the lock after 60 seconds.
- **Lua script**: Guarantees the check + set runs as a single atomic operation — Redis cannot process any other command in between.

### Why This Is Race-Condition-Proof

1. **Single-threaded execution**: Redis processes commands sequentially. Even if 1000 `acceptRide` requests arrive at the exact same nanosecond, Redis queues them and executes the Lua script one at a time.
2. **No database transactions needed**: The lock decision happens entirely in Redis memory (sub-millisecond), not in PostgreSQL. The DB is only written to *after* the lock is acquired.
3. **No optimistic locking / version columns**: Those approaches require retry loops and can still suffer from contention. The Lua lock is a one-shot, zero-retry gate.

### Flow for Concurrent Acceptance

```
Driver A ──▶ acceptRide(ride1, driverA) ──▶ Lua SET NX → returns 1 (WINS) ──▶ DB: ASSIGNED
Driver B ──▶ acceptRide(ride1, driverB) ──▶ Lua SET NX → returns 0 (BLOCKED) ──▶ 409 Conflict
Driver C ──▶ acceptRide(ride1, driverC) ──▶ Lua SET NX → returns 0 (BLOCKED) ──▶ 409 Conflict
```

### Pre-Lock Validation

Before the Lua lock is even attempted, two checks prevent unauthorized access:

1. **Ride status check**: Only rides in `SEARCHING` state can be accepted. Rides already `ASSIGNED` or `TIMEOUT` are rejected with `404`.
2. **Notified SET check**: Only drivers who were discovered via GEORADIUS and added to the Redis SET `ride:{rideId}:notified` can attempt acceptance. Unauthorized drivers receive `403 Forbidden`.

---

## High Throughput & Scalability

This architecture is designed for high-concurrency scenarios where thousands of ride requests and driver responses occur simultaneously. Here is why it can handle that load:

### 1. Redis as the Hot Path

The entire critical section (lock acquisition) runs in **Redis memory** with sub-millisecond latency. Redis handles ~100,000+ operations/second on a single instance. The Lua lock script is the *only* serialization point, and it executes in microseconds. PostgreSQL is only touched *after* the winner is determined, keeping the database out of the hot contention path.

### 2. No Database Contention

Traditional approaches use database-level row locks (`SELECT ... FOR UPDATE`) or optimistic locking with version columns. These create contention at the PostgreSQL level, leading to lock waits, deadlocks, and retry storms under high load. By moving the concurrency gate to Redis, the database sees **zero contention** — it only receives a single, uncontested `UPDATE` after the winner is already decided.

### 3. Asynchronous Timeout Processing

BullMQ decouples timeout handling from the HTTP request cycle. The `allocation-timeout` jobs run in a separate worker process, meaning:
- The API server is never blocked waiting for timeouts.
- Thousands of rides can have pending timeout jobs simultaneously without affecting response latency.
- BullMQ uses Redis-backed queues, inheriting Redis's throughput characteristics.

### 4. Geo-Queries in Redis (Not SQL)

Driver proximity search uses Redis `GEORADIUS`, which operates on an in-memory sorted set with O(N+log(M)) complexity. This is orders of magnitude faster than PostGIS/SQL-based geospatial queries, especially under concurrent read pressure.

### 5. Stateless WebSocket Emission

The `NotifyGateway` emits events to specific socket IDs. There is no shared state or coordination between WebSocket emissions — each emit is independent, allowing the server to notify hundreds of drivers concurrently without bottlenecks.

### 6. Horizontal Scalability Path

For production deployment beyond a single instance:
- **Multiple NestJS instances** behind a load balancer, all pointing to the same Redis + PostgreSQL.
- Redis remains the single source of truth for locks, so consistency is maintained regardless of which instance processes the request.
- Socket.IO can use the Redis adapter (`@socket.io/redis-adapter`) for cross-instance event broadcasting.

---

## Timeout & Retry Logic

When a ride is created, the system immediately:

1. Queries Redis GEORADIUS for the nearest 5 available drivers within a 5km radius.
2. Adds their IDs to a Redis SET (`ride:{rideId}:notified`) with a 30-second TTL.
3. Emits `ride:request` to each driver's WebSocket connection.
4. Enqueues a BullMQ delayed job (`allocation-timeout`) set to fire after 30 seconds.

**If no driver accepts within 30 seconds:**

- The BullMQ worker fires and calls `handleTimeout()`.
- If `retryCount < 2`: Increments retry count, fetches the **next batch** of available drivers (skipping already-notified ones via the Redis SET), and repeats the notification cycle.
- If `retryCount >= 2`: Marks the ride as `TIMEOUT` and emits `ride:timeout` to the rider.

**Edge case handling:**
- If a driver accepts *after* the timeout fires but *before* the ride is reassigned, the status check (`status !== SEARCHING`) rejects the late acceptance.
- If the ride was already `ASSIGNED` when the timeout fires, the handler detects this and exits cleanly (no-op).

---

## Idempotency

The Redis lock key `ride:{rideId}:lock` persists for 60 seconds after acquisition. This provides natural idempotency:

| Scenario                                  | Behavior                                        |
|-------------------------------------------|-------------------------------------------------|
| Same driver accepts twice                 | Second request returns `409 Conflict`           |
| Different driver accepts after assignment | Returns `409 Conflict`                          |
| Accept request after ride timeout         | Returns `404 Not Found` (status is not SEARCHING)|
| Network retry sends duplicate request     | `409 Conflict` (lock already held)              |

The 60-second lock TTL ensures that even delayed duplicates (e.g., from network retries or client-side bugs) are safely rejected without any additional application logic.

---

## Concurrency Simulation

A simulation script (`simulate-concurrency.js`) is included to demonstrate the system's behavior under concurrent conditions.

### Running the Simulation

```bash
# Ensure the server is running in another terminal
npm run start

# Run the simulation
node simulate-concurrency.js
```

### What It Does

1. Seeds 5 test drivers into PostgreSQL and Redis GEO (all within 5km of the rider).
2. Creates a new ride request (triggers allocation → all 5 drivers get notified).
3. Fires **5 simultaneous HTTP requests** to `POST /rides/:id/accept` — all at the exact same moment.
4. Reports which driver won and which were blocked.
5. Verifies the final ride state in the database.

### Expected Output

```
=== CONCURRENCY SIMULATION ===

1️⃣  Seeding 5 test drivers into DB + Redis GEO...
   ✅ All 5 drivers created and marked available

2️⃣  Requesting a new ride...
   ✅ Ride created: 70577d01-ccb0-4418-a131-871cb8a50ef9
   Status: REQUESTED

3️⃣  Firing 5 concurrent accept requests (all drivers at once)...

📊 RESULTS:

   ✅ Driver 11111111... → ASSIGNED (won the lock)
   🔒 Driver 22222222... → CONFLICT (Lua lock blocked — ride already taken)
   🔒 Driver 33333333... → CONFLICT (Lua lock blocked — ride already taken)
   🔒 Driver 44444444... → CONFLICT (Lua lock blocked — ride already taken)
   🔒 Driver 55555555... → CONFLICT (Lua lock blocked — ride already taken)

--- SUMMARY ---
   Winners:    1
   Conflicts:  4
   Forbidden:  0

🎉 PASS: Exactly ONE driver assigned. Concurrency handled correctly!
```

---

## Assumptions & Trade-offs

| Decision | Rationale |
|----------|-----------|
| **Rider coordinates passed in request body** | Avoids hardcoding or maintaining a separate rider location service. In production, this would come from the rider's mobile GPS. |
| **TypeORM `synchronize: true`** | Used for development convenience. In production, migrations should be used instead. |
| **5km search radius, batch size of 5** | Configurable constants. Chosen as reasonable defaults for urban ride-hailing. |
| **30-second timeout window** | Balances rider wait time vs. giving drivers enough time to respond. |
| **Max 2 retries (3 total attempts)** | Prevents indefinite searching. After 90 seconds total, the rider is informed no driver is available. |
| **Redis Lua over DB transactions** | Redis Lua is faster (sub-ms), contention-free, and purpose-built for distributed locking. DB transactions would create lock contention under high concurrency. |
| **No frontend included** | System is designed as a backend API + WebSocket service. Any mobile or web client can integrate via the documented endpoints and events. |
