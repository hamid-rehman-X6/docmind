'use client';
import { Failure } from '@/components/ui/base';
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main id="main">
      <Failure error={error} retry={reset} />
    </main>
  );
}
