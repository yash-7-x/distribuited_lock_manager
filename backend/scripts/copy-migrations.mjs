import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const from = path.resolve(root, '../src/db/migrations');
const to = path.resolve(root, '../dist/db/migrations');

await fs.mkdir(to, { recursive: true });
for (const file of await fs.readdir(from)) {
  await fs.copyFile(path.join(from, file), path.join(to, file));
}
