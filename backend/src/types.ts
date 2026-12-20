export const LOCK_RESULTS = [
  'ACQUIRED',
  'ALREADY_LOCKED',
  'EXPIRED',
  'NOT_OWNER',
  'RENEWED',
  'RELEASED',
] as const;

export type LockResultCode = (typeof LOCK_RESULTS)[number];

export const WORKER_STATES = [
  'IDLE',
  'WAITING',
  'LOCK_ACQUIRED',
  'EXECUTING',
  'COMPLETED',
  'FAILED',
  'CRASHED',
] as const;

export type WorkerState = (typeof WORKER_STATES)[number];

export const WORKER_IDS = ['worker-a', 'worker-b', 'worker-c'] as const;
export type WorkerId = (typeof WORKER_IDS)[number];

export const LEASE_NODE_IDS = ['node-alpha', 'node-beta', 'node-gamma'] as const;
export type LeaseNodeId = (typeof LEASE_NODE_IDS)[number];

export type EventType =
  | 'LOCK_ACQUIRED'
  | 'LOCK_REJECTED'
  | 'LOCK_RENEWED'
  | 'LOCK_RELEASED'
  | 'LOCK_EXPIRED'
  | 'WORKER_STARTED'
  | 'WORKER_STOPPED'
  | 'WORKER_CRASHED'
  | 'WORKER_RESTARTED'
  | 'WORKER_TASK_STARTED'
  | 'WORKER_TASK_COMPLETED'
  | 'WORKER_TASK_FAILED'
  | 'FENCING_TOKEN_ISSUED'
  | 'STALE_OPERATION_REJECTED'
  | 'INVENTORY_UPDATED'
  | 'PURCHASE_SUCCEEDED'
  | 'PURCHASE_FAILED'
  | 'LEASE_ACQUIRED'
  | 'LEASE_RENEWED'
  | 'LEASE_RELEASED'
  | 'LEASE_EXPIRED'
  | 'LEADER_ELECTED'
  | 'LEADER_UNAVAILABLE'
  | 'SYSTEM';

export interface LockRecord {
  resourceId: string;
  ownerId: string;
  fencingToken: number;
  acquiredAt: number;
  ttlMs: number;
  remainingTtlMs: number;
  status: 'HELD' | 'EXPIRED';
}

export interface AcquireLockSuccess {
  result: 'ACQUIRED';
  resourceId: string;
  ownerId: string;
  ownerToken: string;
  fencingToken: number;
  ttlMs: number;
  remainingTtlMs: number;
}

export interface AcquireLockFailure {
  result: 'ALREADY_LOCKED';
  resourceId: string;
  ownerId: string | null;
  fencingToken: number | null;
  remainingTtlMs: number;
}

export type AcquireLockResult = AcquireLockSuccess | AcquireLockFailure;

export interface ReleaseLockResult {
  result: 'RELEASED' | 'NOT_OWNER' | 'EXPIRED';
  resourceId: string;
}

export interface RenewLockResult {
  result: 'RENEWED' | 'NOT_OWNER' | 'EXPIRED';
  resourceId: string;
  remainingTtlMs: number;
}

export interface WorkerSnapshot {
  id: WorkerId;
  name: string;
  state: WorkerState;
  running: boolean;
  currentTask: string | null;
  currentResource: string | null;
  fencingToken: number | null;
  lastError: string | null;
  lastUpdatedAt: number;
}

export interface OperationEvent {
  id: string;
  type: EventType;
  resourceId: string | null;
  workerId: string | null;
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  stock: number;
  createdAt: string;
  updatedAt: string;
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

export interface LeaseSnapshot {
  leaderId: string | null;
  remainingTtlMs: number;
  ttlMs: number;
  leaseHeld: boolean;
  nodes: Array<{
    id: LeaseNodeId;
    available: boolean;
    lastAction: string | null;
  }>;
  history: OperationEvent[];
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  redis: { connected: boolean; latencyMs: number | null };
  postgres: { connected: boolean; latencyMs: number | null };
  timestamp: string;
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
