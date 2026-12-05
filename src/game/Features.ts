import * as THREE from 'three';
import type { TerrainData } from '../terrain/TerrainData';
import { t } from '../i18n';

/**
 * Named relief around the landing sites, labelled in the 3D view (key L): the name over
 * the summit, crater or rille, its distance, faded by range and hidden behind the ground.
 *
 * Positions:
 *  - IAU-named features from the Gazetteer of Planetary Nomenclature (Mons Hadley,
 *    Mons Hadley Delta, Mons Vitruvius; Rima Hadley as in the list of lunar relief
 *    features, ru.wikipedia);
 *  - the crews' crater names (Elbow, St. George, Spur; Steno, Nansen, Lara, Shorty,
 *    Camelot, Van Serg) at the surveyed station positions of the site data;
 *  - the Taurus-Littrow massifs, which have no single IAU point: the summit found by
 *    climbing the height field from the station at their foot.
 */
interface Def {
  key: string;
  kind: 'mount' | 'crater' | 'rille';
  /** IAU coordinates (deg), or a station of the site data, optionally climbed to a summit. */
  lat?: number;
  lon?: number;
  site?: string;
  climb?: boolean;
}

const DEFS: Record<string, Def[]> = {
  apollo15: [
    { key: 'fMonsHadley', kind: 'mount', lat: 26.69, lon: 4.12 },
    { key: 'fHadleyDelta', kind: 'mount', lat: 25.72, lon: 3.83 },
    { key: 'fRimaHadley', kind: 'rille', site: 'rille' },
    { key: 'fElbow', kind: 'crater', site: 'elbow' },
    { key: 'fStGeorge', kind: 'crater', site: 'stgeorge' },
    { key: 'fSpur', kind: 'crater', site: 'spur' },
  ],
  apollo17: [
    { key: 'fNorthMassif', kind: 'mount', site: 'st6', climb: true },
    { key: 'fSouthMassif', kind: 'mount', site: 'st2', climb: true },
    { key: 'fSculptured', kind: 'mount', site: 'st8', climb: true },
    { key: 'fVitruvius', kind: 'mount', lat: 19.36, lon: 30.8 },
    { key: 'fSteno', kind: 'crater', site: 'st1' },
    { key: 'fNansen', kind: 'crater', site: 'st2' },
    { key: 'fLara', kind: 'crater', site: 'st3' },
    { key: 'fShorty', kind: 'crater', site: 'st4' },
    { key: 'fCamelot', kind: 'crater', site: 'st5' },
    { key: 'fVanSerg', kind: 'crater', site: 'st9' },
  ],
};

interface Label {
  key: string;
  kind: Def['kind'];
  p: THREE.Vector3;
  el: HTMLDivElement;
  visible: number;
}

export class FeatureLabels {
  private labels: Label[] = [];
  private root = document.createElement('div');
  enabled = true;
  private tick = 0;
  private tmp = new THREE.Vector3();

  constructor(private terrain: TerrainData, siteId: string, radius: number) {
    this.root.id = 'feature-labels';
    document.getElementById('app')?.appendChild(this.root);
    const m = terrain.meta;
    const sites = (m.sites ?? {}) as Record<string, { x: number; z: number }>;
    const half = terrain.far ? terrain.far.half - 500 : Math.min(terrain.halfX, terrain.halfZ);
    for (const d of DEFS[siteId] ?? []) {
      let x: number, z: number;
      if (d.site) {
        const s = sites[d.site];
        if (!s) continue;
        x = s.x;
        z = s.z;
      } else {
        // Inverse of the HUD's coordinates (equirectangular about the site centre).
        z = -((d.lat! - m.centerLat) * Math.PI / 180) * radius;
        x = ((d.lon! - m.centerLon) * Math.PI / 180) * radius * Math.cos((d.lat! * Math.PI) / 180);
      }
      if (Math.abs(x) > half || Math.abs(z) > half) continue;
      if (d.climb || d.kind === 'mount') [x, z] = this.summit(x, z, d.climb ? 7000 : 2500);
      const el = document.createElement('div');
      el.className = `feat feat-${d.kind}`;
      this.root.appendChild(el);
      this.labels.push({ key: d.key, kind: d.kind, p: new THREE.Vector3(x, terrain.height(x, z), z), el, visible: 0 });
    }
  }

