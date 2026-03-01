# AI-Powered Worker Productivity Dashboard

Production-style full-stack app for ingesting AI CCTV events and computing worker/workstation/factory productivity metrics.

## Tech Stack
- **Frontend:** React + Vite
- **Backend:** Node.js HTTP server
- **Database:** SQLite (via Node `node:sqlite`)
- **Containerization:** Docker

## Architecture (Edge → Backend → Dashboard)
1. **Edge/CCTV + CV model** emits structured JSON events (`working`, `idle`, `absent`, `product_count`).
2. **Backend ingest API** (`POST /api/events`) validates and stores every event in SQLite.
3. **Metrics API** (`GET /api/metrics`) computes worker/workstation/factory KPIs from persisted events.
4. **Dashboard** pulls metrics and renders summary cards + detailed tables.

## Data Model
### `workers`
- `worker_id` (PK)
- `name`

### `workstations`
- `station_id` (PK)
- `name`
- `station_type`

### `ai_events`
- `id` (PK)
- `event_key` (unique hash used for dedupe)
- `timestamp`
- `worker_id` (FK)
- `workstation_id` (FK)
- `event_type` (`working|idle|absent|product_count`)
- `confidence`
- `count`
- `created_at`

## Sample Setup
The app seeds:
- 6 workers (`W1`...`W6`)
- 6 workstations (`S1`...`S6`)
- synthetic event history for immediate metrics

Refresh/reset dummy data with:
- `POST /api/seed` body: `{ "reset_events": true }`

## API
### Ingest events
`POST /api/events`
```json
{
  "timestamp": "2026-01-15T10:15:00Z",
  "worker_id": "W1",
  "workstation_id": "S3",
  "event_type": "working",
  "confidence": 0.93,
  "count": 1
}
```
Also accepts an array of events.

### Fetch metrics
`GET /api/metrics`

### View latest events
`GET /api/events`

## Metric Definitions + Assumptions
### Time-based assumptions
- Status events are ordered by `timestamp` when computing durations.
- For each worker, duration for a status event = `next_status_timestamp - current_status_timestamp`.
- Last status event for a worker ends at global latest event timestamp.
- Negative durations are clamped to 0 (handles clock or ordering anomalies).

### Worker metrics
- **Total active time:** sum of durations where event type = `working`
- **Total idle time:** sum of durations where event type = `idle`
- **Utilization %:** `active / (active + idle + absent) * 100`
- **Total units produced:** sum of `count` from `product_count` events
- **Units/hour:** `units_produced / total_window_hours`

### Workstation metrics
- **Occupancy time:** non-absent worker durations at station
- **Utilization %:** `working_minutes_at_station / occupancy_minutes * 100`
- **Total units produced:** sum of station `product_count` counts
- **Throughput rate:** `station_units / total_window_hours`

### Factory metrics
- **Total productive time:** sum worker active minutes
- **Total production count:** sum all `product_count` counts
- **Average production rate:** `total_units / total_window_hours`
- **Average utilization:** mean of worker utilization percentages

## Reliability/Operations Strategy
### Intermittent connectivity
- Clients can batch events (API supports arrays).
- In production, edge gateways should buffer to local queue/storage and retry with backoff.
- Backend is append-only for events, making replay safe.

### Duplicate events
- Backend computes deterministic `event_key` hash from event payload.
- SQLite unique constraint on `event_key` makes ingestion idempotent.

### Out-of-order timestamps
- Metrics always sort by event timestamp before duration computation.
- Events are persisted exactly as received for traceability.

## ML Lifecycle Extensions (Design)
### Model versioning
- Add `model_name`, `model_version`, and `camera_id` to each event.
- Partition metrics by model version to compare behavior before/after upgrades.

### Drift detection
- Track rolling distributions: confidence, class frequency, idle/working ratio, throughput.
- Alert on statistical shifts (e.g., PSI/KS tests) or sustained KPI degradation.

### Retraining trigger
- Trigger when drift threshold + business KPI drop persists over configurable windows.
- Create data slices for re-labeling (camera/site/shift specific) and retrain pipeline execution.

## Scaling Path
### 5 cameras
- Single instance + SQLite (current setup).

### 100+ cameras
- Move to managed relational DB (Postgres), queue-based ingestion (Kafka/SQS/RabbitMQ), worker consumers, horizontal API scaling.

### Multi-site
- Site-level ingestion services + central metrics warehouse.
- Add tenant/site isolation, regional failover, and global dashboard aggregation.

## Local Run
### Prerequisites
- Node.js 22+

### Development
Terminal 1:
```bash
npm run dev:api
```
Terminal 2:
```bash
npm run dev
```
Open: `http://localhost:5173`

### Production-ish local
```bash
npm run build
npm run start
```
Open: `http://localhost:3001`

## Docker
```bash
docker build -t worker-productivity-dashboard .
docker run --rm -p 3001:3001 worker-productivity-dashboard
```
Open: `http://localhost:3001`
