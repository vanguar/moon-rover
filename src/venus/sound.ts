import { hash2 } from './noise';

/**
 * What a microphone beside the walker would hear. Venus, unlike the Moon, has plenty of air:
 * 65 kg/m3 of carbon dioxide carries sound well, but it swallows the high notes within metres
 * and weighs on whatever rings in it: everything comes dull and soft-edged, as through a wall.
 * The wind at the ground is only 0.3-0.6 m/s (Venera 13/14, Ksanfomaliti et al. 1982): a low
 * breath, no howl. Everything is synthesised here, no recordings: wind, the cooling pump,
 * leg drives, and pads set down on soil or rock (rendered once, then played back).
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

/** Noise kept between two one-pole filters (coefficients 0..1). */
function band(seed: number, top: number, bottom: number): (i: number) => number {
  let a = 0, b = 0, c = 0;
  return (i) => {
    a += (hash2(i, seed, 4) * 2 - 1 - a) * top;
    b += (a - b) * top;
    c += (b - c) * bottom;
    return b - c;
  };
}

/** Rock under the pad: hard and short, "tok", the toes a moment after the heel. Stone on stone, nothing rings on. */
function slabStep(seed: number): Samples {
  const f0 = 205 + 50 * hash2(seed, 2), gap = 0.026 + 0.022 * hash2(seed, 3), click = band(seed, 0.3, 0.05);
  const knock = (t: number, f: number) => (t < 0 ? 0 : Math.min(1, t * 1400) * (Math.sin(6.283 * f * t) * Math.exp(-t * 75) + 0.55 * Math.sin(6.283 * f * 2.63 * t) * Math.exp(-t * 130)));
  return render(0.16, (t, i) => knock(t, f0) + 0.55 * knock(t - gap, f0 * 1.17) + 2.4 * click(i) * (Math.exp(-t * 170) + (t > gap ? 0.5 * Math.exp(-(t - gap) * 170) : 0)));
}

/** Soil with pebbles: a dull push, and grit crunching while the pad settles. */
function soilStep(seed: number): Samples {
  const f0 = 78 + 24 * hash2(seed, 1), low = band(seed, 0.09, 0.012), grit = band(seed + 40, 0.24, 0.05);
  const grains = Array.from({ length: 17 }, (_, k) => ({ t: 0.012 + 0.23 * hash2(seed, k, 7) ** 1.4, a: 0.35 + 0.65 * hash2(seed, k, 8), d: 90 + 160 * hash2(seed, k, 9) }));
  return render(0.36, (t, i) => {
    let g = 0;
    for (const q of grains) if (t > q.t) g += q.a * Math.exp(-(t - q.t) * q.d);
    return Math.min(1, t * 140) * (0.75 * Math.sin(6.283 * f0 * t * (1 - 0.7 * t)) * Math.exp(-t * 26) + 1.8 * low(i) * Math.exp(-t * 17)) + 4.8 * grit(i) * g * Math.exp(-t * 4);
  });
}

/** Loose sand: no blow at all, a soft hiss that swells and dies as the pad sinks in and pushes it aside. */
function sandStep(seed: number): Samples {
  const flow = band(seed + 80, 0.16, 0.04), slow = band(seed + 120, 0.012, 0.0008), len = 0.3 + 0.09 * hash2(seed, 5);
  return render(0.5, (t, i) => {
    const x = Math.min(1, t / len), swell = Math.sin(Math.PI * x ** 0.6) ** 1.5;
    return flow(i) * swell * (1 + 9 * Math.abs(slow(i)));
  });
}

export class VenusSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** The air between the walker and the ear: steep loss of the high notes. */
  private far: BiquadFilterNode[] = [];
  private near!: GainNode;
  private wind!: GainNode;
  private windTone!: BiquadFilterNode;
  private drives: { osc: OscillatorNode; tone: BiquadFilterNode; gain: GainNode }[] = [];
  private steps: Record<Footing, AudioBuffer[]> = { slab: [], soil: [], sand: [] };
  /** Steps keep more of their character than the machine's hum: their own, milder loss of high notes. */
  private feet!: BiquadFilterNode;
  private feetNear!: GainNode;
  private n = 0;
  private gustIn = 0;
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
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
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
    this.meter = ctx.createAnalyser();
    comp.connect(this.meter).connect(ctx.destination);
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
    this.feet = filter('lowpass', 900, 0.6, this.master);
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
    for (let k = 0; k < 6; k++) {
      this.steps.slab.push(buf(slabStep(k + 1)));
      this.steps.soil.push(buf(soilStep(k + 1)));
      this.steps.sand.push(buf(sandStep(k + 1)));
    }
  }

  /** A pad touches down; pan -1..1 as seen by the camera, strength 0..1. */
  step(on: Footing, pan: number, strength: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const k = this.n++, s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
    s.buffer = this.steps[on][Math.floor(hash2(k, 3, 6) * 6)];
    s.playbackRate.value = 0.86 + 0.2 * hash2(k, 4, 6);
    g.gain.value = { slab: 0.66, soil: 0.62, sand: 0.4 }[on] * (0.55 + 0.45 * strength) * (0.75 + 0.5 * hash2(k, 5, 6));
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    s.connect(g).connect(p).connect(this.feetNear);
    s.start();
  }

  /** work: how hard the left and right legs (as seen) move, 0..1; dist: camera to walker, m. */
  update(dt: number, work: [number, number], dist: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    this.drives.forEach((d, i) => {
      const w = work[i];
      d.osc.frequency.setTargetAtTime(64 + 58 * w, t, 0.09);
      d.tone.frequency.setTargetAtTime(220 + 260 * w, t, 0.09);
      d.gain.gain.setTargetAtTime(0.11 * w, t, 0.07);
    });
    const near = Math.min(0.95, 3.9 / Math.max(dist, 3));
    this.near.gain.setTargetAtTime(near, t, 0.1);
    this.feetNear.gain.setTargetAtTime(near, t, 0.1);
    this.feet.frequency.setTargetAtTime(1250 / (1 + 0.09 * dist), t, 0.1);
    for (const f of this.far) f.frequency.setTargetAtTime(900 / (1 + 0.09 * dist), t, 0.1);
    this.gustIn -= dt;
    if (this.gustIn < 0) {
      const g = Math.random();
      this.gustIn = 2 + 4 * Math.random();
      this.wind.gain.setTargetAtTime(0.1 + 0.16 * g, t, 1.6);
      this.windTone.frequency.setTargetAtTime(170 + 190 * g, t, 1.6);
    }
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

/** For tools/venus-steps.mjs. */
export const STEPS = { slab: slabStep, soil: soilStep, sand: sandStep, RATE };
