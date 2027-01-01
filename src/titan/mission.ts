import * as THREE from 'three';
import type { Craft } from './craft';
import type { Ground } from './ground';
import { DUNES, HILL, HUYGENS, liquidY, riverX, SEA, START, TERRACE } from './plan';
import type { Station } from './station';
import { type Key, T } from './texts';
import { RAIN, type Weather } from './weather';

/**
 * "The second half": Huygens sent its pictures over two channels, and the receiver for one was never switched on.
 * The lost half is taken again while the rain comes down; then the river wakes, and there is time for one thing only.
 * Real: the lost channel, the slow rain, about 72 minutes in which Cassini heard the station from the surface.
 */
const WINDOW = 72;
/** Minutes of the story per second. */
const PACE = 0.1;
/** The choice comes at the latest now. */
const LAST = RAIN + 9;
type Stage = 'near' | 'shots' | 'wait' | 'choose' | 'save' | 'tow' | 'trickle' | 'send' | 'ride' | 'float';
type End = 'Save' | 'Send' | 'Ride' | 'Cold' | 'Late';
const GOOD: End[] = ['Save', 'Send', 'Ride'];
export interface Aim { x: number; z: number; r: number; name: string }
interface Shot { id: 'stones' | 'dunes' | 'gully' | 'air'; x: number; z: number; r: number; at: [x: number, z: number, up: number] }
const SHOTS: Shot[] = [
  { id: 'stones', x: riverX(-70), z: -70, r: 11, at: [riverX(-83), -83, 0.2] },
  { id: 'dunes', x: 104, z: 33, r: 15, at: [DUNES.x + 8, DUNES.z + 6, 2] },
  { id: 'gully', x: -42, z: -34, r: 10, at: [HILL.x + 12, HILL.z + 14, HILL.h * 0.62] },
  { id: 'air', x: HILL.x, z: HILL.z, r: 9, at: [HUYGENS.x, HUYGENS.z, 0.3] },
];
/** Metres above the ground for the view from above. */
const ALOFT = 12;

export class Mission {
  state: 'off' | 'run' | 'dying' | 'over' = 'off';
  stage: Stage = 'near';
  readonly taken = new Map<string, HTMLCanvasElement>();
  sent = 0;
  /** The choice is on the screen: time stands still. */
  paused = false;
  /** What is to be in the frame now, if anything. */
  subject: THREE.Vector3 | null = null;
  framed = false;
  /** A picture is wanted of this very frame. */
  shutter = '';
  private hold = 0;
  private fade = 0;
  private end: End = 'Cold';
  private told = new Set<string>();
  private hint = 0;
  private redraw = 0;
  private v = new THREE.Vector3();
  private el = (id: string) => document.getElementById(id)!;

  constructor(private craft: Craft, private ground: Ground, private weather: Weather, private station: Station, private camera: THREE.Camera, private say: (text: string, seconds: number) => void) {
    this.el('go').addEventListener('click', () => this.start());
    this.el('stroll').addEventListener('click', () => this.stroll());
    for (const [id, stage] of [['take', 'save'], ['leave', 'send'], ['stay', 'ride']] as const) {
      this.el(id).textContent = T(stage);
      this.el(id).addEventListener('click', () => this.choose(stage));
    }
    const other = new URL(location.href);
    if (SEA) other.searchParams.delete('site');
    else other.searchParams.set('site', 'ligeia');
    const there = this.el('place') as HTMLAnchorElement;
    there.href = other.href;
    there.textContent = T(SEA ? 'toHuygens' : 'toLigeia');
    if (SEA) {
      this.el('go').style.display = 'none';
      this.panel(T('ligeiaTitle'), T('ligeiaText'), '');
      this.el('stroll').textContent = T('toShore');
      return;
    }
    const n = found().length;
    this.panel(T('storyTitle'), `${T('storyText')}${n ? ` ${T('ends')} ${n} / ${GOOD.length}.` : ''}`, T('go'));
  }

  private panel(title: string, text: string, go: string): void {
    this.el('story-title').textContent = title;
    this.el('story-text').textContent = text;
    this.el('go').textContent = go;
    this.el('stroll').textContent = T('stroll');
    const strip = this.el('strip');
    strip.replaceChildren(...this.taken.values());
    this.el('story').classList.add('on');
  }
  private fresh(): void {
    this.weather.reset();
    this.station.reset();
    this.craft.place(START.x, START.z, START.yaw);
    this.subject = null;
    this.el('story').classList.remove('on');
  }
  start(): void {
    this.fresh();
    this.taken.clear();
    this.told.clear();
    Object.assign(this, { state: 'run', stage: 'near', sent: 0, hold: 0, fade: 0, hint: 0, paused: false, shutter: '' });
    document.body.classList.add('mission');
    this.say(T('near1'), 8);
  }
  stroll(): void {
    this.fresh();
    this.state = 'off';
    document.body.classList.remove('mission');
    this.say(T(SEA ? 'ligeiaFact' : 'saturnFact'), 10);
  }

