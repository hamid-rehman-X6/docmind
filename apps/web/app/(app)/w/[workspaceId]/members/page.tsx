import { Members } from '@/features/members/members';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Members id={workspaceId} />;
}
