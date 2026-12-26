import { Activity } from '@/features/activity/activity';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Activity id={workspaceId} />;
}
