import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cliffFrame, cliffPoint } from './cliffplan';
import { shade } from './cliffplan';
import type { Ground } from './ground';
import type { Rockfall } from './rockfall';
import { stoneMaterial } from './shaders';
import { T } from './texts';
import type { Walker } from './walker';
import { drives } from './drives';
import { painted } from './walkermodel';

/**
 * "127 minutes": Venera 13 worked that long before the heat killed it. The walker is to outlive it,
 * and to send up what it has gathered. It never survives: the score is the time and the data.
 * The plot, the instruments and all figures but the station's 127 (of 32 planned) are invented.
 */
/** Minutes of the story per real second (127 minutes take ten and a half real ones). */
const PACE = 0.2;
export const RECORD = 127;
/** Heat gained per second: standing, and more the faster it walks (0..1 from cool to dead). */
const IDLE = 1 / 1100, WALK = 1 / 1900;
/** Data sent per second, Mbit. */
const RATE = 0.9;
/** Emergency transmitter: Mbit/s, on what the battery has left after the crash. */
const SOS_RATE = 12;
const COOL = 32, HOT = 110;

type Key = Parameters<typeof T>[0];
interface Step { id: string; x: number; z: number; r: number; work: number; mbit: number }
const [cx, cz] = cliffPoint(-0.6, 25);
const STEPS: Step[] = [
  { id: 'station', x: 0, z: 0, r: 3.4, work: 4, mbit: 10 },
  { id: 'lava', x: 8, z: -60, r: 7, work: 6, mbit: 25 },
  { id: 'sand', x: -60, z: 43, r: 8, work: 6, mbit: 20 },
  { id: 'cleft', x: cx, z: cz, r: 3.6, work: 8, mbit: 45 },
  { id: 'send', x: 40, z: 88, r: 8, work: 0, mbit: 0 },
];
/** Off the route: more data for those who have cold to spare. */
const EXTRA: Step[] = [
  { id: 'blocks', x: -76, z: -16, r: 14, work: 5, mbit: 20 },
  { id: 'pits', x: 94, z: 8, r: 12, work: 5, mbit: 20 },
];

export class Mission {
  /** off: a stroll; run: under way; dying: the machine sinks down; over: the result is shown. */
  state: 'off' | 'run' | 'dying' | 'over' = 'off';
  minutes = 0;
  heat = 0;
  got = 0;
  sent = 0;
  step = 0;
  private work = 0;
  private done = new Set<string>();
  private beaten = false;
  private quake = -1;
  private hint = 0;
  private crashed = false;
  /** The last attempt to save the data after a crash: seconds of power left, share of the rate the antenna still gives. */
  private sos: { left: number; link: number; lost: number } | null = null;
  private fade = 0;
  private redraw = 0;
  readonly drill: THREE.Mesh;
  private el = (id: string) => document.getElementById(id)!;
  /** What the first button of the panel does, and the second. */
  private action = () => this.start();
  private second = () => {};
  /** The other story one may choose instead (voice.ts), and how to leave it. */
  other: { label: string; open: () => void } | null = null;
  leave: () => void = () => {};

  constructor(private walker: Walker, private ground: Ground, private falls: Rockfall, private say: (text: string, seconds: number) => void) {
    // A core drill under the belly: a tube with a flute, let down to take a sample.
    const parts = [painted(new THREE.CylinderGeometry(0.022, 0.022, 0.5, 10), 0x9c958a, 1), painted(new THREE.CylinderGeometry(0.03, 0.012, 0.07, 10), 0x3a3632, 1, new THREE.Matrix4().makeTranslation(0, -0.28, 0))];
    for (let k = 0; k < 9; k++) parts.push(painted(new THREE.BoxGeometry(0.066, 0.008, 0.018), 0x6f6a63, 1, new THREE.Matrix4().makeRotationY(k * 0.7).setPosition(0, -0.22 + k * 0.045, 0)));
    this.drill = new THREE.Mesh(mergeGeometries(parts), stoneMaterial());
    this.drill.visible = false;
    this.drill.layers.set(1);
    this.el('go').addEventListener('click', () => this.action());
    this.el('go2').addEventListener('click', () => this.second());
    this.el('stroll').addEventListener('click', () => this.stroll());
    this.intro();
  }

