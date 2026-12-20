import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type DbPool } from './pool.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function migrationsDir(): string {
  const candidates = [
    path.resolve(here, 'migrations'),
    path.resolve(here, '../../src/db/migrations'),
    path.resolve(process.cwd(), 'src/db/migrations'),
    path.resolve(process.cwd(), 'backend/src/db/migrations'),
  ];
  return candidates[0] ?? path.resolve(here, 'migrations');
}

async function resolveMigrationsDir(): Promise<string> {
  const candidates = [
    path.resolve(here, 'migrations'),
    path.resolve(here, '../../src/db/migrations'),
    path.resolve(process.cwd(), 'src/db/migrations'),
    path.resolve(process.cwd(), 'backend/src/db/migrations'),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return migrationsDir();
}

export async function migrate(pool: DbPool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const dir = await resolveMigrationsDir();
  const files = (await fs.readdir(dir)).filter((file) => file.endsWith('.sql')).sort();

  for (const file of files) {
    const applied = await pool.query('SELECT 1 FROM schema_migrations WHERE id = $1', [file]);
    if ((applied.rowCount ?? 0) > 0) {
      continue;
    }
    const sql = await fs.readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [file]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function seedProducts(pool: DbPool): Promise<void> {
  await pool.query(
    `
    INSERT INTO products (sku, name, stock)
    VALUES
      ('WIDGET-RED', 'Red coordination widget', 12),
      ('WIDGET-BLUE', 'Blue coordination widget', 8),
      ('GADGET-LOCK', 'Fenced inventory gadget', 5)
    ON CONFLICT (sku) DO NOTHING
    `,
  );
}

async function main(): Promise<void> {
  const pool = createPool();
  try {
    await migrate(pool);
    await seedProducts(pool);
    console.log('Migrations and seed completed');
  } finally {
    await pool.end();
  }
}

const entry = process.argv[1];
if (entry && path.resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
