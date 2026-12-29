import * as THREE from 'three';
import type { Ground } from './ground';
import type { Mission } from './mission';
import { noise2 } from './noise';
import { CAVES, caveDist, floorAt, LINES, riverD, rockD, topAt } from './riverplan';
import type { Rockfall } from './rockfall';
import { shared } from './shaders';
import type { Block, Stones } from './stones';
import { sun } from './sun';
import { T } from './texts';
import { furrow, lid, probe, rubble, scrap } from './voicemodel';
import type { Walker } from './walker';

/**
 * "The voice from under the clouds": a weak signal where every station has long been dead. Bearings from three
 * heights, the track of a lost probe over the plateau, the maze beneath it by ear, a choice, and the way back
 * by night. The probe, its records and what feeds it (heat flowing through the rock) are invented.
 */
type Key = Parameters<typeof T>[0];
type Stage = 'bear' | 'trail' | 'way' | 'find' | 'choose' | 'back' | 'stay';
type End = 'take' | 'leave' | 'stay';
type P2 = [number, number];

/** Heights to listen from: clear of rock toward the source, and not all in one line with it. */
const HEIGHTS: P2[] = [[-22, -50], [-92, -8], [-76, -103]];
const CLOTH: P2 = [-108, -101], LID: P2 = [-127, -114], HOLE: P2 = [-164, -126.5];
const TRACK: P2[] = [[-131, -116.5], [-138, -119], [-146, -121.5], [-153, -122.6], [-159.5, -124.8]];
const PROBE: P2 = [-165.3, -125.7], MOUTH: P2 = [-138, -78], SEND: P2 = [-92, -8];
const FINDS = [
  { id: 'cloth', x: CLOTH[0], z: CLOTH[1], r: 5 },
  { id: 'lid', x: LID[0], z: LID[1], r: 4.5 },
  { id: 'track', x: -141, z: -120, r: 5 },
  { id: 'hole', x: HOLE[0], z: HOLE[1], r: 6 },
] as const;
/** Heat gained per second: standing, at a walk, and by the lamp. */
const IDLE = 1 / 3000, WALK = 1 / 3800, LAMP = 1 / 2800;
/** The probe's clock, s. */
const BEAT = 1.7;
/** Seconds without anything new before the arrow helps out. */
const LOST = 110;
/** Mbit of the record, whole and in part, and sent per second. */
const FULL = 60, PART = 22, RATE = 2.5;
/** Seconds beside the probe, and to hold a bearing. */
const LISTEN = 21, HOLD = 2.4;
const MAP = { x0: -205, z0: -172, size: 240 };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The passages of the maze as a net, with the way along them to a place. */
class Net {
  readonly dots = LINES.filter((_, n) => CAVES[n].kind === 3).flat();
  private links = this.dots.map((a) => this.dots.flatMap((b, j) => (b !== a && Math.hypot(a.x - b.x, a.z - b.z) < 1.7 ? [j] : [])));
  nearest(x: number, z: number): { i: number; d: number } {
    let i = 0, d = 1e9;
    this.dots.forEach((p, k) => {
      const e = Math.hypot(p.x - x, p.z - z);
      if (e < d) { d = e; i = k; }
    });
    return { i, d };
  }
  /** Metres from every dot to the one nearest x, z. */
  field([x, z]: P2): Float32Array {
    const f = new Float32Array(this.dots.length).fill(1e9), todo = [this.nearest(x, z).i];
    f[todo[0]] = 0;
    for (let i = todo.shift(); i !== undefined; i = todo.shift())
      for (const j of this.links[i]) {
        const d = f[i] + Math.hypot(this.dots[i].x - this.dots[j].x, this.dots[i].z - this.dots[j].z);
        if (d < f[j] - 1e-3) {
          f[j] = d;
          todo.push(j);
        }
      }
    return f;
  }
  /** A place `ahead` metres on, down a field. */
  on(f: Float32Array, i: number, ahead: number): { x: number; z: number } {
    const goal = Math.max(0, f[i] - ahead);
    while (f[i] > goal) {
      const j = this.links[i].reduce((a, b) => (f[b] < f[a] ? b : a), i);
      if (j === i) break;
      i = j;
    }
    return { x: this.dots[i].x, z: this.dots[i].z };
  }
}

