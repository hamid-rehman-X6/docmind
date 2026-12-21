import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { createDatabase } from '../src/client.ts';
import { getDatabaseUrl } from '../src/config.ts';
import { documents, memberships, users, workspaces } from '../src/schema/index.ts';

const demos = [
  {
    userId: '211b826c-d8c6-4835-b57b-a95a9f7a948a',
    workspaceId: 'f2dd2ac4-238b-40a9-8af3-d22286078d04',
    email: 'atlas-demo@example.test',
    name: 'Atlas Demo',
    slug: 'docmind-demo-atlas',
    files: [
      { filename: 'handbook.txt', content: 'Atlas workspace onboarding handbook.' },
      { filename: 'checklist.txt', content: 'Atlas workspace document review checklist.' },
    ],
  },
  {
    userId: 'a8c73b72-6715-4cf3-b659-bcdcf09fcb86',
    workspaceId: '7abf3100-1fd0-4c68-8c64-f80dfebbd599',
    email: 'harbor-demo@example.test',
    name: 'Harbor Demo',
    slug: 'docmind-demo-harbor',
    files: [
      { filename: 'handbook.txt', content: 'Harbor workspace onboarding handbook.' },
      { filename: 'notes.txt', content: 'Harbor workspace document review notes.' },
    ],
  },
];

function demoPasswordHash() {
  // These fixtures have no known login password.
  const salt = randomBytes(16);
  const hash = scryptSync(randomBytes(32), salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

const { db, close } = createDatabase(getDatabaseUrl());
try {
  await db.transaction(async (tx) => {
    for (const demo of demos) {
      await tx
        .insert(users)
        .values({
          id: demo.userId,
          email: demo.email,
          name: demo.name,
          passwordHash: demoPasswordHash(),
        })
        .onConflictDoNothing({ target: users.id });
      await tx
        .insert(workspaces)
        .values({ id: demo.workspaceId, name: demo.name, slug: demo.slug })
        .onConflictDoNothing({ target: workspaces.id });
      await tx
        .insert(memberships)
        .values({ userId: demo.userId, workspaceId: demo.workspaceId, role: 'owner' })
        .onConflictDoNothing({ target: [memberships.userId, memberships.workspaceId] });
      await tx
        .insert(documents)
        .values(
          demo.files.map(({ filename, content }) => ({
            workspaceId: demo.workspaceId,
            uploadedBy: demo.userId,
            filename,
            mimeType: 'text/plain',
            // Demo rows do not have an uploaded object or a signed URL and can be cleaned up.
            uploadExpiresAt: new Date(0),
            sizeBytes: Buffer.byteLength(content),
            s3Key: `${demo.workspaceId}/demo/${filename}`,
            contentHash: createHash('sha256').update(content).digest('hex'),
          })),
        )
        .onConflictDoNothing({ target: [documents.workspaceId, documents.contentHash] });
    }
  });
  console.log('Seeded two demo workspaces and their document rows.');
} finally {
  await close();
}