  get alive(): boolean {
    return !this.paused && (this.state === 'off' || this.state === 'run');
  }
  /** Minutes of the story per second now. */
  get pace(): number {
    if (this.state === 'off') return 0.12;
    if (this.state !== 'run') return 0;
    return this.stage === 'near' ? 0.03 : this.stage === 'wait' ? 1.1 : this.stage === 'trickle' ? 0.2 : PACE;
  }
  get target(): Aim | null {
    if (this.state !== 'run') return null;
    const p = this.craft.pos, near = (name: Key, x: number, z: number, r: number): Aim => ({ x, z, r, name: T(name) });
    switch (this.stage) {
      case 'near': return near('huygens', HUYGENS.x, HUYGENS.z, 3);
      case 'shots': {
        const left = SHOTS.filter((s) => !this.taken.has(s.id)), s = left.reduce((a, b) => (Math.hypot(a.x - p.x, a.z - p.z) <= Math.hypot(b.x - p.x, b.z - p.z) ? a : b), left[0]);
        return s && near(`shot_${s.id}`, s.x, s.z, s.r * 0.6);
      }
      case 'save': return near('huygens', this.station.pos.x, this.station.pos.z, 2.4);
      case 'tow': return near('aBank', TERRACE.x, TERRACE.z, 4);
      case 'send': return near('hill', HILL.x, HILL.z, 7);
      case 'ride': return near('aRiver', riverX(p.z), p.z, 5);
      case 'float': return near('aDown', riverX(210), 210, 20);
      default: return null;
    }
  }

  private once(id: string, text: Key, seconds: number): void {
    if (this.told.has(id)) return;
    this.told.add(id);
    this.say(T(text), seconds);
  }
  private go(stage: Stage, text: Key | null, seconds = 9): void {
    this.stage = stage;
    this.hold = 0;
    this.subject = null;
    if (text) this.say(T(text), seconds);
  }

  private choose(stage: 'save' | 'send' | 'ride'): void {
    this.paused = false;
    this.el('choice').classList.remove('on');
    this.go(stage, `${stage}1`, 9);
    // The river needs a while to get here; a little longer for those who have far to run to the station.
    this.weather.release();
  }

  /** Main has made the picture asked for by `shutter`. */
  developed(id: string, picture: HTMLCanvasElement): void {
    this.shutter = '';
    this.taken.set(id, picture);
    this.hold = 0;
    this.say(`${T('got')} ${T(`shot_${id as Shot['id']}`).toLowerCase()}. ${this.taken.size} / ${SHOTS.length}`, 5);
    if (this.taken.size < SHOTS.length) return;
    this.go('wait', 'allShots', 8);
  }

  private shoot(dt: number): void {
    const p = this.craft.pos, high = this.craft.height;
    this.subject = null;
    this.framed = false;
    if ((this.hint -= dt) < -99) this.hint = -99;
    let s = !this.taken.has('air') && this.craft.mode === 'air' && high > ALOFT ? SHOTS[3] : undefined;
    s ??= SHOTS.find((q) => q.id !== 'air' && !this.taken.has(q.id) && Math.hypot(q.x - p.x, q.z - p.z) < q.r);
    if (!s) {
      this.hold = 0;
      const top = SHOTS[3];
      if (!this.taken.has('air') && Math.hypot(top.x - p.x, top.z - p.z) < 16 && this.hint <= 0) {
        this.hint = 30;
        this.say(T('airHint'), 10);
      }
      return;
    }
    const [x, z, up] = s.at;
    this.subject = this.v.set(x, this.ground.height(x, z) * (s.id === 'gully' ? 0 : 1) + up, z);
    const q = this.subject.clone().project(this.camera);
    this.framed = q.z < 1 && Math.abs(q.x) < 0.42 && Math.abs(q.y) < 0.55;
    const calm = s.id === 'air' || this.craft.speed < 0.25;
    if (this.framed && calm) {
      if ((this.hold += dt) > 0.7 && !this.shutter) this.shutter = s.id;
    } else {
      this.hold = 0;
      if (this.hint <= 0) {
        this.hint = 9;
        this.say(T(this.framed ? 'halt' : 'frame'), 5);
      }
    }
  }

