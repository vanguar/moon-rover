import * as THREE from 'three';
import { rng, smooth } from '../venus/noise';
import { TOUCH } from '../venus/device';
import { ashore, bedY, flood, halfWidth, LAKE_Z, liquidLevel, riverX, SEA } from './plan';
import { COMMON, HEIGHT, PLANET, shared } from './shaders';
import { RIPPLES, rippleUniforms } from './ripples';

/**
 * Liquid methane as it is seen: the banks, hills and the machine mirrored in it (drawn a second time from below the
 * surface), the bed bent and dimmed through it (the picture behind it, copied before it is drawn), waves carried by
 * the current, foam where it runs over stones, the waves of whatever moves in it (ripples.ts). Refraction 1.29, so it mirrors a
 * little less than water; the brown is silt and dissolved organics (their amount is invented).
 */
const TILE = 256;

/** A patch of waves that tiles: r, g slopes, b height. Sixty-four of them, mostly along +z, each with a whole number of crests. */
function waveTexture(): THREE.DataTexture {
  const r = rng(3, 9, 901), W = 64, sx = new Float32Array(TILE * TILE), sz = new Float32Array(TILE * TILE), h = new Float32Array(TILE * TILE);
  const sin = new Float32Array(TILE), cos = new Float32Array(TILE);
  for (let i = 0; i < TILE; i++) {
    sin[i] = Math.sin((i / TILE) * 2 * Math.PI);
    cos[i] = Math.cos((i / TILE) * 2 * Math.PI);
  }
  for (let n = 0; n < W; n++) {
    const k = 2 * 22 ** ((n + r()) / W), a = (r() + r() + r() - 1.5) * 1.7, kx = Math.round(k * Math.sin(a)), kz = Math.round(k * Math.cos(a)), l = Math.hypot(kx, kz) || 1, ph = Math.floor(r() * TILE);
    const slope = (0.75 + 0.5 * r()) * l ** -0.62;
    for (let j = 0, o = 0; j < TILE; j++)
      for (let i = 0; i < TILE; i++, o++) {
        const q = (kx * i + kz * j + ph) & (TILE - 1);
        h[o] += (slope / l) * sin[q];
        sx[o] += ((slope * kx) / l) * cos[q];
        sz[o] += ((slope * kz) / l) * cos[q];
      }
  }
  const d = new Uint8Array(TILE * TILE * 4), rms = (f: Float32Array) => Math.sqrt(f.reduce((s, v) => s + v * v, 0) / f.length), rs = Math.hypot(rms(sx), rms(sz)), rh = rms(h);
  for (let o = 0; o < h.length; o++) {
    // Crests a little sharper than troughs.
    const crest = 1 + 0.35 * (h[o] / rh);
    d.set([128 + (sx[o] / rs) * crest * 36, 128 + (sz[o] / rs) * crest * 36, 128 + (h[o] / rh) * 36, 255], o * 4);
  }
  const t = new THREE.DataTexture(d, TILE, TILE);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

const FLOW = /* glsl */ `
uniform sampler2D uWaves;
/** Waves on a sheet that runs: two copies of the pattern take turns, so that it never stretches. xy slope, z height (each about 1 rms). */
vec3 waves(vec2 p, vec2 v, float size, vec2 dx, vec2 dy, float beat) {
  vec3 o = vec3(0.0);
  for (int k = 0; k < 2; k++) {
    float t = fract(uTime * beat + 0.5 * float(k)), w = 1.0 - abs(2.0 * t - 1.0);
    vec2 q = (p - v * (t - 0.5) / beat) / size + float(k) * vec2(0.37, 0.71) + floor(uTime * beat + 0.5 * float(k)) * vec2(0.317, 0.183);
    o += w * (textureGrad(uWaves, q, dx / size, dy / size).rgb - 0.502);
  }
  return o * 7.08 * 1.22;
}
/** How fast it runs: slower toward the banks and over the lake. */
float swift(vec2 r, float z) { if (SEA == 1) return 0.05; return (0.5 + 0.75 * uFlood.y) * max(0.0, 1.0 - r.x * r.x) * (1.0 - 0.72 * smoothstep(178.0, 218.0, z)); }
`;

export class Water {
  readonly mesh: THREE.Mesh;
  private target = new THREE.WebGLRenderTarget(4, 4, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  private behind = new THREE.FramebufferTexture(4, 4);
  private size = new THREE.Vector2();
  private eye = new THREE.PerspectiveCamera();
  private uniforms;
  private n = new THREE.Vector3();
  private p = new THREE.Vector3();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor() {
    const rows = 640, cols = 44, pos = new Float32Array((rows + 1) * (cols + 1) * 3), river = new Float32Array((rows + 1) * (cols + 1) * 2), idx: number[] = [];
    for (let j = 0, k = 0; j <= rows; j++) {
      const z = -262 + (j / rows) * 540, w = halfWidth(z) + 34;
      for (let i = 0; i <= cols; i++, k++) {
        const off = (i / cols - 0.5) * 2 * w;
        pos.set([riverX(z) + off, bedY(z), z], k * 3);
        // Across: 0 in the middle, 1 where it hardly moves; and how much deeper it stands over the basin.
        river.set([off / (w - 25), (liquidLevel(z, 1) - bedY(z)) - 1], k * 2);
        if (i < cols && j < rows) idx.push(k, k + cols + 1, k + 1, k + 1, k + cols + 1, k + cols + 2);
      }
    }
    const g = SEA ? sheet() : new THREE.BufferGeometry();
    if (!SEA) {
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aRiver', new THREE.BufferAttribute(river, 2));
      g.setIndex(idx);
    }
    this.uniforms = {
      ...shared, ...rippleUniforms, uWaves: { value: waveTexture() }, uMirror: { value: this.target.texture }, uMirrorM: { value: new THREE.Matrix4() },
      uBehind: { value: this.behind }, uScreen: { value: this.size }, uAt: { value: new THREE.Vector2() },
    };
    this.mesh = new THREE.Mesh(g, this.material());
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    // Everything solid and the sky are in the picture by now: keep it, to be bent.
    this.mesh.onBeforeRender = (r) => {
      r.getDrawingBufferSize(this.size);
      if (this.behind.image.width !== this.size.x || this.behind.image.height !== this.size.y) {
        this.behind.dispose();
        this.behind = this.uniforms.uBehind.value = new THREE.FramebufferTexture(this.size.x, this.size.y);
        this.behind.minFilter = this.behind.magFilter = THREE.LinearFilter;
      }
      r.copyFramebufferToTexture(this.behind);
    };
  }

  /** The world as the surface mirrors it. others: what is not to be drawn for it (sky, drops, vapour). */
  reflect(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, others: THREE.Object3D[]): void {
    this.mesh.visible = flood.depth > 0.03 && camera.position.z < flood.front + 420;
    // (By the sea the sheet goes with the eye, out to the horizon.)
    if (SEA) this.uniforms.uAt.value.set(camera.position.x, camera.position.z);
    if (!this.mesh.visible) return;
    const share = TOUCH ? 0.4 : 0.6, W = Math.max(64, Math.round(renderer.domElement.width * share)), H = Math.max(64, Math.round(renderer.domElement.height * share));
    if (this.target.width !== W || this.target.height !== H) this.target.setSize(W, H);
    // The plane of the river where the player is: it falls a little toward the basin.
    const { n, p, a, b, eye } = this, z = Math.min(camera.position.z, flood.front - 8), y = liquidLevel(z, flood.depth), fall = z < LAKE_Z && !SEA ? 0.007 : 0;
    n.set(0, 1, fall).normalize();
    p.set(camera.position.x, y, z);
    a.copy(camera.position).sub(p);
    if (a.dot(n) <= 0.02) return;
    eye.position.copy(camera.position).addScaledVector(n, -2 * a.dot(n));
    camera.getWorldDirection(b);
    b.addScaledVector(n, -2 * b.dot(n));
    eye.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    eye.up.addScaledVector(n, -2 * eye.up.dot(n)).negate();
    eye.lookAt(a.copy(eye.position).add(b));
    eye.updateMatrixWorld();
    eye.projectionMatrix.copy(camera.projectionMatrix);
    eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.uniforms.uMirrorM.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(eye.projectionMatrix).multiply(eye.matrixWorldInverse);
    const shown = others.filter((o) => o.visible);
    for (const o of [...shown, this.mesh]) o.visible = false;
    shared.uClip.value.set(n.x, n.y, n.z, -n.dot(p) + 0.03);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, eye);
    renderer.setRenderTarget(null);
    shared.uClip.value.set(0, 0, 0, 1);
    for (const o of [...shown, this.mesh]) o.visible = true;
  }

  private material(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `${COMMON}${FLOW}
      attribute vec2 aRiver; uniform vec2 uAt; varying vec3 vP, vFlat; varying vec2 vR;
      void main() {
        vR = aRiver; vP = position;
#if SEA
        vP.xz += uAt; vFlat = vP; vP.y += 0.010 * smoothstep(60.0, 20.0, length(position.xz)) * waves(vP.xz, vec2(0.25, 0.9), 9.0, vec2(0.6, 0.0), vec2(0.0, 0.6), 0.16).z;
        gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0); return;
#endif
        float q = uFlood.x - position.z + 5.0 * (swell(position.xz / 7.0) - 0.5);
        vP.y = position.y + (uFlood.y + aRiver.y) * (1.0 - exp(-max(q, 0.0) / 11.0)); vFlat = vP;
        // The long swells lift the sheet itself.
        float v = swift(vR, position.z), l = length(position.xz - cameraPosition.xz);
        vP.y += (0.012 + 0.030 * v) * smoothstep(60.0, 20.0, l) * waves(position.xz, vec2(0.0, v), 9.0, vec2(0.6, 0.0), vec2(0.0, 0.6), 0.31).z;
        gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
      }`,
      fragmentShader: /* glsl */ `${COMMON}${HEIGHT}${PLANET}${FLOW}${RIPPLES}
      uniform sampler2D uMirror, uBehind; uniform mat4 uMirrorM; uniform vec2 uScreen;
      varying vec3 vP, vFlat; varying vec2 vR;
      /** Froth: walls between bubbles and holes, thicker the more there is of it. */
      float web(vec2 p, float much) {
        ivec2 c = ivec2(floor(p)); vec2 f = fract(p); float a = 9.0, b = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { ivec2 k = ivec2(i, j); vec2 o = vec2(k) + 0.12 + 0.76 * hash(c + k) - f; float d = dot(o, o); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
        float wall = sqrt(b) - sqrt(a), w = 0.14 + 0.95 * much; return smoothstep(w, w * 0.30, wall);
      }
      void main() {
        if (uFlood.y < 0.02) discard;
        vec2 p = vP.xz; Rip own = ripples(p); float ground = height(p), depth = vP.y + own.h - ground
#if SEA
          + 0.016 * sin(uTime * 1.05 + 7.0 * swell(p / 11.0)) + 0.010 * sin(uTime * 1.7 + 9.0 * swell(p / 5.0))
#endif
          , q = uFlood.x - p.y + 5.0 * (swell(p / 7.0) - 0.5);
        if (depth < 0.003 || q < 0.0) discard;
        vec3 ray = vP - cameraPosition; float dist = length(ray); ray /= dist;
        vec2 dx = dFdx(p), dy = dFdy(p); float fp = max(length(dx), length(dy));
        // The current: along the bed, dragged by shallows, turned aside by what it climbs.
        float v = swift(vR, p.y) * (0.35 + 0.65 * smoothstep(0.0, 0.9, depth));
        vec2 bed = texture2D(uNearS, (p / 0.5 + 512.5) / 1024.0).rg, run = normalize(vec2((swell(p / 13.0) - 0.5) * 0.9 + 0.22 * cos(p.y / 56.0), 1.0));
        float climb = dot(run, bed); run = normalize(run - bed * min(1.6, max(0.0, climb) * 3.0 / (0.12 + dot(bed, bed)) * 0.25) * smoothstep(1.2, 0.1, depth));
        vec2 flow = run * v;
        float shoal = exp(-depth * 2.2), lively = 0.28 + 0.80 * v + 0.55 * v * shoal + 0.35 * uStorm.z * length(uWind.xy) * 0.4;
        float gusts = 0.55 + 0.9 * swell(p / 17.0 - uTime * vec2(0.012, 0.05)), l1 = 1.0 - smoothstep(0.9, 5.0, fp), l2 = 1.0 - smoothstep(0.35, 1.8, fp), l3 = 1.0 - smoothstep(0.06, 0.5, fp);
        vec3 w1 = waves(p, flow, 9.0, dx, dy, 0.31), w2 = waves(p + 31.0, flow * 0.92, 3.3, dx, dy, 0.42), w3 = waves(p.yx * vec2(1.0, -1.0) + 7.0, vec2(flow.y, -flow.x) * 0.85, 1.15, dx, dy, 0.63);
#if SEA
        // The sea lies still but where the wind comes down on it: below some 0.5 m/s it raises nothing (Hayes et al. 2013); above, dark patches of small waves wander over the mirror.
        { float paw = smoothstep(0.50, 0.72, swell(p / 41.0 - uWind.zw / 41.0) * 0.72 + 0.28 * swell(p / 13.0 - uWind.zw / 20.0)) * smoothstep(0.20, 0.75, length(uWind.xy)); lively = 0.075 + 0.62 * paw + 0.30 * uStorm.z; gusts = 1.0;
          flow = uWind.xy / max(0.05, length(uWind.xy)); }
        // (Lengths of 4, 1.5 and 0.5 m run 0.9, 0.55 and 0.3 m/s at this gravity.)
        w1 = waves(p, flow * 0.90, 9.0, dx, dy, 0.16); w2 = waves(p + 31.0, flow * 0.55, 3.3, dx, dy, 0.25); w3 = waves(p.yx * vec2(1.0, -1.0) + 7.0, vec2(flow.y, -flow.x) * 0.30, 1.15, dx, dy, 0.40); flow = vec2(0.03, 0.012);
#endif
        vec2 s = lively * gusts * (0.034 * l1 * w1.xy + 0.036 * l2 * w2.xy + 0.024 * l3 * vec2(-w3.y, w3.x));
        // Over bars and stones the surface echoes the bed: standing waves.
        s += 0.42 * v * shoal * clamp(bed, -0.6, 0.6) + 0.055 * v * shoal * l2 * vec2(0.25, 1.0) * sin(p.y * 5.2 + 3.0 * swell(p * 0.7) * 3.0 + 1.6 * p.x * (swell(p / 5.0) - 0.5));
        // The machine's own waves, and where they run the small ones of the wind are smoothed.
        s *= 1.0 - 0.45 * smoothstep(0.0, 0.5, own.foam); s += own.s * (1.0 - smoothstep(0.10, 0.40, fp));
        // The station in the stream: what it leaves downstream.
        float churn = 0.75 * own.foam;
        for (int i = 7; i < 8; i++) {
          vec4 b = uBlob[i]; if (dist > 40.0 || abs(b.y - vP.y) > 0.62) continue;
          vec2 o = p - b.xz; float d = length(o); if (d > 5.0) continue;
          float r = b.w * 1.35, e = max(0.0, d - r), move = v * 0.6;
          s += l3 * o / max(d, 0.05) * (0.035 + 0.06 * move) * sin(15.5 * e - 4.6 * uTime + float(i)) * exp(-1.25 * e);
          vec2 back = flow; float m = length(back);
          if (m > 0.15) { back /= m; float a = dot(o, back), c = abs(dot(o, vec2(-back.y, back.x)));
            float vee = exp(-7.0 * abs(c - 0.36 * a - r * 0.6)) * exp(-0.45 * max(a, 0.0)) * smoothstep(-0.2, 0.3, a);
            s += min(m, 1.5) * 0.21 * vee * (back + sign(dot(o, vec2(-back.y, back.x))) * vec2(-back.y, back.x)); churn += min(m, 1.5) * (0.30 * vee + 0.20 * swell(p * 2.3) * exp(-3.0 * c) * exp(-0.8 * max(a, 0.0)) * smoothstep(0.0, 0.3, a)); }
          churn += (0.10 + 0.22 * move) * smoothstep(0.16, 0.0, e);
        }
        if (uStorm.z > 0.02 && fp < 0.05) for (int j = 0; j < 3; j++) {
          float beat = 0.55 + 0.1 * float(j); vec2 g = p * (1.9 + 0.7 * float(j)) + float(j) * 17.3; ivec2 id = ivec2(floor(g)); vec2 h = hash(id + j * 313); float t = fract(uTime * beat + h.x);
          vec2 o = fract(g) - 0.3 - 0.4 * hash(id + ivec2(floor(uTime * beat + h.x)) * 31); float d = length(o), r = t * 0.44, k = step(h.y, uStorm.z * 0.8) * (1.0 - t) * (1.0 - t) * smoothstep(0.05, 0.012, fp);
          s += k * 0.30 * sin((d - r) * 62.0) * exp(-abs(d - r) * 20.0) * o / max(d, 0.02);
        }
        s *= mix(0.42, 1.0, smoothstep(0.02, 0.35, -ray.y)); float len2 = length(s); s *= min(1.0, 0.75 / max(len2, 1e-3));
        vec3 n = normalize(vec3(-s.x, 1.0, -s.y - 0.007 * float(1 - SEA))); if (dot(n, -ray) < 0.02) n = normalize(n - ray * (0.04 - dot(n, -ray)));
        // How much it mirrors: less when far waves too small to see turn their faces to us (Bruneton et al. 2010).
        float c = max(0.0, dot(n, -ray)), hidden = lively * gusts * 0.075 * smoothstep(0.05, 1.5, fp), fr = 0.016 + 0.984 * pow(1.0 - c, 5.0 * exp(-2.69 * hidden)) / (1.0 + 22.7 * pow(hidden, 1.5));
        fr = min(1.0, fr * 1.5); // (a little more than methane would: the light is so dim that one would miss the waves)
        vec3 r = reflect(ray, n); r.y = max(r.y, 0.015); r = normalize(r);
        // The place this ray would meet some way off, found in the mirrored picture; a wavy surface draws it out downward.
        vec3 sky = mirrored(r, 0.10 + 3.0 * hidden + 0.25 * l3 * lively), image = vec3(0.0); float weight = 0.0;
        float blur = clamp(3.2 * hidden * 10.0 + 0.9 * lively * l2, 0.0, 4.0);
        for (int k = -1; k <= 1; k++) {
          vec3 r1 = normalize(r + vec3(0.0, float(k) * (0.012 + 0.35 * hidden), 0.0)); vec4 m = uMirrorM * vec4(vFlat + r1 * min(26.0, 5.0 + dist), 1.0); vec2 uv = m.xy / m.w;
          vec2 rim = smoothstep(vec2(-0.02), vec2(0.03), uv) * smoothstep(vec2(1.02), vec2(0.97), uv); vec4 t = textureLod(uMirror, clamp(uv, 0.002, 0.998), blur);
          float a = t.a * rim.x * rim.y * step(0.0, m.w); if (a > 0.002) image += unshown(t.rgb / max(t.a, 0.01)) * a; weight += a;
        }
        vec3 mirror = sky * (1.0 - weight / 3.0) + image / 3.0;
        // Down through it: the bed, bent, dimmed and browned.
        float away = depth / max(0.30, c), murk = clamp(0.25 + 0.42 * v + 0.35 * smoothstep(0.4, 1.8, uFlood.y) - 0.35 * smoothstep(180.0, 225.0, p.y) + 0.9 * own.mud, 0.0, 1.0);
        vec2 at = gl_FragCoord.xy / uScreen, bend = (viewMatrix * vec4(n.x, 0.0, n.z, 0.0)).xy * vec2(uScreen.y / uScreen.x, 1.0) * min(depth, 1.2) * 0.55 / max(1.0, dist * 0.35);
        vec3 below = unshown(texture2D(uBehind, clamp(at + bend, 0.001, 0.999)).rgb);
        #if SEA
        murk = clamp(0.06 + 0.9 * own.mud, 0.0, 1.0);
#endif
        vec3 dim = exp(-away * mix(vec3(0.20, 0.33, 0.60), vec3(1.35, 2.05, 3.30), murk));
        // Silt lit from above; the backs of the waves glow a little, thin there.
        vec3 silt = mix(vec3(0.020, 0.0095, 0.0036), vec3(0.046, 0.0205, 0.0074), murk) * daylight() * (1.0 + 3.4 * max(0.0, dot(normalize(ray.xz + 1e-4), s)) + 0.10 * w1.z * l1);
        vec3 body = below * dim + silt * (1.0 - dim);
        vec3 col = mix(body, mirror, fr);
        vec3 hs = normalize(uSun - ray); col += (1.0 - uStorm.x) * pow(max(0.0, dot(n, hs)), 420.0) * vec3(4.5, 2.3, 0.80) * fr * 6.0;
        // Foam (less than on water: methane has a quarter of its surface tension) rides with the current and tears into threads; thick at the head of the flood and over stones, thin lines in the slack.
        float head = exp(-q / 4.5), riffle = v * shoal * smoothstep(0.16, 0.6, length(bed) + 0.2 * v);
        // Flecks gather in long broken lines between the threads of the current.
        float line = abs(2.0 * swell(p / vec2(3.4, 21.0) + vec2(0.0, -uTime * v / 21.0)) - 1.0), drift = 0.30 * smoothstep(0.075, 0.0, line) * smoothstep(0.50, 0.66, swell(p / 6.0 + vec2(3.0, -uTime * v / 6.0))) * min(1.0, 2.0 * v);
        float much = clamp(0.62 * head + 0.70 * riffle + drift + 0.45 * churn + 0.35 * exp(-depth * 26.0) * v, 0.0, 1.0), foam = 0.0;
        if (much > 0.03) {
          float tear = swell(p * 1.9 - flow * uTime * 1.9), thin = clamp(much * (0.45 + 1.1 * tear), 0.0, 1.0);
          for (int k = 0; k < 2; k++) {
            float t = fract(uTime * 0.21 + 0.5 * float(k)); vec2 o = p - flow * (t - 0.5) / 0.21 + float(k) * 11.0; o += 0.85 * vec2(swell(o * 0.9), swell(o * 0.9 + 9.0)) + 0.16 * vec2(swell(o * 6.0), swell(o * 6.0 + 5.0));
            float torn = swell(o * 2.6 + 4.0), dense = clamp(thin * (0.35 + 1.5 * torn), 0.0, 1.0);
            foam += (1.0 - abs(2.0 * t - 1.0)) * mix(clamp((0.25 + 0.75 * web(o * 1.7, dense)) * mix(web(o * 6.3 + 3.0, dense), web(o * 15.0 + 7.0, dense), smoothstep(0.40, 0.62, swell(o * 1.3 + 21.0))) * smoothstep(0.22, 0.62, torn + 0.35 * thin) * 1.25, 0.0, 1.0), 0.6 * dense, smoothstep(0.005, 0.030, fp));
          }
          foam *= smoothstep(0.06, 0.55, thin);
        }
        float fine = 0.84 + 0.32 * nz(p * 2.3).a;
        col = mix(col, vec3(0.44, 0.45, 0.48) * skyLight(normalize(vec3(-s.x * 2.0, 1.0, -s.y * 2.0))) * fine, clamp(foam, 0.0, 1.0) * 0.66);
        col += lampLight(vP, n) * (0.006 + 0.035 * foam);
        // (The land behind is already veiled by the haze: only the liquid's own light is.)
        gl_FragColor = show(fogged(col, ray, dist), smoothstep(0.003, 0.035, depth));
      }`,
    });
  }
}

