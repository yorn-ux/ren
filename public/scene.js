// Quiet warm backdrop: a plain cream base with one very soft glow that drifts slowly.
(() => {
  const canvas = document.getElementById('scene');
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let w, h, paused = false;

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function draw(t) {
    c.fillStyle = '#faf9f5'; c.fillRect(0, 0, w, h);
    const x = w * (0.5 + Math.sin(t / 14000) * 0.25), y = h * (0.15 + Math.cos(t / 17000) * 0.08);
    const g = c.createRadialGradient(x, y, 0, x, y, Math.max(w, h) * 0.6);
    g.addColorStop(0, 'rgba(232,160,125,.16)'); g.addColorStop(1, 'rgba(232,160,125,0)');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
  }

  let last = 0;
  function frame(t) {
    if (!paused && !still.matches && t - last > 50) { last = t; draw(t); }
    requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { paused = document.hidden; });
  addEventListener('resize', () => { resize(); draw(last); });
  resize(); draw(0);
  requestAnimationFrame(frame);
})();
