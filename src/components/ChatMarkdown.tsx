import React from 'react';

/**
 * Minimal, dependency-free Markdown renderer for chat bubbles.
 * Supports paragraphs, line breaks, bullet / numbered lists, headings (rendered as bold lines),
 * blockquotes, fenced code, inline code and **bold** / *italic*.
 * Never uses dangerouslySetInnerHTML.
 */

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${keyBase}-${i++}`;
    if (tok.startsWith('`')) nodes.push(<code key={k}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('**') || tok.startsWith('__')) nodes.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
    else nodes.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function renderLines(lines: string[], keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  lines.forEach((ln, idx) => {
    if (idx > 0) out.push(<br key={`${keyBase}-br-${idx}`} />);
    out.push(...renderInline(ln, `${keyBase}-${idx}`));
  });
  return out;
}

export const ChatMarkdown: React.FC<{ text: string }> = ({ text }) => {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] = [];
  let code: string[] | null = null;
  let k = 0;

  const flushPara = () => {
    if (para.length) {
      blocks.push(<p key={`p${k++}`}>{renderLines(para, `p${k}`)}</p>);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      const items = list.items.map((it, i) => <li key={i}>{renderInline(it, `li${k}-${i}`)}</li>);
      blocks.push(list.ordered ? <ol key={`l${k++}`}>{items}</ol> : <ul key={`l${k++}`}>{items}</ul>);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote.length) {
      blocks.push(<blockquote key={`q${k++}`}>{renderLines(quote, `q${k}`)}</blockquote>);
      quote = [];
    }
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');

    if (code) {
      if (/^```/.test(line.trim())) {
        blocks.push(
          <pre key={`c${k++}`}>
            <code>{code.join('\n')}</code>
          </pre>
        );
        code = null;
      } else {
        code.push(raw);
      }
      continue;
    }
    if (/^```/.test(line.trim())) {
      flushAll();
      code = [];
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      flushAll();
      continue;
    }

    const heading = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flushAll();
      blocks.push(
        <div key={`h${k++}`} className="md-h">
          {renderInline(heading[1].replace(/\*\*/g, ''), `h${k}`)}
        </div>
      );
      continue;
    }

    const bullet = trimmed.match(/^[-*•·]\s+(.*)$/);
    const ordered = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
    if (bullet || ordered) {
      flushPara();
      flushQuote();
      const isOrdered = Boolean(ordered);
      const content = (bullet ? bullet[1] : ordered![2]) || '';
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push(content);
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushPara();
      flushList();
      quote.push(trimmed.replace(/^>\s?/, ''));
      continue;
    }

    if (list && /^\s{2,}/.test(raw)) {
      list.items[list.items.length - 1] += ` ${trimmed}`;
      continue;
    }

    flushList();
    flushQuote();
    para.push(trimmed);
  }

  if (code) {
    blocks.push(
      <pre key={`c${k++}`}>
        <code>{(code as string[]).join('\n')}</code>
      </pre>
    );
  }
  flushAll();

  return <div className="md">{blocks}</div>;
};
