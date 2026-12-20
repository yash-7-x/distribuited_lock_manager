import type { Redis } from 'ioredis';
import type { DbPool } from './db/pool.js';
import type { EventService } from './services/eventService.js';
import type { ExperimentService } from './services/experimentService.js';
import type { FencingService } from './services/fencingService.js';
import type { InventoryService } from './services/inventoryService.js';
import type { LeaseService } from './services/leaseService.js';
import type { LockService } from './services/lockService.js';
import type { MetricsService } from './services/metricsService.js';
import type { WorkerManager } from './services/workerManager.js';

export interface AppContext {
  redis: Redis;
  pool: DbPool;
  events: EventService;
  fencing: FencingService;
  locks: LockService;
  inventory: InventoryService;
  workers: WorkerManager;
  leases: LeaseService;
  metrics: MetricsService;
  experiments: ExperimentService;
}
