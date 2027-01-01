import * as THREE from 'three';
import { NOISE_GLSL } from '../../render/lunar';
import { canvasTex, type Kit } from './kit';

/** What the Lunokhods and the stage that brought them are made of (museum twins in Kaluga, Moscow). */
export function sovietMaterials() {
  const m = (p: THREE.MeshStandardMaterialParameters) => finish(new THREE.MeshStandardMaterial(p), false);
  return {
    enamel: finish(new THREE.MeshStandardMaterial({ color: 0xbab199, metalness: 0.06, roughness: 0.55 }), true),
    bright: m({ color: 0xc9ccce, metalness: 0.95, roughness: 0.2 }),
    alu: m({ color: 0xa4a7aa, metalness: 0.9, roughness: 0.42 }),
    grey: m({ color: 0x6f7477, metalness: 0.75, roughness: 0.5, side: THREE.DoubleSide }),
    steel: m({ color: 0x3c3d3f, metalness: 0.8, roughness: 0.48 }),
    black: m({ color: 0x131415, metalness: 0.15, roughness: 0.62, side: THREE.DoubleSide }),
    inside: m({ color: 0x08090a, metalness: 0, roughness: 0.9, side: THREE.DoubleSide }),
    lens: m({ color: 0x0c171c, metalness: 0.3, roughness: 0.04 }),
    green: m({ color: 0x394a4f, metalness: 0.15, roughness: 0.5 }),
    prism: m({ color: 0xaebcc6, metalness: 1, roughness: 0.16, flatShading: true, side: THREE.DoubleSide }),
    rod: m({ color: 0x8a5a30, metalness: 0.2, roughness: 0.55 }),
    cable: m({ color: 0xb9b098, metalness: 0, roughness: 0.7 }),
    nozzle: m({ color: 0x4a4038, metalness: 0.85, roughness: 0.4, side: THREE.DoubleSide }),
    holed: m({ color: 0xc8bfa8, metalness: 0.1, roughness: 0.5, alphaMap: holes(), alphaTest: 0.5, side: THREE.DoubleSide }),
    lug: m({ color: 0x4b4c4e, metalness: 0.85, roughness: 0.42, alphaMap: holes(), alphaTest: 0.5, side: THREE.DoubleSide }),
    ramp: m({ color: 0x86898b, metalness: 0.8, roughness: 0.45, alphaMap: slots(), alphaTest: 0.5, side: THREE.DoubleSide }),
  };
}
/**
 * Shadow offset wide enough for these round bodies (bars of false shadow at the usual one) and,
 * on the enamel, what years outside leave: the paint gone uneven and yellow, streaks under the
 * seams, scuffs, dust beaten into the lower half, a weave of the glued cloth close up.
 */
