import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../.env') });
dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${name} must be an integer`);
  }
  return parsed;
}

export const config = {
  port: intEnv('PORT', 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  redisUrl: required('REDIS_URL', 'redis://127.0.0.1:6379'),
  databaseUrl: required(
    'DATABASE_URL',
    'postgres://dlm:dlm_local_dev@127.0.0.1:5432/distributed_lock_manager',
  ),
  lockDefaultTtlMs: intEnv('LOCK_DEFAULT_TTL_MS', 8000),
  leaseDefaultTtlMs: intEnv('LEASE_DEFAULT_TTL_MS', 6000),
  eventLogLimit: intEnv('EVENT_LOG_LIMIT', 300),
  lockKeyPrefix: 'dlm:lock:',
  lockMetaPrefix: 'dlm:meta:',
  leaseKey: 'dlm:lease:leader',
  leaseMetaKey: 'dlm:lease:meta',
  metricsKey: 'dlm:metrics',
};