/** How near and strong the river is to a listener, 0..1. */
export const nearness = (x: number, z: number): number => {
  if (SEA) return 0.16 / (1 + ashore(x, z) / 14);
  if (flood.depth <= 0.05) return 0;
  const w = Math.min(z, flood.front - 4), d = Math.hypot(Math.max(0, Math.abs(x - riverX(w)) - halfWidth(w)), z - w);
  return smooth(0, 1, 0.4 + 0.3 * flood.depth) / (1 + d / 22);
};

/** A level sheet round the eye, out to where the haze takes it: rings that widen outward. */
function sheet(): THREE.BufferGeometry {
  const ROUND = 120, RINGS = 90, pos: number[] = [0, 0, 0], idx: number[] = [];
  for (let j = 0; j < RINGS; j++)
    for (let i = 0; i < ROUND; i++) {
      const a = ((i + 0.5 * (j & 1)) / ROUND) * 2 * Math.PI, r = 0.5 * 1.135 ** j, n = (i + 1) % ROUND, o = 1 + j * ROUND;
      pos.push(r * Math.sin(a), 0, r * Math.cos(a));
      if (!j) idx.push(0, o + i, o + n);
      else if (j & 1) idx.push(o - ROUND + i, o + i, o - ROUND + n, o - ROUND + n, o + i, o + n);
      else idx.push(o - ROUND + i, o + i, o + n, o - ROUND + i, o + n, o - ROUND + n);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aRiver', new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}
