// Snow falling over the call, on this device only. Drawn with canvas 2D, so it never competes for the 3D graphics.
const FRAME = 1000 / 30;

export function startSnow(stage) {
  const canvas = document.createElement('canvas');
  canvas.className = 'snow';
  canvas.setAttribute('aria-hidden', 'true');
  stage.append(canvas);
  const ctx = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  // One soft flake, drawn once and stamped at every size.
  const flake = document.createElement('canvas');
  flake.width = flake.height = 32;
  const soft = flake.getContext('2d'), glow = soft.createRadialGradient(16, 16, 0, 16, 16, 16);
  glow.addColorStop(0, '#fff');
  glow.addColorStop(.45, '#fffffff0');
  glow.addColorStop(1, '#fff0');
  soft.fillStyle = glow;
  soft.fillRect(0, 0, 32, 32);

  let width = 0, height = 0, flakes = [], frame = 0, last = 0, clock = 0, stopped = false;
  // Near flakes are bigger, brighter and faster.
  const make = y => {
    const near = Math.random() ** 1.7;
    return { x: Math.random(), y, size: 4 + near * 11, speed: 28 + near * 62, alpha: .45 + near * .5, sway: 6 + Math.random() * 16, turn: .5 + Math.random(), phase: Math.random() * 6.3 };
  };
  function draw() {
    ctx.clearRect(0, 0, width, height);
    for (const f of flakes) {
      ctx.globalAlpha = f.alpha;
      ctx.drawImage(flake, f.x * width + Math.sin(clock * f.turn + f.phase) * f.sway - f.size / 2, f.y - f.size / 2, f.size, f.size);
    }
  }
  function tick(now) {
    frame = requestAnimationFrame(tick);
    if (now - last < FRAME - 4) return;
    const dt = Math.min((now - last) / 1000, .1);
    last = now;
    clock += dt;
    const wind = Math.sin(clock * .13) * 14 / Math.max(1, width);
    flakes.forEach((f, i) => {
      f.y += f.speed * dt;
      f.x = (f.x + wind * dt + 1) % 1;
      if (f.y > height + 12) flakes[i] = make(-12);
    });
    draw();
  }
  function settle() {
    cancelAnimationFrame(frame);
    if (stopped) return;
    const box = stage.getBoundingClientRect();
    if (Math.round(box.width) !== width || Math.round(box.height) !== height) {
      const before = height || 1;
      canvas.width = width = Math.round(box.width);
      canvas.height = height = Math.round(box.height);
      const count = Math.round(Math.min(110, Math.max(45, width * height / 6000)));
      flakes = Array.from({ length: count }, (_, i) => flakes[i] ? { ...flakes[i], y: flakes[i].y * height / before } : make(Math.random() * height));
    }
    if (still.matches) draw();
    else if (!document.hidden) { last = performance.now(); frame = requestAnimationFrame(tick); }
  }
  const resized = new ResizeObserver(settle);
  resized.observe(stage);
  document.addEventListener('visibilitychange', settle);
  still.addEventListener('change', settle);
  settle();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    resized.disconnect();
    document.removeEventListener('visibilitychange', settle);
    still.removeEventListener('change', settle);
    canvas.remove();
  };
}
