import { dataFileSize, dataUrl } from '../version';
import { WORLDS, type WorldId } from '../world';

const BASE = import.meta.env.BASE_URL;

/**
 * Before a world or landing-site switch reloads the page: download the big files of the
 * new site under the URLs the next page will ask for (the HTTP cache and the service
 * worker keep them), so the progress shows here with a real percentage (sizes known from
 * the build) and the new page starts from the cache. A failed file only counts as done.
 */
export async function prefetchSite(worldId: WorldId, siteId: string | undefined, onProgress: (f: number) => void): Promise<void> {
  const w = WORLDS[worldId];
  const dir = (w.sites.find((s) => s.id === siteId) ?? w.sites[0]).dataDir;
  const names = ['terrain.json', 'heightmap.bin', 'ortho.webp', 'shadow.png', 'far_shadow.png', 'far_height.png', 'far_albedo.webp'].map((f) => dir + f);
  names.push(`${w.commonDir}rocks.webp`, ...(worldId === 'mars' ? ['models/perseverance.glb', 'models/ingenuity.glb'] : ['models/lm.glb']));
  const files = [...new Set(names)].filter((f) => dataFileSize(f) > 0);
  const total = files.reduce((s, f) => s + dataFileSize(f), 0);
  let got = 0;
  onProgress(0);
  await Promise.all(
    files.map(async (f) => {
      let mine = 0;
      try {
        const r = await fetch(dataUrl(`${BASE}${f}`));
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
      } catch {
        /* counted as done below */
      }
      got += dataFileSize(f) - mine;
      onProgress(got / total);
    }),
  );
}
