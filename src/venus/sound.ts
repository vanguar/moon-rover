import { hash2 } from './noise';

/**
 * What a microphone beside the walker would hear. Venus, unlike the Moon, has plenty of air:
 * 65 kg/m3 of carbon dioxide carries sound well, but it swallows the high notes within metres.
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

/** A pad on soil: a dull push, then grains giving way. */
function soilStep(seed: number): Samples {
  let low = 0, mid = 0, crack = 0;
  const f0 = 62 + 26 * hash2(seed, 1);
  return render(0.32, (t, i) => {
    const n = hash2(i, seed, 1) * 2 - 1;
    low += (n - low) * 0.05;
    mid += (n - mid) * 0.35;
    if (hash2(i, seed, 2) > 0.9975) crack = 1; // a grain slips
    crack *= 0.985;
    const thud = Math.sin(6.283 * f0 * t * (1 - 0.8 * t)) * Math.exp(-t * 24);
    return Math.min(1, t * 300) * (0.9 * thud + 2.2 * low * Math.exp(-t * 20) + (mid - low) * (0.16 * Math.exp(-t * 14) + 0.5 * crack * Math.exp(-t * 11)));
  });
}

/** A titanium pad on a slab: a short knock with the ring of the shin. */
function rockStep(seed: number): Samples {
  const modes = [310, 742, 1290, 2130].map((f, k) => ({ f: f * (0.93 + 0.14 * hash2(seed, k, 3)), a: [0.7, 0.55, 0.3, 0.14][k], d: [26, 32, 44, 60][k] }));
  let low = 0;
  return render(0.28, (t, i) => {
    low += (hash2(i, seed, 4) * 2 - 1 - low) * 0.4;
    let s = 0.9 * Math.sin(6.283 * 95 * t) * Math.exp(-t * 42) + 0.7 * low * Math.exp(-t * 90);
    for (const m of modes) s += m.a * Math.sin(6.283 * m.f * t) * Math.exp(-t * m.d);
    return Math.min(1, t * 900) * s;
  });
}

export class VenusSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private far!: BiquadFilterNode;
  private near!: GainNode;
  private wind!: GainNode;
  private windTone!: BiquadFilterNode;
  private drives: { osc: OscillatorNode; tone: BiquadFilterNode; gain: GainNode }[] = [];
  private soil: AudioBuffer[] = [];
  private rock: AudioBuffer[] = [];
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
    const buf = (d: Samples) => {
      const b = ctx.createBuffer(1, d.length, RATE);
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
    this.far = filter('lowpass', 5000, 0.5, this.master);
    this.near = gain(1, this.far);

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
    for (const [f, v] of [[47, 1], [94.6, 0.5], [141.2, 0.22]]) {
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
      const g = gain(0, pan), tone = filter('bandpass', 520, 1.4, g), osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 90;
      osc.connect(tone);
      osc.start();
      this.drives.push({ osc, tone, gain: g });
    }
    for (let k = 0; k < 6; k++) {
      this.soil.push(buf(soilStep(k + 1)));
      this.rock.push(buf(rockStep(k + 1)));
    }
  }

  /** A pad touches down; pan -1..1 as seen by the camera, strength 0..1. */
  step(rock: boolean, pan: number, strength: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const k = this.n++, s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
    s.buffer = (rock ? this.rock : this.soil)[Math.floor(hash2(k, 3, 6) * 6)];
    s.playbackRate.value = 0.88 + 0.24 * hash2(k, 4, 6);
    g.gain.value = (rock ? 0.3 : 0.42) * (0.55 + 0.45 * strength) * (0.75 + 0.5 * hash2(k, 5, 6));
    p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
    s.connect(g).connect(p).connect(this.near);
    s.start();
  }

  /** work: how hard the left and right legs (as seen) move, 0..1; dist: camera to walker, m. */
  update(dt: number, work: [number, number], dist: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    this.drives.forEach((d, i) => {
      const w = work[i];
      d.osc.frequency.setTargetAtTime(78 + 150 * w, t, 0.05);
      d.tone.frequency.setTargetAtTime(380 + 620 * w, t, 0.05);
      d.gain.gain.setTargetAtTime(0.085 * w, t, 0.04);
    });
    this.near.gain.setTargetAtTime(Math.min(1.15, 4.6 / Math.max(dist, 3)), t, 0.1);
    this.far.frequency.setTargetAtTime(6500 / (1 + 0.14 * dist), t, 0.1);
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
