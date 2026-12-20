import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { ensureTestInfra, stopTestInfra } from './infra.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(here, '../../.tmp/test-env.json');

export default async function globalSetup(): Promise<() => Promise<void>> {
  loadEnv({ path: path.resolve(here, '../../.env') });
  await ensureTestInfra();
  await fs.mkdir(path.dirname(envFile), { recursive: true });
  await fs.writeFile(
    envFile,
    JSON.stringify({
      REDIS_URL: process.env.REDIS_URL,
      DATABASE_URL: process.env.DATABASE_URL,
    }),
    'utf8',
  );

  return async () => {
    await stopTestInfra();
  };
}
