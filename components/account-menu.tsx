'use client';

// The signed-in owner's menu in the header (#71): the login as a button that opens a small menu
// holding Sign out (Admin is in the nav since #112). Closes on Escape and on a click outside it.
// Sign out leaves it open: closing it would unmount the form before the browser submits it, which
// cancels the POST (#163); the 303 redirect reloads the page, which resets the menu.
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
                    <form method="post" action="/auth/logout">
                        <button type="submit" role="menuitem" className="account-item" autoFocus>
                            Sign out
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
}
