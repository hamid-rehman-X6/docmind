import { Library } from '@/features/documents/library';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Library id={workspaceId} />;
}
