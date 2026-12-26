import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users, workspaces } from './schema/index.ts';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { createDatabase } from './client.ts';
import { databaseUrlSchema } from './config.ts';

export { getOptionalDatabaseUrl } from './config.ts';

export async function createTestDatabase(baseUrl: string) {
  const url = new URL(databaseUrlSchema.parse(baseUrl));
  const name = `docmind_test_${randomUUID().replaceAll('-', '')}`;
  const admin = postgres(url.toString(), { max: 1, connect_timeout: 5 });
  let created = false;
  let connection: ReturnType<typeof createDatabase> | undefined;

  async function dispose() {
    try {
      await connection?.close();
      if (created) await admin`DROP DATABASE ${admin(name)}`;
    } finally {
      await admin.end();
    }
  }

  try {
    // This harness owns only the randomly named database it creates.
    await admin`CREATE DATABASE ${admin(name)}`;
    created = true;
    url.pathname = `/${name}`;
    connection = createDatabase(url.toString());
    const sourceMigrations = new URL('../drizzle', import.meta.url);
    const migrationsFolder = fileURLToPath(
      existsSync(sourceMigrations) ? sourceMigrations : new URL('../../drizzle', import.meta.url),
    );
    await migrate(connection.db, { migrationsFolder });
    const { db } = connection;
    return {
      db,
      url: url.toString(),
      dispose,
      clearAccount(userId: string, workspaceId: string) {
        return db.transaction(async (tx) => {
          await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
          await tx.delete(users).where(eq(users.id, userId));
        });
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
