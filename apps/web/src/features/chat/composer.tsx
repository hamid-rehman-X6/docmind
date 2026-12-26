'use client';

import { ArrowUp, Files, Square } from 'lucide-react';
import type { RefObject } from 'react';
import { Choice } from '@/components/ui/choice';

export function Composer({
  input,
  text,
  setText,
  scope,
  setScope,
  docs,
  busy,
  waiting,
  send,
  stop,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (value: string) => void;
  scope: string;
  setScope: (id: string) => void;
  docs: { id: string; filename: string }[];
  busy: boolean;
  waiting: boolean;
  send: () => void;
  stop: () => void;
}) {
  const canSend = !!text.trim() && !busy && !waiting;
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) send();
      }}
    >
      <textarea
        ref={input}
        aria-label="Question"
        placeholder="Ask a question about your documents…"
        value={text}
        maxLength={8000}
        rows={2}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (canSend) send();
          }
        }}
      />
      <div className="chat-compose-actions">
        <div className="chat-scope">
          <Files size={16} aria-hidden="true" />
          <Choice
            label="Document scope"
            value={scope || 'all'}
            onValueChange={(id) => setScope(id === 'all' ? '' : id)}
            options={[
              { value: 'all', label: 'All documents' },
              ...docs.map((doc) => ({ value: doc.id, label: doc.filename })),
            ]}
          />
        </div>
        {busy ? (
          <button
            type="button"
            className="chat-stop"
            onClick={() => {
              stop();
              input.current?.focus({ preventScroll: true });
            }}
          >
            <Square size={14} aria-hidden="true" />
            Stop
          </button>
        ) : (
          <button
            className="primary chat-send"
            disabled={!canSend}
            aria-label="Send question"
            title="Send question"
          >
            <ArrowUp aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  );
}