export class Voice {
  state: 'off' | 'run' | 'dying' | 'over' = 'off';
  stage: Stage = 'bear';
  heat = 0;
  got = 0;
  sent = 0;
  /** Seconds since anything new was found. */
  idle = 0;
  readonly group = new THREE.Group();
  /** What the hull must walk around. */
  readonly posts: Block[] = [];
  readonly bearings: { x: number; z: number; yaw: number }[] = [];
  /** How well it is heard now, 0..1. */
  level = 0;
  /** Where it is heard from. */
  toward = { x: HOLE[0], z: HOLE[1] };
  private hold = 0;
  private heights = new Set<number>();
  private finds = new Set<string>();
  private listened = 0;
  private told = false;
  private end: End | null = null;
  private fade = 0;
  private crashed = false;
  private beat = 0;
  private flash = 0;
  private look = 0;
  private redraw = 0;
  private nextFall = 6;
  private hint = 0;
  /** The hour of the plain walk, given back afterwards. */
  private phase = 0;
  private net = new Net();
  private inward = this.net.field(PROBE);
  private outward = this.net.field(MOUTH);
  private built: ReturnType<typeof probe> | null = null;
  private relief: ImageData | null = null;
  private v = new THREE.Vector3();
  private el = (id: string) => document.getElementById(id)!;

  constructor(
    private walker: Walker, private ground: Ground, private stones: Stones, private falls: Rockfall, private mission: Mission,
    private say: (text: string, seconds: number) => void, private lamp: () => boolean,
    private ping: (strength: number, dx: number, dz: number, second: boolean) => void,
  ) {
    // (Until it has been played through to every end: only with ?voice in the address.)
    if (new URLSearchParams(location.search).has('voice')) mission.other = { label: T('voiceTitle'), open: () => this.intro() };
    mission.leave = () => this.quit();
    mission.intro();
    for (const id of ['take', 'leave', 'stay'] as const) this.el(id).addEventListener('click', () => this.choose(id));
    for (const [id, k] of [['choice-title', 'voiceChoice'], ['choice-text', 'voiceChoiceText'], ['take', 'voiceTake'], ['leave', 'voiceLeave'], ['stay', 'voiceStay'], ['sig-name', 'voiceSignal']] as const) this.el(id).textContent = T(k);
  }

  private panel(title: Key, text: Key, go: Key): void {
    const n = endings().length;
    this.mission.panel(T(title), `${T(text)}${n ? ` ${T('voiceEnds')} ${n} ${T('of')} 3.` : ''}`, T(go), () => this.start(), { label: T('storyTitle'), open: () => this.mission.intro() });
  }
  private intro(): void {
    this.panel('voiceTitle', 'voiceText', 'go');
  }

  start(): void {
    this.mission.stroll(); // (which ends whatever was under way, this story too)
    this.phase = sun.phase;
    this.walker.place(3.6, 5.2, Math.PI + 0.5);
    Object.assign(this, { state: 'run', stage: 'bear', heat: 0, got: 0, sent: 0, idle: 0, hold: 0, listened: 0, told: false, end: null, fade: 0, crashed: false, hint: 20, nextFall: 6 });
    this.bearings.length = 0;
    this.heights.clear();
    this.finds.clear();
    if (this.built) this.built.core.visible = true;
    sun.phase = 0.5; // (late in the day: it will be night on the way back)
    document.body.classList.add('mission', 'voice');
    this.say(T('voice1'), 13);
  }
  /** Back to the plain walk or the other mission. */
  quit(): void {
    if (this.state === 'off') return;
    this.state = 'off';
    sun.phase = this.phase;
    shared.uArc.value.w = 0;
    this.group.visible = false;
    document.body.classList.remove('voice');
    this.el('choice').classList.remove('on');
  }

  /** The machine obeys the player. */
  get alive(): boolean {
    return this.state === 'off' || (this.state === 'run' && this.stage !== 'choose' && this.stage !== 'stay');
  }
  /** In the maze or its trench: the nearest dot of the net. */
  private under(): { i: number; d: number } | null {
    const p = this.walker.pos;
    if (caveDist(p.x, p.z) > 1.5 || p.y > floorAt(p.x, p.z) + 3) return null;
    const n = this.net.nearest(p.x, p.z);
    return n.d < 6 ? n : null;
  }
  private far(x: number, z: number): number {
    return Math.hypot(x - this.walker.pos.x, z - this.walker.pos.z);
  }

