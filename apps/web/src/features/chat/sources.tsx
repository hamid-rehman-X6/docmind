'use client';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import Link from 'next/link';
import type { Citation } from '@docmind/shared/ui';
import { SourceCard } from '@/components/ui/source';
export function Sources({
  source,
  close,
  workspaceId,
  restoreFocus,
}: {
  source: Citation | null;
  close: () => void;
  workspaceId: string;
  restoreFocus: () => void;
}) {
  return (
    <Dialog.Root
      open={!!source}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className="sourcepanel chat-source-panel"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <header>
            <Dialog.Title>Document source</Dialog.Title>
            <Dialog.Close aria-label="Close">
              <X size={16} />
            </Dialog.Close>
          </header>
          {source && (
            <>
              <SourceCard {...source} />
              <Link className="btn" href={'/w/' + workspaceId + '/documents/' + source.documentId}>
                Open document
              </Link>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