function finish(m: THREE.MeshStandardMaterial, paint: boolean): THREE.MeshStandardMaterial {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <shadowmap_vertex>', THREE.ShaderChunk.shadowmap_vertex.replace(/directionalLightShadow\.normalBias|directionalLightShadows\[ i \]\.shadowNormalBias/g, '$& * 3.0'));
    sh.fragmentShader = sh.fragmentShader.replace('#include <shadowmap_pars_fragment>', THREE.ShaderChunk.shadowmap_pars_fragment.split('interleavedGradientNoise( gl_FragCoord.xy ) * PI2').join('0.7'));
    if (!paint) return;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSov, vSovN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSov = position; vSovN = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSov, vSovN;\n${NOISE_GLSL.replace(/lhash12/g, 'sovHash').replace(/lnoised/g, 'sovNoise')}\nfloat sovN(vec2 p) { return sovNoise(p).x; }\nfloat sovRough = 0.0;`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
  {
    // Round the body and up it.
    float ang = atan(vSov.x, vSov.z), rad = length(vSov.xz);
    vec2 q = abs(normalize(vSovN).y) > 0.6 ? vSov.xz : vec2(ang * max(rad, 0.15), vSov.y);
    vec2 t = vec2(q.x * 0.8 - q.y * 0.6, q.x * 0.6 + q.y * 0.8) + vSov.z * 0.37;
    float big = sovN(t * 2.3 + 5.0) * 0.6 + sovN(t * 6.1) * 0.4;
    float mid = sovN(t * 19.0 + 11.0) * 0.6 + sovN(t * 47.0) * 0.4;
    // (Streaks run down walls; a lid or a shelf has none.)
    float wall = 1.0 - smoothstep(0.35, 0.7, abs(normalize(vSovN).y));
    float run = sovN(vec2(q.x * 38.0 + 2.0 * sovN(q * 5.0), q.y * 2.6 + 7.0)) * 0.6 + sovN(vec2(q.x * 90.0, q.y * 5.0)) * 0.4;
    float k = 1.0 - smoothstep(0.002, 0.012, length(fwidth(vSov)));
    diffuseColor.rgb *= mix(vec3(0.80, 0.755, 0.66), vec3(1.04, 1.03, 1.01), smoothstep(0.25, 0.7, big)) * (0.90 + 0.17 * mid);
    diffuseColor.rgb *= 1.0 - 0.30 * smoothstep(0.52, 0.85, run) * smoothstep(0.35, 0.65, big) * wall;
    // Chips and scuffs down to the grey metal.
    float chip = smoothstep(0.80, 0.86, sovN(t * 61.0 + 3.0) * 0.75 + mid * 0.3) * smoothstep(0.45, 0.6, sovN(t * 3.7 + 21.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.20, 0.195), chip * 0.75);
    diffuseColor.rgb *= 1.0 + 0.10 * k * (sovN(vec2(vSov.x + vSov.z, vSov.y) * 620.0) - 0.5);
    sovRough = 0.32 * (big - 0.5) + 0.25 * (mid - 0.5);
  }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = clamp(roughnessFactor + sovRough, 0.2, 1.0);');
  };
  m.customProgramCacheKey = () => (paint ? 'soviet-paint' : 'soviet');
  return m;
}
export type SovietMats = ReturnType<typeof sovietMaterials>;

/** A strip with a row of round lightening holes: one hole per unit of u. */
let holeTex: THREE.CanvasTexture | null = null;
function holes(): THREE.CanvasTexture {
  if (holeTex) return holeTex;
  holeTex = canvasTex(64, 64, (g) => {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#000';
    g.beginPath();
    g.arc(32, 32, 17, 0, Math.PI * 2);
    g.fill();
  });
  holeTex.wrapS = holeTex.wrapT = THREE.RepeatWrapping;
  return holeTex;
}

/** Ramp plating: staggered slots along the way, one pattern per unit of u. */
let slotTex: THREE.CanvasTexture | null = null;
function slots(): THREE.CanvasTexture {
  if (slotTex) return slotTex;
  slotTex = canvasTex(64, 128, (g) => {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 64, 128);
    g.fillStyle = '#000';
    for (let c = 0; c < 4; c++) for (let r = -1; r < 2; r++) g.fillRect(r * 64 + (c % 2 ? 36 : 4), 14 + c * 28, 40, 11);
  });
  slotTex.wrapS = slotTex.wrapT = THREE.RepeatWrapping;
  return slotTex;
}

/** Flat ribbon through points, `w` across, its face turned to `n`; u grows by one every `per` metres. */
export function ribbon(pts: THREE.Vector3[], w: number, n: (i: number) => THREE.Vector3, per = w): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let run = 0;
  const d = new THREE.Vector3(), s = new THREE.Vector3();
  pts.forEach((p, i) => {
    if (i) run += p.distanceTo(pts[i - 1]);
    d.subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]).normalize();
    s.crossVectors(d, n(i)).normalize().multiplyScalar(w / 2);
    pos.push(p.x - s.x, p.y - s.y, p.z - s.z, p.x + s.x, p.y + s.y, p.z + s.z);
    uv.push(run / per, 0, run / per, 1);
    if (i) idx.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2, i * 2 + 1, i * 2 - 1);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A cable or pipe through points. */
export function pipe(k: Kit, pts: THREE.Vector3[], r: number, mat: THREE.Material, parent?: THREE.Object3D, seg = pts.length * 5, around = 6): THREE.Mesh {
  return k.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, around), mat, 0, 0, 0, parent);
}

/** A body of revolution about the axis from `a` toward `b`: pairs of [radius, distance from a]. */
export function turned(k: Kit, a: THREE.Vector3, b: THREE.Vector3, prof: [number, number][], mat: THREE.Material, parent?: THREE.Object3D, seg = 20): THREE.Mesh {
  // (Each corner twice, a hair apart: edges stay sharp instead of being shaded round.)
  const pts: THREE.Vector2[] = [];
  prof.forEach(([r, y], i) => {
    const p = prof[i - 1], q = prof[i + 1], here = new THREE.Vector2(Math.max(r, 1e-4), y);
    if (p && q) {
      const u = new THREE.Vector2(r - p[0], y - p[1]), v = new THREE.Vector2(q[0] - r, q[1] - y), lu = u.length(), lv = v.length();
      if (u.dot(v) < 0.8 * lu * lv) {
        pts.push(here.clone().addScaledVector(u, -Math.min(0.0015, lu * 0.3) / lu), here.clone().addScaledVector(v, Math.min(0.0015, lv * 0.3) / lv));
        return;
      }
    }
    pts.push(here);
  });
  const m = k.add(new THREE.LatheGeometry(pts, seg), mat, a.x, a.y, a.z, parent);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(b, a).normalize());
  return m;
}

/** Red letters on a cone of the body, centred on +z. */
export function lettering(k: Kit, text: string, y0: number, r0: number, y1: number, r1: number, arc: number, parent?: THREE.Object3D): THREE.Mesh {
  const draw = (fill: string, back: string) => canvasTex(512, 128, (g) => {
    g.fillStyle = back;
    g.fillRect(0, 0, 512, 128);
    g.fillStyle = fill;
    g.font = '600 126px "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    [...text].forEach((ch, i) => g.fillText(ch, (512 / text.length) * (i + 0.5), 70));
  });
  const mat = new THREE.MeshStandardMaterial({ color: 0xa31d16, alphaMap: draw('#fff', '#000'), alphaTest: 0.5, metalness: 0, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const m = k.add(new THREE.CylinderGeometry(r1 + 0.004, r0 + 0.004, y1 - y0, 20, 1, true, -arc / 2, arc), mat, 0, (y0 + y1) / 2, 0, parent);
  m.castShadow = false;
  return m;
}

/**
 * The open lid's inside - a mosaic of silicon cells, no two of one shade, each lying a hair out
 * of plane, so that the Sun lights now one, now another - and the radiator it covers. Both under
 * lunar dust: Lunokhod 2 scooped soil with the lid on a crater's wall (9 May 1973) and, closing
 * it, shook the soil out on to the radiator; it overheated, and that was the end of it.
 * Drawn by position in the lid's frame (x, z), so it is sharp at any distance.
 */
export function dustedPanel(kind: 'cells' | 'radiator', radius: number): THREE.MeshStandardMaterial {
  const cells = kind === 'cells';
  const m = new THREE.MeshStandardMaterial({ name: `lunokhod-${kind}`, color: 0xffffff, metalness: 0, roughness: 0.1, side: THREE.DoubleSide });
  m.userData.noWear = true;
  m.userData.takesDust = true;
  const base = cells
    ? /* glsl */ `
    vec2 size = vec2(0.062, 0.041), id = floor(q / size), f = (fract(q / size) - 0.5) * size;
    float on = step(length((id + 0.5) * size) + 0.018, ${(radius * 0.955).toFixed(3)});
    float h = panH(id), h2 = panH(id + 71.0);
    vec3 c = mix(vec3(0.010, 0.016, 0.052), vec3(0.022, 0.042, 0.135), h2);
    c = mix(c, vec3(0.040, 0.022, 0.018), step(0.84, h));
    c = mix(c, vec3(0.035, 0.050, 0.060), step(0.66, h) * step(h, 0.76));
    c = mix(c, vec3(0.055, 0.080, 0.170), step(0.05, h) * step(h, 0.13));
    // Gaps between the cells, and three strings in each with the silver of their contacts.
    vec2 gap = size * 0.5 - abs(f);
    float edge = 1.0 - smoothstep(0.0008, 0.0008 + max(fw, 0.0004), min(gap.x, gap.y));
    float part = abs(abs(f.x) - size.x / 6.0);
    float line = (1.0 - smoothstep(0.0003, 0.0003 + max(fw, 0.0002), part)) * min(1.0, 0.0012 / max(fw, 0.0006));
    c = mix(c, vec3(0.16, 0.17, 0.18), edge * 0.8 * min(1.0, 0.004 / max(fw, 0.002)));
    c = mix(c, vec3(0.22, 0.23, 0.25), line * 0.55);
    c = mix(c, vec3(dot(c, vec3(0.3, 0.5, 0.2))), 0.3) * 0.42;
    panTilt = (vec2(h, h2) - 0.5) * 0.09 * (1.0 - edge);
    panCell = on;
    diffuseColor.rgb = mix(vec3(0.42, 0.39, 0.32), c, on);`
    : /* glsl */ `
    // White plates on the radiator, not quite level with each other.
    vec2 size = vec2(0.19), id = floor(q / size), f = (fract(q / size) - 0.5) * size;
    float edge = 1.0 - smoothstep(0.0006, 0.0006 + max(fw, 0.0006), min(size.x * 0.5 - abs(f.x), size.y * 0.5 - abs(f.y)));
    diffuseColor.rgb = vec3(0.55, 0.55, 0.53) * (0.96 + 0.05 * panH(id)) * (1.0 - 0.35 * edge * min(1.0, 0.003 / max(fw, 0.0015)));
    panTilt = (vec2(panH(id), panH(id + 9.0)) - 0.5) * 0.02;
    panCell = 0.6;`;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPanelDust = m.userData.dustFrom ?? { value: 0.3 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPan; varying mat3 vPanMV;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPan = position; vPanMV = mat3(modelViewMatrix);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
varying vec3 vPan; varying mat3 vPanMV;
uniform float uPanelDust;
${NOISE_GLSL}
float panH(vec2 p) { p = fract(p * vec2(0.1031, 0.1137)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 17.0); }
float panN(vec2 p) { return lnoised(p).x; }
// How thick the dust lies, 0..1: fallen in patches, slid down to the low edge.
float panDust(vec2 q, float fw) {
  float low = smoothstep(0.45, -1.05, (q.y + 0.35 * (panN(q.yx * 2.6 + 17.0) - 0.5) + 0.12 * (panN(q * 9.0 + 2.0) - 0.5)) / ${radius.toFixed(2)});
  float a = panN(q * 1.7 + 3.0) * 0.55 + panN(q * 4.3 + 9.0) * 0.28 + panN(q * 11.0) * 0.17;
  // Runs, where it slid off the glass: narrow and wandering.
  float w = q.x + 0.05 * panN(q * 3.0 + 40.0) + 0.02 * panN(q * 9.0);
  float run = panN(vec2(w * 17.0, q.y * 1.3 + 5.0)) * 0.6 + panN(vec2(w * 43.0, q.y * 2.1)) * 0.4;
  float t = a * 1.25 + low * low * 0.50 - (run - 0.45) * 0.55 - 0.80 + (uPanelDust - 0.5) * 0.8;
  vec2 r = vec2(q.x * 0.79 - q.y * 0.61, q.x * 0.61 + q.y * 0.79);
  float grain = panN(r * 210.0) * 0.6 + panN(q.yx * 470.0) * 0.4;
  float k = 1.0 - smoothstep(0.0015, 0.006, fw);
  // (A thin film lies everywhere: between the grains the glass is never quite clean.)
  return clamp(max(t * 1.5 + (grain - 0.5) * 0.55 * k * smoothstep(-0.1, 0.2, t), 0.09 * uPanelDust * (0.7 + 0.6 * a)), 0.0, 1.0);
}
float panD = 0.0, panCell = 0.0; vec2 panTilt = vec2(0.0);`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
  {
    vec2 q = vPan.xz; float fw = length(fwidth(q)) * 0.7;
    panD = panDust(q, fw);${base}
    vec3 soil = vec3(0.066, 0.064, 0.060) * (0.80 + 0.25 * panN(vec2(q.x * 0.8 - q.y * 0.6, q.x * 0.6 + q.y * 0.8) * 9.0) + 0.16 * panN(vec2(q.x * 0.5 + q.y * 0.87, q.x * 0.87 - q.y * 0.5) * 27.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, soil, smoothstep(0.02, 0.62, panD) * 0.97);
  }`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
  {
    vec2 q = vPan.xz; float e = 0.24;
    // The dust has its own small heaps.
    float fade = 1.0 - smoothstep(0.002, 0.008, length(fwidth(q)));
    vec2 s = panD * fade * vec2(panN(q * 60.0 + vec2(e, 0.0)) - panN(q * 60.0), panN(q * 60.0 + vec2(0.0, e)) - panN(q * 60.0)) * 0.9;
    vec2 g = panTilt * (1.0 - panD) - s;
    normal = normalize(normal + vPanMV * vec3(g.x, 0.0, g.y));
  }`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = mix(mix(0.5, ${cells ? '0.21' : '0.3'}, panCell), 0.97, smoothstep(0.1, 0.4, panD));`)
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = ${cells ? '0.0' : '0.35'} * (1.0 - panD);`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
  // Glass over dark silicon reflects more than bare glass; under dust, nothing.
  material.specularColor = mix(${cells ? 'vec3(0.075, 0.085, 0.11)' : 'material.specularColorBlended'}, vec3(0.004), smoothstep(0.0, 0.16, panD));
  material.specularColorBlended = material.specularColor; // (what the Sun's glint is taken from)`);
  };
  m.customProgramCacheKey = () => `lunokhod-${kind}-${radius}`;
  return m;
}
