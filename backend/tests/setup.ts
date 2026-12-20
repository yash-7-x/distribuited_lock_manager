import { config as loadEnv } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../.env') });
loadEnv();

const envFile = path.resolve(here, '../../.tmp/test-env.json');
if (fs.existsSync(envFile)) {
  const parsed = JSON.parse(fs.readFileSync(envFile, 'utf8')) as {
    REDIS_URL?: string;
    DATABASE_URL?: string;
  };
  if (parsed.REDIS_URL) {
    process.env.REDIS_URL = parsed.REDIS_URL;
  }
  if (parsed.DATABASE_URL) {
    process.env.DATABASE_URL = parsed.DATABASE_URL;
  }
}

process.env.NODE_ENV = 'test';
process.env.LOCK_DEFAULT_TTL_MS = process.env.LOCK_DEFAULT_TTL_MS ?? '800';
process.env.LEASE_DEFAULT_TTL_MS = process.env.LEASE_DEFAULT_TTL_MS ?? '700';
