import { DISK_R, GORE_LEN, GORES, VENT_R } from '../landing/canopySize';

/**
 * Perseverance's parachute as it lies in Jezero (Ingenuity's photographs of 19 April 2022,
 * PIA25217-25219): collapsed into a long flat strip, crumpled all over and dusted pink, partly
 * weighed down by sand, its loose folds and hems lifting in the wind.
 *
 * It lies gathered: two or three layers in small folds, which the mesh does not carry. A link is
 * therefore as long as the gathered cloth between its ends (with a little to spare), never longer
 * than the real cloth, and the points weigh as many layers as lie there - fewest along the hem.
 *
 * The cloth is a mass-spring sheet (position-based dynamics) of real weight in Martian air:
 *  - nylon and Technora with its tapes and seams, ~110 g/m2, g 3.71: 0.41 Pa to lift it; air
 *    of 0.020 kg/m3 has a dynamic pressure of 0.25 Pa at 5 m/s, 4 Pa at 20 m/s - in a breeze
 *    only the crests and hems stir, in a storm the free cloth streams;
 *  - the flow along the cloth is laminar: with the kinematic viscosity of that air
 *    (6.5e-4 m2/s, fifty times the Earth's) the Reynolds number over the 10 m of the heap
 *    is ~1e5, below transition. So the speed at each height follows the laminar boundary
 *    layer grown from the upwind hem, thickness 5 sqrt(nu x / U) (Blasius; the profile is
 *    von Karman's quarter sine), 10-20 cm deep: what lies flat is in slack air, what rises
 *    out of it feels the wind;
 *  - pressure: thin-aerofoil normal force on each face from the relative velocity (hence
 *    also the damping), and the suction of attached flow over a wave, Cp = -2 k h, which
 *    lifts the crests - the instability that makes a flag ripple; skin friction by Blasius,
 *    0.664 / sqrt(Re_x).
 */
const G = 3.71, RHO = 0.02, NU = 6.5e-4, FABRIC = 0.11;
/** Pleats: wavenumber of the ripples the wind feeds, 1/m. */
const WAVE_K = 3.2;
/** Loose cloth between two points of the gathered strip, share of their distance. */
const SLACK = 0.07;
const SUB = 1 / 90;
export const CELL = 0.3;
/** Share of a link's shortening undone per pass: thin cloth buckles almost freely. */
const BUCKLE = 0.0016;

/** What the simulation is given (it runs in a worker: plain numbers only). */
export interface ClothInit {
  /** Ground heights relative to the centre, m: grid x grid samples CELL apart. */
  ground: Float32Array;
  grid: number;
  /** Long axis of the heap, radians from +x toward +z. */
  axis: number;
  secs: number;
  rings: number;
}

/** Sectors and rings of the mesh at a detail 0..1. */
export const clothSize = (detail: number) => (detail > 0.5 ? { secs: GORES * 2, rings: 28 } : { secs: GORES, rings: 16 });

export class ClothSim {
  readonly n: number;
  readonly rings: number;
  readonly secs: number;
  readonly p: Float32Array;
  private prev: Float32Array;
  private f: Float32Array;
  /** Inverse weight 0 = held by sand. */
  private free: Float32Array;
  private rest: Float32Array;
  /** How high each point lies when at rest: the cloth folded under it, a few layers. */
  private lie: Float32Array;
  private links: Uint32Array;
  /** Resistance of each link to being shortened (cloth buckles: little). */
  private stiff: Float32Array;
  private tris: Uint32Array;
  /** Weight of each point, kg. */
  private mass: Float32Array;
  private smooth: Float32Array;
  private raw: Float32Array;
  private grid: Float32Array;
  private gn: number;
  private acc = 0;

