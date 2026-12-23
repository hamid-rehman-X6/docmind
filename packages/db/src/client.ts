import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { databaseUrlSchema } from './config.ts';
import * as schema from './schema/index.ts';

export function createDatabase(url: string) {
  const client = postgres(databaseUrlSchema.parse(url));
  return { db: drizzle(client, { schema }), close: (timeout?: number) => client.end({ timeout }) };
}

export type Database = ReturnType<typeof createDatabase>['db'];

export async function checkDatabaseConnection(db: Database) {
  await db.execute(sql`select 1`);
}
