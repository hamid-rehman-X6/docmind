import type { ReactNode } from 'react';
import { Chat } from '@/features/chat/chat';
import '@/features/chat/chat.css';

export default async function Layout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  return (
    <>
      <Chat key={workspaceId} id={workspaceId} />
      {children}
    </>
  );
}
