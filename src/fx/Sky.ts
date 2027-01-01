import * as THREE from 'three';
import { Lensflare, LensflareElement } from 'three/addons/objects/Lensflare.js';
import { mulberry32 } from '../terrain/TerrainData';
import { dataUrl } from '../version';

/** Unit vector for azimuth (deg, from north, clockwise) and elevation (deg). North = -z, east = +x. */
export function azElToDir(azDeg: number, elDeg: number): THREE.Vector3 {
  const az = THREE.MathUtils.degToRad(azDeg), el = THREE.MathUtils.degToRad(elDeg);
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}

function radialTexture(stops: [number, string][], size = 128): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) grd.addColorStop(o, col);
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function earthTexture(): THREE.CanvasTexture {
  // Procedural Earth: oceans, continents from value noise, cloud bands, polar ice.
  const W = 512, H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const img = g.createImageData(W, H);
  const rnd = mulberry32(3);
  const grid = Array.from({ length: 33 * 17 }, () => rnd());
  const vn = (x: number, y: number, f: number) => {
    const gx = (x * f) % 32, gy = Math.min(y * f, 15.999);
    const ix = Math.floor(gx), iy = Math.floor(gy), tx = gx - ix, ty = gy - iy;
    const s = (t: number) => t * t * (3 - 2 * t);
    const a = grid[iy * 33 + ix], b = grid[iy * 33 + ((ix + 1) % 32)];
    const cc = grid[(iy + 1) * 33 + ix], d = grid[(iy + 1) * 33 + ((ix + 1) % 32)];
    return a + (b - a) * s(tx) + (cc - a) * s(ty) + (a - b - cc + d) * s(tx) * s(ty);
  };
  for (let y = 0; y < H; y++) {
    const lat = (y / H - 0.5) * Math.PI;
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H;
      const land = vn(u, v, 4) * 0.6 + vn(u * 2, v * 2, 4) * 0.3 + vn(u * 4, v * 4, 4) * 0.1;
      const cloud = vn(u * 3 + 0.3, v * 3, 4) * 0.6 + vn(u * 8, v * 8, 4) * 0.4;
      let r = 18, gg = 48, b = 120;
      if (land > 0.55) {
        const dry = Math.abs(Math.sin(lat)) < 0.45 ? vn(u * 6, v * 6, 4) : 0;
        r = 70 + dry * 90; gg = 95 + dry * 40; b = 50 + dry * 20;
      }
      const ice = Math.abs(lat) > 1.2 ? 1 : 0;
      const band = 0.5 + 0.5 * Math.sin(lat * 6);
      const cl = Math.min(1, Math.max(0, (cloud - 0.45) * 2.2) * (0.6 + 0.4 * band) + ice);
      const i = (y * W + x) * 4;
      img.data[i] = r + (250 - r) * cl;
      img.data[i + 1] = gg + (250 - gg) * cl;
      img.data[i + 2] = b + (255 - b) * cl;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Sky sphere textured with the all-sky Milky Way map (celestial coordinates). */
export function buildMilkyWayMap(tex: THREE.Texture, icrfToGame0: THREE.Matrix4): THREE.Mesh {
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 4;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex }, uAdapt: { value: 1 } },
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D uMap; uniform float uAdapt; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir); // ICRF: x → RA 0h, z → north celestial pole
        float ra = atan(d.y, d.x);
        float dec = asin(clamp(d.z, -1.0, 1.0));
        // Map centred on RA 0h, RA increasing to the left.
        float u = 0.5 - ra / 6.2831853, v = 0.5 + dec / 3.1415927;
        // fract() jumps by 1 where RA wraps: taken as is, the screen derivatives there
        // pick the coarsest mip and draw a dotted seam across the sky. Use the derivatives
        // of whichever of two wrappings is continuous at this pixel.
        float ua = fract(u), ub = fract(u + 0.5) - 0.5;
        bool useB = abs(dFdx(ua)) + abs(dFdy(ua)) > abs(dFdx(ub)) + abs(dFdy(ub));
        vec2 gx = vec2(useB ? dFdx(ub) : dFdx(ua), dFdx(v));
        vec2 gy = vec2(useB ? dFdy(ub) : dFdy(ua), dFdy(v));
        vec3 c = textureGrad(uMap, vec2(ua, v), gx, gy).rgb;
        // Faint: seen only by a dark-adapted eye (no sunlit ground in view).
        gl_FragColor = vec4(c * 0.55 * uAdapt * uAdapt, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    transparent: true,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(9200, 96, 48), mat);
  // Vertices are ICRF directions; the mesh rotation brings them into the epoch game frame.
  m.quaternion.setFromRotationMatrix(icrfToGame0);
  m.renderOrder = -11;
  m.frustumCulled = false;
  return m;
}

