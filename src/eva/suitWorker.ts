import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { suitArrays } from './suit';

// Builds the astronaut's suit surface off the main thread (see prepareSuit). The even net is
// then thinned where the cloth is smooth: under half the triangles, off by a millimetre at most.
const a = suitArrays();
void MeshoptSimplifier.ready.then(() => {
  const target = Math.floor((a.idx.length * 0.45) / 3) * 3;
  a.idx = MeshoptSimplifier.simplifyWithAttributes(a.idx, a.pos, 3, a.nor, 3, [0.25, 0.25, 0.25], null, target, 0.0012, [])[0].slice();
}).catch(() => {}).then(() => (self as unknown as Worker).postMessage(a, [a.pos.buffer, a.nor.buffer, a.si.buffer, a.sw.buffer, a.suit.buffer, a.idx.buffer]));
