'use client';

// One reply's draft issues (#44, #45, #125): editable cards, each with a checkbox (leave it out)
// and two buttons, Create (without `agent`) and Create and Assign Agent (with it), and, below
// them, Create all and Create all and Assign Agent. Drafts are filed one at a time in the order shown, each in its own repo, by
// the Server Action (lib/issue-actions.ts), which checks the session and the repo itself. A
// failure shows on its card and doesn't stop the rest; a retry skips the ones created. A body's
// `#draft-N` (the Nth draft here) becomes the real `owner/name#number` once that one exists.
// A created draft stays shown as created in this browser after a reload (#130): each create is
// saved in localStorage (lib/draft-created.mjs), keyed by the conversation, the draft's repo and
// its original title, with the filled body so later drafts' links still resolve. On another
// device the buttons show again, and Create returns "Already filed" for the same day.
import { useState } from 'react';
import { create_issue, type CreateResult } from '@/lib/issue-actions';
import { fill_refs, to_create } from '@/lib/issue-create.mjs';
import { CREATED_KEY, find_created, parse_created, save_created } from '@/lib/draft-created.mjs';

export interface Draft {
    repo: string | null;
    title: string;
    labels: string[];
    body: string;
}

interface Created {
    repo: string;
    number: number;
    url: string;
    existing: boolean;
}

interface Card {
    title: string;
    body: string;
    include: boolean;
    created: Created | null;
    error: string | null;
}

type Saved = ReturnType<typeof parse_created>;

function load_created(): Saved {
    try {
        return parse_created(window.localStorage.getItem(CREATED_KEY));
    } catch {
        return [];
    }
}

/** Remembers a created draft of this conversation in this browser (nothing without an id). */
function remember_created(conversation: string | null, draft: Draft, created: Created, body: string) {
    if (!conversation) return;
    try {
        const list = save_created(load_created(), conversation, draft.repo, draft.title, created, body);
        window.localStorage.setItem(CREATED_KEY, JSON.stringify(list));
    } catch {}
}

export function DraftBatch({ drafts, conversationId }: { drafts: Draft[]; conversationId: string | null }) {
    const [cards, setCards] = useState<Card[]>(() => {
        const saved = conversationId ? load_created() : [];
        return drafts.map(d => {
            const s = find_created(saved, conversationId, d.repo, d.title);
            return {
                title: d.title,
                body: s ? s.body : d.body,
                include: true,
                created: s ? { repo: s.repo, number: s.number, url: s.url, existing: s.existing } : null,
                error: null
            };
        });
    });
    const [busy, setBusy] = useState<number | null>(null);
    // Whether the run in progress adds `agent`, so only the clicked button says "Creating…"
    const [busyAgent, setBusyAgent] = useState(false);

    const set = (i: number, patch: Partial<Card>) =>
        setCards(all => all.map((c, j) => (j === i ? { ...c, ...patch } : c)));

    // Files the cards at `which`, in order, with the latest state (`list`) so a later draft's
    // links see the numbers of those created just before it
    async function run(which: number[], all_agent: boolean) {
        if (busy !== null) return;
        setBusyAgent(all_agent);
        const list = cards.map(c => ({ ...c }));
        for (const i of which) {
            const c = list[i];
            setBusy(i);
            const { body, missing } = fill_refs(
                c.body,
                list.map(x => x.created)
            );
            let result: CreateResult;
            if (missing.length) {
                const names = missing.map(n => `draft ${n}`).join(', ');
                result = { ok: false, error: `It links to ${names}, which isn’t created yet: create that first.` };
            } else {
                try {
                    result = await create_issue({
                        repo: drafts[i].repo,
                        title: c.title,
                        body,
                        labels: drafts[i].labels,
                        agent: all_agent
                    });
                } catch {
                    result = { ok: false, error: 'Couldn’t reach the console. Try again.' };
                }
            }
            let patch: Partial<Card>;
            if (result.ok) {
                const created = { repo: result.repo, number: result.number, url: result.url, existing: result.existing };
                remember_created(conversationId, drafts[i], created, body);
                patch = { created, body, error: null };
            } else {
                patch = { error: result.error };
            }
            Object.assign(c, patch);
            set(i, patch);
        }
        setBusy(null);
    }

    const pending = to_create(cards);
    const done = cards.filter(c => c.created).length;

    return (
        <div className="plan-drafts">
            {drafts.map((d, i) => (
                <DraftCard
                    key={i}
                    n={i + 1}
                    draft={d}
                    card={cards[i]}
                    busy={busy === i}
                    locked={busy !== null}
                    multi={drafts.length > 1}
                    onChange={patch => set(i, patch)}
                    busyAgent={busyAgent}
                    onCreate={agent => run([i], agent)}
                />
            ))}
            {drafts.length > 1 && (
                <div className="draft-batch-bar">
                    <button
                        type="button"
                        onClick={() => run(pending, false)}
                        disabled={busy !== null || !pending.length}
                    >
                        Create all
                    </button>
                    <button
                        type="button"
                        onClick={() => run(pending, true)}
                        disabled={busy !== null || !pending.length}
                    >
                        Create all and Assign Agent
                    </button>
                    <span className="muted">
                        {done ? `${done} of ${drafts.length} created` : `${pending.length} of ${drafts.length} checked`}
                    </span>
                </div>
            )}
        </div>
    );
}

