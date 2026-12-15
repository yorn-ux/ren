// Quantum-computer backdrop in dark red: a qubit lattice whose phases turn and
// pulse, entanglement pulses along the couplers, a slowly precessing Bloch
// sphere, and interference waves along the bottom. It stays dim so text reads.
(() => {
  const canvas = document.getElementById('scene');
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const TAU = Math.PI * 2;
  let w, h, qubits = [], links = [], sparks = [], paused = false;

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);

    // A square lattice of qubits, each coupled to its right and lower neighbour.
    const gap = Math.max(70, Math.min(w, h) / 7);
    const cols = Math.ceil(w / gap) + 1, rows = Math.ceil(h / gap) + 1;
    const x0 = (w - (cols - 1) * gap) / 2, y0 = (h - (rows - 1) * gap) / 2;
    qubits = []; links = [];
    for (let r = 0; r < rows; r++) {
      for (let q = 0; q < cols; q++) {
        qubits.push({ x: x0 + q * gap, y: y0 + r * gap, phase: Math.random() * TAU, speed: 0.4 + Math.random() * 0.9, size: gap * 0.11 });
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let q = 0; q < cols; q++) {
        const i = r * cols + q;
        if (q < cols - 1) links.push([i, i + 1]);
        if (r < rows - 1) links.push([i, i + cols]);
      }
    }
    sparks = [];
  }

  function arc(a, b, t) {
    // A curved coupler that flickers like an entangled pair.
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const bend = Math.sin(t / 900 + a.phase) * 8;
    c.beginPath(); c.moveTo(a.x, a.y);
    c.quadraticCurveTo(mx + (b.y - a.y) * 0.12 * bend / 8, my - (b.x - a.x) * 0.12 * bend / 8, b.x, b.y);
    c.stroke();
  }

  function lattice(t) {
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(190,40,55,.13)';
    links.forEach(([i, j]) => arc(qubits[i], qubits[j], t));

    // Entanglement events: a bright pulse travels along a random coupler.
    if (!still.matches && sparks.length < 6 && Math.random() < 0.05) {
      sparks.push({ link: links[(Math.random() * links.length) | 0], born: t, life: 1400 + Math.random() * 900 });
    }
    sparks = sparks.filter(s => t - s.born < s.life);
    sparks.forEach(s => {
      const p = (t - s.born) / s.life, a = qubits[s.link[0]], b = qubits[s.link[1]];
      c.strokeStyle = `rgba(255,90,100,${0.5 * Math.sin(p * Math.PI)})`;
      c.lineWidth = 1.6; arc(a, b, t); c.lineWidth = 1;
      const x = a.x + (b.x - a.x) * p, y = a.y + (b.y - a.y) * p;
      c.fillStyle = `rgba(255,150,150,${0.9 * Math.sin(p * Math.PI)})`;
      c.beginPath(); c.arc(x, y, 2.2, 0, TAU); c.fill();
    });

    qubits.forEach(q => {
      const phase = q.phase + (t / 1000) * q.speed;
      const amp = 0.5 + 0.5 * Math.sin(phase * 0.7);          // |amplitude|, pulsing
      const glow = c.createRadialGradient(q.x, q.y, 0, q.x, q.y, q.size * 4);
      glow.addColorStop(0, `rgba(230,50,65,${0.05 + amp * 0.22})`);
      glow.addColorStop(1, 'rgba(230,50,65,0)');
      c.fillStyle = glow; c.beginPath(); c.arc(q.x, q.y, q.size * 4, 0, TAU); c.fill();
      c.strokeStyle = `rgba(215,60,75,${0.22 + amp * 0.3})`;
      c.beginPath(); c.arc(q.x, q.y, q.size, 0, TAU); c.stroke();
      // The phase hand, like a qubit's state turning on its circle.
      c.beginPath(); c.moveTo(q.x, q.y);
      c.lineTo(q.x + Math.cos(phase) * q.size, q.y + Math.sin(phase) * q.size); c.stroke();
      c.fillStyle = `rgba(255,120,125,${0.45 + amp * 0.4})`;
      c.beginPath(); c.arc(q.x + Math.cos(phase) * q.size, q.y + Math.sin(phase) * q.size, 1.6, 0, TAU); c.fill();
    });
  }

  // Wireframe Bloch sphere with a state vector precessing around it.
  function bloch(t) {
    const R = Math.min(w, h) * 0.3, cx = w * 0.78, cy = h * 0.5, tilt = 0.45;
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(210,50,65,.2)';
    c.beginPath(); c.arc(cx, cy, R, 0, TAU); c.stroke();
    c.beginPath(); c.ellipse(cx, cy, R, R * Math.sin(tilt), 0, 0, TAU); c.stroke();   // equator
    c.strokeStyle = 'rgba(210,50,65,.12)';
    for (let k = 0; k < 4; k++) {                                                      // meridians
      c.beginPath(); c.ellipse(cx, cy, R * Math.abs(Math.cos(t / 9000 + k * Math.PI / 4)), R, 0, 0, TAU); c.stroke();
    }
    c.beginPath(); c.moveTo(cx, cy - R * 1.1); c.lineTo(cx, cy + R * 1.1); c.stroke();

    const theta = 1.0 + 0.45 * Math.sin(t / 3100), phi = t / 1700;
    const sx = Math.sin(theta) * Math.cos(phi), sy = Math.sin(theta) * Math.sin(phi), sz = Math.cos(theta);
    const px = cx + sx * R, py = cy - (sz * Math.cos(tilt) + sy * Math.sin(tilt)) * R;
    c.strokeStyle = 'rgba(255,100,110,.75)'; c.lineWidth = 1.6;
    c.beginPath(); c.moveTo(cx, cy); c.lineTo(px, py); c.stroke();
    const g = c.createRadialGradient(px, py, 0, px, py, 16);
    g.addColorStop(0, 'rgba(255,120,125,.9)'); g.addColorStop(1, 'rgba(255,80,90,0)');
    c.fillStyle = g; c.beginPath(); c.arc(px, py, 16, 0, TAU); c.fill();
  }

  // Probability waves interfering along the bottom.
  function waves(t) {
    c.lineWidth = 1;
    for (let k = 0; k < 3; k++) {
      c.strokeStyle = `rgba(200,45,60,${0.13 - k * 0.03})`;
      c.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = h * 0.9 + k * 10
          + Math.sin(x / 90 + t / (1400 + k * 300)) * 12
          + Math.sin(x / 41 - t / (1900 - k * 250)) * 7;
        x ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    }
  }

  function draw(t) {
    const bg = c.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.45, Math.max(w, h) * 0.8);
    bg.addColorStop(0, '#1d0709'); bg.addColorStop(0.6, '#0e0406'); bg.addColorStop(1, '#050203');
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    lattice(t); bloch(t); waves(t);
    // Veil: keeps text and panels readable over the motion.
    c.fillStyle = 'rgba(8,3,4,.38)'; c.fillRect(0, 0, w, h);
  }

  let last = 0;
  function frame(t) {
    if (!paused && !still.matches && t - last > 33) { last = t; draw(t); }
    requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { paused = document.hidden; });
  addEventListener('resize', () => { resize(); draw(last); });
  resize();
  draw(0);
  requestAnimationFrame(frame);
})();