  /** Where to go, as far as the arrow may tell. */
  get target(): { x: number; z: number; r: number; name: string } | null {
    if (this.state !== 'run') return null;
    if (this.stage === 'bear') {
      const k = HEIGHTS.findIndex((_, i) => !this.heights.has(i));
      return k < 0 ? null : { x: HEIGHTS[k][0], z: HEIGHTS[k][1], r: 8, name: T('voiceHeight') };
    }
    const u = this.under(), mouth = { x: MOUTH[0], z: MOUTH[1], r: 3, name: T('voiceMouth') };
    if (this.stage === 'back') {
      if (this.sent >= this.got) return null;
      if (u && this.outward[u.i] > 6) return { ...this.net.on(this.outward, u.i, 5), r: 1, name: T('voiceOut') };
      return { x: SEND[0], z: SEND[1], r: 8, name: T('voiceHeight') };
    }
    if (this.idle < LOST) return null; // (by ear)
    if (u) return this.told ? null : { ...this.net.on(this.inward, u.i, 5), r: 1, name: T('voiceSource') };
    const f = FINDS.find((q) => !this.finds.has(q.id));
    return this.stage === 'trail' && f ? { x: f.x, z: f.z, r: f.r, name: T('voiceTrace') } : mouth;
  }

  struck(hard: number): void {
    if (this.state !== 'run' || hard < 0.35) return;
    this.heat += 0.05 * hard;
    this.say(T('struck'), 5);
  }
  fell(worst: number, wrecked: boolean): void {
    if (!wrecked) {
      if (this.state === 'run') this.heat += 0.02 * worst;
      this.say(T('tumbled'), 6);
      return;
    }
    this.crashed = true;
    this.state = 'dying';
    this.fade = 0;
    this.el('choice').classList.remove('on');
    this.say(`${T('crash')} ${Math.round(worst * 3.6)} ${T('kmh')}.`, 5);
  }

  /** Things are set down once the rock they lie on is there. */
  private build(): void {
    const floor = (x: number, z: number) => this.ground.height(x, z), h = (x: number, z: number) => Math.max(floor(x, z), this.stones.cap(x, z) ?? -1e9);
    const plug = rubble(h, ...HOLE, 2.3, 150, 0.85, 1), heap = rubble(floor, ...PROBE, 2.1, 90, 0.5, 2, 0.42);
    const p = (this.built = probe());
    p.group.position.set(PROBE[0], floor(...PROBE) + 0.52, PROBE[1]);
    // (Its open bay toward the passage one comes by.)
    p.group.rotation.set(0.12, Math.atan2(5.3, -2.8), 0.42, 'YXZ');
    this.group.add(scrap(h, ...CLOTH, 0.5), lid(h, ...LID), furrow(h, TRACK), plug.mesh, heap.mesh, p.group);
    this.stones.extra.push(...plug.blocks, ...heap.blocks);
    this.stones.refocus();
    this.posts.push({ x: PROBE[0], y: 0, z: PROBE[1], s: 0.95 });
  }

  /** Where the signal comes from, as heard here, and how much of it gets through. */
  private hear(): void {
    const p = this.walker.pos, u = this.under();
    let open = 1, d: number;
    if (u) {
      // Along the passages, not through the rock.
      d = this.inward[u.i];
      this.toward = d < 5 ? { x: PROBE[0], z: PROBE[1] } : this.net.on(this.inward, u.i, 4);
      d *= 0.5;
    } else {
      const below = this.finds.has('hole'), [x, z] = below ? MOUTH : HOLE;
      this.toward = { x, z };
      d = this.far(x, z);
      const y0 = p.y + 0.8, y1 = (below ? this.ground.height(x, z) : topAt(x, z)) + 1.2;
      let over = 0;
      for (let k = 1; k < 28; k++) {
        const t = k / 28, X = p.x + (x - p.x) * t, Z = p.z + (z - p.z) * t, g = this.ground.height(X, Z);
        over = Math.max(over, (rockD(X, Z) < 4.6 && riverD(X, Z) > 0.5 ? Math.max(topAt(X, Z), g) : g) - (y0 + (y1 - y0) * t));
      }
      open = 1 / (1 + 0.5 * over);
    }
    this.level = (0.1 + 0.9 * Math.exp(-((this.off() / 0.42) ** 2))) * (0.35 + 0.65 * open) * (0.45 + 0.55 / (1 + (d / 70) ** 2));
  }
  /** Angle between where it looks and where the signal comes from. */
  private off(): number {
    const p = this.walker.pos;
    return wrap(Math.atan2(this.toward.x - p.x, this.toward.z - p.z) - this.walker.yaw);
  }

