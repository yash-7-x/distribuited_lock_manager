export type WorkerState =
  | 'IDLE'
  | 'WAITING'
  | 'LOCK_ACQUIRED'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CRASHED';

export interface WorkerSnapshot {
  id: 'worker-a' | 'worker-b' | 'worker-c';
  name: string;
  state: WorkerState;
  running: boolean;
  currentTask: string | null;
  currentResource: string | null;
  fencingToken: number | null;
  lastError: string | null;
  lastUpdatedAt: number;
}

export interface LockRecord {
  resourceId: string;
  ownerId: string;
  fencingToken: number;
  acquiredAt: number;
  ttlMs: number;
  remainingTtlMs: number;
  status: 'HELD' | 'EXPIRED';
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  stock: number;
}

export interface OperationEvent {
  id: string;
  type: string;
  resourceId: string | null;
  workerId: string | null;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MetricsSnapshot {
  redisConnected: boolean;
  postgresConnected: boolean;
  activeWorkers: number;
  activeLocks: number;
  expiredLocks: number;
  currentLeader: string | null;
  totalLockAcquisitions: number;
  fencingTokensIssued: number;
  staleOperationsRejected: number;
  successfulPurchases: number;
  failedPurchases: number;
}

export interface LeaseSnapshot {
  leaderId: string | null;
  remainingTtlMs: number;
  ttlMs: number;
  leaseHeld: boolean;
  nodes: Array<{ id: string; available: boolean; lastAction: string | null }>;
  history: OperationEvent[];
}

export interface PurchaseSimulationResult {
  mode: 'unsafe' | 'protected';
  productId: string;
  sku: string;
  initialStock: number;
  remainingStock: number;
  totalRequests: number;
  successfulPurchases: number;
  failedPurchases: number;
  duplicateOrOversoldAttempts: number;
  executionTimeMs: number;
  notes: string[];
}

export interface Snapshot {
  workers: WorkerSnapshot[];
  locks: LockRecord[];
  metrics: MetricsSnapshot;
  leases: LeaseSnapshot;
  products: Product[];
  events: OperationEvent[];
}

export interface ExpiryExperimentResult {
  productId: string;
  resourceId: string;
  workerAToken: number;
  workerBToken: number;
  workerBWrite: string;
  workerAStaleWrite: string;
  remainingStock: number;
  steps: string[];
}
