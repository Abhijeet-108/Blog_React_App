/* eslint-env node */
import http from 'node:http';
import { existsSync, createReadStream } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 3001);
const DB_PATH = process.env.DB_PATH || 'factory.db';
const DIST_PATH = resolve('dist');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workers (
      worker_id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workstations (
      station_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      station_type TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT UNIQUE NOT NULL,
      timestamp TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      workstation_id TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('working','idle','absent','product_count')),
      confidence REAL,
      count INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(worker_id) REFERENCES workers(worker_id),
      FOREIGN KEY(workstation_id) REFERENCES workstations(station_id)
    );

    CREATE INDEX IF NOT EXISTS idx_events_worker_time ON ai_events(worker_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_events_station_time ON ai_events(workstation_id, timestamp);
  `);
}

const baseWorkers = Array.from({ length: 6 }, (_, i) => ({
  worker_id: `W${i + 1}`,
  name: ['Ava', 'Liam', 'Mia', 'Noah', 'Zara', 'Ethan'][i],
}));

const baseStations = Array.from({ length: 6 }, (_, i) => ({
  station_id: `S${i + 1}`,
  name: `Station ${i + 1}`,
  station_type: ['Assembly', 'Welding', 'QA', 'Packaging', 'Labeling', 'Dispatch'][i],
}));

const statusCycle = ['working', 'idle', 'working', 'working', 'absent', 'working'];

function syntheticEvents() {
  const now = Date.now();
  const start = now - 3 * 60 * 60 * 1000;
  const events = [];

  baseWorkers.forEach((worker, idx) => {
    const workstation = baseStations[idx % baseStations.length];
    for (let t = 0; t <= 36; t += 6) {
      const timestamp = new Date(start + t * 5 * 60 * 1000 + idx * 60 * 1000).toISOString();
      const eventType = statusCycle[(t / 6 + idx) % statusCycle.length];
      events.push({
        timestamp,
        worker_id: worker.worker_id,
        workstation_id: workstation.station_id,
        event_type: eventType,
        confidence: Number((0.82 + ((t + idx) % 10) / 100).toFixed(2)),
        count: 0,
      });

      if (eventType === 'working' && t % 12 === 0) {
        events.push({
          timestamp,
          worker_id: worker.worker_id,
          workstation_id: workstation.station_id,
          event_type: 'product_count',
          confidence: 0.97,
          count: 2 + (idx % 3),
        });
      }
    }
  });
  return events;
}

function eventKey(event) {
  return crypto
    .createHash('sha1')
    .update(`${event.timestamp}|${event.worker_id}|${event.workstation_id}|${event.event_type}|${event.count ?? 0}`)
    .digest('hex');
}

function insertWorker(row) {
  return db.prepare('INSERT OR IGNORE INTO workers(worker_id, name) VALUES(?, ?)').run(row.worker_id, row.name);
}

function insertStation(row) {
  return db.prepare('INSERT OR IGNORE INTO workstations(station_id, name, station_type) VALUES(?, ?, ?)').run(row.station_id, row.name, row.station_type);
}

function insertEventRow(event) {
  return db.prepare(`
    INSERT OR IGNORE INTO ai_events(event_key, timestamp, worker_id, workstation_id, event_type, confidence, count)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventKey(event),
    event.timestamp,
    event.worker_id,
    event.workstation_id,
    event.event_type,
    Number(event.confidence ?? 0),
    Number(event.count ?? 0),
  );
}