  /** ready: the canyon is built. */
  update(dt: number, ready: boolean): void {
    if (this.state === 'off') return;
    if (ready && !this.built) this.build();
    this.group.visible = true;
    if (this.state === 'over') return;
    if ((this.look -= dt) < 0) {
      this.look = 0.12;
      this.hear();
    }
    this.call(dt);
    this.show(dt);
    if (this.state === 'dying') {
      this.fade += dt;
      if (!this.crashed) this.walker.crouch = Math.min(1, this.fade / 3.5);
      if (this.fade > 6) this.finish();
      return;
    }
    if (this.stage === 'choose') return;
    if (this.stage === 'stay') {
      this.walker.crouch = Math.min(1, (this.fade += dt) / 4);
      if (this.fade > 13) this.finish();
      return;
    }
    this.night(dt);
    const w = this.walker, v = Math.hypot(w.vel.x, w.vel.z), still = v < 0.16;
    this.heat += dt * (IDLE + WALK * (Math.min(v, 3) / 0.75) ** 2.2 + (this.lamp() ? LAMP : 0));
    this.idle += dt;
    this.hint -= dt;
    if (w.falling) return;
    if (this.stage === 'bear') this.bear(dt, still);
    if (this.stage === 'bear' || this.stage === 'trail') this.trail();
    const u = this.under();
    if (this.stage === 'way' && u) this.go('find', 'voiceIn', 11);
    if (this.stage === 'back') this.back(dt, still);
    else if (u && this.far(...PROBE) < 3.6) this.listen(dt, still);
    if (this.heat >= 1) {
      this.heat = 1;
      this.state = 'dying';
      this.fade = 0;
      this.el('choice').classList.remove('on');
      this.say(T('dying'), 6);
    }
  }

  private go(stage: Stage, text: Key, seconds: number): void {
    this.stage = stage;
    this.idle = 0;
    this.say(T(text), seconds);
  }

  private night(dt: number): void {
    // Evening draws on faster than its hours; down in the maze nobody sees it grow dark.
    const deep = this.under() !== null && caveDist(this.walker.pos.x, this.walker.pos.z) < 0;
    if (sun.phase < (deep ? 0.8 : 0.655)) sun.phase += dt * (deep ? 0.0025 : 0.00017);
  }

  /** The probe calls; what is heard depends on where one listens. */
  private call(dt: number): void {
    const silent = this.end === 'take', was = this.beat;
    this.flash *= Math.exp(-dt * 5);
    if ((this.beat += dt) > BEAT) {
      this.beat -= BEAT;
      if (!silent) {
        this.flash = 1;
        if (!this.crashed) this.ping(this.level, this.toward.x - this.walker.pos.x, this.toward.z - this.walker.pos.z, false);
      }
    }
    // The walker answers: the two in turn.
    if (this.stage === 'stay' && this.fade > 3 && was < BEAT / 2 && this.beat >= BEAT / 2) this.ping(0.8, 0, 0, true);
    if (!this.built) return;
    const f = silent ? 0 : this.flash;
    (this.built.lamp.material as THREE.MeshBasicMaterial).color.setRGB(0.05 + 0.95 * f, 0.03 + 0.85 * f, 0.02 + 0.7 * f);
    if (this.walker.wrecked) return; // (its own sparks light the place)
    const o = this.built.lamp.getWorldPosition(this.v);
    shared.uArc.value.set(o.x, o.y + 0.05, o.z, this.far(o.x, o.z) < 25 && this.under() ? 0.16 * f : 0);
  }

