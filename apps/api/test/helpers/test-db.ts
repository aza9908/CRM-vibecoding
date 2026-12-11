/**
 * In-process Postgres for integration tests: PGlite (Postgres compiled to
 * WASM) with every committed drizzle migration applied in order. No Docker,
 * no DATABASE_URL, nothing leaves the process.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

import type { Db } from '../../src/db/db.module';
import { schema } from '../../src/db/schema';

const MIGRATIONS_DIR = join(__dirname, '..', '..', 'drizzle');

export interface TestDb {
  db: Db;
  close: () => Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    for (const stmt of sql.split('--> statement-breakpoint')) {
      if (stmt.trim()) await client.exec(stmt);
    }
  }
  // Services are typed against the node-postgres driver; the PGlite driver
  // exposes the same query builder, which is all the services use.
  const db = drizzle(client, { schema }) as unknown as Db;
  return { db, close: () => client.close() };
}
