import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import pg from 'pg';
import { RedisMemoryServer } from 'redis-memory-server';
import EmbeddedPostgres from 'embedded-postgres';

const here = path.dirname(fileURLToPath(import.meta.url));

let redisServer: RedisMemoryServer | null = null;
let postgresServer: EmbeddedPostgres | null = null;

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to allocate a free TCP port'));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
    server.on('error', reject);
  });
}

async function redisReachable(url: string): Promise<boolean> {
  const redis = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    retryStrategy: () => null,
  });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    await redis.ping();
    return true;
  } catch {
    return false;
  } finally {
    redis.disconnect();
  }
}

async function postgresReachable(url: string): Promise<boolean> {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await sleep(200);
  }
  throw new Error(`${label} did not become ready within ${timeoutMs}ms`);
}

export async function ensureTestInfra(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
  if (!(await redisReachable(redisUrl))) {
    const port = await getFreePort();
    redisServer = new RedisMemoryServer({
      instance: { port, ip: '127.0.0.1' },
    });
    await redisServer.start();
    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    await waitFor(() => redisReachable(process.env.REDIS_URL ?? redisUrl), 30000, 'Redis');
  } else {
    process.env.REDIS_URL = redisUrl;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl && (await postgresReachable(databaseUrl))) {
    return;
  }

  const port = await getFreePort();
  const databaseDir = path.resolve(here, `../../.tmp/embedded-pg-${port}`);
  postgresServer = new EmbeddedPostgres({
    databaseDir,
    user: 'dlm',
    password: 'dlm_local_dev',
    port,
    persistent: false,
    authMethod: 'password',
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    onLog: () => undefined,
  });
  await postgresServer.initialise();
  await postgresServer.start();
  await postgresServer.createDatabase('distributed_lock_manager');
  process.env.DATABASE_URL = `postgres://dlm:dlm_local_dev@127.0.0.1:${port}/distributed_lock_manager`;
  await waitFor(() => postgresReachable(process.env.DATABASE_URL ?? ''), 30000, 'PostgreSQL');
}

export async function stopTestInfra(): Promise<void> {
  if (redisServer) {
    await redisServer.stop();
    redisServer = null;
  }
  if (postgresServer) {
    await postgresServer.stop();
    postgresServer = null;
  }
}
