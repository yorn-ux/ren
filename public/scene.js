// Faint falling code behind the dashboard. Pauses when the tab is hidden.
(() => {
  const c = document.getElementById('scene'), g = c.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const glyphs = '01ｱｲｳｴｵｶｷｸｹｺ+-<>/=';
  const size = 16;
  let cols, drops, paused = false, last = 0;
  function resize() {
    c.width = innerWidth; c.height = innerHeight;
    cols = Math.ceil(c.width / size);
    drops = Array.from({ length: cols }, () => Math.random() * -50);
    g.fillStyle = '#020604'; g.fillRect(0, 0, c.width, c.height);
  }
  function frame(t) {
    requestAnimationFrame(frame);
    if (paused || still.matches || t - last < 70) return;
    last = t;
    g.fillStyle = 'rgba(2,6,4,.14)'; g.fillRect(0, 0, c.width, c.height);
    g.font = size + 'px monospace';
    for (let i = 0; i < cols; i++) {
      if (drops[i] > 0) {
        g.fillStyle = Math.random() < 0.04 ? '#bfffd8' : '#1fbf6a';
        g.fillText(glyphs[(Math.random() * glyphs.length) | 0], i * size, drops[i] * size);
      }
      if (drops[i] * size > c.height && Math.random() > 0.975) drops[i] = 0;
      drops[i] += 0.6;
    }
  }
  document.addEventListener('visibilitychange', () => { paused = document.hidden; });
  addEventListener('resize', resize);
  resize(); requestAnimationFrame(frame);
})();
