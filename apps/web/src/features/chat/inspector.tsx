'use client';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import { retrievalDetails } from '@docmind/shared/ui';
import { base, useRead } from '@/lib/data';
import { Failure, Loading } from '@/components/ui/base';

export function RetrievalInspector({
  id,
  messageId,
  close,
  restoreFocus,
}: {
  id: string;
  messageId: string;
  close: () => void;
  restoreFocus: () => void;
}) {
  const query = useRead(
    base(id) + '/messages/' + messageId + '/debug',
    retrievalDetails.nullable(),
  );
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="sourcepanel inspector-panel"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <header>
            <Dialog.Title>Retrieval details</Dialog.Title>
            <Dialog.Close aria-label="Close">
              <X size={16} />
            </Dialog.Close>
          </header>
          {query.error ? (
            <Failure error={query.error} retry={query.refetch} />
          ) : query.isPending ? (
            <Loading />
          ) : !query.data ? (
            <p>This answer has no retrieval trace.</p>
          ) : (
            <Trace trace={query.data} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Trace({ trace }: { trace: ReturnType<typeof retrievalDetails.parse> }) {
  return (
    <>
      <div>
        <p>{trace.gate ? trace.gate.replaceAll('-', ' ') : 'Gate unavailable'}</p>
        {trace.rerank_failed && <p>Reranking fell back to fused order.</p>}
        <small>
          {[trace.embeddingModel, trace.reranker, trace.chatModel].filter(Boolean).join(' / ')}
        </small>
        <small>
          {trace.tokensIn ?? 0} input tokens / {trace.tokensOut ?? 0} output tokens
        </small>
      </div>
      {trace.rewrittenQuery && (
        <p>
          <strong>Rewritten query</strong>
          <br />
          {trace.rewrittenQuery}
        </p>
      )}
      <section>
        <h3>Pipeline stages</h3>
        <ol className="timeline">
          {Object.entries(trace.timings).map(([stage, ms]) => (
            <li key={stage}>
              {stage} <small>{ms} ms</small>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <h3>Candidates</h3>
        {!trace.candidates.length ? (
          <p>No candidates were found.</p>
        ) : (
          <div className="inspector-table" role="region" aria-label="Candidate scores" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {['Passage', 'Fused rank', 'Rerank rank', 'Context', 'Scores'].map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {trace.candidates.map((item) => (
                  <tr key={item.chunkId}>
                    <td>
                      <strong>{item.filename ?? 'Source unavailable'}</strong>
                      {item.page && <small>Page {item.page}</small>}
                      <small>{item.snippet}</small>
                    </td>
                    <td>{item.fusedPosition ?? '—'}</td>
                    <td>{item.rerankPosition ?? '—'}</td>
                    <td>{item.finalPosition ?? '—'}</td>
                    <td>
                      <small>RRF {item.score.toFixed(4)}</small>
                      {item.similarity !== undefined && (
                        <small>Vector {item.similarity.toFixed(3)}</small>
                      )}
                      {item.rank !== undefined && <small>Keyword {item.rank.toFixed(3)}</small>}
                      {item.rerankScore !== undefined && (
                        <>
                          <small>Rerank {item.rerankScore.toFixed(1)}</small>
                          <progress aria-label="Rerank score" value={item.rerankScore} max={10} />
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
