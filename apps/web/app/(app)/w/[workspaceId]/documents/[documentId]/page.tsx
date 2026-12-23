import { Detail } from '@/features/documents/detail';
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string; documentId: string }>;
}) {
  const { workspaceId, documentId } = await params;
  return <Detail id={workspaceId} documentId={documentId} />;
}
