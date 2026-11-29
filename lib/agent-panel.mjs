// The Agent panel's geometry (#63): where the floating window sits and how big it is, kept
// inside the viewport. Pure, so it's tested (test/agent-panel.test.mjs); the component
// (components/agent-panel.tsx) does the DOM and the browser storage.

export const MIN_W = 320;
export const MIN_H = 360;
export const DEFAULT_W = 420;
export const DEFAULT_H = 560;
/** The gap kept from the viewport's edges. */
export const MARGIN = 16;

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Box  left, top, width, height in px
 */

/** The default box: docked in the bottom-right corner. */
export function default_box(vw, vh) {
    return clamp_box({ x: vw - DEFAULT_W - MARGIN, y: vh - DEFAULT_H - MARGIN, w: DEFAULT_W, h: DEFAULT_H }, vw, vh);
}

/**
 * A box kept usable in a viewport: at least the minimum size (or the viewport, when smaller),
 * at most the viewport less the margins, and placed so all of it is on screen.
 * @param {Box} b
 */
export function clamp_box(b, vw, vh) {
    const max_w = Math.max(vw - 2 * MARGIN, 0);
    const max_h = Math.max(vh - 2 * MARGIN, 0);
    const w = Math.round(Math.min(Math.max(b.w, Math.min(MIN_W, max_w)), max_w));
    const h = Math.round(Math.min(Math.max(b.h, Math.min(MIN_H, max_h)), max_h));
    const x = Math.round(Math.min(Math.max(b.x, MARGIN), vw - w - MARGIN));
    const y = Math.round(Math.min(Math.max(b.y, MARGIN), vh - h - MARGIN));
    return { x: Math.max(x, 0), y: Math.max(y, 0), w, h };
}

/**
 * A stored box read back: null unless it's four finite numbers (the browser storage may hold
 * anything, or nothing).
 * @returns {Box | null}
 */
export function parse_box(value) {
    let v;
    try {
        v = typeof value === 'string' ? JSON.parse(value) : value;
    } catch {
        return null;
    }
    if (!v || typeof v !== 'object') return null;
    const keys = ['x', 'y', 'w', 'h'];
    if (!keys.every(k => typeof v[k] === 'number' && Number.isFinite(v[k]))) return null;
    return { x: v.x, y: v.y, w: v.w, h: v.h };
}
