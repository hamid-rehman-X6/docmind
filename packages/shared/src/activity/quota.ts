export function quotaMilestones(used: number, quota: number, at = new Date()) {
  const month = at.toISOString().slice(0, 7);
  return (['80', '100'] as const).flatMap((threshold) =>
    quota > 0 && used >= (quota * Number(threshold)) / 100
      ? [
          {
            action:
              threshold === '80'
                ? ('usage.quota.threshold_80' as const)
                : ('usage.quota.threshold_100' as const),
            dedupeKey: 'quota:' + threshold + ':' + month,
            details: { used, quota },
          },
        ]
      : [],
  );
}
