import { Chat } from '@/features/chat/chat';
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string; conversationId: string }>;
}) {
  const { workspaceId, conversationId } = await params;
  return <Chat id={workspaceId} conversationId={conversationId} />;
}