  constructor(init: ClothInit) {
    const { axis } = init;
    this.grid = init.ground;
    this.gn = init.grid;
    this.secs = init.secs;
    this.rings = init.rings;
    const R = this.rings, S = this.secs;
    this.n = R * S;
    const N = this.n;
    this.p = new Float32Array(N * 3);
    this.prev = new Float32Array(N * 3);
    this.f = new Float32Array(N * 3);
    this.free = new Float32Array(N).fill(1);
    this.smooth = new Float32Array(N);
    this.raw = new Float32Array(N * 3);
    this.lie = new Float32Array(N);
    // True lengths: a flat disk, and a band as long round as the disk's edge.
    const len = (i: number) => VENT_R + ((GORE_LEN - VENT_R) * i) / (R - 1);
    const links: number[] = [], rest: number[] = [], stiff: number[] = [];
    const id = (i: number, k: number) => i * S + ((k + S) % S);
    const link = (a: number, b: number, l: number, s: number) => {
      links.push(a, b);
      rest.push(l);
      stiff.push(s);
    };
    const dl = (GORE_LEN - VENT_R) / (R - 1);
    for (let i = 0; i < R; i++) {
      const w = (2 * Math.PI * Math.min(len(i), DISK_R)) / S;
      const w1 = (2 * Math.PI * Math.min(len(Math.min(i + 1, R - 1)), DISK_R)) / S;
      for (let k = 0; k < S; k++) {
        link(id(i, k), id(i, k + 1), w, BUCKLE);
        if (i > 0) link(id(i - 1, k), id(i, k), dl, BUCKLE);
        if (i < R - 1) {
          const d = Math.hypot(dl, (w + w1) / 2);
          link(id(i, k), id(i + 1, k + 1), d, BUCKLE * 0.5);
          link(id(i, k + 1), id(i + 1, k), d, BUCKLE * 0.5);
        }
        // Bending: seams and doubled hems keep the folds from collapsing to nothing.
        if (i > 1) link(id(i - 2, k), id(i, k), dl * 2, -0.005);
        link(id(i, k), id(i, k + 2), w * 2, -0.005);
      }
    }
    this.links = new Uint32Array(links);
    this.stiff = new Float32Array(stiff);

    // As it came down: drawn out along the axis, gathered across it into uneven pleats.
    const ca = Math.cos(axis), sa = Math.sin(axis);
    const wave = (x: number, s: number) => Math.sin(x * 1.0 + s) + 0.6 * Math.sin(x * 2.3 + s * 2.7) + 0.35 * Math.sin(x * 4.9 + s * 5.1);
    for (let i = 0; i < R; i++) {
      const r = Math.min(len(i), DISK_R) + Math.max(0, len(i) - DISK_R) * 0.55;
      for (let k = 0; k < S; k++) {
        const a = (k / S) * Math.PI * 2;
        // (Its outline is torn about by the last gusts: bays and tongues, no oval.)
        const t = r / DISK_R, edge = 1 + t * t * (0.1 * Math.sin(a * 2 + 1.1) + 0.09 * Math.sin(a * 5 + 2.3) + 0.06 * Math.sin(a * 9 + 0.4) + 0.035 * Math.sin(a * 17 + 1.9));
        let u = Math.cos(a) * r * edge, v = Math.sin(a) * r * edge;
        const pleat = Math.abs(wave(v * 1.9 + 0.12 * u, 1.3 + 0.25 * Math.sin(u * 0.6))) * 0.5;
        u = u * 0.84 + 0.3 * wave(v * 0.8, 4.0);
        v = v * 0.37 + 0.75 * Math.sin(u * 0.33 + 0.8) + 0.1 * wave(u * 0.9, 2.0);
        // Rumpled layers under it, in low ridges along the pleats; the hem lies on the sand.
        const rid = Math.max(0, wave(v * 2.1 + 0.3 * u, 7.1) * 0.6 + wave(u * 1.3 - v * 0.7, 2.6) * 0.45);
        this.lie[id(i, k)] = 0.035 + 0.15 * Math.min(1.5, rid) * Math.min(1, 1.25 - Math.min(1.1, t));
        const q = id(i, k) * 3;
        this.p[q] = u * ca - v * sa;
        this.p[q + 2] = u * sa + v * ca;
        this.p[q + 1] = this.floor(this.p[q], this.p[q + 2]) + this.lie[id(i, k)] + 0.3 * pleat;
      }
    }
    this.prev.set(this.p);
    const P = this.p;
    for (let e = 0; e < rest.length; e++) {
      const a = links[e * 2] * 3, b = links[e * 2 + 1] * 3;
      rest[e] = Math.min(rest[e], Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]) * (1 + SLACK) + 0.01);
    }
    this.rest = new Float32Array(rest);

    const tri: number[] = [];
    for (let i = 0; i < R - 1; i++) for (let k = 0; k < S; k++) tri.push(id(i, k), id(i, k + 1), id(i + 1, k), id(i, k + 1), id(i + 1, k + 1), id(i + 1, k));
    this.tris = new Uint32Array(tri);
    this.mass = new Float32Array(N);
    for (let e = 0; e < tri.length; e += 3) {
      const a = tri[e] * 3, b = tri[e + 1] * 3, c = tri[e + 2] * 3;
      const A = Math.hypot((P[b + 1] - P[a + 1]) * (P[c + 2] - P[a + 2]) - (P[b + 2] - P[a + 2]) * (P[c + 1] - P[a + 1]), (P[b + 2] - P[a + 2]) * (P[c] - P[a]) - (P[b] - P[a]) * (P[c + 2] - P[a + 2]), (P[b] - P[a]) * (P[c + 1] - P[a + 1]) - (P[b + 1] - P[a + 1]) * (P[c] - P[a])) / 2;
      for (let k = 0; k < 3; k++) {
        const q = tri[e + k], in5 = Math.min(1, (R - 1 - Math.floor(q / S)) / 5);
        this.mass[q] += (FABRIC * (1.1 + 1.3 * in5) * A) / 3;
      }
    }

    // Settle under gravity in still air, then the drifted sand holds what it covers.
    for (let i = 0; i < 260; i++) this.step(0, 0);
    for (let i = 0; i < R; i++)
      for (let k = 0; k < S; k++) {
        const q = id(i, k), x = this.p[q * 3], z = this.p[q * 3 + 2];
        const patch = Math.sin(x * 0.9 + 1.7) * Math.sin(z * 1.1 + 0.4) + 0.5 * Math.sin(x * 2.1 - z * 1.7);
        if (patch > 0.5 && this.p[q * 3 + 1] - this.floor(x, z) < this.lie[q] + 0.02) this.free[q] = 0;
      }

  }

  private floor(x: number, z: number): number {
    const n = this.gn, h = ((n - 1) * CELL) / 2;
    const gx = Math.min(n - 1.001, Math.max(0, (x + h) / CELL)), gz = Math.min(n - 1.001, Math.max(0, (z + h) / CELL));
    const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j, g = this.grid, o = j * n + i;
    return (g[o] * (1 - u) + g[o + 1] * u) * (1 - v) + (g[o + n] * (1 - u) + g[o + n + 1] * u) * v;
  }

  /** Air loads on every face for the free wind (wx, wz) (m/s, at ~1.5 m). */
  private airLoads(wx: number, wz: number): void {
    const { p, prev, f, tris, n, smooth } = this, S = this.secs, R = this.rings;
    const U = Math.hypot(wx, wz);
    if (U < 0.05) return;
    const dx = wx / U, dz = wz / U;
    // Mean height of the cloth round each point (for the wave suction).
    for (let i = 0; i < R; i++)
      for (let k = 0; k < S; k++) {
        const i0 = Math.max(0, i - 2), i1 = Math.min(R - 1, i + 2), k0 = (k + S - 2) % S, k1 = (k + 2) % S;
        smooth[i * S + k] = (p[(i0 * S + k) * 3 + 1] + p[(i1 * S + k) * 3 + 1] + p[(i * S + k0) * 3 + 1] + p[(i * S + k1) * 3 + 1]) / 4;
      }
    // Where the upwind hem is.
    let up = 0;
    for (let q = 0; q < n; q++) up = Math.min(up, p[q * 3] * dx + p[q * 3 + 2] * dz);
    for (let e = 0; e < tris.length; e += 3) {
      const a = tris[e] * 3, b = tris[e + 1] * 3, c = tris[e + 2] * 3;
      const x = (p[a] + p[b] + p[c]) / 3, y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
      const above = Math.max(0, y - this.floor(x, z));
      const fetch = Math.max(0.2, x * dx + z * dz - up);
      const delta = 5 * Math.sqrt((NU * fetch) / U);
      const ul = U * (above >= delta ? 1 : Math.sin((Math.PI / 2) * (above / delta)));
      // Relative velocity: air minus cloth.
      const rx = dx * ul - (p[a] - prev[a] + p[b] - prev[b] + p[c] - prev[c]) / (3 * SUB);
      const ry = -(p[a + 1] - prev[a + 1] + p[b + 1] - prev[b + 1] + p[c + 1] - prev[c + 1]) / (3 * SUB);
      const rz = dz * ul - (p[a + 2] - prev[a + 2] + p[b + 2] - prev[b + 2] + p[c + 2] - prev[c + 2]) / (3 * SUB);
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-7) continue;
      const A = nl / 2;
      nx /= nl; ny /= nl; nz /= nl;
      const v = Math.hypot(rx, ry, rz) + 1e-4, vn = rx * nx + ry * ny + rz * nz, s = Math.abs(vn) / v;
      // Normal force: 2 pi sin(alpha) while attached, levelling off at 2 broadside.
      // (Reduced: what lies downwind is in the shelter of the folds before it.)
      const pn = 0.35 * RHO * v * vn * ((2 * Math.PI) / (1 + (Math.PI - 1) * s));
      // Suction over the crests, pressure in the hollows (attached flow over a wave).
      const hm = (smooth[a / 3] + smooth[b / 3] + smooth[c / 3]) / 3;
      // (Cp = -2 k h for a low wave, never beyond -1: over a steep one the flow separates.)
      const ps = 0.5 * RHO * ul * ul * Math.max(-0.4, Math.min(1, 2 * WAVE_K * (y - hm))) * Math.sign(ny || 1);
      const cf = (0.664 / Math.sqrt((U * fetch) / NU)) * 0.5 * RHO * v;
      const k = A / 3, fx = k * ((pn + ps) * nx + cf * rx), fy = k * ((pn + ps) * ny + cf * ry), fz = k * ((pn + ps) * nz + cf * rz);
      f[a] += fx; f[a + 1] += fy; f[a + 2] += fz;
      f[b] += fx; f[b + 1] += fy; f[b + 2] += fz;
      f[c] += fx; f[c + 1] += fy; f[c + 2] += fz;
    }
  }

  step(wx: number, wz: number): void {
    const { p, prev, f, free, links, rest, stiff, n, mass } = this;
    f.fill(0);
    this.airLoads(wx, wz);
    const dt2 = SUB * SUB;
    for (let q = 0; q < n; q++) {
      const o = q * 3;
      if (free[q] === 0) {
        prev[o] = p[o]; prev[o + 1] = p[o + 1]; prev[o + 2] = p[o + 2];
        continue;
      }
      for (let c = 0; c < 3; c++) {
        // (A step never moves the cloth farther than a tenth of a link: always stable.)
        const d = Math.max(-0.08, Math.min(0.08, (p[o + c] - prev[o + c]) * 0.996 + (f[o + c] / mass[q] - (c === 1 ? G : 0)) * dt2));
        prev[o + c] = p[o + c];
        p[o + c] += d;
      }
    }
    for (let it = 0; it < 4; it++) {
      for (let e = 0; e < rest.length; e++) {
        const a = links[e * 2], b = links[e * 2 + 1], wa = free[a], wb = free[b], ws = wa + wb;
        if (ws === 0) continue;
        const i = a * 3, j = b * 3;
        const x = p[j] - p[i], y = p[j + 1] - p[i + 1], z = p[j + 2] - p[i + 2];
        const l = Math.sqrt(x * x + y * y + z * z) + 1e-9;
        const k = ((l - rest[e]) / l / ws) * (l > rest[e] ? 0.9 : Math.abs(stiff[e]));
        // (Negative: a link that only resists bending, it does not pull.)
        if (l > rest[e] && stiff[e] < 0) continue;
        p[i] += x * k * wa; p[i + 1] += y * k * wa; p[i + 2] += z * k * wa;
        p[j] -= x * k * wb; p[j + 1] -= y * k * wb; p[j + 2] -= z * k * wb;
      }
      for (let q = 0; q < n; q++) {
        const o = q * 3, fl = this.floor(p[o], p[o + 2]) + this.lie[q];
        if (p[o + 1] < fl) {
          p[o + 1] = fl;
          // Dusty nylon on sand: it does not slide on its own weight.
          p[o] += (prev[o] - p[o]) * 0.7;
          p[o + 2] += (prev[o + 2] - p[o + 2]) * 0.7;
        }
      }
    }
  }

  /** On by dt seconds; wheels: x, z pairs (relative to the centre) of what stands on the cloth. */
  advance(dt: number, wx: number, wz: number, wheels: number[]): void {
    this.acc = Math.min(this.acc + dt, 4 * SUB);
    while (this.acc >= SUB) {
      this.acc -= SUB;
      this.step(wx, wz);
      for (let w = 0; w < wheels.length; w += 2)
        for (let q = 0; q < this.n; q++) {
          const o = q * 3, d = Math.hypot(this.p[o] - wheels[w], this.p[o + 2] - wheels[w + 1]);
          if (d < 0.75) this.p[o + 1] = this.prev[o + 1] = Math.min(this.p[o + 1], this.floor(this.p[o], this.p[o + 2]) + 0.02 + 0.4 * Math.max(0, d - 0.4));
        }
    }
  }

  /** Vertex normals (area-weighted, not unit: the shader normalises), evened out with the neighbours': soft folds, no facets. */
  normals(out: Float32Array): void {
    const { p, tris: tr, raw } = this, S = this.secs, R = this.rings;
    raw.fill(0);
    for (let e = 0; e < tr.length; e += 3) {
      const a = tr[e] * 3, b = tr[e + 1] * 3, c = tr[e + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (let k = 0; k < 3; k++) {
        const o = k === 0 ? a : k === 1 ? b : c;
        raw[o] += x; raw[o + 1] += y; raw[o + 2] += z;
      }
    }
    for (let i = 0; i < R; i++) {
      const up = Math.max(0, i - 1) * S, at = i * S, dn = Math.min(R - 1, i + 1) * S;
      for (let k = 0; k < S; k++) {
        const l = at + ((k + S - 1) % S), r = at + ((k + 1) % S), q = at + k;
        for (let c = 0; c < 3; c++) out[q * 3 + c] = 2 * raw[q * 3 + c] + raw[(up + k) * 3 + c] + raw[(dn + k) * 3 + c] + raw[l * 3 + c] + raw[r * 3 + c];
      }
    }
  }
}