function DraftCard({
    n,
    draft,
    card,
    busy,
    busyAgent,
    locked,
    multi,
    onChange,
    onCreate
}: {
    n: number;
    draft: Draft;
    card: Card;
    busy: boolean;
    busyAgent: boolean;
    locked: boolean;
    multi: boolean;
    onChange: (patch: Partial<Card>) => void;
    onCreate: (agent: boolean) => void;
}) {
    const [editing, setEditing] = useState(false);
    const created = card.created;
    return (
        <article className={`card draft${multi && !card.include && !created ? ' left-out' : ''}`}>
            <div className="draft-head">
                {multi && !created && (
                    <label className="draft-check">
                        <input
                            type="checkbox"
                            checked={card.include}
                            disabled={locked}
                            onChange={e => onChange({ include: e.target.checked })}
                        />
                        <span className="muted">#draft-{n}</span>
                    </label>
                )}
                <span className="muted num">{draft.repo || 'repo not given'}</span>
                {draft.labels.map(l => (
                    <span key={l} className="label">
                        {l}
                    </span>
                ))}
                {!created && (
                    <button
                        type="button"
                        className="link-button"
                        onClick={() => setEditing(!editing)}
                        disabled={locked}
                    >
                        {editing ? 'Done' : 'Edit'}
                    </button>
                )}
            </div>
            {editing && !created ? (
                <>
                    <input
                        className="draft-title-input"
                        value={card.title}
                        onChange={e => onChange({ title: e.target.value })}
                        aria-label="Title"
                    />
                    <textarea
                        className="draft-body-input"
                        value={card.body}
                        onChange={e => onChange({ body: e.target.value })}
                        rows={10}
                        aria-label="Body"
                    />
                </>
            ) : (
                <>
                    <h3 className="draft-title">{card.title}</h3>
                    <pre className="draft-body">{card.body}</pre>
                </>
            )}
            <div className="draft-actions">
                {created ? (
                    <a href={created.url} target="_blank" rel="noreferrer">
                        {created.existing ? 'Already filed' : 'Created'}: {created.repo}#{created.number}
                    </a>
                ) : (
                    <>
                        <button type="button" onClick={() => onCreate(false)} disabled={locked || !draft.repo}>
                            {busy && !busyAgent ? 'Creating…' : 'Create'}
                        </button>
                        <button type="button" onClick={() => onCreate(true)} disabled={locked || !draft.repo}>
                            {busy && busyAgent ? 'Creating…' : 'Create and Assign Agent'}
                        </button>
                    </>
                )}
            </div>
            {card.error && !created && <p className="plan-error">{card.error}</p>}
        </article>
    );
}
