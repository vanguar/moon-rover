export type QualityLevel = 'min' | 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  level: QualityLevel;
  pixelRatio: number;
  /** The automatic resolution never goes below this many device pixels per CSS pixel (mush under it). */
  minPixelRatio: number;
  shadowMapSize: number;
  /** Half-size of the real-time sun shadow frustum, metres. */
  shadowRange: number;
  drawDistance: number;
  /** Segments per terrain chunk for LOD level 0..4. */
  lodSegments: number[];
  /** Distance thresholds between LOD levels, metres. (A triangle side seen as more than
   * ~10 px makes a ridge on the horizon a broken line that shifts as the rover drives.) */
  lodDistances: number[];
  rockRadius: number;
  rockDensity: number;
  maxRocks: number;
  dustParticles: number;
  stars: number;
  /** Ground shader variant: 0 = the plain one for the weakest GPUs, 1-3 = craterlet fields (Moon). */
  ground: 0 | 1 | 2 | 3;
  /** Cast shadows inside the ground shader's craterlets. */
  craterShadows: boolean;
  /** Subdivision of the cobbles' and the gravel's shapes (3 = full). */
  rockDetail: 1 | 2 | 3;
  gravelDetail: 1 | 2 | 3;
  /** Boulders and outcrops beyond this distance use coarse shapes and cast no real-time shadow, metres. */
  rockLod: number;
  /** Cobbles farther than this cast no real-time shadow, metres. */
  rockShadowRange: number;
  /** Rocks smaller than this (radius / distance) are not drawn. */
  rockMinAngle: number;
  /** Share of the rover's triangles kept (src/render/modelDetail.ts), 1 = the full model. */
  roverDetail: number;
}

const PRESETS: Record<QualityLevel, Omit<QualitySettings, 'level' | 'pixelRatio'> & { maxPixelRatio: number }> = {
  // The weakest phones and integrated GPUs: a few hundred thousand triangles a frame.
  min: {
    maxPixelRatio: 1, minPixelRatio: 0.55, shadowMapSize: 1024, shadowRange: 20, drawDistance: 900,
    lodSegments: [128, 64, 32, 16, 8], lodDistances: [40, 150, 400, 800],
    rockRadius: 64, rockDensity: 0.3, maxRocks: 1200, dustParticles: 600, stars: 1500,
    ground: 0, craterShadows: false, rockDetail: 1, gravelDetail: 1, rockLod: 90, rockShadowRange: 25, rockMinAngle: 0.004, roverDetail: 0.3,
  },
  low: {
    maxPixelRatio: 1.25, minPixelRatio: 0.75, shadowMapSize: 2048, shadowRange: 30, drawDistance: 1600,
    lodSegments: [128, 64, 32, 16, 8], lodDistances: [90, 340, 900, 1700],
    rockRadius: 110, rockDensity: 0.45, maxRocks: 2500, dustParticles: 1200, stars: 2500,
    ground: 1, craterShadows: false, rockDetail: 2, gravelDetail: 1, rockLod: 100, rockShadowRange: 45, rockMinAngle: 0.002, roverDetail: 0.5,
  },
  medium: {
    maxPixelRatio: 1.25, minPixelRatio: 0.75, shadowMapSize: 2048, shadowRange: 40, drawDistance: 2600,
    lodSegments: [128, 64, 32, 16, 8], lodDistances: [150, 580, 1500, 2700],
    rockRadius: 170, rockDensity: 0.7, maxRocks: 6000, dustParticles: 2500, stars: 4500,
    ground: 1, craterShadows: true, rockDetail: 3, gravelDetail: 2, rockLod: 130, rockShadowRange: 100, rockMinAngle: 0.0012, roverDetail: 1,
  },
  high: {
    maxPixelRatio: 1.5, minPixelRatio: 0.75, shadowMapSize: 4096, shadowRange: 50, drawDistance: 3800,
    lodSegments: [256, 128, 64, 32, 16], lodDistances: [90, 380, 900, 1900],
    rockRadius: 240, rockDensity: 1.0, maxRocks: 12000, dustParticles: 5000, stars: 7000,
    ground: 2, craterShadows: true, rockDetail: 3, gravelDetail: 3, rockLod: 160, rockShadowRange: Infinity, rockMinAngle: 0.0012, roverDetail: 1,
  },
  ultra: {
    maxPixelRatio: 3, minPixelRatio: 0.75, shadowMapSize: 4096, shadowRange: 70, drawDistance: 5000,
    lodSegments: [256, 128, 64, 32, 16], lodDistances: [140, 500, 1200, 2500],
    rockRadius: 320, rockDensity: 1.2, maxRocks: 20000, dustParticles: 8000, stars: 9000,
    ground: 3, craterShadows: true, rockDetail: 3, gravelDetail: 3, rockLod: 160, rockShadowRange: Infinity, rockMinAngle: 0.0012, roverDetail: 1,
  },
};

export const isMobile: boolean = (() => {
  const ua = navigator.userAgent;
  const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 1;
  // (Safari on an iPad calls itself a Mac; no Mac has a touch screen.)
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) || (touch && Math.min(screen.width, screen.height) < 900);
})();

export const LEVEL_ORDER: QualityLevel[] = ['min', 'low', 'medium', 'high', 'ultra'];
const AUTO_KEY = 'moon-rover-autoq';
/**
 * Version of what the memory measured. Raised when the renderer's cost changes a lot,
 * so devices re-learn their level: v2 - buffers and the LRV console no longer re-sent
 * whole every frame (the stalls made many phones look a level slower than they are);
 * v3 - Mars no longer drawn twice, lighter low levels, slow devices no longer pass for normal.
 */
