// Moving tech backdrop: a perspective grid, a drifting network and data pulses.
(() => {
  const canvas = document.getElementById('scene');
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let w, h, nodes = [];

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    nodes = Array.from({ length: Math.min(90, Math.round(w * h / 16000)) }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - 0.5) * 18, vy: (Math.random() - 0.5) * 18,
    }));
  }

  function line(x1, y1, x2, y2, colour) {
    c.strokeStyle = colour;
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  }

  function dot(x, y, r, colour) {
    c.fillStyle = colour;
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  }

  function draw(t, dt) {
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#04060d'); sky.addColorStop(0.65, '#081329'); sky.addColorStop(1, '#0a1f3d');
    c.fillStyle = sky; c.fillRect(0, 0, w, h);
    c.lineWidth = 1;

    // Grid floor, scrolling towards the viewer.
    const horizon = h * 0.62, offset = (t / 2600) % 1;
    for (let i = -14; i <= 14; i++) line(w / 2 + i * 22, horizon, w / 2 + i * w * 0.16, h, 'rgba(70,150,255,.16)');
    for (let i = 0; i < 14; i++) {
      const depth = ((i + offset) / 14) ** 2.2;
      const y = horizon + depth * (h - horizon);
      line(0, y, w, y, 'rgba(70,150,255,' + (0.04 + depth * 0.3) + ')');
    }

    // Network: nodes drift and link to near neighbours.
    nodes.forEach(n => {
      n.x += n.vx * dt; n.y += n.vy * dt;
      if (n.x < 0 || n.x > w) n.vx *= -1;
      if (n.y < 0 || n.y > h) n.vy *= -1;
    });
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j], distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (distance > 150) continue;
        line(a.x, a.y, b.x, b.y, 'rgba(110,190,255,' + (1 - distance / 150) * 0.28 + ')');
        // A few links carry a moving pulse of data.
        if ((i + j) % 17 === 0) {
          const p = (t / 1600 + i * 0.13) % 1;
          dot(a.x + (b.x - a.x) * p, a.y + (b.y - a.y) * p, 1.8, 'rgba(160,240,255,.9)');
        }
      }
    }
    nodes.forEach((n, i) => dot(n.x, n.y, i % 9 === 0 ? 2.4 : 1.4, 'rgba(150,210,255,.75)'));
  }

  let last = 0;
  function frame(t) {
    const passed = t - last;
    if (passed > 33) {
      last = t;
      if (!still.matches) draw(t, Math.min(passed, 100) / 1000);
    }
    requestAnimationFrame(frame);
  }
  addEventListener('resize', () => { resize(); draw(last, 0); });
  resize();
  draw(0, 0);
  requestAnimationFrame(frame);
})();
