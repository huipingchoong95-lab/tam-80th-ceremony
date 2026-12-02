/* Drifting-nodes background, shared by every page.
   Cheaper than the first version: ~30 frames a second, no per-frame blur, links drawn in a
   few batched strokes, and it stands still if the device asks for reduced motion.
   Change DOT / LINE to retint it. */
(() => {
  const DOT = '233,185,73';     // node colour (gold)
  const LINE = '243,234,215';   // link colour (ivory)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const c = document.createElement('canvas');
  c.setAttribute('aria-hidden', 'true');
  c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0';
  document.body.prepend(c);
  const ctx = c.getContext('2d');

  let W = 0, H = 0, reach2 = 0, nodes = [], last = 0, timer = 0;

  function setup() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = innerWidth; H = innerHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.max(26, Math.min(90, Math.round((W * H) / 20000)));
    const reach = Math.max(130, Math.min(220, W * 0.115));
    reach2 = reach * reach;
    nodes = Array.from({ length: n }, () => ({
      x: Math.random() * W, y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.7, vy: (Math.random() - 0.5) * 0.7,
    }));
    draw();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    const buckets = [[], [], [], []];       // link strength in four steps, one stroke each
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < reach2) buckets[Math.min(3, Math.floor((1 - d2 / reach2) * 4))].push(a.x, a.y, b.x, b.y);
      }
    }
    ctx.lineWidth = 1.2;
    buckets.forEach((seg, k) => {
      if (!seg.length) return;
      ctx.strokeStyle = `rgba(${LINE},${0.12 + k * 0.08})`;
      ctx.beginPath();
      for (let i = 0; i < seg.length; i += 4) { ctx.moveTo(seg[i], seg[i + 1]); ctx.lineTo(seg[i + 2], seg[i + 3]); }
      ctx.stroke();
    });
    ctx.fillStyle = `rgba(${DOT},.85)`;
    for (const n of nodes) ctx.fillRect(n.x - 1.75, n.y - 1.75, 3.5, 3.5);
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (now - last < 33) return;            // about 30 frames a second is plenty for slow drift
    last = now;
    for (const n of nodes) {
      n.x += n.vx; n.y += n.vy;
      if (n.x < 0 || n.x > W) n.vx *= -1;
      if (n.y < 0 || n.y > H) n.vy *= -1;
    }
    draw();
  }

  setup();
  if (!reduce) requestAnimationFrame(tick);
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(setup, 200); });
})();
