import { expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
