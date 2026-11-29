'use client';

// The signed-in owner's menu in the header (#71): the login as a button that opens a small menu
// holding Admin (#79) and Sign out. Closes on Escape, on a click outside it and after choosing.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export function AccountMenu({ login }: { login: string }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement | null>(null);
    const button = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        if (!open) return;
        const outside = (e: PointerEvent) => {
            if (!root.current?.contains(e.target as Node)) setOpen(false);
        };
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            setOpen(false);
            button.current?.focus();
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', key);
        };
    }, [open]);

    return (
        <div className="account-menu" ref={root}>
            <button
                ref={button}
                type="button"
                className="account-login"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls="account-menu-list"
                onClick={() => setOpen(o => !o)}
            >
                {login}
                <svg className="account-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                </svg>
            </button>
            {open && (
                <div className="account-list" id="account-menu-list" role="menu">
                    <Link
                        href="/admin"
                        role="menuitem"
                        className="account-item"
                        onClick={() => setOpen(false)}
                        autoFocus
                    >
                        Admin
                    </Link>
                    <form method="post" action="/auth/logout" onSubmit={() => setOpen(false)}>
                        <button type="submit" role="menuitem" className="account-item">
                            Sign out
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
}
