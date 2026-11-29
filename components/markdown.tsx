// Claude's replies as Markdown (#80): lib/markdown.mjs parses, this renders React elements.
// No HTML is ever injected: raw HTML in a reply is shown as text, and links are only the
// http(s) and mailto ones the parser kept.
import type { ReactNode } from 'react';
import { parse_markdown } from '@/lib/markdown.mjs';

type Inline =
    | { t: 'text'; v: string }
    | { t: 'br' }
    | { t: 'code'; v: string }
    | { t: 'strong' | 'em' | 'del'; c: Inline[] }
    | { t: 'link'; href: string; c: Inline[] };
type Block =
    | { t: 'p'; c: Inline[] }
    | { t: 'h'; level: number; c: Inline[] }
    | { t: 'pre'; lang: string; v: string }
    | { t: 'list'; ordered: boolean; start: number; items: Block[][] }
    | { t: 'quote'; c: Block[] }
    | { t: 'hr' }
    | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

function inlines(list: Inline[]): ReactNode[] {
    return list.map((n, i) => {
        switch (n.t) {
            case 'text':
                return n.v;
            case 'br':
                return <br key={i} />;
            case 'code':
                return <code key={i}>{n.v}</code>;
            case 'strong':
                return <strong key={i}>{inlines(n.c)}</strong>;
            case 'em':
                return <em key={i}>{inlines(n.c)}</em>;
            case 'del':
                return <del key={i}>{inlines(n.c)}</del>;
            case 'link':
                return (
                    <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
                        {inlines(n.c)}
                    </a>
                );
        }
    });
}

function blocks(list: Block[], tight = false): ReactNode[] {
    return list.map((b, i) => {
        switch (b.t) {
            case 'p':
                // A list item of one line reads as the line, not a paragraph
                return tight ? <span key={i}>{inlines(b.c)}</span> : <p key={i}>{inlines(b.c)}</p>;
            case 'h': {
                // Headings in a chat reply stay small: h3 at most
                const H = (['h3', 'h4', 'h5', 'h6'] as const)[Math.min(Math.max(b.level - 1, 0), 3)];
                return <H key={i}>{inlines(b.c)}</H>;
            }
            case 'pre':
                return (
                    <pre key={i} data-lang={b.lang || undefined}>
                        <code>{b.v}</code>
                    </pre>
                );
            case 'list': {
                const items = b.items.map((item, j) => (
                    <li key={j}>{blocks(item, item.length === 1 && item[0].t === 'p')}</li>
                ));
                return b.ordered ? (
                    <ol key={i} start={b.start === 1 ? undefined : b.start}>
                        {items}
                    </ol>
                ) : (
                    <ul key={i}>{items}</ul>
                );
            }
            case 'quote':
                return <blockquote key={i}>{blocks(b.c)}</blockquote>;
            case 'hr':
                return <hr key={i} />;
            case 'table':
                return (
                    <div key={i} className="md-table">
                        <table>
                            <thead>
                                <tr>
                                    {b.head.map((c, j) => (
                                        <th key={j}>{inlines(c)}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {b.rows.map((r, j) => (
                                    <tr key={j}>
                                        {r.map((c, k) => (
                                            <td key={k}>{inlines(c)}</td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
        }
    });
}

export function Markdown({ text }: { text: string }) {
    return <div className="plan-text md">{blocks(parse_markdown(text) as Block[])}</div>;
}
