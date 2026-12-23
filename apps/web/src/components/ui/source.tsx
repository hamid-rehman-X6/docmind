import { FileText } from 'lucide-react';
export function SourceCard({
  filename,
  page,
  snippet,
}: {
  filename: string;
  page: number | null;
  snippet: string;
}) {
  return (
    <article className="sourcecard">
      <div>
        <FileText size={17} />
        <strong>{filename}</strong>
        {page !== null && <small>p. {page}</small>}
      </div>
      <blockquote>{snippet}</blockquote>
    </article>
  );
}
