'use client';
import { Choice } from '@/components/ui/choice';
import { useParams, usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useTheme } from 'next-themes';
import {
  LayoutDashboard,
  Activity as ActivityIcon,
  Files,
  MessageSquare,
  Users,
  ChartColumn,
  Layers3,
  Settings,
  PanelLeft,
  Search,
  UserCircle,
  Menu,
} from 'lucide-react';
import { useMe } from '@/lib/data';
import { Brand, Failure, Loading, Modal } from '@/components/ui/base';
const UploadDialog = dynamic(() => import('@/features/documents/dropzone').then((m) => m.Dropzone));
const Palette = dynamic(() => import('./palette').then((m) => m.Palette));
const navigation = [
  ['', 'Overview', LayoutDashboard],
  ['documents', 'Documents', Files],
  ['chat', 'Chat', MessageSquare],
  ['members', 'Members', Users],
  ['usage', 'Usage', ChartColumn],
  ['activity', 'Activity', ActivityIcon],
  ['admin/queue', 'Queue', Layers3],
  ['settings', 'Settings', Settings],
] as const;
export function Shell({ children }: { children: ReactNode }) {
  const me = useMe(),
    { workspaceId: id } = useParams<{ workspaceId?: string }>(),
    path = usePathname(),
    r = useRouter(),
    { setTheme, resolvedTheme } = useTheme();
  const navigationButton = useRef<HTMLButtonElement>(null);
  const [small, collapse] = useState(false),
    [drawer, open] = useState(false),
    [palette, search] = useState(false),
    [upload, uploading] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        search((v) => !v);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const ws = me.data?.workspaces.find((w) => w.id === id),
    home = '/w/' + id;
  useEffect(() => {
    if (ws) localStorage.setItem('docmind:last:' + me.data?.user.id, ws.id);
  }, [ws, me.data?.user.id]);
  const nav = navigation.filter(([p]) => p !== 'admin/queue' || ws?.role !== 'member');
  const links = (
    <>
      <Brand />
      <Choice
        label="Switch workspace"
        value={ws?.id ?? 'all'}
        onValueChange={(value) => {
          r.push(value === 'all' ? '/workspaces?choose=1' : '/w/' + value);
          open(false);
        }}
        options={[
          { value: 'all', label: 'All workspaces' },
          ...(me.data?.workspaces ?? []).map((w) => ({ value: w.id, label: w.name })),
        ]}
      />
      <div className="navlist">
        {ws &&
          nav.map(([p, label, Icon]) => (
            <Link
              aria-current={
                path === home + (p ? '/' + p : '') ||
                (p === 'chat' && path.startsWith(home + '/chat/'))
                  ? 'page'
                  : undefined
              }
              aria-label={label}
              title={label}
              key={p}
              onClick={() => open(false)}
              href={home + (p ? '/' + p : '')}
            >
              <Icon size={18} />
              <span>{label}</span>
            </Link>
          ))}
      </div>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="user-trigger" aria-label="Account menu">
          <UserCircle />
          <span>{me.data?.user.name ?? 'Account'}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="account-menu"
            align="start"
            side="top"
            collisionPadding={10}
            sideOffset={6}
          >
            <DropdownMenu.Item
              onSelect={() => {
                open(false);
                r.push('/account');
              }}
            >
              Account settings
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            >
              Switch theme
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
  const items = [
    ...(ws ? nav.map(([p, label]) => ({ label, run: () => r.push(home + '/' + p) })) : []),
    ...(me.data?.workspaces ?? []).map((w) => ({
      label: 'Switch to ' + w.name,
      run: () => r.push('/w/' + w.id),
    })),
    ...(ws
      ? [
          { label: 'Upload documents', run: () => uploading(true) },
          { label: 'Go to Activity', run: () => r.push(home + '/activity') },
          { label: 'Show errors', run: () => r.push(home + '/activity?minSeverity=error') },
          { label: 'New chat', run: () => r.push(home + '/chat') },
        ]
      : []),
    { label: 'Toggle theme', run: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark') },
    { label: 'All workspaces', run: () => r.push('/workspaces?choose=1') },
  ];
  return (
    <div className={'shell ' + (small ? 'collapsed' : '')}>
      <aside className="sidebar">{links}</aside>
      <div className="shellbody">
        <header className="top">
          <button
            aria-label={small ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!small}
            className="desktop"
            onClick={() => collapse(!small)}
          >
            <PanelLeft />
          </button>
          <button
            ref={navigationButton}
            aria-label="Open navigation"
            className="mobile"
            onClick={() => open(true)}
          >
            <Menu />
          </button>
          <Link href="/workspaces?choose=1">{ws?.name ?? 'Workspaces'}</Link>
          <span>/</span>
          <strong>
            {nav.find(([p]) => path === home + (p ? '/' + p : ''))?.[1] ??
              (path.includes('chat')
                ? 'Chat'
                : path.includes('documents')
                  ? 'Document'
                  : path === '/account'
                    ? 'Account'
                    : 'Directory')}
          </strong>
          <button aria-label="Open command menu" className="push" onClick={() => search(true)}>
            <Search size={15} />
            <kbd>⌘ K</kbd>
          </button>
        </header>
        <main id="main" className="content">
          {me.isPending ? (
            <Loading />
          ) : me.error ? (
            <Failure error={me.error} retry={me.refetch} />
          ) : id && !ws ? (
            <section>
              <h1>Workspace not found or no access</h1>
              <Link href="/workspaces?choose=1">View workspaces</Link>
            </section>
          ) : (
            children
          )}
        </main>
      </div>
      {upload && id && (
        <Modal title="Upload documents" open close={() => uploading(false)}>
          <UploadDialog id={id} />
        </Modal>
      )}
      {palette && <Palette items={items} close={() => search(false)} />}
      <Modal
        restoreFocus={() => navigationButton.current?.focus()}
        drawer
        title="Navigation"
        open={drawer}
        close={() => open(false)}
      >
        <nav className="drawernav">{links}</nav>
      </Modal>
    </div>
  );
}
