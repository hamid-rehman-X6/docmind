import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Timeline as ActivityTimeline } from '@/features/activity/timeline';
import { Badge } from '@/components/ui/base';
import { Timeline } from '@/features/documents/detail';
import { Answer } from '@/features/chat/answer';
import { validateFile } from '@/features/documents/transfer';
import { register } from '@docmind/shared/ui';
it('marks the current indexing step and renders a human-readable badge', () => {
  render(
    <>
      <Badge status="pending_upload" />
      <Timeline status="embedding" />
    </>,
  );
  expect(screen.getByText('embedding').getAttribute('aria-current')).toBe('step');
  expect(screen.getAllByText('pending upload')).toHaveLength(2);
});
it('opens the referenced source', () => {
  const open = vi.fn();
  const c = {
    index: 1,
    filename: 'a.pdf',
    page: 1,
    snippet: 'Source',
    chunkId: crypto.randomUUID(),
    documentId: crypto.randomUUID(),
  };
  render(
    <Answer
      text={'A finding [1] and literal `[1]`.\n\n![image caption](https://example.test/track)'}
      citations={[c]}
      open={open}
    />,
  );
  expect(screen.getByText('[1]', { selector: 'code' })).toBeDefined();
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open source 1' }));
  expect(open).toHaveBeenCalledWith(c);
});
it('rejects invalid files before a reservation', () => {
  expect(() => validateFile(new File(['x'], 'a.exe'))).toThrow();
  expect(validateFile(new File(['x'], 'a.md'))).toBe('text/markdown');
});
it('rejects a short registration password', () => {
  expect(
    register.safeParse({
      name: 'A',
      email: 'a@example.test',
      workspaceName: 'B',
      password: 'short',
    }).success,
  ).toBe(false);
});

it('opens a failure event from the keyboard and exposes the reason in text', () => {
  const open = vi.fn();
  const id = '2f2ee456-a026-4b11-87e1-dfc720b39a94';
  render(
    <ActivityTimeline
      home="/w/a"
      utc
      open={open}
      items={[
        {
          id,
          occurredAt: '2026-12-24T12:00:00Z',
          action: 'ingestion.failed.permanent',
          category: 'ingestion',
          severity: 'error',
          outcome: 'failure',
          actorType: 'worker',
          actorUserId: null,
          actorLabel: 'Worker',
          targetType: 'document',
          targetId: id,
          targetLabel: 'Scan.pdf',
          summary: 'Processing of Scan.pdf failed.',
          explanation: 'The file has no readable text.',
          hint: 'Run OCR first.',
        },
      ]}
    />,
  );
  expect(screen.getByText('The file has no readable text.')).toBeDefined();
  fireEvent.keyDown(screen.getByRole('region', { name: 'Workspace events' }), { key: 'j' });
  const button = screen.getByRole('button', { name: /View event details/ });
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(open).toHaveBeenCalledWith(id);
});
