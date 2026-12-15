// Calm, light backdrop: soft colour fields drifting slowly, like an aurora,
// over a pale base with a faint dot grid. Quiet enough to read over.
(() => {
  const canvas = document.getElementById('scene');
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let w, h, paused = false;
  const fields = [
    { rgb: '110,130,255', x: .2, y: .25, r: .5, sx: 1 / 19000, sy: 1 / 23000, p: 0 },
    { rgb: '70,200,190', x: .8, y: .3, r: .45, sx: 1 / 25000, sy: 1 / 17000, p: 2 },
    { rgb: '255,170,150', x: .6, y: .85, r: .5, sx: 1 / 21000, sy: 1 / 27000, p: 4 },
    { rgb: '190,150,255', x: .15, y: .85, r: .4, sx: 1 / 29000, sy: 1 / 20000, p: 1 },
  ];

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function draw(t) {
    c.fillStyle = '#f4f6fb'; c.fillRect(0, 0, w, h);
    const size = Math.max(w, h);
    fields.forEach(f => {
      const x = (f.x + Math.sin(t * f.sx * 6.28 + f.p) * 0.18) * w;
      const y = (f.y + Math.cos(t * f.sy * 6.28 + f.p) * 0.18) * h;
      const g = c.createRadialGradient(x, y, 0, x, y, f.r * size);
      g.addColorStop(0, `rgba(${f.rgb},.32)`); g.addColorStop(1, `rgba(${f.rgb},0)`);
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    });
    c.fillStyle = 'rgba(40,55,110,.10)';
    for (let x = 14; x < w; x += 28) for (let y = 14; y < h; y += 28) c.fillRect(x, y, 1.2, 1.2);
  }

  let last = 0;
  function frame(t) {
    if (!paused && !still.matches && t - last > 40) { last = t; draw(t); }
    requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { paused = document.hidden; });
  addEventListener('resize', () => { resize(); draw(last); });
  resize(); draw(0);
  requestAnimationFrame(frame);
})();
