/**
 * Where this build runs. `npm run build:itch` (vite --mode itch) makes the itch.io build: the
 * game sits in an iframe on another site's page, in a folder whose address is not known in
 * advance. No service worker or PWA, no Telegram and no payments there; Chrome also ignores
 * alert/confirm/prompt in such a frame. The flag is a build-time constant, so the other
 * build's code is dropped from the bundle.
 */
export const ITCH = import.meta.env.MODE === 'itch';

/** The game's page on itch.io ("Share" sends it; the frame's own address is of no use). '' = not known. */
export const ITCH_URL: string = (import.meta.env.VITE_ITCH_URL as string | undefined) ?? '';

/** Absolute URL of a path inside the game's folder (BASE_URL is './' in the itch build). */
export const siteUrl = (path = ''): string => new URL(`${import.meta.env.BASE_URL}${path}`, document.baseURI).href;
