/** Phones and tablets get touch controls and a lighter scene (?touch=1 tries it on a computer). */
export const TOUCH = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) /* an iPad */ || new URLSearchParams(location.search).has('touch');
if (TOUCH) document.body.classList.add('touch');

// The browser took the graphics away (little memory): the picture would stay black. Load again, not more than three times.
window.addEventListener('webglcontextlost', () => {
  const n = Number(sessionStorage.getItem('venus-gl-lost') ?? 0);
  if (n >= 3) return;
  sessionStorage.setItem('venus-gl-lost', String(n + 1));
  if (document.hidden) document.addEventListener('visibilitychange', () => location.reload(), { once: true });
  else setTimeout(() => location.reload(), 500);
}, true);

// No console on a phone: say on the screen what went wrong.
window.addEventListener('error', (e) => {
  const el = document.getElementById('info');
  if (el && e.message) el.textContent = `Ошибка: ${e.message}`;
});
