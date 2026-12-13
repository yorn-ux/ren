// A living landscape behind the dashboard. Sky and creatures follow the time of day.
(() => {
  const canvas = document.getElementById('scene');
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const SKIES = {
    dawn:  ['#1b2147', '#6b4a7a', '#d98c6a'],
    day:   ['#0f2c52', '#2b5f8f', '#7fb0c9'],
    dusk:  ['#14163a', '#57366b', '#c4655c'],
    night: ['#050816', '#0b1636', '#16305a']
  };
  // Fixed seed, so the landscape keeps its shape between redraws.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const many = n => Array.from({ length: n }, () => ({ x: random(), y: random(), z: random() }));
  const stars = many(140), flies = many(36), birds = many(7), trees = many(70);
  let w, h;

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  const period = hour => hour < 5 ? 'night' : hour < 8 ? 'dawn' : hour < 17 ? 'day' : hour < 20 ? 'dusk' : 'night';

  function dot(x, y, r, colour) {
    c.fillStyle = colour;
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  }

  function ridge(base, height, colour, phase) {
    c.fillStyle = colour;
    c.beginPath(); c.moveTo(0, h);
    for (let x = 0; x <= w + 12; x += 12) {
      c.lineTo(x, h * base - height * (Math.sin(x / 190 + phase) + 0.5 * Math.sin(x / 67 + phase * 3)));
    }
    c.lineTo(w, h); c.fill();
  }

  function draw(t) {
    const time = period(new Date().getHours());
    const dark = time === 'night' || time === 'dusk';
    const sky = c.createLinearGradient(0, 0, 0, h);
    SKIES[time].forEach((colour, i) => sky.addColorStop(i / 2, colour));
    c.fillStyle = sky; c.fillRect(0, 0, w, h);

    if (dark) stars.forEach(s => dot(s.x * w, s.y * h * 0.6, 0.4 + s.z, 'rgba(255,255,255,' + (0.35 + 0.35 * Math.sin(t / 900 + s.z * 40)) + ')'));

    const glow = dark ? 'rgba(226,233,255,' : 'rgba(255,214,150,';
    dot(w * 0.78, h * 0.18, 60, glow + '0.10)');
    dot(w * 0.78, h * 0.18, 26, glow + '0.85)');

    ridge(0.74, 45, 'rgba(40,62,98,.75)', 1);
    ridge(0.82, 34, 'rgba(22,42,66,.9)', 4);
    ridge(0.91, 22, '#0b1a26', 2);

    c.fillStyle = '#071219';
    trees.forEach(tree => {
      const x = tree.x * w, y = h * (0.93 + tree.y * 0.08), size = 18 + tree.z * 42;
      c.beginPath(); c.moveTo(x, y - size); c.lineTo(x - size * 0.28, y); c.lineTo(x + size * 0.28, y); c.fill();
    });

    if (dark) {
      flies.forEach(f => {
        const x = f.x * w + Math.sin(t / 2600 + f.z * 20) * 40;
        const y = h * (0.68 + f.y * 0.3) + Math.cos(t / 1900 + f.x * 20) * 18;
        const light = Math.max(0, Math.sin(t / 700 + f.z * 50));
        dot(x, y, 6, 'rgba(214,255,140,' + light * 0.14 + ')');
        dot(x, y, 1.6, 'rgba(230,255,160,' + (0.2 + light * 0.8) + ')');
      });
    } else {
      c.strokeStyle = 'rgba(12,20,34,.8)'; c.lineWidth = 1.6;
      birds.forEach(b => {
        const x = ((b.x * w + t / (45 + b.z * 30)) % (w + 80)) - 40;
        const y = h * (0.12 + b.y * 0.3) + Math.sin(t / 1400 + b.z * 9) * 9;
        const flap = Math.sin(t / 170 + b.x * 30) * 4;
        c.beginPath(); c.moveTo(x - 9, y - flap); c.quadraticCurveTo(x - 4, y - 4, x, y);
        c.quadraticCurveTo(x + 4, y - 4, x + 9, y - flap); c.stroke();
      });
    }

    // A light veil keeps text readable.
    c.fillStyle = 'rgba(5,9,18,.28)'; c.fillRect(0, 0, w, h);
  }

  let last = 0;
  function frame(t) {
    if (t - last > 33) { last = t; if (!still.matches) draw(t); }
    requestAnimationFrame(frame);
  }
  addEventListener('resize', () => { resize(); draw(last); });
  resize();
  draw(0);
  requestAnimationFrame(frame);
})();
