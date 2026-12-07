declare const __DATA_VERSION__: string;
declare const __DATA_HASHES__: Record<string, string>;

/**
 * Game data (terrain, photos, models) keep their file names between releases, so every
 * URL carries the hash of that file's content: a release re-downloads exactly the files
 * that changed, and can never mix stale data from the HTTP cache or the service worker's
 * cache (which keeps one version per file).
 */
export const DATA_VERSION: string = __DATA_VERSION__;
const HASHES: Record<string, string> = __DATA_HASHES__;
const BASE = import.meta.env.BASE_URL;

declare const __DATA_SIZES__: Record<string, number>;
const SIZES: Record<string, number> = __DATA_SIZES__;

/** Size in bytes of a data file (path under public/, e.g. 'data/gale/far_albedo.webp'); 0 when there is none. */
export function dataFileSize(path: string): number {
  return SIZES[path] ?? 0;
}

export function dataUrl(url: string): string {
  const path = url.startsWith(BASE) ? url.slice(BASE.length) : url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${HASHES[path] ?? DATA_VERSION}`;
}
