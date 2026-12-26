'use client';
import { Dialog } from 'radix-ui';
import { X, BookOpen, Layers3, RotateCw } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api';
export function Brand() {
  return (
    <Link className="brand" href="/">
      <Layers3 aria-hidden="true" />
      DocMind
    </Link>
  );
}
export function Modal({
  title,
  open,
  close,
  children,
  drawer = false,
  placement,
  restoreFocus,
}: {
  drawer?: boolean;
  placement?: 'right' | 'bottom';
  restoreFocus?: () => void;
  title: string;
  open: boolean;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          onCloseAutoFocus={
            restoreFocus
              ? (event) => {
                  event.preventDefault();
                  restoreFocus();
                }
              : undefined
          }
          aria-describedby={undefined}
          className={
            placement
              ? 'modal activity-modal activity-modal-' + placement
              : drawer
                ? 'modal nav-drawer'
                : 'modal'
          }
        >
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="Close">
              <X size={18} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <BookOpen size={28} />
      <h3>{title}</h3>
      {children}
    </div>
  );
}
export function Loading() {
  return (
    <div aria-label="Loading" role="status" className="skeleton">
      <i />
      <i />
      <i />
    </div>
  );
}
export function Failure({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div role="alert" className="notice">
      <p>
        {error instanceof ApiError &&
        error.code !== 'AUTH_ORIGIN_MISMATCH' &&
        [403, 404].includes(error.status)
          ? 'Not found or no access. Check your workspace or ask an owner.'
          : error.message}
      </p>
      <button onClick={retry}>
        <RotateCw size={14} />
        Retry
      </button>
    </div>
  );
}
export function Badge({ status }: { status: string }) {
  return <span className={'badge ' + status}>{status.replaceAll('_', ' ')}</span>;
}
