'use client';
import { useState, useEffect, type ReactNode } from 'react';
import { ThemeProvider, useTheme } from 'next-themes';
import { Toaster } from 'sonner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
function Notifications() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      toastOptions={{ className: 'docmind-toast' }}
    />
  );
}
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 20000,
            retry: (n, e) => n < 1 && (!('status' in e) || Number(e.status) >= 500),
          },
        },
      }),
  );
  useEffect(() => {
    // Radix marks background elements for screen readers while a modal layer is open.
    // Mirror that state for keyboard focus, including menus nested inside a drawer.
    const managed = new Set<HTMLElement>();
    const sync = (element: HTMLElement) => {
      if (element.hasAttribute('data-aria-hidden') && !element.inert) {
        element.inert = true;
        managed.add(element);
      } else if (!element.hasAttribute('data-aria-hidden') && managed.delete(element)) {
        element.inert = false;
      }
    };
    const observer = new MutationObserver((records) => {
      for (const { target } of records) if (target instanceof HTMLElement) sync(target);
    });
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-aria-hidden'],
    });
    document.querySelectorAll<HTMLElement>('[data-aria-hidden]').forEach(sync);
    return () => {
      observer.disconnect();
      for (const element of managed) element.inert = false;
    };
  }, []);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return (
    <ThemeProvider attribute="class" defaultTheme="system" disableTransitionOnChange>
      <QueryClientProvider client={client}>
        {offline && (
          <div role="status" className="notice">
            Offline · Reconnect to sync changes.
          </div>
        )}
        {children}
        <Notifications />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
