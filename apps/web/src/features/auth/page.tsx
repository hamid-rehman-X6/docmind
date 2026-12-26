import { headers } from 'next/headers';
import { AuthForm } from './form';
import { authIssueHeader } from './navigation';

export async function AuthPage({ signup = false }: { signup?: boolean }) {
  const issue = (await headers()).get(authIssueHeader);
  return (
    <AuthForm
      signup={signup}
      issue={issue === 'origin' || issue === 'unavailable' ? issue : undefined}
    />
  );
}
