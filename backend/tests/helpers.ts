import { Redis } from 'ioredis';
import { createContext, shutdownContext } from '../src/bootstrap.js';
import type { AppContext } from '../src/context.js';
import { createApp } from '../src/app.js';
import type { Express } from 'express';

export async function canConnectInfra(): Promise<{ redis: boolean; postgres: boolean; reason?: string }> {
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
  const databaseUrl =
    process.env.DATABASE_URL ?? 'postgres://dlm:dlm_local_dev@127.0.0.1:5432/distributed_lock_manager';

  let redisOk = false;
  let postgresOk = false;
  const reasons: string[] = [];

  const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 1500 });
  try {
    await redis.connect();
    await redis.ping();
    redisOk = true;
  } catch (error) {
    reasons.push(`Redis unavailable: ${error instanceof Error ? error.message : 'unknown'}`);
  } finally {
    redis.disconnect();
  }

  const pg = await import('pg');
  const pool = new pg.default.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  try {
    await pool.query('SELECT 1');
    postgresOk = true;
  } catch (error) {
    reasons.push(`PostgreSQL unavailable: ${error instanceof Error ? error.message : 'unknown'}`);
  } finally {
    await pool.end();
  }

  return { redis: redisOk, postgres: postgresOk, reason: reasons.join('; ') };
}

export async function createTestContext(): Promise<{ ctx: AppContext; app: Express }> {
  const ctx = await createContext({
    redisUrl: process.env.REDIS_URL,
    databaseUrl: process.env.DATABASE_URL,
  });
  await flush(ctx);
  const app = createApp(ctx);
  return { ctx, app };
}

export async function flush(ctx: AppContext): Promise<void> {
  const keys = await ctx.redis.keys('dlm:*');
  if (keys.length > 0) {
    await ctx.redis.del(...keys);
  }
  await ctx.pool.query('DELETE FROM purchases');
  await ctx.pool.query('DELETE FROM operation_events');
  await ctx.pool.query('DELETE FROM resource_fencing_tokens');
  await ctx.pool.query(`UPDATE products SET stock = CASE sku
    WHEN 'WIDGET-RED' THEN 12
    WHEN 'WIDGET-BLUE' THEN 8
    WHEN 'GADGET-LOCK' THEN 5
    ELSE stock END, updated_at = NOW()`);
}

export async function destroyTestContext(ctx: AppContext): Promise<void> {
  await flush(ctx);
  await shutdownContext(ctx);
}