export class Sky {
  readonly group = new THREE.Group();
  readonly sunDir: THREE.Vector3;
  readonly earthDir: THREE.Vector3;
  private stars: THREE.Points;
  private flare: Lensflare;

  private flareWas = false;

  /** Hide the lens flare for a cube-map render (a screen-space effect), then restore it. */
  hideFlare(hide: boolean): void {
    if (hide) {
      this.flareWas = this.flare.visible;
      this.flare.visible = false;
    } else this.flare.visible = this.flareWas;
  }
  /** Stars, Milky Way and constellations: rotated as one sphere as time runs. */
  private celestial = new THREE.Group();
  private sunDisc!: THREE.Mesh;
  private earth!: THREE.Mesh;
  /** Game frame → Earth body-fixed (which face of the Earth looks at the Moon). */
  private toEarth = new THREE.Matrix3();

  private milkyWay: THREE.Mesh | null = null;
  private icrfToGame0?: THREE.Matrix4;
  private constLines: THREE.LineSegments | null = null;
  private flashes: { sprite: THREE.Sprite; t: number; peak: number }[] = [];
  private flashTex: THREE.Texture;

  constructor(
    sunAz: number,
    sunEl: number,
    starCount: number,
    earthPos?: { azimuth: number; elevation: number },
    stars?: Float32Array,
    extras: { constellations?: Float32Array; galaxy?: { pole: number[]; center: number[] }; milkyWay?: THREE.Texture; icrfToGame0?: THREE.Matrix4 } = {},
  ) {
    // Everything below is laid out within 9.5 km; the massifs reach 40 km. At its own size the star
    // sphere stood in front of the farthest ones, and the Milky Way shone through them.
    this.group.scale.setScalar(5.5);
    this.sunDir = azElToDir(sunAz, sunEl);
    // Earth from Hadley Rille (26.1 N, 3.6 E): az ≈ 188°, el ≈ 64° (librations ignored).
    this.earthDir = earthPos ? azElToDir(earthPos.azimuth, earthPos.elevation) : azElToDir(188, 63.8);

    this.stars = buildStars(stars, starCount);
    this.stars.renderOrder = -10;
    this.stars.frustumCulled = false;
    this.celestial.add(this.stars);
    this.group.add(this.celestial);

    // Sun: 0.53° disc, far brighter than anything else; no atmospheric halo.
    const sunDist = 9500;
    const sunR = sunDist * Math.tan(THREE.MathUtils.degToRad(0.265));
    const sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(sunR, 48),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.98, 0.95).multiplyScalar(40), depthWrite: false, fog: false, toneMapped: true }),
    );
    sunDisc.position.copy(this.sunDir).multiplyScalar(sunDist);
    sunDisc.lookAt(0, 0, 0);
    sunDisc.renderOrder = -9;
    this.group.add(sunDisc);
    this.sunDisc = sunDisc;

    // No air, so no halo or aureole: the sky is black right up to the disc. What the
    // Apollo frames show is the lens itself - a small over-exposed core and faint ghosts
    // along the line through the image centre; hidden when the sun is occluded.
    const glow = radialTexture([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,252,245,0.85)'], [0.55, 'rgba(255,245,230,0.12)'], [1, 'rgba(0,0,0,0)']], 256);
    // Ghosts: small and faint (a few per cent), so they never close into a ring.
    const ghost = radialTexture([[0, 'rgba(160,200,255,0.12)'], [0.7, 'rgba(120,170,255,0.05)'], [1, 'rgba(0,0,0,0)']]);
    const flare = new Lensflare();
    flare.addElement(new LensflareElement(glow, 70, 0, new THREE.Color(1, 0.98, 0.94)));
    flare.addElement(new LensflareElement(ghost, 34, 0.5));
    flare.addElement(new LensflareElement(ghost, 52, 0.85));
    flare.addElement(new LensflareElement(ghost, 26, 1.25));
    flare.position.copy(this.sunDir).multiplyScalar(sunDist * 0.98);
    this.group.add(flare);
    this.flare = flare;

    // Earth: 1.9° disc, phase from the true sun direction. The surface is NASA's Blue
    // Marble (land and shallow water, public domain), turned to the face the Earth showed
    // the Moon at that moment (sidereal time); the procedural map stands in until it loads.
    // Clouds are procedural (no single-day global cloud map exists for 1971-72): zonal belts
    // - the equatorial ITCZ, clear subtropics, swirling storm tracks at 40-65° - in
    // domain-warped noise fixed to the globe (docs/REALISM.md).
    const earthDist = 8000;
    const earthR = earthDist * Math.tan(THREE.MathUtils.degToRad(0.95));
    const earthMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: earthTexture() }, uSun: { value: this.sunDir }, uToEarth: { value: this.toEarth }, uReal: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV;
        void main(){ vN=normalize(mat3(modelMatrix)*normal);
        vec4 wp=modelMatrix*vec4(position,1.0); vV=normalize(cameraPosition-wp.xyz);
        gl_Position=projectionMatrix*viewMatrix*wp; }`,
      fragmentShader: `uniform sampler2D uMap; uniform vec3 uSun; uniform mat3 uToEarth; uniform float uReal;
        varying vec3 vN; varying vec3 vV;
        float h3(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        float n3(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
          return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
                     mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
        float fbm(vec3 p){ float s=0.0,a=0.5; for(int k=0;k<5;k++){ s+=a*n3(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
        void main(){
          vec3 n=normalize(vN);
          vec3 e=normalize(uToEarth*n); // body-fixed: x 0°E, y 90°E, z north
          float lat=asin(clamp(e.z,-1.0,1.0)), lon=atan(e.y,e.x);
          vec2 uv=vec2(0.5+lon/6.2831853, 0.5+lat/3.1415927);
          // Equirectangular seam at 180°: derivatives from a continuous copy.
          vec2 uvb=vec2(fract(uv.x+0.5)-0.5, uv.y);
          bool useB=abs(dFdx(uv.x))+abs(dFdy(uv.x)) > abs(dFdx(uvb.x))+abs(dFdy(uvb.x));
          vec3 surf=textureGrad(uMap, uv, useB?dFdx(uvb):dFdx(uv), useB?dFdy(uvb):dFdy(uv)).rgb;
          // Oceans: the map's are near black navy; from space they read deep blue.
          float ocean=smoothstep(0.08,0.0,max(surf.r,surf.g)-surf.b*0.5)*uReal;
          surf=mix(surf, vec3(0.012,0.035,0.11), ocean*0.7);
          // Clouds, swirled: warp the sample point by a second noise field, more in the
          // storm tracks; coverage by latitude belt.
          float al=abs(lat)*57.2958;
          float belt=0.45*exp(-pow((lat*57.2958-6.0)/9.0,2.0)) + 0.6*smoothstep(32.0,48.0,al)*(1.0-0.35*smoothstep(68.0,85.0,al)) + 0.12;
          belt-=0.25*exp(-pow((al-24.0)/8.0,2.0));
          // Squeezed along the axis: weather runs in zonal bands and long fronts.
          vec3 q=e*vec3(2.6,2.6,5.0);
          vec3 w=vec3(fbm(q+1.3),fbm(q+7.1),fbm(q+4.7))-0.5;
          // Cyclones: the warp grows in the storm tracks, curling fronts into spirals.
          float swirl=0.9+2.6*smoothstep(28.0,52.0,al);
          vec3 w2=vec3(fbm(q*2.0+w*swirl*3.0+5.2),fbm(q*2.0+w*swirl*3.0+2.9),0.0)-0.5;
          float c=fbm(q*1.7+w*swirl*2.6+w2*1.2);
          float t0=0.56-belt*0.3;
          // Thick decks and thin, streaky veils at their edges (no hard cotton balls).
          float cloud=(smoothstep(t0,t0+0.2,c)*0.75+smoothstep(t0-0.1,t0+0.05,c)*0.25*fbm(q*9.0))*uReal;
          vec3 col=mix(surf, vec3(0.95,0.96,0.98), cloud);
          float d=dot(n,uSun);
          // Soft terminator (the atmosphere's twilight band), lambertian day side.
          float lit=smoothstep(-0.04,0.12,d)*(0.18+0.82*max(d,0.0));
          // Sun glint on open ocean, under clouds hidden.
          vec3 hv=normalize(uSun+vV);
          float glint=pow(max(dot(n,hv),0.0),160.0)*ocean*(1.0-cloud)*step(0.0,d);
          // Rayleigh haze: a blue veil, thicker toward the limb, on the day side.
          float mu=max(dot(n,vV),0.0);
          float haze=(0.025+0.45*pow(1.0-mu,3.0))*smoothstep(-0.1,0.3,d);
          vec3 outc=col*lit*2.2 + vec3(1.0,0.95,0.85)*glint*0.7 + vec3(0.25,0.45,1.0)*haze;
          gl_FragColor=vec4(outc,1.0);
          #include <colorspace_fragment>
        }`,
      depthWrite: false,
    });
    void new THREE.TextureLoader().loadAsync(dataUrl(`${import.meta.env.BASE_URL}data/earth.webp`)).then((t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      t.anisotropy = 4;
      earthMat.uniforms.uMap.value = t;
      earthMat.uniforms.uReal.value = 1;
    }).catch(() => undefined);
    const earth = new THREE.Mesh(new THREE.SphereGeometry(earthR, 48, 24), earthMat);
    earth.position.copy(this.earthDir).multiplyScalar(earthDist);
    earth.renderOrder = -9;
    this.group.add(earth);
    this.earth = earth;

    this.icrfToGame0 = extras.icrfToGame0;
    if (extras.milkyWay && extras.icrfToGame0) {
      // The real sky: NASA SVS Deep Star Maps 2020 (Gaia DR2), Milky Way without the
      // bright stars (those are drawn from the catalogue), plate carrée in RA/Dec.
      this.milkyWay = buildMilkyWayMap(extras.milkyWay, extras.icrfToGame0);
      this.celestial.add(this.milkyWay);
    } else if (extras.galaxy) {
      this.milkyWay = buildMilkyWay(new THREE.Vector3(...extras.galaxy.pole), new THREE.Vector3(...extras.galaxy.center));
      this.celestial.add(this.milkyWay);
    }
    if (extras.constellations && extras.constellations.length >= 6) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(extras.constellations.map((v) => v * 8900), 3));
      this.constLines = new THREE.LineSegments(
        g,
        new THREE.LineBasicMaterial({ color: 0x5f8fd6, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.constLines.visible = false;
      this.constLines.frustumCulled = false;
      this.constLines.renderOrder = -10;
      this.celestial.add(this.constLines);
    }
    this.flashTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.15, 'rgba(255,240,210,0.8)'], [0.4, 'rgba(255,200,150,0.15)'], [1, 'rgba(0,0,0,0)']], 64);

  }

  /**
   * Move the Sun, the Earth and the star sphere (ephemeris time step). `starRot`
   * rotates the star field from the catalogue epoch frame to the current one.
   */
  setCelestial(sun: THREE.Vector3, earth: THREE.Vector3, starRot: THREE.Quaternion, gameToEarth?: number[][]): void {
    if (gameToEarth) {
      const m = gameToEarth;
      this.toEarth.set(m[0][0], m[0][1], m[0][2], m[1][0], m[1][1], m[1][2], m[2][0], m[2][1], m[2][2]);
    }
    this.sunDir.copy(sun);
    this.earthDir.copy(earth);
    this.sunDisc.position.copy(sun).multiplyScalar(9500);
    this.sunDisc.lookAt(0, 0, 0);
    this.flare.position.copy(sun).multiplyScalar(9500 * 0.98);
    this.earth.position.copy(earth).multiplyScalar(8000);
    this.celestial.quaternion.copy(starRot);
  }

  /** 1 = dark-adapted eye (all catalogue stars), lower = only the brightest remain. */
  setAdaptation(a: number): void {
    const u = (this.stars.material as THREE.ShaderMaterial).uniforms.uAdapt;
    u.value += (a - u.value) * 0.08;
    if (this.milkyWay) (this.milkyWay.material as THREE.ShaderMaterial).uniforms.uAdapt.value = u.value;
    if (this.constLines) (this.constLines.material as THREE.LineBasicMaterial).opacity = 0.12 + 0.3 * u.value;
  }

  toggleConstellations(): boolean {
    if (!this.constLines) return false;
    this.constLines.visible = !this.constLines.visible;
    return this.constLines.visible;
  }

  /**
   * Meteoroid impact flash. With no atmosphere there are no shooting stars on the
   * Moon: meteoroids arrive unseen at 20–70 km/s and flash briefly on impact —
   * visible only where the ground is dark (in shadow).
   */
  /** Impact flash at pos, seen from dist m; size scales the glow (a meteoroid strike in view is bigger). */
  /** Swap the procedural Milky Way for the photographic map once it has loaded (after start). */
  setMilkyWayMap(tex: THREE.Texture): void {
    if (!this.icrfToGame0) return;
    const adapt = this.milkyWay ? (this.milkyWay.material as THREE.ShaderMaterial).uniforms.uAdapt.value : 1;
    if (this.milkyWay) {
      this.celestial.remove(this.milkyWay);
      this.milkyWay.geometry.dispose();
      (this.milkyWay.material as THREE.Material).dispose();
    }
    this.milkyWay = buildMilkyWayMap(tex, this.icrfToGame0);
    (this.milkyWay.material as THREE.ShaderMaterial).uniforms.uAdapt.value = adapt;
    this.celestial.add(this.milkyWay);
  }

  impactFlash(scene: THREE.Scene, pos: THREE.Vector3, dist: number, size = 1): void {
    const mat = new THREE.SpriteMaterial({ map: this.flashTex, color: 0xfff1dc, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.setScalar(Math.max(0.6, dist * 0.004) * size);
    scene.add(sprite);
    this.flashes.push({ sprite, t: 0, peak: 1.5 + Math.random() * 3 });
  }

  updateFlashes(dt: number, scene: THREE.Scene): void {
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.t += dt;
      // ~20 ms rise, ~150 ms thermal glow decay.
      const k = f.t < 0.02 ? f.t / 0.02 : Math.exp(-(f.t - 0.02) / 0.08);
      (f.sprite.material as THREE.SpriteMaterial).opacity = Math.min(1, k);
      (f.sprite.material as THREE.SpriteMaterial).color.setScalar(f.peak * k);
      if (f.t > 0.6) {
        scene.remove(f.sprite);
        f.sprite.material.dispose();
        this.flashes.splice(i, 1);
      }
    }
  }

  update(camera: THREE.Camera, groundY: number): void {
    this.group.position.copy(camera.position);
    // Lensflare projects points behind the camera to the front; hide it then.
    const dir = camera.getWorldDirection(new THREE.Vector3());
    this.flare.visible = dir.dot(this.sunDir) > 0.05;
    void groundY;
  }
}

/** Approximate sRGB colour of a black body (Tanner Helland fit). */
function blackbody(T: number): [number, number, number] {
  const t = T / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.47 * Math.log(t) - 161.12;
    b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  } else {
    r = 329.7 * Math.pow(t - 60, -0.1332);
    g = 288.12 * Math.pow(t - 60, -0.0755);
    b = 255;
  }
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return [c(r), c(g), c(b)];
}

/**
 * Real star field: Yale Bright Star Catalogue (V <= 6.5) placed for the Apollo 15
 * site and epoch. Point sources with flux 10^(-0.4 V), colour from temperature;
 * no twinkling (no atmosphere). Falls back to a random field if data is missing.
 */
export function buildStars(data: Float32Array | undefined, fallbackCount: number): THREE.Points {
  let n: number;
  const pos: number[] = [], col: number[] = [], flux: number[] = [];
  if (data && data.length >= 5) {
    n = data.length / 5;
    for (let i = 0; i < n; i++) {
      const o = i * 5;
      pos.push(data[o] * 9000, data[o + 1] * 9000, data[o + 2] * 9000);
      const [r, g, b] = blackbody(data[o + 4] || 5800);
      col.push(r, g, b);
      flux.push(Math.pow(10, -0.4 * data[o + 3]));
    }
  } else {
    const rnd = mulberry32(42);
    n = fallbackCount;
    for (let i = 0; i < n; i++) {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      pos.push(Math.cos(a) * s * 9000, u * 9000, Math.sin(a) * s * 9000);
      col.push(1, 1, 1);
      flux.push(Math.pow(10, -0.4 * (6.5 - 7 * Math.pow(rnd(), 0.3))));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('flux', new THREE.Float32BufferAttribute(flux, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uAdapt: { value: 1 }, uScale: { value: Math.min(2, window.devicePixelRatio || 1) } },
    vertexShader: /* glsl */ `
      attribute float flux;
      uniform float uAdapt;
      uniform float uScale;
      varying vec3 vCol;
      void main() {
        // Perceived brightness ~ flux^0.5 (eye/camera response); the threshold
        // rises when the eye is light-adapted to the sunlit ground.
        float b = sqrt(flux) * 3.2;
        float vis = max(b - (1.0 - uAdapt) * 1.6, 0.0) * mix(0.35, 1.0, uAdapt);
        vCol = color * min(vis, 2.5);
        gl_PointSize = (2.2 + 2.6 * clamp(b - 1.0, 0.0, 1.8)) * uScale * step(0.01, vis);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vCol;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float a = exp(-dot(c, c) * 9.0);
        gl_FragColor = vec4(vCol * a, 1.0);
      }`,
    vertexColors: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
  });
  const p = new THREE.Points(g, mat);
  p.frustumCulled = false;
  return p;
}

/**
 * Milky Way: a band along the real galactic plane (pole/centre given in the
 * local sky frame), wider and brighter toward the galactic centre, mottled, with
 * the Great Rift dust lane. Only visible to a dark-adapted eye.
 */
function buildMilkyWay(pole: THREE.Vector3, center: THREE.Vector3): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uPole: { value: pole.normalize() }, uCenter: { value: center.normalize() }, uAdapt: { value: 1 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      uniform vec3 uPole, uCenter;
      uniform float uAdapt;
      float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float n3(vec3 x) {
        vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n3(p); p *= 2.03; a *= 0.5; } return s; }
      void main() {
        vec3 d = normalize(vD);
        float b = asin(clamp(dot(d, uPole), -1.0, 1.0));
        vec3 e2 = normalize(cross(uPole, uCenter));
        float l = atan(dot(d, e2), dot(d, uCenter));
        float bulge = exp(-l * l / 0.35);
        float width = 0.10 + 0.12 * bulge;
        float band = exp(-b * b / (width * width)) * (0.35 + 0.65 * exp(-l * l / 2.5));
        float mott = fbm(d * 9.0) * 0.8 + fbm(d * 30.0) * 0.4;
        float rift = 1.0 - 0.75 * exp(-pow((b - 0.02 * sin(l * 3.0)) / 0.025, 2.0)) * smoothstep(1.6, 0.2, abs(l));
        float I = band * mott * rift * 0.22 * uAdapt * uAdapt;
        gl_FragColor = vec4(vec3(1.0, 0.95, 0.88) * I, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    transparent: true,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(9200, 64, 32), mat);
  m.renderOrder = -11;
  m.frustumCulled = false;
  return m;
}
