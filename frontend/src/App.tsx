import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { io } from 'socket.io-client';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from './api';
import type {
  ExpiryExperimentResult,
  LockRecord,
  MetricsSnapshot,
  OperationEvent,
  Product,
  PurchaseSimulationResult,
  Snapshot,
  WorkerSnapshot,
} from './types';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? undefined;

const emptyMetrics: MetricsSnapshot = {
  redisConnected: false,
  postgresConnected: false,
  activeWorkers: 0,
  activeLocks: 0,
  expiredLocks: 0,
  currentLeader: null,
  totalLockAcquisitions: 0,
  fencingTokensIssued: 0,
  staleOperationsRejected: 0,
  successfulPurchases: 0,
  failedPurchases: 0,
};

export default function App() {
  const [workers, setWorkers] = useState<WorkerSnapshot[]>([]);
  const [locks, setLocks] = useState<LockRecord[]>([]);
  const [metrics, setMetrics] = useState<MetricsSnapshot>(emptyMetrics);
  const [products, setProducts] = useState<Product[]>([]);
  const [events, setEvents] = useState<OperationEvent[]>([]);
  const [leader, setLeader] = useState<Snapshot['leases'] | null>(null);
  const [resourceId, setResourceId] = useState('inventory:widget');
  const [ttlMs, setTtlMs] = useState(4000);
  const [durationMs, setDurationMs] = useState(1800);
  const [selectedProduct, setSelectedProduct] = useState('');
  const [concurrency, setConcurrency] = useState(12);
  const [unsafeResult, setUnsafeResult] = useState<PurchaseSimulationResult | null>(null);
  const [protectedResult, setProtectedResult] = useState<PurchaseSimulationResult | null>(null);
  const [experiment, setExperiment] = useState<ExpiryExperimentResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const socket = io(SOCKET_URL, { transports: ['websocket', 'polling'] });
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('snapshot', (snapshot: Snapshot) => {
      setWorkers(snapshot.workers);
      setLocks(snapshot.locks);
      setMetrics(snapshot.metrics);
      setProducts(snapshot.products);
      setEvents(snapshot.events);
      setLeader(snapshot.leases);
      setSelectedProduct((current) => current || snapshot.products[0]?.id || '');
    });
    socket.on('event', (event: OperationEvent) => {
      setEvents((current) => [event, ...current.filter((item) => item.id !== event.id)].slice(0, 80));
    });
    return () => {
      socket.close();
    };
  }, []);

  const fencingEvents = useMemo(
    () => events.filter((event) => event.type === 'FENCING_TOKEN_ISSUED' || event.type === 'STALE_OPERATION_REJECTED'),
    [events],
  );

  const chartData = [
    {
      name: 'Unsafe',
      success: unsafeResult?.successfulPurchases ?? 0,
      failed: unsafeResult?.failedPurchases ?? 0,
      oversold: unsafeResult?.duplicateOrOversoldAttempts ?? 0,
    },
    {
      name: 'Protected',
      success: protectedResult?.successfulPurchases ?? 0,
      failed: protectedResult?.failedPurchases ?? 0,
      oversold: protectedResult?.duplicateOrOversoldAttempts ?? 0,
    },
  ];

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 md:px-8">
      <header className="mb-6 flex flex-col gap-4 rounded-3xl border border-white/10 bg-ink-900/80 p-6 shadow-glow md:flex-row md:items-end md:justify-between">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.28em] text-bloom-400">Coordination laboratory</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">Distributed Lock Manager</h1>
          <p className="mt-2 max-w-2xl text-sm text-violet-100/70">
            Live Redis locks, PostgreSQL fencing checks, concurrent workers, and an educational leader lease.
            This is a teaching system, not a production consensus service.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 font-mono text-xs">
          <StatusPill ok={connected} label={connected ? 'Socket live' : 'Socket offline'} />
          <StatusPill ok={metrics.redisConnected} label={metrics.redisConnected ? 'Redis ready' : 'Redis down'} />
          <StatusPill ok={metrics.postgresConnected} label={metrics.postgresConnected ? 'PostgreSQL ready' : 'PostgreSQL down'} />
        </div>
      </header>

      {error ? (
        <div className="mb-4 rounded-2xl border border-bloom-500/40 bg-bloom-500/10 px-4 py-3 text-sm text-bloom-300">{error}</div>
      ) : null}

      <section className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Active workers" value={metrics.activeWorkers} />
        <MetricCard label="Active locks" value={metrics.activeLocks} />
        <MetricCard label="Expired locks" value={metrics.expiredLocks} />
        <MetricCard label="Current leader" value={metrics.currentLeader ?? 'none'} />
        <MetricCard label="Lock acquisitions" value={metrics.totalLockAcquisitions} />
        <MetricCard label="Fencing tokens issued" value={metrics.fencingTokensIssued} />
        <MetricCard label="Stale operations rejected" value={metrics.staleOperationsRejected} />
        <MetricCard label="Purchases succeeded" value={metrics.successfulPurchases} />
      </section>

      <section className="mb-6 grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <Panel title="Workers" subtitle="Each action is a real backend call. The UI never invents a lock grant.">
          <div className="mb-4 grid gap-3 md:grid-cols-3">
            <Field label="Resource" value={resourceId} onChange={setResourceId} />
            <NumberField label="Lock TTL (ms)" value={ttlMs} onChange={setTtlMs} />
            <NumberField label="Task duration (ms)" value={durationMs} onChange={setDurationMs} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            {workers.map((worker) => (
              <article key={worker.id} className="rounded-2xl border border-white/10 bg-ink-800/80 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-lg font-medium">{worker.name}</h3>
                  <StateBadge state={worker.state} />
                </div>
                <dl className="space-y-1 font-mono text-xs text-violet-100/70">
                  <div>Task: {worker.currentTask ?? '—'}</div>
                  <div>Resource: {worker.currentResource ?? '—'}</div>
                  <div>Fencing token: {worker.fencingToken ?? '—'}</div>
                  <div>Running: {worker.running ? 'yes' : 'no'}</div>
                </dl>
                {worker.lastError ? <p className="mt-2 text-xs text-bloom-300">{worker.lastError}</p> : null}
                <div className="mt-4 flex flex-wrap gap-2">
                  <Action disabled={!!busy} onClick={() => run('start', () => api.startWorker(worker.id).then(() => undefined))}>Start</Action>
                  <Action disabled={!!busy} onClick={() => run('stop', () => api.stopWorker(worker.id).then(() => undefined))}>Stop</Action>
                  <Action disabled={!!busy} tone="danger" onClick={() => run('crash', () => api.crashWorker(worker.id).then(() => undefined))}>Crash</Action>
                  <Action disabled={!!busy} onClick={() => run('restart', () => api.restartWorker(worker.id).then(() => undefined))}>Restart</Action>
                  <Action disabled={!!busy} onClick={() => run('acquire', () => api.acquireWorker(worker.id, resourceId, ttlMs).then(() => undefined))}>Acquire</Action>
                  <Action disabled={!!busy} onClick={() => run('renew', () => api.renewWorker(worker.id, ttlMs).then(() => undefined))}>Renew</Action>
                  <Action disabled={!!busy} onClick={() => run('release', () => api.releaseWorker(worker.id).then(() => undefined))}>Release</Action>
                  <Action disabled={!!busy} onClick={() => run('execute', () => api.executeWorker(worker.id, resourceId, ttlMs, durationMs).then(() => undefined))}>Execute</Action>
                </div>
              </article>
            ))}
          </div>
        </Panel>

        <Panel title="Leader lease" subtitle="Time-bounded leadership only. This is not Raft, Paxos, or any production consensus protocol.">
          <div className="mb-4 rounded-2xl border border-iris-500/30 bg-iris-500/10 p-4">
            <p className="font-mono text-xs uppercase tracking-widest text-iris-300">Current leader</p>
            <p className="mt-1 text-2xl font-semibold">{leader?.leaderId ?? 'No leader'}</p>
            <p className="mt-2 font-mono text-sm text-violet-100/70">
              Remaining lease TTL: {leader?.remainingTtlMs ?? 0} ms
            </p>
          </div>
          <div className="mb-4 flex flex-wrap gap-2">
            <Action disabled={!!busy} onClick={() => run('lease-start', () => api.startLeaseSim().then(() => undefined))}>Start competition</Action>
            <Action disabled={!!busy} onClick={() => run('lease-stop', () => api.stopLeaseSim().then(() => undefined))}>Stop competition</Action>
            {leader?.leaderId ? (
              <Action
                disabled={!!busy}
                tone="danger"
                onClick={() => run('lease-fail', () => api.failLeader(leader.leaderId!).then(() => undefined))}
              >
                Make leader unavailable
              </Action>
            ) : null}
          </div>
          <div className="space-y-2">
            {(leader?.nodes ?? []).map((node) => (
              <div key={node.id} className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2 text-sm">
                <span>{node.id}</span>
                <span className="font-mono text-xs text-violet-100/70">
                  {node.available ? 'available' : 'unavailable'} · {node.lastAction ?? 'idle'}
                </span>
                {!node.available ? (
                  <Action disabled={!!busy} onClick={() => run('restore', () => api.restoreNode(node.id).then(() => undefined))}>Restore</Action>
                ) : (
                  <Action disabled={!!busy} onClick={() => run('lease-acq', () => api.acquireLease(node.id, 6000).then(() => undefined))}>Acquire</Action>
                )}
              </div>
            ))}
          </div>
          <ul className="mt-4 max-h-40 space-y-1 overflow-auto font-mono text-xs text-violet-100/70">
            {(leader?.history ?? []).map((event) => (
              <li key={event.id}>{new Date(event.createdAt).toLocaleTimeString()} · {event.message}</li>
            ))}
          </ul>
        </Panel>
      </section>

      <section className="mb-6 grid gap-4 xl:grid-cols-2">
        <Panel title="Lock table" subtitle="TTL values come from Redis PTTL. Expiry is not a frontend timer.">
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="font-mono text-xs uppercase tracking-wider text-violet-200/60">
                <tr>
                  <th className="pb-2 pr-3">Resource</th>
                  <th className="pb-2 pr-3">Owner</th>
                  <th className="pb-2 pr-3">Token</th>
                  <th className="pb-2 pr-3">TTL</th>
                  <th className="pb-2 pr-3">Status</th>
                  <th className="pb-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {locks.length === 0 ? (
                  <tr>
                    <td className="py-4 text-violet-100/50" colSpan={6}>No active Redis locks.</td>
                  </tr>
                ) : (
                  locks.map((lock) => (
                    <tr key={lock.resourceId} className="border-t border-white/5">
                      <td className="py-2 pr-3 font-mono text-xs">{lock.resourceId}</td>
                      <td className="py-2 pr-3">{lock.ownerId}</td>
                      <td className="py-2 pr-3 font-mono">{lock.fencingToken}</td>
                      <td className="py-2 pr-3 font-mono">{lock.remainingTtlMs} ms</td>
                      <td className="py-2 pr-3">{lock.status}</td>
                      <td className="py-2">
                        {lock.ownerId.startsWith('worker-') ? (
                          <Action
                            disabled={!!busy}
                            onClick={() => run('table-release', () => api.releaseWorker(lock.ownerId).then(() => undefined))}
                          >
                            Release owner
                          </Action>
                        ) : (
                          <span className="text-xs text-violet-100/50">Held by request</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Fencing token visualizer" subtitle="Successful acquisitions receive a durable PostgreSQL counter. Stale writes are rejected in the database.">
          <div className="space-y-2">
            {fencingEvents.length === 0 ? (
              <p className="text-sm text-violet-100/50">Acquire a lock to issue the first fencing token.</p>
            ) : (
              fencingEvents.slice(0, 12).map((event) => (
                <div
                  key={event.id}
                  className={`rounded-xl border px-3 py-2 text-sm ${
                    event.type === 'STALE_OPERATION_REJECTED'
                      ? 'border-bloom-500/40 bg-bloom-500/10'
                      : 'border-iris-500/30 bg-iris-500/10'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span>{event.message}</span>
                    <span className="font-mono text-xs text-violet-100/60">{event.resourceId}</span>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="mt-4 rounded-2xl border border-white/10 bg-ink-800/70 p-4">
            <p className="text-sm text-violet-100/80">
              Lock expiry experiment: Worker A holds a short lease, starts a slow task, Redis expires the lock,
              Worker B receives a higher token and writes, then Worker A attempts a stale update.
            </p>
            <Action
              className="mt-3"
              disabled={!!busy}
              onClick={() =>
                run('expiry', async () => {
                  const response = await api.expiryExperiment({
                    productId: selectedProduct || undefined,
                    lockTtlMs: 700,
                    slowTaskMs: 1600,
                  });
                  setExperiment(response.result);
                })
              }
            >
              Run expiry experiment
            </Action>
            {experiment ? (
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-violet-100/80">
                {experiment.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
          </div>
        </Panel>
      </section>

      <section className="mb-6">
        <Panel title="Race condition simulator" subtitle="Unsafe mode uses a delayed read-then-write. Protected mode uses Redis locking plus a PostgreSQL transaction and stock constraint.">
          <div className="mb-4 grid gap-3 md:grid-cols-3">
            <label className="text-sm">
              Product
              <select
                className="mt-1 w-full rounded-xl border border-white/10 bg-ink-800 px-3 py-2"
                value={selectedProduct}
                onChange={(event) => setSelectedProduct(event.target.value)}
              >
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.sku} · stock {product.stock}
                  </option>
                ))}
              </select>
            </label>
            <NumberField label="Concurrent requests" value={concurrency} onChange={setConcurrency} />
            <div className="flex items-end gap-2">
              <Action
                disabled={!!busy || !selectedProduct}
                onClick={() =>
                  run('unsafe', async () => {
                    const response = await api.simulatePurchases({
                      productId: selectedProduct,
                      mode: 'unsafe',
                      concurrency,
                      quantity: 1,
                      resetStock: 6,
                      delayMs: 35,
                    });
                    setUnsafeResult(response.result);
                  })
                }
              >
                Run unsafe demo
              </Action>
              <Action
                disabled={!!busy || !selectedProduct}
                onClick={() =>
                  run('protected', async () => {
                    const response = await api.simulatePurchases({
                      productId: selectedProduct,
                      mode: 'protected',
                      concurrency,
                      quantity: 1,
                      resetStock: 6,
                    });
                    setProtectedResult(response.result);
                  })
                }
              >
                Run protected demo
              </Action>
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <ResultCard title="Unsafe result" result={unsafeResult} />
            <ResultCard title="Protected result" result={protectedResult} />
          </div>
          <div className="mt-4 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#2a2444" />
                <XAxis dataKey="name" stroke="#c4b5fd" />
                <YAxis stroke="#c4b5fd" allowDecimals={false} />
                <Tooltip contentStyle={{ background: '#151225', border: '1px solid #3b3358' }} />
                <Bar dataKey="success" fill="#a78bfa" name="Successful" />
                <Bar dataKey="failed" fill="#f472b6" name="Failed" />
                <Bar dataKey="oversold" fill="#fb7185" name="Oversold attempts" />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-3 text-sm text-violet-100/70">
            A distributed lock coordinates who may try the write. PostgreSQL transactions, row constraints, and fencing
            checks still decide whether the write is legal. If the lock expires while a worker is paused, the database
            must reject the stale token even if that worker still thinks it is the owner.
          </p>
        </Panel>
      </section>

      <Panel title="Event log" subtitle="Broadcast over Socket.IO from backend state changes.">
        <div className="max-h-80 space-y-2 overflow-auto">
          {events.map((event) => (
            <div key={event.id} className="rounded-xl border border-white/5 bg-ink-800/60 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs text-bloom-300">{event.type}</span>
                <span className="font-mono text-[11px] text-violet-100/50">{new Date(event.createdAt).toLocaleTimeString()}</span>
              </div>
              <p className="text-sm text-violet-50/90">{event.message}</p>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <section className="rounded-3xl border border-white/10 bg-ink-900/75 p-5 shadow-glow">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="mb-4 mt-1 text-sm text-violet-100/60">{subtitle}</p>
      {children}
    </section>
  );
}

function MetricCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-ink-900/80 p-4 transition hover:border-bloom-400/40">
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-violet-200/60">{label}</p>
      <p className="mt-2 text-2xl font-semibold">{value}</p>
    </div>
  );
}

function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`rounded-full px-3 py-1 ${ok ? 'bg-iris-500/20 text-iris-300' : 'bg-bloom-500/20 text-bloom-300'}`}>
      {label}
    </span>
  );
}

function StateBadge({ state }: { state: string }) {
  return <span className="rounded-full bg-white/5 px-2 py-1 font-mono text-[11px] text-bloom-300">{state}</span>;
}

function Action({
  children,
  onClick,
  disabled,
  tone,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'danger';
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
        tone === 'danger' ? 'bg-bloom-600/80 hover:bg-bloom-500' : 'bg-iris-600/80 hover:bg-iris-500'
      } ${className ?? ''}`}
    >
      {children}
    </button>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="text-sm">
      {label}
      <input
        className="mt-1 w-full rounded-xl border border-white/10 bg-ink-800 px-3 py-2 font-mono text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="text-sm">
      {label}
      <input
        type="number"
        className="mt-1 w-full rounded-xl border border-white/10 bg-ink-800 px-3 py-2 font-mono text-sm"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function ResultCard({ title, result }: { title: string; result: PurchaseSimulationResult | null }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-ink-800/70 p-4">
      <h3 className="font-medium">{title}</h3>
      {result ? (
        <dl className="mt-3 grid grid-cols-2 gap-2 font-mono text-xs text-violet-100/80">
          <div>Requests: {result.totalRequests}</div>
          <div>Succeeded: {result.successfulPurchases}</div>
          <div>Failed: {result.failedPurchases}</div>
          <div>Remaining stock: {result.remainingStock}</div>
          <div>Oversold attempts: {result.duplicateOrOversoldAttempts}</div>
          <div>Time: {result.executionTimeMs} ms</div>
        </dl>
      ) : (
        <p className="mt-3 text-sm text-violet-100/50">Run the scenario to collect live results.</p>
      )}
    </div>
  );
}
