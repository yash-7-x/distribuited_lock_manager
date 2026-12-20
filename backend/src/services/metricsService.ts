import type { Redis } from 'ioredis';
import type { DbPool } from '../db/pool.js';
import { pingPostgres } from '../db/pool.js';
import { pingRedis } from '../redis/client.js';
import { config } from '../config.js';
import type { HealthStatus, MetricsSnapshot } from '../types.js';
import type { LeaseService } from './leaseService.js';
import type { LockService } from './lockService.js';
import type { WorkerManager } from './workerManager.js';

export class MetricsService {
  constructor(
    private readonly redis: Redis,
    private readonly pool: DbPool,
    private readonly locks: LockService,
    private readonly workers: WorkerManager,
    private readonly leases: LeaseService,
  ) {}

  async health(): Promise<HealthStatus> {
    let redisConnected = false;
    let postgresConnected = false;
    let redisLatency: number | null = null;
    let postgresLatency: number | null = null;

    try {
      redisLatency = await pingRedis(this.redis);
      redisConnected = true;
    } catch {
      redisConnected = false;
    }

    try {
      postgresLatency = await pingPostgres(this.pool);
      postgresConnected = true;
    } catch {
      postgresConnected = false;
    }

    return {
      status: redisConnected && postgresConnected ? 'ok' : 'degraded',
      redis: { connected: redisConnected, latencyMs: redisLatency },
      postgres: { connected: postgresConnected, latencyMs: postgresLatency },
      timestamp: new Date().toISOString(),
    };
  }

  async snapshot(): Promise<MetricsSnapshot> {
    const health = await this.health();
    const locks = health.redis.connected ? await this.locks.getAllLocks() : [];
    const workers = this.workers.list();
    const lease = health.redis.connected ? await this.leases.getSnapshot() : null;
    const metrics = health.redis.connected ? await this.redis.hgetall(config.metricsKey) : {};

    let successfulPurchases = 0;
    let failedPurchases = 0;
    let staleOperationsRejected = 0;
    if (health.postgres.connected) {
      const purchases = await this.pool.query<{ status: string; count: string }>(
        'SELECT status, COUNT(*)::text AS count FROM purchases GROUP BY status',
      );
      for (const row of purchases.rows) {
        const count = Number(row.count);
        if (row.status === 'SUCCESS') {
          successfulPurchases += count;
        } else {
          failedPurchases += count;
        }
      }
      const stale = await this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM operation_events WHERE type = 'STALE_OPERATION_REJECTED'`,
      );
      staleOperationsRejected = Number(stale.rows[0]?.count ?? 0);
    }

    return {
      redisConnected: health.redis.connected,
      postgresConnected: health.postgres.connected,
      activeWorkers: workers.filter((worker) => worker.running && worker.state !== 'CRASHED').length,
      activeLocks: locks.length,
      expiredLocks: Number(metrics.expiredLocks ?? this.locks.getExpiredCount()),
      currentLeader: lease?.leaderId ?? null,
      totalLockAcquisitions: Number(metrics.totalLockAcquisitions ?? 0),
      fencingTokensIssued: Number(metrics.fencingTokensIssued ?? 0),
      staleOperationsRejected,
      successfulPurchases,
      failedPurchases,
    };
  }
}
