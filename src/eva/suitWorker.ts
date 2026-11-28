import { suitArrays } from './Astronaut';

// Builds the astronaut's suit surface off the main thread (see prepareSuit).
const a = suitArrays();
(self as unknown as Worker).postMessage(a, [a.pos.buffer, a.nor.buffer, a.si.buffer, a.sw.buffer]);
