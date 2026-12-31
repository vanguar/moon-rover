import fallsUrl from '../venus/falls.mp3';
import { hash2 } from '../venus/noise';
import stepsUrl from '../venus/steps.wav';

/**
 * What a microphone on the machine would hear. Air four times as dense as ours carries sound well and dulls it;
 * the cold makes it slow (some 195 m/s), so everything sounds lower. Wind, rain, river, wings and drives are
 * synthesised; steps and the crack of ice are the field recordings used on Venus (CC0, tools/venus_steps.py, venus_falls.py).
 */
const RATE = 32000, SLOT = 0.4;

/** Noise whose ends are blended into each other: no click where the loop closes. */
function loop(ctx: AudioContext, seconds: number, make: (i: number) => number): AudioBuffer {
  const len = seconds * RATE, over = RATE, raw = new Float32Array(len + over), b = ctx.createBuffer(1, len, RATE), d = b.getChannelData(0);
  let peak = 1e-6;
  for (let i = 0; i < raw.length; i++) raw[i] = make(i);
  for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs((d[i] = i < over ? raw[i] * Math.sqrt(i / over) + raw[len + i] * Math.sqrt(1 - i / over) : raw[i])));
  for (let i = 0; i < len; i++) d[i] /= peak;
  return b;
}

export class TitanSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private wind!: GainNode;
  private windTone!: BiquadFilterNode;
  private rain!: GainNode;
  private river!: GainNode;
  private riverTone!: BiquadFilterNode;
  private drive!: OscillatorNode;
  private driveGain!: GainNode;
  private rush!: GainNode;
  private rushTone!: BiquadFilterNode;
  private hiss!: AudioBuffer;
  private steps: AudioBuffer | null = null;
  private falls: AudioBuffer | null = null;
  private n = 0;
  private quiet = false;
  /** For the checks. */
  meter: AnalyserNode | null = null;

  constructor(private volume: number) {}

  /** Browsers allow sound only after a touch or a key. */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state !== 'running' && !document.hidden) void this.ctx.resume();
      return;
    }
    const ctx = (this.ctx = new AudioContext({ latencyHint: 0.09 }));
    const gain = (v: number, to: AudioNode) => {
      const g = ctx.createGain();
      g.gain.value = v;
      g.connect(to);
      return g;
    };
    const tone = (f: number, to: AudioNode, q = 0.6) => {
      const b = ctx.createBiquadFilter();
      b.type = 'lowpass';
      b.frequency.value = f;
      b.Q.value = q;
      b.connect(to);
      return b;
    };
    const play = (b: AudioBuffer, to: AudioNode) => {
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.loop = true;
      s.connect(to);
      s.start();
    };
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    this.meter = ctx.createAnalyser();
    comp.connect(this.meter).connect(ctx.destination);
    this.master = gain(0, comp);
    this.master.gain.setTargetAtTime(this.quiet ? 0 : this.volume, ctx.currentTime, 0.4);
    let a = 0, b = 0;
    const brown = loop(ctx, 9, (i) => (b += ((a += (hash2(i, 9, 5) * 2 - 1 - a) * 0.09) - b) * 0.09));
    this.wind = gain(0.1, this.master);
    this.windTone = tone(210, this.wind);
    play(brown, this.windTone);
    // The air along the wings.
    this.rush = gain(0, this.master);
    this.rushTone = tone(400, this.rush);
    play(brown, this.rushTone);
    // Rain: thousands of large slow drops, each a soft low knock; no hiss.
    const knocks: { t: number; f: number; v: number }[] = [];
    let k = 0;
    const patter = loop(ctx, 7, (i) => {
      if (hash2(i, 61, 5) < 0.0042) knocks.push({ t: i, f: 150 + 620 * hash2(i, 62, 5) ** 2, v: 0.15 + 0.85 * hash2(i, 63, 5) ** 4 });
      while (k < knocks.length && i - knocks[k].t > RATE * 0.05) k++;
      let s = 0;
      for (let j = k; j < knocks.length; j++) {
        const q = knocks[j], t = (i - q.t) / RATE;
        s += q.v * Math.sin(6.2832 * q.f * (1 + 2.2 * t) * t) * Math.exp(-t * 85) * Math.min(1, t * 900);
      }
      return s;
    });
    this.rain = gain(0, this.master);
    play(patter, tone(1000, this.rain, 0.4));
    // River: a low rush with something rolling in it.
    this.river = gain(0, this.master);
    this.riverTone = tone(420, this.river);
    let c = 0, d = 0;
    play(loop(ctx, 11, (i) => {
      c += (hash2(i, 71, 5) * 2 - 1 - c) * 0.11;
      d += (c - d) * 0.2;
      return d * (0.7 + 0.3 * Math.sin(i / 5100) * Math.sin(i / 13900 + 1)) ;
    }), this.riverTone);
    let h = 0;
    this.hiss = loop(ctx, 2, (i) => (h += (hash2(i, 81, 5) * 2 - 1 - h) * 0.25));
    this.driveGain = gain(0, tone(330, this.master, 0.8));
    this.drive = ctx.createOscillator();
    this.drive.type = 'triangle';
    this.drive.frequency.value = 80;
    this.drive.connect(this.driveGain);
    this.drive.start();
    const load = (url: string) => fetch(url).then((q) => q.arrayBuffer()).then((q) => ctx.decodeAudioData(q));
    load(stepsUrl).then((q) => (this.steps = q)).catch((e: unknown) => console.warn('steps', e));
    load(fallsUrl).then((q) => (this.falls = q)).catch((e: unknown) => console.warn('falls', e));
  }

  private clip(b: AudioBuffer | null, from: number, length: number, rate: number, loud: number, cut: number): void {
    const ctx = this.ctx;
    if (!ctx || !b || ctx.state !== 'running') return;
    const s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter(), t = ctx.currentTime, end = t + length / rate;
    s.buffer = b;
    s.playbackRate.value = rate;
    f.type = 'lowpass';
    f.frequency.value = cut;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + 0.008);
    g.gain.setValueAtTime(loud, Math.max(t + 0.01, end - 0.1));
    g.gain.linearRampToValueAtTime(0, end);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, from, length + 0.05);
  }
  /** A gust of filtered noise that swells and dies away. */
  private breath(rise: number, fall: number, from: number, to: number, loud: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter(), t = ctx.currentTime;
    s.buffer = this.hiss;
    s.loop = true;
    f.type = 'lowpass';
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + rise + fall);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + rise);
    g.gain.setTargetAtTime(0, t + rise, fall / 3);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random());
    s.stop(t + rise + fall * 2);
  }

  step(kind: 'soil' | 'sand' | 'ice', strength: number): void {
    const first = kind === 'sand' ? 0 : kind === 'soil' ? 8 : 16, k = this.n++;
    this.clip(this.steps, (first + Math.floor(hash2(k, 3, 6) * 8)) * SLOT, SLOT - 0.02, 0.72 + 0.14 * hash2(k, 4, 6), (0.18 + 0.25 * strength) * (kind === 'ice' ? 1.3 : 1), 1050);
  }
  splash(hard: number): void {
    this.breath(0.03, 0.35 + 0.5 * hard, 700, 180, 0.10 + 0.35 * hard);
  }
  leap(power: number): void {
    this.breath(0.05, 0.4, 260, 620, 0.10 + 0.14 * power);
  }
  flap(): void {
    this.breath(0.16, 0.5, 420, 130, 0.45);
  }
  land(hard: number): void {
    this.clip(this.falls, 1.2 * Math.floor(Math.random() * 5) + 0.03, 0.9, 0.8, Math.min(0.7, 0.1 + 0.13 * hard), 700);
  }
  crack(): void {
    this.clip(this.falls, 1.2 * Math.floor(Math.random() * 5) + 0.03, 0.5, 1.2, 0.35, 1300);
  }
  shutter(): void {
    this.breath(0.008, 0.05, 1500, 700, 0.25);
    setTimeout(() => this.breath(0.008, 0.07, 1100, 500, 0.2), 95);
  }

  /** gust, rain 0..1; river: nearness of running liquid 0..1; air: speed through the air, m/s, with open wings; work: of the legs 0..1. */
  update(gust: number, rain: number, river: number, air: number, work: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    this.wind.gain.setTargetAtTime(0.07 + 0.26 * gust, t, 0.5);
    this.windTone.frequency.setTargetAtTime(150 + 260 * gust, t, 0.5);
    this.rain.gain.setTargetAtTime(0.34 * rain, t, 0.4);
    this.river.gain.setTargetAtTime(0.5 * river, t, 0.5);
    this.riverTone.frequency.setTargetAtTime(150 + 420 * river, t, 0.5);
    this.rush.gain.setTargetAtTime(Math.min(0.5, 0.055 * air), t, 0.12);
    this.rushTone.frequency.setTargetAtTime(180 + 55 * air, t, 0.12);
    this.drive.frequency.setTargetAtTime(58 + 60 * work, t, 0.08);
    this.driveGain.gain.setTargetAtTime(0.055 * work, t, 0.08);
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
