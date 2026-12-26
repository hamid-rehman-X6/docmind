import { createDatabase, listRetentionWorkspaceIds, pruneActivity } from '../src/index.ts';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Database configuration missing.');
  const parsed = Number(process.env.ACTIVITY_RETENTION_DAYS ?? 90);
  const days = Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 90;
  const { db, close } = createDatabase(url);
  let removed = 0,
    cursor: string | undefined;
  try {
    while (true) {
      const page = await listRetentionWorkspaceIds(db, cursor);
      for (const { id } of page) {
        let n: number;
        do {
          n = await pruneActivity(db, id, days);
          removed += n;
        } while (n === 500);
      }
      if (page.length < 100) break;
      cursor = page.at(-1)?.id;
    }
    console.log(JSON.stringify({ removed, retentionDays: days }));
  } finally {
    await close();
  }
}

void main().catch(() => {
  console.error('Activity cleanup did not complete. Check the database configuration.');
  process.exitCode = 1;
});
