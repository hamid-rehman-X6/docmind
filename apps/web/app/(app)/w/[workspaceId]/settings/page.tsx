import { Settings } from '@/features/workspaces/preferences';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Settings id={workspaceId} />;
}
