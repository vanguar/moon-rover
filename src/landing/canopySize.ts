/**
 * Perseverance's disk-gap-band parachute (nominal diameter 21.5 m, 80 gores): the lengths
 * along a gore from the apex, m, and the colour code of its canopy.
 */
export const GORES = 80;
export const VENT_R = 0.65, DISK_R = 7.8, GAP = 0.9, BAND = 2.6;
/** Apex to hem along the cloth, m. */
export const GORE_LEN = DISK_R + GAP + BAND;
