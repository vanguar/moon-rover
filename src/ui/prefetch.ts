import { dataFileSize, dataUrl } from '../version';
import { WORLDS, type WorldId } from '../world';

const BASE = import.meta.env.BASE_URL;

/** The big files a site needs at start (paths under public/ that exist in this build). */
function siteFiles(worldId: WorldId, siteId: string | undefined): string[] {
  const w = WORLDS[worldId];
  const dir = (w.sites.find((s) => s.id === siteId) ?? w.sites[0]).dataDir;
  const names = ['terrain.json', 'heightmap.bin', 'ortho.webp', 'shadow.png', 'far_shadow.png', 'far_height.png', 'far_albedo.webp'].map((f) => dir + f);
  names.push(`${w.commonDir}rocks.webp`, ...(worldId === 'mars' ? ['models/perseverance.glb', 'models/ingenuity.glb'] : ['models/lm.glb']));
  return [...new Set(names)].filter((f) => dataFileSize(f) > 0);
}

export interface PrefetchOptions {
  signal?: AbortSignal;
  /** Background loads yield to everything the running game asks for. */
  priority?: 'high' | 'low' | 'auto';
}

/**
 * Download the big files of a site under the URLs its page will ask for (the HTTP cache
 * and the service worker keep them), reporting a real percentage (sizes known from the
 * build). Before a world or site switch reloads the page, and in the background for the
 * sites not shown yet. A failed file only counts as done; an abort stops at once.
 */
export async function prefetchSite(worldId: WorldId, siteId: string | undefined, onProgress: (f: number) => void, opts: PrefetchOptions = {}): Promise<void> {
  const files = siteFiles(worldId, siteId);
  const total = files.reduce((s, f) => s + dataFileSize(f), 0);
  let got = 0;
  onProgress(0);
  await Promise.all(
    files.map(async (f) => {
      let mine = 0;
      try {
        const r = await fetch(dataUrl(`${BASE}${f}`), { signal: opts.signal, priority: opts.priority ?? 'auto' } as RequestInit);
        if (!r.ok || !r.body) throw new Error(String(r.status));
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // A compressed response streams more bytes than the file: never past its size.
          const add = Math.min(value.length, dataFileSize(f) - mine);
          mine += add;
          got += add;
          onProgress(got / total);
        }
      } catch (e) {
        if (opts.signal?.aborted) throw e;
      }
      got += dataFileSize(f) - mine;
      onProgress(got / total);
    }),
  );
}

/** Are all of a site's files already in the service worker's cache (a previous visit)? */
async function siteCached(worldId: WorldId, siteId: string): Promise<boolean> {
  if (!('caches' in window)) return false;
  try {
    for (const f of siteFiles(worldId, siteId)) if (!(await caches.match(dataUrl(`${BASE}${f}`)))) return false;
    return true;
  } catch {
    return false;
  }
}

type Connection = { saveData?: boolean; type?: string; effectiveType?: string };

/** Not on mobile data, data saver or a 2G link (where the browser tells; unknown counts as fine). */
function cheapConnection(): boolean {
  const c = (navigator as Navigator & { connection?: Connection }).connection;
  return !(c?.saveData || c?.type === 'cellular' || /2g/.test(c?.effectiveType ?? ''));
}

/**
 * After the current site has loaded: the other sites one by one, quietly, so a later
 * switch starts from the cache. onState(world, site, fraction) drives the small bars on
 * their buttons (0 = queued, 1 = ready; cached ones are never reported). Waits for the service
 * worker first (on a first visit it installs after the load), so the files are kept for
 * good rather than for the HTTP cache's 10 minutes.
 */
export async function prefetchInBackground(queue: [WorldId, string][], onState: (w: WorldId, site: string, f: number) => void, signal: AbortSignal): Promise<void> {
  const todo: [WorldId, string][] = [];
  for (const [w, s] of queue) if (!(await siteCached(w, s))) todo.push([w, s]);
  // On mobile data nothing is marked or downloaded: a switch then loads as before.
  if (!todo.length || !cheapConnection()) return;
  for (const [w, s] of todo) onState(w, s, 0);
  // Let the game's own late downloads (detail orthophoto, Milky Way) go first.
  await new Promise((r) => setTimeout(r, 4000));
  if ('serviceWorker' in navigator && import.meta.env.PROD && !navigator.serviceWorker.controller) {
    await new Promise<void>((r) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true });
      setTimeout(r, 30000);
    });
  }
  for (const [w, s] of todo) {
    if (signal.aborted) return;
    try {
      await prefetchSite(w, s, (f) => onState(w, s, f), { signal, priority: 'low' });
      onState(w, s, 1);
    } catch {
      return; // aborted: a switch is under way
    }
  }
}