const AUTO_VERSION = 3;
/** A level found too slow is retried after this long (a hot phone, a storm, an update). */
const CEILING_DAYS = 14;

/**
 * What automatic quality settled on for this device in earlier sessions: the level it
 * ran at, whether it had headroom left (then the next session tries one level up),
 * and the lowest level found too slow (not probed again for CEILING_DAYS).
 */
interface AutoMemory {
  v: number;
  level: QualityLevel;
  headroom?: boolean;
  ceiling?: QualityLevel;
  /** When the ceiling was found, ms since 1970. */
  ceilingAt?: number;
}

function loadAutoMemory(): AutoMemory | null {
  try {
    const m = JSON.parse(localStorage.getItem(AUTO_KEY) ?? 'null') as AutoMemory | null;
    if (!m || m.v !== AUTO_VERSION || !LEVEL_ORDER.includes(m.level)) return null;
    if (m.ceiling && !(Date.now() - (m.ceilingAt ?? 0) < CEILING_DAYS * 864e5)) {
      m.ceiling = undefined;
      m.ceilingAt = undefined;
    }
    return m;
  } catch {
    return null;
  }
}

/** Remember the level automatic quality ended up with (see Game.adaptQuality). */
export function saveAutoQuality(level: QualityLevel, headroom: boolean, tooSlow?: QualityLevel): void {
  try {
    const prev = loadAutoMemory();
    let ceiling = prev?.ceiling, ceilingAt = prev?.ceilingAt;
    if (tooSlow && (!ceiling || LEVEL_ORDER.indexOf(tooSlow) <= LEVEL_ORDER.indexOf(ceiling))) {
      ceiling = tooSlow;
      ceilingAt = Date.now();
    }
    localStorage.setItem(AUTO_KEY, JSON.stringify({ v: AUTO_VERSION, level, headroom, ceiling, ceilingAt } satisfies AutoMemory));
  } catch {
    /* storage unavailable */
  }
}

export function autoQuality(): QualityLevel {
  // Learned on this device: start where it settled, one level up if there was headroom
  // (but never at a level that already proved too slow).
  const m = loadAutoMemory();
  if (m) {
    const i = LEVEL_ORDER.indexOf(m.level);
    const up = LEVEL_ORDER[Math.min(i + 1, LEVEL_ORDER.length - 1)];
    const cap = m.ceiling ? LEVEL_ORDER.indexOf(m.ceiling) - 1 : LEVEL_ORDER.length - 1;
    return m.headroom && LEVEL_ORDER.indexOf(up) <= cap ? up : m.level;
  }
  // First run: a guess from the hardware, corrected by a measurement while the game loads
  // (Game.calibrate) and in the first seconds of driving.
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const gpu = gpuName();
  if (/SwiftShader|llvmpipe|Basic Render|Software/i.test(gpu)) return 'min';
  if (isMobile) {
    if (mem <= 2) return 'min';
    // Entry-level phone GPUs: Mali-4xx/T/G3x/G5x, Adreno up to 61x, PowerVR Rogue GE.
    if (mem <= 3 || /Mali-(4|T|G3|G5)|Adreno[^0-9]*([1-5]\d\d|6[01]\d)\b|PowerVR.*(GE|SGX)/i.test(gpu)) return 'low';
    return mem >= 6 && (navigator.hardwareConcurrency ?? 4) >= 8 ? 'high' : 'medium';
  }
  // Integrated GPUs start one level lower (Apple's are fine).
  return /Intel|UHD|Iris|Mali|Adreno|PowerVR/i.test(gpu) ? 'medium' : 'high';
}

/** Has automatic quality already learned this device's level (see saveAutoQuality)? */
export function autoQualityKnown(): boolean {
  return loadAutoMemory() !== null;
}

/** The GPU as the browser names it ('' when hidden); asked once. */
let gpu: string | null = null;
export function gpuName(): string {
  return (gpu ??= readGpuName());
}

function readGpuName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext(); // phones allow only a few contexts
    return name;
  } catch {
    return '';
  }
}

export function makeQuality(level: QualityLevel): QualitySettings {
  const p = PRESETS[level];
  const { maxPixelRatio, ...rest } = p;
  return { level, pixelRatio: Math.min(window.devicePixelRatio || 1, maxPixelRatio), ...rest };
}

const STORE_KEY = 'moon-rover-settings';

export interface UserSettings {
  quality: QualityLevel | 'auto';
  world: 'moon' | 'mars';
  rover: { moon: string; mars: string };
  /** Landing site chosen on each world (src/world.ts). */
  site: { moon?: string; mars?: string };
  /** Mars weather: 'auto' cycles calm / dust devils / storms. */
  weather: 'auto' | 'calm' | 'devils' | 'storm';
  tiltSteering: boolean;
  volume: number;
}

export function loadSettings(): UserSettings {
  const def: UserSettings = {
    quality: 'auto', tiltSteering: false, volume: 0.8, world: 'moon', rover: { moon: 'lrv', mars: 'perseverance' }, site: {}, weather: 'auto',
  };
  try {
    const s = localStorage.getItem(STORE_KEY);
    if (!s) return def;
    const v = JSON.parse(s) as Partial<UserSettings>;
    return { ...def, ...v, rover: { ...def.rover, ...(v.rover ?? {}) }, site: { ...(v.site ?? {}) } };
  } catch {
    return def;
  }
}

export function saveSettings(s: UserSettings): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}
