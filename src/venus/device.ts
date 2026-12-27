/** Phones and tablets get touch controls and a lighter scene (?touch=1 tries it on a computer). */
export const TOUCH = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || new URLSearchParams(location.search).has('touch');
if (TOUCH) document.body.classList.add('touch');

// No console on a phone: say on the screen what went wrong.
window.addEventListener('error', (e) => {
  const el = document.getElementById('info');
  if (el && e.message) el.textContent = `Ошибка: ${e.message}`;
});