  panel(title: string, text: string, go: string, action = () => this.start(), other = this.other): void {
    this.action = action;
    this.second = other?.open ?? (() => {});
    this.el('go2').textContent = other?.label ?? '';
    this.el('go2').hidden = !other;
    this.el('story-title').textContent = title;
    this.el('story-text').textContent = text;
    this.el('go').textContent = go;
    this.el('stroll').textContent = T('stroll');
    this.el('story').classList.add('on');
  }
  intro(): void {
    this.panel(T('storyTitle'), `${T('storyText')}${best() ? ` ${T('best')} ${best()} ${T('min')}` : ''}`, T('go'));
  }

  start(): void {
    this.leave();
    this.el('story').classList.remove('on');
    document.body.classList.add('mission');
    if (this.state !== 'off' || this.minutes || this.walker.wrecked || Math.hypot(this.walker.pos.x, this.walker.pos.z) > 12) this.walker.place(3.6, 5.2, 0.5);
    this.walker.crouch = 0;
    Object.assign(this, { state: 'run', minutes: 0, heat: 0, got: 0, sent: 0, step: 0, work: 0, beaten: false, quake: -1, hint: 0, fade: 0, crashed: false, sos: null });
    this.done.clear();
    drives.reset();
    this.say(T('station1'), 9);
  }
  stroll(): void {
    this.leave();
    this.el('story').classList.remove('on');
    document.body.classList.remove('mission');
    this.state = 'off';
    this.crashed = false;
    if (this.walker.wrecked) this.walker.place(3.6, 5.2, 0.5);
    this.walker.crouch = 0;
  }

  /** The machine still obeys. */
  get alive(): boolean {
    return this.state === 'off' || this.state === 'run';
  }
  /** Where to go now, for the arrow and the mark. */
  get target(): { x: number; z: number; r: number; name: string } | null {
    if (this.state !== 'run') return null;
    const s = STEPS[Math.min(this.step, STEPS.length - 1)];
    if (s.id === 'send' && this.sent >= this.got) return null;
    // Into the cleft and out of it by its mouth, not through the rock.
    const [a, b] = cliffFrame(this.walker.pos.x, this.walker.pos.z), inside = Math.abs(a) < 9 && b > 2 && b < 44;
    if (s.id === 'cleft' ? !inside : s.id === 'send' && inside) {
      const [x, z] = cliffPoint(0.6, s.id === 'cleft' ? 3 : -3);
      return { x, z, r: 1, name: T(s.id === 'cleft' ? 'mouthIn' : 'mouthOut') };
    }
    return { x: s.x, z: s.z, r: s.r, name: T(`${s.id}Name` as Key) };
  }

  /** The walker was struck: its insulation suffers. */
  struck(hard: number): void {
    if (this.state !== 'run' || hard < 0.35) return;
    this.heat += 0.05 * hard;
    this.say(T('struck'), 5);
  }

  /** It has fallen from a height; worst = the hardest blow, m/s. */
  fell(worst: number, wrecked: boolean): void {
    if (wrecked) {
      this.crashed = true;
      this.fade = 0;
      this.drill.visible = false;
      const mission = this.state === 'run';
      this.state = 'dying';
      const hit = `${T('crash')} ${Math.round(worst * 3.6)} ${T('kmh')}.`, p = this.walker.pos;
      this.sos = null;
      if (mission && this.sent < this.got) {
        // The harder the blow, the less is left; no link with the antenna torn off, under the hull or deep between walls.
        const up = this.walker.upright;
        this.sos = { left: Math.max(2.5, 16 - 1.05 * worst), link: up < 0 || this.walker.wreck.gone('cap') || shade(p.x, p.z) > 0.72 ? 0 : 0.4 + 0.6 * Math.min(1, up / 0.7), lost: this.got - this.sent };
        this.say(`${hit} ${T('sos')}`, 5);
      } else this.say(hit, 5);
    } else {
      if (this.state === 'run') this.heat += 0.02 * worst;
      this.say(T('tumbled'), 6);
    }
  }

