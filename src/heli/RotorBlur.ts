import * as THREE from 'three';

/** The eye (a video frame) gathers light this long, s. */
const SHUTTER = 1 / 80;

/**
 * A two-bladed rotor in motion: the real blades while they turn slowly, then the smear they leave during one
 * exposure, worked out exactly - what share of it a blade covered each point. At full speed that is a faint
 * even disc, densest near the hub.
 */
export class RotorBlur {
  private disc: THREE.Mesh | null = null;
  private u = { uTurn: { value: 0 }, uSmear: { value: 0 } };
  private blades: THREE.Object3D[] = [];
  private base = 0;

  /** sense: +1 counter-clockwise from above, -1 clockwise. */
  constructor(private pivot: THREE.Object3D, parent: THREE.Object3D, private sense: 1 | -1) {
    const tip = new THREE.Vector3(), v = new THREE.Vector3(), inv = new THREE.Matrix4();
    parent.updateMatrixWorld(true);
    inv.copy(pivot.matrixWorld).invert();
    let far = 0;
    pivot.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m.material as THREE.Material).name !== 'blades') return;
      this.blades.push(m);
      const p = m.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).applyMatrix4(inv);
        const r = Math.hypot(v.x, v.z);
        if (r > far) {
          far = r;
          tip.copy(v);
        }
      }
    });
    if (!far) return;
    this.base = Math.atan2(tip.x, tip.z);
    const mat = new THREE.MeshLambertMaterial({ color: 0x1c1a18, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vDisc;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvDisc = position.xy;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec2 vDisc; uniform float uTurn, uSmear;
          // Angle covered by the blades (one every half turn, 2w wide) from 0 to a.
          float swept(float a, float w) { float n = floor(a / PI + 0.5); return n * 2.0 * w + clamp(a - n * PI, -w, w); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float r = length(vDisc), q = r / ${far.toFixed(4)}, a = atan(vDisc.x, -vDisc.y);
          float chord = mix(0.045, 0.118, smoothstep(0.1, 0.3, q)) * mix(1.0, 0.42, smoothstep(0.35, 1.0, q));
          float w = min(1.4, 0.5 * chord / max(r, 0.02));
          float cover = (swept(uTurn - a, w) - swept(uTurn - uSmear - a, w)) / uSmear;
          diffuseColor.a = (1.0 - pow(1.0 - clamp(cover, 0.0, 0.97), 2.4)) * (1.0 - smoothstep(0.985, 1.0, q));`);
    };
    // (Laid flat: its local x, -y are the rotor's x, z.)
    this.disc = new THREE.Mesh(new THREE.RingGeometry(0.03, far, 64, 1), mat);
    this.disc.rotation.x = -Math.PI / 2;
    this.disc.position.y = parent.worldToLocal(tip.applyMatrix4(pivot.matrixWorld)).y;
    this.disc.visible = false;
    parent.add(this.disc);
  }

  update(rpm: number, dt: number): void {
    const w = (rpm / 60) * Math.PI * 2, smear = w * SHUTTER;
    this.pivot.rotation.y = (this.pivot.rotation.y + this.sense * w * dt) % (Math.PI * 2);
    if (!this.disc) return;
    const fast = smear > 0.14;
    for (const b of this.blades) b.visible = !fast;
    this.disc.visible = fast;
    // (The smear lies behind the blade: for the clockwise rotor on its other side.)
    this.u.uTurn.value = ((((this.pivot.rotation.y + this.base) % Math.PI) + Math.PI) % Math.PI) + (this.sense < 0 ? smear : 0);
    this.u.uSmear.value = Math.max(smear, 0.01);
  }

  dispose(): void {
    this.disc?.geometry.dispose();
    (this.disc?.material as THREE.Material | undefined)?.dispose();
  }
}
