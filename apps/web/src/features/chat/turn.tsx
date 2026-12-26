'use client';

import dynamic from 'next/dynamic';
import { Copy, Layers3, RotateCcw, ScanLine } from 'lucide-react';
import { toast } from 'sonner';
import type { Citation, Message } from '@docmind/shared/ui';

const Answer = dynamic(() => import('./answer').then((module) => module.Answer), {
  loading: () => <span role="status">Preparing answer…</span>,
});

export function ChatTurn({
  message,
  openSource,
  inspect,
  regenerate,
}: {
  message: Message;
  openSource: (source: Citation) => void;
  inspect?: () => void;
  regenerate?: () => void;
}) {
  if (message.role === 'user') {
    return (
      <article className="msg user" aria-label="Your question">
        <p>{message.text}</p>
      </article>
    );
  }
  const streaming = message.status === 'streaming';
  return (
    <article
      className={'msg assistant' + (streaming ? ' streaming' : '')}
      aria-label="DocMind answer"
    >
      <div className="chat-answer-heading">
        <span className="chat-mark">
          <Layers3 aria-hidden="true" size={16} />
        </span>
        <strong>DocMind</strong>
      </div>
      {message.text ? (
        <div className="chat-answer-body">
          <Answer text={message.text} citations={message.citations} open={openSource} />
        </div>
      ) : streaming ? (
        <p className="chat-thinking">
          <span aria-hidden="true" />
          Looking through your documents…
        </p>
      ) : null}
      {message.status === 'stopped' && (
        <small className="chat-answer-note">Generation stopped</small>
      )}
      {message.status === 'error' && <small className="chat-answer-note">Generation failed</small>}
      {message.citations.length > 0 && (
        <ul className="chat-citations" aria-label="Sources used">
          {message.citations.map((source) => (
            <li key={source.index}>
              <button type="button" onClick={() => openSource(source)} title={source.filename}>
                <span className="chat-source-number">{source.index}</span>
                <span>{source.filename}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!streaming && (message.text || regenerate || inspect) && (
        <div className="chat-turn-actions">
          {message.text && (
            <button
              type="button"
              aria-label="Copy answer"
              title="Copy answer"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(message.text);
                  toast.success('Answer copied');
                } catch {
                  toast.error('Clipboard unavailable');
                }
              }}
            >
              <Copy aria-hidden="true" />
            </button>
          )}
          {regenerate && (
            <button type="button" aria-label="Regenerate" title="Try again" onClick={regenerate}>
              <RotateCcw aria-hidden="true" />
            </button>
          )}
          {inspect && (
            <button type="button" onClick={inspect}>
              <ScanLine aria-hidden="true" />
              Retrieval details
            </button>
          )}
        </div>
      )}
    </article>
  );
}
