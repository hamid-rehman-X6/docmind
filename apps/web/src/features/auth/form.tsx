'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, ArrowRight } from 'lucide-react';
import { login, register, user, workspace } from '@docmind/shared/ui';
import { api, ApiError, setToken } from '@/lib/api';
import { Brand } from '@/components/ui/base';
import { SourceCard } from '@/components/ui/source';
import { afterSignIn, authNotice, type AuthIssue } from './navigation';
export function AuthForm({ signup = false, issue }: { signup?: boolean; issue?: AuthIssue }) {
  const [visible, show] = useState(false);
  const schema = signup
    ? register
    : login.extend({ name: z.string().optional(), workspaceName: z.string().optional() });
  const f = useForm({ resolver: zodResolver(schema), mode: 'onBlur' });
  const submit = f.handleSubmit(async (values) => {
    try {
      if (signup) await api('/auth/register', z.object({ user, workspace }), 'POST', values, false);
      const result = await api(
        '/auth/login',
        z.object({ accessToken: z.string() }),
        'POST',
        login.parse(values),
        false,
      );
      setToken(result.accessToken);
      const next = new URLSearchParams(location.search).get('next');
      location.assign(afterSignIn(next));
    } catch (e) {
      const field = signup && e instanceof ApiError && e.status === 409 ? 'email' : 'root';
      f.setError(
        field,
        { message: e instanceof ApiError && e.status < 500 ? e.message : authNotice.unavailable },
        { shouldFocus: field === 'email' },
      );
    }
  });
  return (
    <main id="main" className="auth">
      <aside>
        <Brand />
        <div>
          <h2>Your next answer starts with a source.</h2>
          <SourceCard
            filename="Research notes.pdf"
            page={4}
            snippet="A shared library gives every team member the same starting point."
          />
        </div>
      </aside>
      <section>
        <Brand />
        <form onSubmit={submit} noValidate>
          <h1>{signup ? 'Create your workspace' : 'Welcome back'}</h1>
          <p>
            {signup
              ? 'Set up your account and first document library.'
              : 'Sign in to your DocMind workspace.'}
          </p>
          {issue && <p role="status">{authNotice[issue]}</p>}
          {(signup
            ? (['name', 'workspaceName', 'email', 'password'] as const)
            : (['email', 'password'] as const)
          ).map((k) => (
            <div className="control" key={k}>
              <label htmlFor={k}>
                {
                  {
                    name: 'Your name',
                    workspaceName: 'Workspace name',
                    email: 'Email address',
                    password: 'Password',
                  }[k]
                }
              </label>
              <div className="field">
                <input
                  id={k}
                  autoComplete={
                    k === 'password'
                      ? signup
                        ? 'new-password'
                        : 'current-password'
                      : k === 'workspaceName'
                        ? 'organization'
                        : k
                  }
                  type={
                    k === 'password' && !visible ? 'password' : k === 'email' ? 'email' : 'text'
                  }
                  aria-invalid={!!f.formState.errors[k]}
                  aria-describedby={k + '-hint'}
                  {...f.register(k)}
                />
                {k === 'password' && (
                  <button
                    type="button"
                    aria-label={visible ? 'Hide password' : 'Show password'}
                    onClick={() => show(!visible)}
                  >
                    {visible ? <EyeOff /> : <Eye />}
                  </button>
                )}
              </div>
              <small id={k + '-hint'}>
                {f.formState.errors[k]?.message ||
                  (signup && k === 'password'
                    ? (f.watch('password')?.length ?? 0) >= 10
                      ? 'Minimum length met'
                      : 'Use at least 10 characters.'
                    : '')}
              </small>
            </div>
          ))}
          {f.formState.errors.root && <p role="alert">{f.formState.errors.root.message}</p>}
          <button className="primary" disabled={f.formState.isSubmitting}>
            {f.formState.isSubmitting ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
            <ArrowRight size={16} />
          </button>
          <p>
            {signup ? 'Already have an account?' : 'New to DocMind?'}{' '}
            <Link href={signup ? '/login' : '/register'} prefetch={false}>
              {signup ? 'Sign in' : 'Create an account'}
            </Link>
          </p>
        </form>
      </section>
    </main>
  );
}