  private bear(dt: number, still: boolean): void {
    const k = HEIGHTS.findIndex(([x, z], i) => !this.heights.has(i) && this.far(x, z) < 8);
    if (k < 0) {
      this.hold = 0;
      return;
    }
    const e = this.off(), p = this.walker.pos;
    this.hold = still && Math.abs(e) < 0.17 ? this.hold + dt : Math.max(0, this.hold - dt * 2);
    if (this.hint < 0 && this.hold <= 0) {
      this.hint = 14;
      this.say(T('voiceTurn'), 7);
    }
    if (this.hold < HOLD) return;
    this.hold = this.idle = 0;
    this.heights.add(k);
    this.bearings.push({ x: p.x, z: p.z, yaw: this.walker.yaw + e * 0.5 });
    if (this.heights.size === HEIGHTS.length) this.go('trail', 'voiceTrail', 13);
    else this.say(T(this.heights.size === 1 ? 'voiceBear1' : 'voiceBear2'), 9);
  }

  private trail(): void {
    if (this.under()) return;
    for (const q of FINDS) {
      if (this.finds.has(q.id) || this.far(q.x, q.z) > q.r) continue;
      this.finds.add(q.id);
      this.got += 5;
      this.idle = 0;
      if (q.id === 'hole') this.go('way', 'voice_hole', 15);
      else this.say(T(`voice_${q.id}`), 11);
    }
  }

  private listen(dt: number, still: boolean): void {
    if (!this.told) {
      this.told = true;
      this.finds.add('hole');
      this.go('find', 'voiceFound', 9);
    }
    if (!still) return;
    const was = this.listened;
    this.listened += dt;
    (['voiceRec1', 'voiceRec2', 'voiceRec3'] as const).forEach((k, i) => {
      const t = 1.5 + (i * LISTEN) / 3;
      if (was < t && this.listened >= t) this.say(T(k), LISTEN / 3);
    });
    if (this.listened < LISTEN + 1.5) return;
    this.stage = 'choose';
    this.el('choice').classList.add('on');
  }

  choose(end: End): void {
    if (this.state !== 'run' || this.stage !== 'choose') return;
    this.end = end;
    this.fade = 0;
    this.el('choice').classList.remove('on');
    if (end === 'stay') return this.go('stay', 'voiceStayed', 12);
    this.got += end === 'take' ? FULL : PART;
    if (end === 'take') this.built!.core.visible = false;
    this.go('back', end === 'take' ? 'voiceTaken' : 'voiceLeft', 12);
    this.nextFall = 5;
    this.falls.jolt(1);
  }

  private back(dt: number, still: boolean): void {
    const w = this.walker, u = this.under(), v = Math.hypot(w.vel.x, w.vel.z);
    // The roof has begun to give. First a trickle of grit ahead: who sees it stops, or runs.
    if (u && v > 0.25 && (this.nextFall -= dt) < 0) {
      this.nextFall = 7 + 7 * Math.random();
      const q = this.net.on(this.outward, u.i, 2.5 + 2.5 * v), x = q.x + (Math.random() - 0.5) * 1.4, z = q.z + (Math.random() - 0.5) * 1.4;
      this.falls.drop(x, Math.min(floorAt(x, z) + 3.3, topAt(x, z) - 0.2), z, 0.2 + 0.5 * Math.random());
      if (Math.random() < 0.35) this.falls.jolt(0.6);
    }
    if (this.sent < this.got) {
      if (!still || this.far(...SEND) > 8) return;
      if (!this.sent) this.say(T('sending'), 7);
      this.sent = Math.min(this.got, this.sent + RATE * dt);
      if (this.sent < this.got) return;
      this.fade = 0;
      this.say(T('voiceSent'), 5);
    }
    if ((this.fade += dt) > 5) this.finish();
  }

  private finish(): void {
    this.state = 'over';
    shared.uArc.value.w = 0;
    const saved = this.got > 0 && this.sent >= this.got, end = this.end === 'stay' || saved ? this.end : null;
    if (end) remember(end);
    if (end === 'take') this.panel('voiceEndTake', 'voiceEndTakeText', 'again');
    else if (end === 'leave') this.panel('voiceEndLeave', 'voiceEndLeaveText', 'again');
    else if (end === 'stay') this.panel('voiceEndStay', 'voiceEndStayText', 'again');
    else this.panel(this.crashed ? 'crashTitle' : 'end', this.end === 'take' ? 'voiceLostTake' : this.end === 'leave' ? 'voiceLostLeave' : 'voiceLost', 'again');
  }

