import { Redis } from 'ioredis';
import { config } from '../config.js';
import { RELEASE_LOCK_LUA, RENEW_LOCK_LUA } from './scripts.js';

export type RedisClient = Redis;

declare module 'ioredis' {
  interface Redis {
    releaseLock(lockKey: string, metaKey: string, token: string): Promise<number>;
    renewLock(lockKey: string, metaKey: string, token: string, ttlMs: string): Promise<number>;
  }
}

export function createRedis(url = config.redisUrl): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  redis.on('error', (error) => {
    if (process.env.NODE_ENV !== 'test') {
      console.error('Redis error', error);
    }
  });

  redis.defineCommand('releaseLock', {
    numberOfKeys: 2,
    lua: RELEASE_LOCK_LUA,
  });
  redis.defineCommand('renewLock', {
    numberOfKeys: 2,
    lua: RENEW_LOCK_LUA,
  });

  return redis;
}

export async function pingRedis(redis: Redis): Promise<number> {
  const started = Date.now();
  const response = await redis.ping();
  if (response !== 'PONG') {
    throw new Error(`Unexpected Redis ping response: ${response}`);
  }
  return Date.now() - started;
}
