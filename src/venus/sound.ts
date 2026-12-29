import { hash2 } from './noise';
import fallsUrl from './falls.mp3';
import stepsUrl from './steps.wav';
import { wind } from './wind';

/**
 * What a microphone beside the walker would hear. Venus, unlike the Moon, has plenty of air:
 * 65 kg/m3 of carbon dioxide carries sound well, but it swallows the high notes within metres
 * and weighs on whatever rings in it: everything comes dull and soft-edged, as through a wall.
 * The wind at the ground is only 0.3-0.6 m/s (Venera 13/14, Ksanfomaliti et al. 1982): a low
 * breath, no howl. Wind, cooling pump and leg drives are
 * synthesised; steps and falling rock are field recordings (CC0, see tools/venus_steps.py, venus_falls.py).
 */
const RATE = 32000;
type Samples = Float32Array<ArrayBuffer>;

function render(seconds: number, f: (t: number, i: number) => number): Samples {
  const d = new Float32Array(Math.floor(seconds * RATE));
  let peak = 1e-6;
  for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs((d[i] = f(i / RATE, i))));
  for (let i = 0; i < d.length; i++) d[i] /= peak;
  return d;
}

export type Footing = 'slab' | 'soil' | 'sand';

/** Real footsteps, one per slot (tools/venus_steps.py): 16 on dry desert sand, then 8 on hard ground. */
const SLOT = 0.4;
/** first clip, how many, playback rate (the walker is heavier than a man: a little lower), loudness */
const CLIPS: Record<Footing, [number, number, number, number]> = { sand: [0, 8, 0.94, 0.5], soil: [8, 8, 0.8, 0.5], slab: [16, 8, 0.86, 0.75] };

