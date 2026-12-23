import { Chat } from '@/features/chat/chat';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Chat id={workspaceId} />;
}
