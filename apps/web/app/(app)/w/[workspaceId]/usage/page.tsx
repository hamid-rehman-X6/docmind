import { Usage } from '@/features/usage/usage';
export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <Usage id={workspaceId} />;
}