  update(dt: number): void {
    if (this.walker.falling && this.state === 'run') {
      this.minutes += dt * PACE;
      this.show(dt);
      return;
    }
    if (this.state === 'dying') {
      const s = this.sos;
      if (s && s.left > 0) {
        // (A moment to raise the antenna, then as long as the power lasts.)
        if ((this.fade += dt) < 2) return this.show(dt);
        s.left -= dt;
        this.sent = Math.min(this.got, this.sent + SOS_RATE * s.link * dt);
        if (this.sent >= this.got || s.left <= 0) {
          s.left = 0;
          this.fade = 2.5;
          this.say(T(this.sent >= this.got ? 'sosDone' : s.link ? 'sosPart' : 'sosNone'), 6);
        }
        return this.show(dt);
      }
      this.fade += dt;
      if (!this.crashed) this.walker.crouch = Math.min(1, this.fade / 3.5);
      if (this.fade > 6) this.finish();
      this.show(dt);
      return;
    }
    if (this.state !== 'run') return;
    const w = this.walker, v = Math.hypot(w.vel.x, w.vel.z), still = v < 0.16;
    this.minutes += dt * PACE;
    this.heat += dt * (IDLE + WALK * drives.load);
    if (!this.beaten && this.minutes >= RECORD) {
      this.beaten = true;
      this.say(T('beaten'), 10);
    }
    // The tremor that shows the way to the cliff.
    if (this.quake > 0 && (this.quake -= dt) <= 0) {
      this.falls.tremor(this.falls.nearest(...cliffPoint(-9, 0)).i, 1);
      this.say(T('quake'), 10);
    }
    const s = STEPS[Math.min(this.step, STEPS.length - 1)], near = (q: Step) => Math.hypot(q.x - w.pos.x, q.z - w.pos.z) < q.r;
    let job: Step | null = s.work && near(s) ? s : null;
    if (!job && this.step > 0) job = EXTRA.find((q) => !this.done.has(q.id) && near(q)) ?? null;
    if (job && still) {
      if (!this.work && job.id === 'cleft') this.falls.start(this.falls.nearest(w.pos.x, w.pos.z).i + 22, 0.35);
      this.work += dt;
      if (this.work >= job.work) this.finishJob(job);
    } else {
      if (job && (this.hint -= dt) < 0) {
        this.hint = 12;
        this.say(T(job.id === 'station' ? 'stopLook' : 'stopDrill'), 5);
      }
      this.work = Math.max(0, this.work - dt * 2);
    }
    this.lower(job && job.id !== 'station' ? Math.min(1, this.work / 1.4, Math.max(0, (job.work - this.work) / 1.2)) : 0, dt, still);
    // From the hill the orbiter is in reach.
    if (s.id === 'send' && near(s) && still && this.sent < this.got) {
      if (!this.sent) this.say(T('sending'), 7);
      this.sent = Math.min(this.got, this.sent + RATE * dt);
      if (this.sent >= this.got) this.say(T(this.beaten ? 'sentAll' : 'sentWait'), 10);
    }
    if (this.heat >= 1) {
      this.heat = 1;
      this.state = 'dying';
      this.drill.visible = false;
      this.say(T('dying'), 6);
    }
    this.show(dt);
  }

