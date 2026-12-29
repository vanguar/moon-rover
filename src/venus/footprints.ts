import * as THREE from 'three';
import type { Ground } from './ground';
import { COMMON, shared } from './shaders';

/** Prints of the walker's pads in the soil: pressed centre, a low rim; the oldest go first. */
const MAX = 600;

export class Footprints {
  readonly mesh: THREE.InstancedMesh;
  private n = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();

  constructor(private g: Ground) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...shared },
      vertexShader: 'varying vec2 vQ; varying vec3 vP; void main(){ vQ = position.xz; vec4 w = instanceMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `${COMMON}
        varying vec2 vQ; varying vec3 vP;
        void main() {
          // Ragged, never a clean circle.
          float r = length(vQ) + 0.22 * (nd(vP.xz * 24.0).x - 0.5) + 0.12 * (nd(vP.xz * 70.0).x - 0.5);
          float press = 1.0 - smoothstep(0.5, 0.62, r);
          float lip = smoothstep(0.55, 0.66, r) * (1.0 - smoothstep(0.7, 0.95, r)) * (1.0 - smoothstep(0.85, 1.0, length(vQ)));
          float side = dot(normalize(vQ + 1e-4), uSunAz);
          float dark = press * (0.13 + 0.15 * smoothstep(0.25, 0.6, r)) - lip * 0.12 * side;
          float fade = exp(-length(vP - cameraPosition) * 0.05);
          gl_FragColor = vec4(dark > 0.0 ? vec3(0.03, 0.015, 0.005) : vec3(0.75, 0.45, 0.2), clamp(abs(dark), 0.0, 1.0) * fade);
        }`,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2, 2, 2).rotateX(-Math.PI / 2), mat, MAX);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.layers.set(1);
  }

  add(x: number, z: number): void {
    const h = (a: number, b: number) => this.g.height(a, b), e = 0.1;
    const up = new THREE.Vector3(h(x - e, z) - h(x + e, z), 2 * e, h(x, z - e) - h(x, z + e)).normalize();
    this.q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    this.mesh.setMatrixAt(this.n % MAX, this.m.compose(new THREE.Vector3(x, h(x, z) + 0.006, z), this.q, new THREE.Vector3(0.15, 1, 0.15)));
    this.n++;
    this.mesh.count = Math.min(this.n, MAX);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
