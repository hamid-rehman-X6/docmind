'use client';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createLowlight, common } from 'lowlight';
import { useMemo, type ReactNode } from 'react';
import type { Citation } from '@docmind/shared/ui';
const highlighter = createLowlight(common);
type HtmlNode = {
  type: string;
  tagName?: string;
  value?: string;
  children?: HtmlNode[];
  properties?: Record<string, string>;
};

function citationLinks(citations: Citation[]) {
  const valid = new Set(citations.map(({ index }) => String(index)));
  return (tree: HtmlNode) => {
    function visit(node: HtmlNode) {
      if (node.tagName === 'code' || node.tagName === 'a' || !node.children) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) {
          visit(child);
          return [child];
        }
        const parts: HtmlNode[] = [];
        let start = 0;
        for (const match of child.value.matchAll(/\[(\d+)\]/g)) {
          const index = match[1]!;
          if (!valid.has(index)) continue;
          parts.push(
            { type: 'text', value: child.value.slice(start, match.index) },
            {
              type: 'element',
              tagName: 'a',
              properties: { href: '#source-' + index },
              children: [{ type: 'text', value: index }],
            },
          );
          start = match.index + match[0].length;
        }
        if (!parts.length) return [child];
        parts.push({ type: 'text', value: child.value.slice(start) });
        return parts;
      });
    }
    visit(tree);
  };
}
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
  const components = useMemo<Components>(
    () => ({
      img: ({ alt }) => (alt ? <span>{alt}</span> : null),
      a: ({ href, children }) => {
        const c = citations.find((x) => href === '#source-' + x.index);
        return c ? (
          <button
            type="button"
            className="cite"
            aria-label={'Open source ' + c.index}
            onClick={() => open(c)}
          >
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
    }),
    [citations, open],
  );
  return (
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[() => citationLinks(citations)]}
      components={components}
    >
      {text}
    </Markdown>
  );
}