  private finishJob(job: Step): void {
    this.work = 0;
    this.got += job.mbit;
    this.hint = 0;
    if (job !== STEPS[this.step]) {
      this.done.add(job.id);
      this.say(`${T('extra')} +${job.mbit} ${T('mbit')}`, 6);
      return;
    }
    this.step++;
    this.say(T(`${STEPS[this.step].id}1` as Key), 11);
    if (job.id === 'sand') this.quake = 5;
    // On the way out more comes down behind the walker.
    if (job.id === 'cleft') this.falls.tremor(this.falls.nearest(this.walker.pos.x, this.walker.pos.z).i - 24, 0.8);
  }

  private lower(k: number, dt: number, still: boolean): void {
    const d = this.drill, p = this.walker.pos;
    d.visible = k > 0.02;
    if (!d.visible) return;
    const g = this.ground.height(p.x, p.z);
    d.position.set(p.x, p.y - 0.3 + (g + 0.2 - (p.y - 0.3)) * k, p.z);
    if (k > 0.95 && still) {
      d.rotation.y += dt * 9;
      if (Math.random() < dt * 2.5) this.falls.puff(p.x, g + 0.05, p.z, (Math.random() - 0.5) * 0.5, 0.15, (Math.random() - 0.5) * 0.5, 0.1, 0.2);
    }
  }

  private show(dt: number): void {
    if ((this.redraw -= dt) > 0) return;
    this.redraw = 0.2;
    const s = STEPS[Math.min(this.step, STEPS.length - 1)], k = this.work / (s.work || 5);
    this.el('m-clock').textContent = `${Math.floor(this.minutes)} / ${RECORD} ${T('min')}`;
    this.el('m-temp').textContent = `${Math.round(COOL + (HOT - COOL) * this.heat)} °C`;
    const bar = this.el('m-heat');
    bar.style.width = `${this.heat * 100}%`;
    bar.classList.toggle('hot', this.heat > 0.75);
    this.el('m-data').textContent = `${T('data')} ${Math.round(this.got)} ${T('mbit')}${this.step === STEPS.length - 1 ? `, ${T('sentShort')} ${Math.round(this.sent)}` : ''}`;
    if (this.sos && this.state === 'dying') {
      this.el('m-step').textContent = `${T('sosDo')} ${Math.round((100 * (this.sent - this.got + this.sos.lost)) / this.sos.lost)}%`;
      return;
    }
    this.el('m-step').textContent = this.work > 0.1 ? `${T(this.step === 0 ? 'looking' : 'drilling')} ${Math.min(100, Math.round(k * 100))}%` : T(this.target ? (`${s.id}Do` as Key) : this.beaten ? 'freeDo' : 'waitDo');
  }

  private finish(): void {
    this.state = 'over';
    const m = Math.floor(this.minutes), was = best();
    if (this.crashed && !document.body.classList.contains('mission')) {
      this.panel(T('crashTitle'), T('crashText'), T('go'));
      return;
    }
    if (m > was) {
      try {
        localStorage.setItem('venus-best', String(m));
      } catch {
        /* storage unavailable */
      }
    }
    const all = this.sent > 0 && this.sent >= this.got;
    // Thrown off the cliff: failed; with nothing saved, a disaster.
    const failed = this.crashed && !(all && this.beaten);
    this.panel(T(all && this.beaten ? 'win' : failed ? (this.sent ? 'failed' : 'fatal') : 'end'), [
      `${T('lived')} ${m} ${T('min')} ${T(this.beaten ? 'over127' : 'under127')}`,
      `${T('sentShort')[0].toUpperCase()}${T('sentShort').slice(1)} ${Math.round(this.sent)} ${T('of')} ${Math.round(this.got)} ${T('mbit')}.`,
      failed ? T(all ? 'failedSaved' : this.sent ? 'failedPart' : this.got ? 'fatalText' : 'fatalEmpty') : T(!this.sent ? 'advSend' : !this.beaten ? 'advCool' : !all ? 'advStay' : this.done.size < EXTRA.length ? 'advExtra' : 'advAll'),
    ].join(' '), T('again'));
  }
}

function best(): number {
  try {
    return Number(localStorage.getItem('venus-best')) || 0;
  } catch {
    return 0;
  }
}