function seedData({ resetEvents = false } = {}) {
  db.exec('BEGIN');
  try {
    if (resetEvents) db.exec('DELETE FROM ai_events;');

    baseWorkers.forEach((w) => insertWorker(w));
    baseStations.forEach((s) => insertStation(s));

    if (resetEvents || db.prepare('SELECT COUNT(*) as c FROM ai_events').get().c === 0) {
      syntheticEvents().forEach((event) => {
        insertEventRow(event);
      });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function ingestEvents(payload) {
  const events = Array.isArray(payload) ? payload : [payload];
  const result = { ingested: 0, duplicates: 0, rejected: 0 };

  db.exec('BEGIN');
  try {
    events.forEach((event) => {
      if (!event?.timestamp || !event?.worker_id || !event?.workstation_id || !event?.event_type) {
        result.rejected += 1;
        return;
      }

      const info = insertEventRow(event);
      if (info.changes === 1) result.ingested += 1;
      else result.duplicates += 1;
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return result;
}

function computeMetrics() {
  const workers = db.prepare('SELECT * FROM workers ORDER BY worker_id').all();
  const stations = db.prepare('SELECT * FROM workstations ORDER BY station_id').all();
  const events = db.prepare('SELECT * FROM ai_events ORDER BY timestamp ASC, id ASC').all();

  if (!events.length) {
    return { factory: {}, workers: [], workstations: [] };
  }

  const start = new Date(events[0].timestamp).getTime();
  const end = new Date(events[events.length - 1].timestamp).getTime();
  const totalHours = Math.max((end - start) / 3_600_000, 0.001);

  const statusSet = new Set(['working', 'idle', 'absent']);
  const byWorker = new Map(workers.map((w) => [w.worker_id, {
    ...w,
    total_active_minutes: 0,
    total_idle_minutes: 0,
    total_absent_minutes: 0,
    units_produced: 0,
  }]));
  const byStation = new Map(stations.map((s) => [s.station_id, {
    ...s,
    occupancy_minutes: 0,
    utilized_minutes: 0,
    units_produced: 0,
  }]));

  const workerStatusEvents = new Map();

  events.forEach((event) => {
    if (event.event_type === 'product_count') {
      const worker = byWorker.get(event.worker_id);
      const station = byStation.get(event.workstation_id);
      const produced = event.count || 0;
      if (worker) worker.units_produced += produced;
      if (station) station.units_produced += produced;
      return;
    }

    if (!statusSet.has(event.event_type)) return;
    if (!workerStatusEvents.has(event.worker_id)) workerStatusEvents.set(event.worker_id, []);
    workerStatusEvents.get(event.worker_id).push(event);
  });

  workerStatusEvents.forEach((workerEvents, workerId) => {
    for (let i = 0; i < workerEvents.length; i += 1) {
      const current = workerEvents[i];
      const next = workerEvents[i + 1];
      const currentMs = new Date(current.timestamp).getTime();
      const nextMs = next ? new Date(next.timestamp).getTime() : end;
      const minutes = Math.max((nextMs - currentMs) / 60000, 0);

      const worker = byWorker.get(workerId);
      const station = byStation.get(current.workstation_id);

      if (current.event_type === 'working') {
        worker.total_active_minutes += minutes;
        if (station) station.utilized_minutes += minutes;
      }
      if (current.event_type === 'idle') worker.total_idle_minutes += minutes;
      if (current.event_type === 'absent') worker.total_absent_minutes += minutes;

      if (current.event_type !== 'absent' && station) station.occupancy_minutes += minutes;
    }
  });

  const workerMetrics = Array.from(byWorker.values()).map((worker) => {
    const tracked = worker.total_active_minutes + worker.total_idle_minutes + worker.total_absent_minutes;
    const utilization = tracked > 0 ? (worker.total_active_minutes / tracked) * 100 : 0;

    return {
      ...worker,
      utilization_pct: Number(utilization.toFixed(2)),
      units_per_hour: Number((worker.units_produced / totalHours).toFixed(2)),
      total_active_minutes: Number(worker.total_active_minutes.toFixed(2)),
      total_idle_minutes: Number(worker.total_idle_minutes.toFixed(2)),
    };
  });

  const stationMetrics = Array.from(byStation.values()).map((station) => ({
    ...station,
    utilization_pct: Number((station.occupancy_minutes ? (station.utilized_minutes / station.occupancy_minutes) * 100 : 0).toFixed(2)),
    throughput_rate_per_hour: Number((station.units_produced / totalHours).toFixed(2)),
    occupancy_minutes: Number(station.occupancy_minutes.toFixed(2)),
  }));

  const totalProductiveMinutes = workerMetrics.reduce((acc, w) => acc + w.total_active_minutes, 0);
  const totalProductionCount = workerMetrics.reduce((acc, w) => acc + w.units_produced, 0);
  const avgUtilization = workerMetrics.reduce((acc, w) => acc + w.utilization_pct, 0) / workerMetrics.length;

  return {
    time_window: { start: events[0].timestamp, end: events[events.length - 1].timestamp, total_hours: Number(totalHours.toFixed(2)) },
    factory: {
      total_productive_minutes: Number(totalProductiveMinutes.toFixed(2)),
      total_production_count: totalProductionCount,
      average_production_rate_per_hour: Number((totalProductionCount / totalHours).toFixed(2)),
      average_worker_utilization_pct: Number(avgUtilization.toFixed(2)),
    },
    workers: workerMetrics,
    workstations: stationMetrics,
  };
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function parseBody(req) {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolveBody(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const mimeTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function serveStatic(req, res) {
  if (!existsSync(DIST_PATH)) {
    return json(res, 404, { error: 'Frontend not built. Run npm run build first.' });
  }

  const reqPath = req.url === '/' ? '/index.html' : req.url;
  const filePath = resolve(join(DIST_PATH, reqPath.replace(/^\//, '')));

  if (!filePath.startsWith(DIST_PATH)) return json(res, 403, { error: 'Forbidden' });
  if (existsSync(filePath)) {
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream' });
    return createReadStream(filePath).pipe(res);
  }

  const fallback = join(DIST_PATH, 'index.html');
  if (existsSync(fallback)) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return createReadStream(fallback).pipe(res);
  }

  return json(res, 404, { error: 'Not found' });
}

initDb();
seedData();

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.end();

  try {
    if (req.url === '/api/health' && req.method === 'GET') {
      return json(res, 200, { status: 'ok' });
    }

    if (req.url === '/api/events' && req.method === 'POST') {
      const body = await parseBody(req);
      const result = ingestEvents(body);
      return json(res, 201, result);
    }

    if (req.url?.startsWith('/api/events') && req.method === 'GET') {
      const rows = db.prepare('SELECT timestamp, worker_id, workstation_id, event_type, confidence, count FROM ai_events ORDER BY timestamp DESC LIMIT 200').all();
      return json(res, 200, rows);
    }

    if (req.url === '/api/metrics' && req.method === 'GET') {
      return json(res, 200, computeMetrics());
    }

    if (req.url === '/api/seed' && req.method === 'POST') {
      const body = await parseBody(req);
      seedData({ resetEvents: Boolean(body.reset_events ?? true) });
      return json(res, 200, { seeded: true });
    }

    if (!req.url.startsWith('/api/')) {
      return serveStatic(req, res);
    }

    return json(res, 404, { error: 'Not found' });
  } catch (error) {
    return json(res, 400, { error: error.message });
  }
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