  /** Climb the height field from (x, z) to the nearest summit (steps of 150 m, then finer). */
  private summit(x: number, z: number, maxDist: number): [number, number] {
    const t = this.terrain, x0 = x, z0 = z;
    for (const step of [150, 50]) {
      for (let k = 0; k < 200; k++) {
        let bx = x, bz = z, bh = t.height(x, z);
        for (let a = 0; a < 16; a++) {
          const nx = x + Math.cos((a / 16) * Math.PI * 2) * step, nz = z + Math.sin((a / 16) * Math.PI * 2) * step;
          if (Math.hypot(nx - x0, nz - z0) > maxDist) continue;
          const h = t.height(nx, nz);
          if (h > bh) { bh = h; bx = nx; bz = nz; }
        }
        if (bx === x && bz === z) break;
        x = bx;
        z = bz;
      }
    }
    return [x, z];
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.root.style.display = on && this.shown ? '' : 'none';
  }

  private shown = true;
  /** Hidden for a moment (the landing film, a debug view) without changing the setting. */
  setVisibleNow(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.root.style.display = on && this.enabled ? '' : 'none';
  }

  /** Project the labels; the line of sight is tested against the ground a few times a second. */
  update(camera: THREE.PerspectiveCamera, w: number, h: number, curvR: number, dt: number): void {
    if (!this.enabled) return;
    this.tick += dt;
    const test = this.tick > 0.25;
    if (test) this.tick = 0;
    const c = camera.position;
    for (const l of this.labels) {
      const d = Math.hypot(l.p.x - c.x, l.p.z - c.z);
      // Craters only near by (their names mean nothing from 10 km); mountains far.
      const maxD = l.kind === 'mount' ? 40000 : 3500;
      let want = d < maxD && d > (l.kind === 'mount' ? 1500 : 40) ? 1 : 0;
      // The ground drops away with the curvature (d^2 / 2R), as in the terrain shader.
      const lift = l.kind === 'mount' ? 60 : 4;
      this.tmp.set(l.p.x, l.p.y + lift - (d * d) / (2 * curvR), l.p.z);
      if (want && test) l.el.dataset.occ = this.occluded(c, this.tmp, curvR) ? '1' : '';
      if (l.el.dataset.occ) want = 0;
      this.tmp.project(camera);
      if (this.tmp.z > 1 || Math.abs(this.tmp.x) > 1.1 || Math.abs(this.tmp.y) > 1.1) want = 0;
      l.visible += THREE.MathUtils.clamp(want - l.visible, -dt * 3, dt * 3);
      if (l.visible <= 0.01) {
        if (l.el.style.opacity !== '0') l.el.style.opacity = '0';
        continue;
      }
      const km = d / 1000;
      const text = `${t(l.key)} · ${km < 1 ? `${Math.round(d)} ${t('fM')}` : `${km.toFixed(km < 10 ? 1 : 0)} ${t('fKm')}`}`;
      if (l.el.textContent !== text) l.el.textContent = text;
      l.el.style.opacity = (l.visible * (1 - 0.5 * Math.min(1, d / maxD))).toFixed(2);
      l.el.style.transform = `translate(${((this.tmp.x * 0.5 + 0.5) * w).toFixed(0)}px, ${((-this.tmp.y * 0.5 + 0.5) * h).toFixed(0)}px) translate(-50%, -100%)`;
    }
  }

  /** Is the ground between the eye and the point (with the curvature drop)? */
  private occluded(eye: THREE.Vector3, p: THREE.Vector3, curvR: number): boolean {
    const t = this.terrain;
    const dx = p.x - eye.x, dz = p.z - eye.z, D = Math.hypot(dx, dz);
    const n = Math.min(60, Math.max(8, Math.ceil(D / 300)));
    for (let i = 1; i < n; i++) {
      const f = i / n, x = eye.x + dx * f, z = eye.z + dz * f, dd = D * f;
      const ray = eye.y + (p.y - eye.y) * f;
      if (t.height(x, z) - (dd * dd) / (2 * curvR) > ray + 2) return true;
    }
    return false;
  }

  dispose(): void {
    this.root.remove();
  }
}
