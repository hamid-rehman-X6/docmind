import { Shell } from '@/features/workspaces/shell';
import type { ReactNode } from 'react';
export default function Layout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