  private show(dt: number): void {
    if ((this.redraw -= dt) > 0) return;
    this.redraw = 0.15;
    this.el('m-temp').textContent = `${Math.round(32 + 78 * this.heat)} °C`;
    this.el('m-clock').textContent = this.lamp() ? T('voiceLamp') : '';
    const bar = this.el('m-heat');
    bar.style.width = `${this.heat * 100}%`;
    bar.classList.toggle('hot', this.heat > 0.75);
    this.el('m-sig').style.width = `${this.end === 'take' ? 0 : Math.min(1, this.level) * 100}%`;
    this.el('m-data').textContent = this.got ? `${T('data')} ${Math.round(this.got)} ${T('mbit')}${this.sent ? `, ${T('sentShort')} ${Math.round(this.sent)}` : ''}` : '';
    this.el('m-step').textContent = this.task();
    this.chart();
  }
  private task(): string {
    const part = (k: Key, x: number) => `${T(k)} ${Math.min(100, Math.round(100 * x))}%`;
    switch (this.stage) {
      case 'bear': return this.hold > 0.1 ? part('voiceHolding', this.hold / HOLD) : `${T('voiceDoBear')} ${this.bearings.length} ${T('of')} 3`;
      case 'trail': return T('voiceDoTrail');
      case 'way': return T('voiceDoWay');
      case 'find': return this.listened > 0 ? part('voiceListening', this.listened / LISTEN) : T(this.told ? 'voiceDoStand' : 'voiceDoFind');
      case 'choose': return T('voiceChoice');
      case 'stay': return T('voiceDoStay');
      case 'back': return T('voiceDoBack');
    }
  }

  /** The bearings drawn on a small map. */
  private chart(): void {
    const c = this.el('tale-map') as HTMLCanvasElement, g = c.getContext('2d')!, N = c.width, k = N / MAP.size;
    if (!this.relief) {
      const img = (this.relief = g.createImageData(N, N)), M = (N >> 1) + 1, h = new Float32Array(M * M);
      for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) h[j * M + i] = this.ground.height(MAP.x0 + (2 * i) / k, MAP.z0 + (2 * j) / k);
      for (let j = 0; j < N; j++)
        for (let i = 0; i < N; i++) {
          const q = (j >> 1) * M + (i >> 1), slope = ((h[q + 1] - h[q]) * 0.7 + (h[q + M] - h[q]) * 0.45) * 0.6;
          const l = 88 + 30 * Math.max(-1.6, Math.min(1.6, slope)) + 14 * (noise2(i / 9, j / 9, 777) - 0.5);
          img.data.set([l * 1.25, l * 0.84, l * 0.5, 235], (j * N + i) * 4);
        }
    }
    g.putImageData(this.relief, 0, 0);
    const X = (x: number) => (x - MAP.x0) * k, Z = (z: number) => (z - MAP.z0) * k;
    const dot = ([x, z]: P2, r: number, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      g.arc(X(x), Z(z), r, 0, 7);
      g.fill();
    };
    g.lineWidth = 2;
    g.strokeStyle = '#ffe07acc';
    for (const b of this.bearings) {
      g.beginPath();
      g.moveTo(X(b.x), Z(b.z));
      g.lineTo(X(b.x + Math.sin(b.yaw) * 260), Z(b.z + Math.cos(b.yaw) * 260));
      g.stroke();
    }
    if (this.stage === 'bear') HEIGHTS.forEach((q, i) => dot(q, 5, this.heights.has(i) ? '#ffe07a' : '#ffffffaa'));
    for (const q of FINDS) if (this.finds.has(q.id)) dot([q.x, q.z], 4.5, '#ff8a4d');
    if (this.stage === 'back') dot(SEND, 5, '#ffffff');
    const p = this.walker.pos;
    g.save();
    g.translate(X(p.x), Z(p.z));
    g.rotate(Math.PI - this.walker.yaw);
    g.fillStyle = '#fff';
    g.strokeStyle = '#2a1808';
    g.beginPath();
    for (const [x, y] of [[0, -12], [8, 9], [0, 4.5], [-8, 9]]) g.lineTo(x, y);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }
}

/** Which of the three endings this player has seen. */
function endings(): string[] {
  try {
    return (localStorage.getItem('venus-voice') ?? '').split(',').filter(Boolean);
  } catch {
    return [];
  }
}
function remember(end: End): void {
  try {
    localStorage.setItem('venus-voice', [...new Set([...endings(), end])].join(','));
  } catch {
    /* storage unavailable */
  }
}
