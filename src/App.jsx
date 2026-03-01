import { useEffect, useMemo, useState } from 'react';
import './App.css';

const statusOptions = ['working', 'idle', 'absent', 'product_count'];

function StatCard({ title, value, subtitle }) {
  return (
    <div className="card stat-card">
      <p className="label">{title}</p>
      <h3>{value}</h3>
      {subtitle && <p className="muted">{subtitle}</p>}
    </div>
  );
}

function App() {
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filterWorker, setFilterWorker] = useState('all');
  const [filterStation, setFilterStation] = useState('all');
  const [eventForm, setEventForm] = useState({
    timestamp: new Date().toISOString().slice(0, 19) + 'Z',
    worker_id: 'W1',
    workstation_id: 'S1',
    event_type: 'working',
    confidence: 0.9,
    count: 1,
  });

  const fetchMetrics = async () => {
    setLoading(true);
    const res = await fetch('/api/metrics');
    const data = await res.json();
    setMetrics(data);
    setLoading(false);
  };

  useEffect(() => {
    fetchMetrics();
  }, []);

  const filteredWorkers = useMemo(() => {
    if (!metrics?.workers) return [];
    return metrics.workers.filter((w) => (filterWorker === 'all' ? true : w.worker_id === filterWorker));
  }, [metrics, filterWorker]);

  const filteredStations = useMemo(() => {
    if (!metrics?.workstations) return [];
    return metrics.workstations.filter((s) => (filterStation === 'all' ? true : s.station_id === filterStation));
  }, [metrics, filterStation]);

  const submitEvent = async (e) => {
    e.preventDefault();
    await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...eventForm,
        confidence: Number(eventForm.confidence),
        count: Number(eventForm.count),
      }),
    });
    await fetchMetrics();
  };

  const reseed = async () => {
    await fetch('/api/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset_events: true }),
    });
    await fetchMetrics();
  };

  if (loading || !metrics) return <main className="container"><h2>Loading dashboard…</h2></main>;

  return (
    <main className="container">
      <header className="header-row">
        <div>
          <h1>AI Worker Productivity Dashboard</h1>
          <p className="muted">Time window: {metrics.time_window?.start} → {metrics.time_window?.end}</p>
        </div>
        <button onClick={reseed} className="primary">Refresh Dummy Data</button>
      </header>

      <section className="grid summary-grid">
        <StatCard title="Factory Productive Time" value={`${metrics.factory.total_productive_minutes} min`} />
        <StatCard title="Factory Production Count" value={metrics.factory.total_production_count} />
        <StatCard title="Avg Production Rate" value={`${metrics.factory.average_production_rate_per_hour}/hr`} />
        <StatCard title="Avg Worker Utilization" value={`${metrics.factory.average_worker_utilization_pct}%`} />
      </section>

      <section className="panel-grid">
        <div className="card">
          <div className="header-row">
            <h2>Workers</h2>
            <select value={filterWorker} onChange={(e) => setFilterWorker(e.target.value)}>
              <option value="all">All workers</option>
              {metrics.workers.map((w) => <option key={w.worker_id} value={w.worker_id}>{w.worker_id}</option>)}
            </select>
          </div>
          <table>
            <thead><tr><th>Worker</th><th>Active</th><th>Idle</th><th>Util%</th><th>Units</th><th>Units/hr</th></tr></thead>
            <tbody>
              {filteredWorkers.map((w) => (
                <tr key={w.worker_id}>
                  <td>{w.name} ({w.worker_id})</td><td>{w.total_active_minutes}</td><td>{w.total_idle_minutes}</td><td>{w.utilization_pct}</td><td>{w.units_produced}</td><td>{w.units_per_hour}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="header-row">
            <h2>Workstations</h2>
            <select value={filterStation} onChange={(e) => setFilterStation(e.target.value)}>
              <option value="all">All stations</option>
              {metrics.workstations.map((s) => <option key={s.station_id} value={s.station_id}>{s.station_id}</option>)}
            </select>
          </div>
          <table>
            <thead><tr><th>Station</th><th>Occupancy</th><th>Util%</th><th>Units</th><th>Throughput/hr</th></tr></thead>
            <tbody>
              {filteredStations.map((s) => (
                <tr key={s.station_id}>
                  <td>{s.name} ({s.station_id})</td><td>{s.occupancy_minutes}</td><td>{s.utilization_pct}</td><td>{s.units_produced}</td><td>{s.throughput_rate_per_hour}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Ingest AI Event</h2>
        <form className="event-form" onSubmit={submitEvent}>
          {Object.entries(eventForm).map(([key, value]) => (
            <label key={key}>{key}
              {key === 'event_type' ? (
                <select value={value} onChange={(e) => setEventForm((prev) => ({ ...prev, [key]: e.target.value }))}>
                  {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              ) : (
                <input value={value} onChange={(e) => setEventForm((prev) => ({ ...prev, [key]: e.target.value }))} />
              )}
            </label>
          ))}
          <button className="primary" type="submit">Send Event</button>
        </form>
      </section>
    </main>
  );
}

export default App;
