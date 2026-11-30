// Claude's reply text, and the owner's messages (#98), as Markdown (#84): lib/markdown.mjs reads it into plain data and this
// renders that as React elements, so no HTML in a reply is ever rendered as HTML (React
// escapes every string) and links are only http(s) or mailto, opening in a new tab.
import type { ReactNode } from 'react';
import { parse_markdown } from '@/lib/markdown.mjs';

type Inline =
    | { type: 'text'; text: string }
    | { type: 'code'; text: string }
    | { type: 'strong' | 'em' | 'del'; children: Inline[] }
    | { type: 'link'; href: string; children: Inline[] }
    | { type: 'br' };

type Block =
    | { type: 'paragraph'; children: Inline[] }
    | { type: 'heading'; level: number; children: Inline[] }
    | { type: 'code'; lang: string; text: string }
    | { type: 'quote'; children: Block[] }
    | { type: 'list'; ordered: boolean; start: number; items: Block[][] }
    | { type: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
    | { type: 'hr' };

type Align = 'left' | 'center' | 'right' | null;

function inlines(list: Inline[]): ReactNode[] {
    return list.map((n, i) => {
        switch (n.type) {
            case 'text':
                return n.text;
            case 'code':
                return <code key={i}>{n.text}</code>;
            case 'strong':
                return <strong key={i}>{inlines(n.children)}</strong>;
            case 'em':
                return <em key={i}>{inlines(n.children)}</em>;
            case 'del':
                return <del key={i}>{inlines(n.children)}</del>;
            case 'link':
                return (
                    <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
                        {inlines(n.children)}
                    </a>
                );
            case 'br':
                return <br key={i} />;
        }
    });
}

function blocks(list: Block[]): ReactNode[] {
    return list.map((b, i) => {
        switch (b.type) {
            case 'paragraph':
                return <p key={i}>{inlines(b.children)}</p>;
            case 'heading': {
                // Headings stay small inside a chat bubble
                const H = b.level <= 2 ? 'h4' : 'h5';
                return <H key={i}>{inlines(b.children)}</H>;
            }
            case 'code':
                return (
                    <pre key={i} data-lang={b.lang || undefined}>
                        <code>{b.text}</code>
                    </pre>
                );
            case 'quote':
                return <blockquote key={i}>{blocks(b.children)}</blockquote>;
            case 'list': {
                const items = b.items.map((item, j) => <li key={j}>{blocks(item)}</li>);
                return b.ordered ? (
                    <ol key={i} start={b.start === 1 ? undefined : b.start}>
                        {items}
                    </ol>
                ) : (
                    <ul key={i}>{items}</ul>
                );
            }
            case 'table': {
                // A wide table scrolls sideways inside its box, not the panel (#98)
                const style = (j: number) => (b.align[j] ? { textAlign: b.align[j] } : undefined);
                return (
                    <div key={i} className="md-table">
                        <table>
                            <thead>
                                <tr>
                                    {b.head.map((cell, j) => (
                                        <th key={j} style={style(j)}>
                                            {inlines(cell)}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {b.rows.map((row, r) => (
                                    <tr key={r}>
                                        {row.map((cell, j) => (
                                            <td key={j} style={style(j)}>
                                                {inlines(cell)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            }
            case 'hr':
                return <hr key={i} />;
        }
    });
}

export function Markdown({ text }: { text: string }) {
    return <div className="plan-text md">{blocks(parse_markdown(text) as Block[])}</div>;
}
