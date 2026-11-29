'use client';

// A term from lib/glossary.ts, marked with a dotted underline; its definition shows on hover,
// on keyboard focus and on a tap (tap it again, tap elsewhere or press Escape to close). The tooltip is
// fixed to the viewport, so a scrolling table can't clip it, and kept on screen at phone width.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { GLOSSARY, type TermKey } from '@/lib/glossary';

const MARGIN = 8;

export function Term({ id, children }: { id: TermKey; children?: ReactNode }) {
    const entry = GLOSSARY[id];
    const tip_id = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const tip = useRef<HTMLSpanElement>(null);
    const [open, setOpen] = useState(false);
    const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

    // Place it under the term (above when there's no room below), inside the viewport
    useLayoutEffect(() => {
        if (!open || !trigger.current || !tip.current) return;
        const t = trigger.current.getBoundingClientRect();
        const w = tip.current.offsetWidth;
        const h = tip.current.offsetHeight;
        const vw = document.documentElement.clientWidth;
        const left = Math.min(Math.max(MARGIN, t.left), Math.max(MARGIN, vw - w - MARGIN));
        const below = t.bottom + 6;
        const top = below + h > window.innerHeight - MARGIN && t.top - h - 6 > MARGIN ? t.top - h - 6 : below;
        setPos({ left, top });
    }, [open]);

    // Close on Escape, on a tap outside, and when the page scrolls or resizes under it
    useEffect(() => {
        if (!open) return;
        const close = () => setOpen(false);
        const on_key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') close();
        };
        const on_down = (e: PointerEvent) => {
            if (!trigger.current?.contains(e.target as Node)) close();
        };
        document.addEventListener('keydown', on_key);
        document.addEventListener('pointerdown', on_down);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('keydown', on_key);
            document.removeEventListener('pointerdown', on_down);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
        };
    }, [open]);

    // A touch's pointerdown comes before its focus and click: a tap on an open term closes it
    const tap_closes = useRef(false);
    const show = () => {
        if (open) return;
        setPos(null);
        setOpen(true);
    };

    return (
        <>
            <button
                ref={trigger}
                type="button"
                className="term"
                aria-describedby={open ? tip_id : undefined}
                aria-expanded={open}
                onPointerEnter={e => {
                    if (e.pointerType === 'mouse') show();
                }}
                onPointerLeave={e => {
                    if (e.pointerType === 'mouse') setOpen(false);
                }}
                onPointerDown={e => {
                    tap_closes.current = open && e.pointerType !== 'mouse';
                }}
                onFocus={show}
                onBlur={() => setOpen(false)}
                onClick={() => {
                    if (tap_closes.current) setOpen(false);
                    else show();
                    tap_closes.current = false;
                }}
            >
                {children ?? entry.term}
            </button>
            {open && (
                <span
                    ref={tip}
                    id={tip_id}
                    role="tooltip"
                    className="term-tip"
                    style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' }}
                >
                    {entry.definition}
                </span>
            )}
        </>
    );
}