export class VenusSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** The air between the walker and the ear: steep loss of the high notes. */
  private far: BiquadFilterNode[] = [];
  private near!: GainNode;
  private wind!: GainNode;
  private windTone!: BiquadFilterNode;
  private drives: { osc: OscillatorNode; tone: BiquadFilterNode; gain: GainNode }[] = [];
  private steps: AudioBuffer | null = null;
  private falls: AudioBuffer | null = null;
  private hitAt = 0;
  /** Steps keep more of their character than the machine's hum: their own, milder loss of high notes. */
  private feet!: BiquadFilterNode;
  private feetNear!: GainNode;
  private n = 0;
  private last = 0;
  /** 1 while the machine lives; its pump runs down with it. */
  power = 1;
  private quiet = false;
  /** For the check in tools/venus-phone.mjs. */
  meter: AnalyserNode | null = null;

  constructor(private volume: number) {}

  /** Browsers allow sound only after a touch or a key. */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state !== 'running' && !document.hidden) void this.ctx.resume();
      return;
    }
    // (The smallest buffer runs dry, and crackles, whenever a frame is long; 0.09 s is not heard as a delay.)
    const ctx = (this.ctx = new AudioContext({ latencyHint: 0.09 }));
    const buf = (d: Samples, rate = RATE) => {
      const b = ctx.createBuffer(1, d.length, rate);
      b.copyToChannel(d, 0);
      return b;
    };
    const gain = (v: number, to: AudioNode | AudioParam) => {
      const g = ctx.createGain();
      g.gain.value = v;
      if (to instanceof AudioParam) g.connect(to);
      else g.connect(to);
      return g;
    };
    const filter = (type: BiquadFilterType, f: number, q: number, to: AudioNode) => {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      b.connect(to);
      return b;
    };
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    // The compressor lets the first milliseconds of a blow through: they bend here instead of being cut off flat.
    const soft = ctx.createWaveShaper(), bend = new Float32Array(2049);
    for (let i = 0; i < bend.length; i++) {
      const x = (i / 1024 - 1) * 2, a = Math.abs(x);
      bend[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35));
    }
    soft.curve = bend;
    const half = ctx.createGain(); // (the curve spans -2..2)
    half.gain.value = 0.5;
    this.meter = ctx.createAnalyser();
    comp.connect(half).connect(soft).connect(this.meter).connect(ctx.destination);
    this.master = gain(0, comp);
    this.master.gain.setTargetAtTime(this.quiet ? 0 : this.volume, ctx.currentTime, 0.4);
    const second = filter('lowpass', 900, 0.54, this.master), first = filter('lowpass', 900, 1.0, second);
    this.far = [first, second];
    this.near = gain(1, first);
    // Sound comes back off slabs and slopes, blurred: a fifth of a second of dull tail.
    const tail = ctx.createConvolver();
    let q = 0;
    const k = ctx.sampleRate / RATE; // (a convolver takes only the device's own rate)
    tail.buffer = buf(render(0.45 * k, (u, i) => {
      const t = u / k;
      q += (hash2(i, 21, 5) * 2 - 1 - q) * 0.12;
      return q * Math.min(1, t * 60) * Math.exp(-t * 13);
    }), ctx.sampleRate);
    tail.connect(gain(0.5, first));
    this.near.connect(tail);
    this.feet = filter('lowpass', 1130, 0.6, this.master);
    this.feetNear = gain(1, this.feet);
    this.feetNear.connect(gain(0.35, tail));

    // Wind: 9 s of noise whose ends are blended into each other, so the loop has no click.
    const len = 9 * RATE, over = RATE;
    let a = 0, b = 0;
    const raw = new Float32Array(len + over);
    for (let i = 0; i < raw.length; i++) {
      a += (hash2(i, 9, 5) * 2 - 1 - a) * 0.09;
      b += (a - b) * 0.09;
      raw[i] = b;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf(render(9, (_t, i) => (i < over ? raw[i] * Math.sqrt(i / over) + raw[len + i] * Math.sqrt(1 - i / over) : raw[i])));
    src.loop = true;
    this.wind = gain(0.16, this.master);
    this.windTone = filter('lowpass', 240, 0.6, this.wind);
    src.connect(this.windTone);
    src.start();

    // Cooling pump: the machine lives only while its refrigerator runs.
    const hum = gain(0.028, filter('lowpass', 420, 0.7, this.near));
    for (const [f, v] of [[47, 1], [94.6, 0.6], [189.5, 0.3]]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      o.connect(gain(v, hum));
      o.start();
    }
    const beat = ctx.createOscillator();
    beat.frequency.value = 2.7;
    beat.connect(gain(0.009, hum.gain));
    beat.start();

    // Leg drives, left and right.
    for (const side of [-0.45, 0.45]) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = side;
      pan.connect(this.near);
      const g = gain(0, pan), tone = filter('lowpass', 300, 0.8, g), osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 90;
      osc.connect(tone);
      osc.start();
      this.drives.push({ osc, tone, gain: g });
    }
    const load = (url: string) => fetch(url).then((q) => q.arrayBuffer()).then((q) => ctx.decodeAudioData(q));
    load(stepsUrl).then((q) => (this.steps = q)).catch((e: unknown) => console.warn('steps', e));
    load(fallsUrl).then((q) => (this.falls = q)).catch((e: unknown) => console.warn('falls', e));
  }

  /** One of the recorded falls (tools/venus_falls.py), dist m from the ear. */
  private fall(from: number, length: number, rate: number, loud: number, pan: number, dist: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.falls || ctx.state !== 'running') return;
    const s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner(), f = ctx.createBiquadFilter();
    s.buffer = this.falls;
    s.playbackRate.value = rate;
    f.type = 'lowpass';
    f.frequency.value = 1500 / (1 + 0.05 * dist);
    f.Q.value = 0.5;
    // Taken from the middle of a recording: eased in and out, or its ends click.
    const v = loud / (1 + dist / 9), t = ctx.currentTime, end = t + length / rate, ease = Math.min(0.12, (0.3 * length) / rate);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.006);
    g.gain.setValueAtTime(v, end - ease);
    g.gain.linearRampToValueAtTime(0, end);
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    s.connect(f).connect(g).connect(p).connect(this.master);
    s.start(t, from, length + 0.05);
  }
  /** A stone strikes, hard 0..1. */
  rock(hard: number, pan: number, dist: number): void {
    const t = this.ctx?.currentTime ?? 0;
    if (hard < 0.04 || t - this.hitAt < 0.07) return;
    this.hitAt = t;
    this.fall(1.2 * Math.floor(Math.random() * 5) + 0.03, 1.15, 1.25 - 0.55 * hard + 0.2 * Math.random(), 0.12 + 0.7 * hard, pan, dist);
  }
  /** A short circuit: a dull crack and a rasp, the dense gas takes the hiss off it. */
  arc(pan: number, dist: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (!this.crackle) {
      const n = Math.round(0.3 * RATE), b = (this.crackle = ctx.createBuffer(4, n, RATE));
      for (let c = 0; c < 4; c++) {
        const d = b.getChannelData(c);
        let on = 0;
        for (let i = 0; i < n; i++) {
          const t = i / RATE;
          if (hash2(i, 31 + c, 5) < 0.0035 * Math.exp(-t * 7) + (i === 0 ? 1 : 0)) on = 0.5 + 0.5 * hash2(i, 41 + c, 5);
          on *= 0.982;
          d[i] = on * (hash2(i, 51 + c, 5) * 2 - 1) + Math.exp(-t * 55) * Math.sin(t * 700) * 0.6;
        }
      }
    }
    const s = ctx.createBufferSource(), pick = ctx.createChannelSplitter(4), f = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner();
    s.buffer = this.crackle;
    s.playbackRate.value = 0.8 + 0.5 * Math.random();
    f.type = 'lowpass';
    f.frequency.value = 2100 / (1 + 0.08 * dist);
    f.Q.value = 0.5;
    g.gain.value = (0.35 + 0.3 * Math.random()) / (1 + dist / 7);
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    s.connect(pick);
    pick.connect(f, Math.floor(Math.random() * 4));
    f.connect(g).connect(p).connect(this.master);
    s.start();
  }
  private crackle: AudioBuffer | null = null;
  slide(size: number, pan: number, dist: number): void {
    this.fall(6.05, 3 + 5 * size, 0.8, 0.3 + 0.5 * size, pan, dist);
  }
  rumble(size: number): void {
    this.fall(14.1, 8.8, 0.9, 0.9 * size, 0, 0);
  }

  /** The call of the lost probe as the receiver gives it out: two soft low notes. second: the walker's own answer, lower. */
  ping(strength: number, pan: number, second: boolean): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const p = ctx.createStereoPanner(), f = ctx.createBiquadFilter(), t = ctx.currentTime + 0.01, v = 0.025 + 0.3 * strength ** 1.5;
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    f.type = 'lowpass';
    f.frequency.value = 420 + 700 * strength; // (what comes from the side comes muffled)
    f.connect(p).connect(this.feetNear);
    for (const [at, hz] of second ? [[0, 196], [0.26, 247]] : [[0, 392], [0.26, 294]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = hz;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(v, t + at + 0.035);
      g.gain.setTargetAtTime(0, t + at + 0.09, 0.075);
      o.connect(g).connect(f);
      o.start(t + at);
      o.stop(t + at + 0.7);
    }
  }

  /** A pad slides off a stone: a short dry rub. */
  scrape(pan: number, dist: number): void {
    this.fall(6.05 + 2 * Math.random(), 0.45, 1.1, 0.2, pan, dist);
  }

  /** A plate of dried silt gives way under a pad, size 0..1: a dull crack, then crumbs. */
  crumble(size: number, pan: number, dist: number): void {
    this.fall(1.2 * Math.floor(Math.random() * 5) + 0.03, 0.35, 1.25 + 0.3 * Math.random(), 0.14 + 0.16 * size, pan, dist);
    this.fall(6.05 + 2 * Math.random(), 0.5 + 0.3 * size, 0.85 + 0.2 * Math.random(), 0.26 + 0.2 * size, pan, dist);
  }

  /** A pad touches down; pan -1..1 as seen by the camera, strength 0..1. */
  step(on: Footing, pan: number, strength: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.steps || ctx.state !== 'running') return;
    const k = this.n++, s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
    const [first, count, rate, loud] = CLIPS[on];
    // Never the same clip twice running.
    this.last = (this.last + 1 + Math.floor(hash2(k, 3, 6) * (count - 1))) % count;
    s.buffer = this.steps;
    s.playbackRate.value = rate * (0.92 + 0.16 * hash2(k, 4, 6));
    g.gain.value = loud * Math.max(0.08, 0.55 + 0.45 * strength) * (0.75 + 0.5 * hash2(k, 5, 6));
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    s.connect(g).connect(p).connect(this.feetNear);
    s.start(0, (first + this.last) * SLOT, SLOT);
  }

  /** work: how hard the left and right legs (as seen) move, 0..1; dist: camera to walker, m. */
  update(work: [number, number], dist: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    this.drives.forEach((d, i) => {
      const w = work[i];
      d.osc.frequency.setTargetAtTime(64 + 58 * w, t, 0.09);
      d.tone.frequency.setTargetAtTime(220 + 260 * w, t, 0.09);
      d.gain.gain.setTargetAtTime(0.08 * w, t, 0.07);
    });
    const near = Math.min(0.95, 3.9 / Math.max(dist, 3));
    this.near.gain.setTargetAtTime(near * this.power, t, 0.1);
    this.feetNear.gain.setTargetAtTime(near, t, 0.1);
    this.feet.frequency.setTargetAtTime(1600 / (1 + 0.09 * dist), t, 0.1);
    for (const f of this.far) f.frequency.setTargetAtTime(720 / (1 + 0.09 * dist), t, 0.1);
    // The gusts one sees are the gusts one hears; in a passage only a breath of them is left.
    this.wind.gain.setTargetAtTime((0.09 + 0.19 * wind.gust) * (0.35 + 0.65 * wind.open), t, 0.5);
    this.windTone.frequency.setTargetAtTime((150 + 210 * wind.gust) * (0.7 + 0.3 * wind.open), t, 0.5);
  }

  get muted(): boolean {
    return this.quiet;
  }
  set muted(on: boolean) {
    this.quiet = on;
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0 : this.volume, this.ctx.currentTime, 0.08);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }
}
