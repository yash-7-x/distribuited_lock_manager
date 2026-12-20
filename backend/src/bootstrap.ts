import { createRedis } from './redis/client.js';
import { createPool } from './db/pool.js';
import { migrate, seedProducts } from './db/migrate.js';
import { EventService } from './services/eventService.js';
import { FencingService } from './services/fencingService.js';
import { LockService } from './services/lockService.js';
import { InventoryService } from './services/inventoryService.js';
import { WorkerManager } from './services/workerManager.js';
import { LeaseService } from './services/leaseService.js';
import { MetricsService } from './services/metricsService.js';
import { ExperimentService } from './services/experimentService.js';
import type { AppContext } from './context.js';
import type { Redis } from 'ioredis';
import type { DbPool } from './db/pool.js';

export async function createContext(options?: { redisUrl?: string; databaseUrl?: string }): Promise<AppContext> {
  const redis = createRedis(options?.redisUrl);
  const pool = createPool(options?.databaseUrl);
  await redis.connect();
  await migrate(pool);
  await seedProducts(pool);

  const events = new EventService(pool);
  const fencing = new FencingService(pool);
  const locks = new LockService(redis, fencing, events);
  const inventory = new InventoryService(pool, locks, fencing, events);
  const workers = new WorkerManager(locks, inventory, events);
  const leases = new LeaseService(redis, events);
  const metrics = new MetricsService(redis, pool, locks, workers, leases);
  const experiments = new ExperimentService(locks, workers, inventory, events);

  return { redis, pool, events, fencing, locks, inventory, workers, leases, metrics, experiments };
}

export async function shutdownContext(ctx: { redis: Redis; pool: DbPool; leases: LeaseService }): Promise<void> {
  ctx.leases.stopSimulator();
  await ctx.redis.quit();
  await ctx.pool.end();
}
