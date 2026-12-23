import { Dashboard } from '@/features/workspaces/dashboard';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Dashboard id={workspaceId} />;
}
