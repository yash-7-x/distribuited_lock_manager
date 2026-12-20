const API_BASE = import.meta.env.VITE_API_URL ?? '';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const body = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (!response.ok) {
    throw new Error(body.message ?? `Request failed: ${response.status}`);
  }
  return body;
}

export const api = {
  health: () => request('/api/health'),
  workers: () => request<{ workers: import('./types').WorkerSnapshot[] }>('/api/workers'),
  startWorker: (id: string) => request(`/api/workers/${id}/start`, { method: 'POST' }),
  stopWorker: (id: string) => request(`/api/workers/${id}/stop`, { method: 'POST' }),
  crashWorker: (id: string) => request(`/api/workers/${id}/crash`, { method: 'POST' }),
  restartWorker: (id: string) => request(`/api/workers/${id}/restart`, { method: 'POST' }),
  acquireWorker: (id: string, resourceId: string, ttlMs: number) =>
    request(`/api/workers/${id}/acquire`, { method: 'POST', body: JSON.stringify({ resourceId, ttlMs }) }),
  releaseWorker: (id: string) => request(`/api/workers/${id}/release`, { method: 'POST' }),
  renewWorker: (id: string, ttlMs: number) =>
    request(`/api/workers/${id}/renew`, { method: 'POST', body: JSON.stringify({ ttlMs }) }),
  executeWorker: (id: string, resourceId: string, ttlMs: number, durationMs: number) =>
    request(`/api/workers/${id}/execute`, {
      method: 'POST',
      body: JSON.stringify({ resourceId, ttlMs, durationMs }),
    }),
  locks: () => request<{ locks: import('./types').LockRecord[] }>('/api/locks'),
  products: () => request<{ products: import('./types').Product[] }>('/api/products'),
  simulatePurchases: (payload: Record<string, unknown>) =>
    request<{ result: import('./types').PurchaseSimulationResult }>('/api/purchases/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  leases: () => request<{ lease: import('./types').LeaseSnapshot }>('/api/leases'),
  acquireLease: (nodeId: string, ttlMs: number) =>
    request('/api/leases/acquire', { method: 'POST', body: JSON.stringify({ nodeId, ttlMs }) }),
  startLeaseSim: () => request('/api/leases/simulate/start', { method: 'POST' }),
  stopLeaseSim: () => request('/api/leases/simulate/stop', { method: 'POST' }),
  failLeader: (nodeId: string) =>
    request('/api/leases/unavailable', { method: 'POST', body: JSON.stringify({ nodeId }) }),
  restoreNode: (nodeId: string) =>
    request('/api/leases/available', { method: 'POST', body: JSON.stringify({ nodeId }) }),
  events: () => request<{ events: import('./types').OperationEvent[] }>('/api/events'),
  metrics: () => request<{ metrics: import('./types').MetricsSnapshot }>('/api/metrics'),
  expiryExperiment: (payload: Record<string, unknown>) =>
    request<{ result: import('./types').ExpiryExperimentResult }>('/api/experiments/expiry', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
