'use client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createLowlight, common } from 'lowlight';
import type { ReactNode } from 'react';
import type { Citation } from '@docmind/shared/ui';
const highlighter = createLowlight(common);
function nodes(children: ReturnType<typeof highlighter.highlight>['children']): ReactNode {
  return children.map((n, i) =>
    n.type === 'text' ? (
      n.value
    ) : n.type === 'element' ? (
      <span
        key={i}
        className={
          Array.isArray(n.properties.className) ? n.properties.className.join(' ') : undefined
        }
      >
        {nodes(n.children)}
      </span>
    ) : null,
  );
}
export function Answer({
  text,
  citations,
  open,
}: {
  text: string;
  citations: Citation[];
  open: (c: Citation) => void;
}) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => {
          const c = citations.find((x) => href === '#source-' + x.index);
          return c ? (
            <button className="cite" aria-label={'Open source ' + c.index} onClick={() => open(c)}>
              {c.index}
            </button>
          ) : (
            <a href={href} rel="noopener noreferrer" target="_blank">
              {children}
            </a>
          );
        },
        code: ({ children, className }) => {
          const lang = className?.replace('language-', '');
          return (
            <code>
              {lang && highlighter.registered(lang)
                ? nodes(highlighter.highlight(lang, String(children)).children)
                : children}
            </code>
          );
        },
      }}
    >
      {text.replace(/\[(\d+)\](?!\()/g, (s, n) =>
        citations.some((c) => String(c.index) === n) ? '[' + n + '](#source-' + n + ')' : s,
      )}
    </Markdown>
  );
}
