/** The touch stick (#stick, #knob): x to the right, y forward, -1..1. */
export const stick = { x: 0, y: 0 };

const base = document.getElementById('stick')!, knob = document.getElementById('knob')!;
let id = -1;
const move = (e: PointerEvent) => {
  if (e.pointerId !== id) return;
  const r = base.getBoundingClientRect(), R = r.width / 2;
  let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R;
  const l = Math.max(1, Math.hypot(x, y));
  x /= l;
  y /= l;
  knob.style.transform = `translate(${x * 46}px, ${y * 46}px)`;
  // (A small dead zone, so that straight ahead stays straight.)
  const dead = (v: number) => Math.sign(v) * Math.max(0, Math.abs(v) - 0.14) / 0.86;
  stick.x = dead(x);
  stick.y = -dead(y);
};
const end = (e: PointerEvent) => {
  if (e.pointerId !== id) return;
  id = -1;
  stick.x = stick.y = 0;
  knob.style.transform = '';
};
base.addEventListener('pointerdown', (e) => {
  id = e.pointerId;
  base.setPointerCapture(id);
  move(e);
});
base.addEventListener('pointermove', move);
base.addEventListener('pointerup', end);
base.addEventListener('pointercancel', end);