  update(dt: number): void {
    const c = this.craft, w = this.weather;
    if (this.state === 'dying') {
      if ((this.fade += dt) > 4.5) this.finish();
      return;
    }
    if (this.state !== 'run' || this.paused) return;
    const p = c.pos, near = (x: number, z: number, r: number) => Math.hypot(x - p.x, z - p.z) < r;
    if (w.clock > RAIN + 1) this.once('drop', 'drop1', 8);
    if (c.core <= 0) return this.over('Cold');
    if (this.station.afloat && !this.told.has('taken')) {
      if (this.stage === 'save' || this.stage === 'tow') {
        this.station.tied = c.towing = false;
        this.go('send', 'tooLate', 9);
        this.told.add('taken');
      } else this.once('taken', 'taken', 8);
    }
    const early = this.stage === 'near' || this.stage === 'shots' || this.stage === 'wait';
    if (early && w.clock >= LAST && c.mode !== 'air' && !this.shutter) {
      this.paused = true;
      this.stage = 'choose';
      this.subject = null;
      this.el('choice-title').textContent = T('choice');
      this.el('choice-text').textContent = `${T('choiceText')} ${T('choiceFew')} ${this.taken.size} / ${SHOTS.length}.`;
      this.el('choice').classList.add('on');
      return;
    }
    switch (this.stage) {
      case 'near':
        if (near(HUYGENS.x, HUYGENS.z, 3.6) && c.speed < 0.3 && (this.hold += dt) > 1.6) this.go('shots', 'shots1', 13);
        break;
      case 'shots':
        this.shoot(dt);
        break;
      case 'save':
        if (near(this.station.pos.x, this.station.pos.z, 3.4) && c.speed < 0.3 && c.mode === 'ground') {
          if ((this.hold += dt) > 1.8) {
            this.station.tied = c.towing = true;
            this.go('tow', 'save2');
          }
        } else this.hold = 0;
        break;
      case 'tow':
        if (Math.hypot(this.station.pos.x - TERRACE.x, this.station.pos.z - TERRACE.z) < 5.5 || near(TERRACE.x, TERRACE.z, 3.8)) {
          this.station.tied = c.towing = false;
          this.go('trickle', 'save3', 10);
        }
        break;
      case 'trickle':
        if (near(TERRACE.x, TERRACE.z, 14)) this.sent = Math.min(0.8, this.sent + dt / 190);
        if (w.clock >= WINDOW) this.over('Save');
        break;
      case 'send':
        if (near(HILL.x, HILL.z, 10) && c.mode === 'ground') {
          this.once('contact', 'send2', 8);
          this.sent = Math.min(1, this.sent + dt / 42);
        }
        // (It ends when the river has done its work too, for one stands there to see it.)
        if (this.sent >= 1 && (this.station.pos.z > 24 || w.clock > WINDOW - 2)) this.over('Send');
        else if (w.clock >= WINDOW && this.sent < 1) this.over('Late');
        break;
      case 'ride':
        if (c.mode === 'liquid') this.go('float', 'ride2');
        break;
      case 'float':
        if (p.z > 60) w.clearing = Math.min(1, w.clearing + dt / 26);
        if (near(riverX(212), 212, 30) && liquidY(p.x, p.z) > -100) this.over('Ride');
        break;
    }
    this.show(dt);
  }

  private over(end: End): void {
    this.end = end;
    this.state = 'dying';
    this.fade = end === 'Cold' || end === 'Late' ? 0 : -2;
    this.subject = null;
    if (end === 'Cold') this.craft.dead = true;
  }
  private finish(): void {
    this.state = 'over';
    const { end } = this, had = found();
    if (GOOD.includes(end) && !had.includes(end)) {
      had.push(end);
      try {
        localStorage.setItem('titan-ends', JSON.stringify(had));
      } catch {
        /* storage unavailable */
      }
    }
    const share = end === 'Save' ? ` ${cap(T('sent'))} ${Math.round(this.sent * 100)}%.` : '';
    this.panel(T(`end${end}`), `${T(`end${end}Text`)}${share} ${T('ends')} ${had.length} / ${GOOD.length}.${this.taken.size ? ` ${T('yours')}` : ''}`, T('again'));
  }

  private show(dt: number): void {
    if ((this.redraw -= dt) > 0) return;
    this.redraw = 0.2;
    const s = this.stage, todo: Record<Stage, Key> = { near: 'doNear', shots: 'doShots', wait: 'doWait', choose: 'doWait', save: 'doSave', tow: 'doTow', trickle: 'doTrickle', send: 'doSend', ride: 'doRide', float: 'doFloat' };
    this.el('m-step').textContent = T(todo[s]) + (s === 'shots' ? ` ${this.taken.size} / ${SHOTS.length}` : '');
    this.el('m-data').textContent = s === 'send' || s === 'trickle' ? `${cap(T('sent'))} ${Math.round(this.sent * 100)}%` : '';
    this.el('m-clock').textContent = `${T('link')} ${Math.max(0, Math.ceil(WINDOW - this.weather.clock))} ${T('min')}`;
  }
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function found(): End[] {
  try {
    const a = JSON.parse(localStorage.getItem('titan-ends') ?? '[]') as End[];
    return Array.isArray(a) ? a.filter((e) => GOOD.includes(e)) : [];
  } catch {
    return [];
  }
}
