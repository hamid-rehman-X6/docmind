async function main() {
  try {
    const { runCleanup } = await import('../apps/api/src/modules/documents/cleanup.ts');
    const { removed, rechecked, failed } = await runCleanup();
    console.log(
      `Expired reservations removed: ${removed}. Deleted uploads rechecked: ${rechecked}. Failures: ${failed}.`,
    );
    if (failed) process.exitCode = 1;
  } catch {
    console.error(
      'Upload cleanup could not complete. Check the local configuration and service availability.',
    );
    process.exitCode = 1;
  }
}

void main();
