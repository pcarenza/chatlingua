// Face effects for the outgoing camera: MediaPipe Face Landmarker tracking (loaded lazily from a pinned CDN),
// Canvas 2D overlays, and funhouse warp parameters for the WebGL shader in video-filters.js.
// Landmarks are used only in memory to place effects; they are never stored, sent or logged.
const MEDIAPIPE_VERSION = '1.2.3';
const VISION_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MEDIAPIPE_VERSION + '/vision_bundle.mjs';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MEDIAPIPE_VERSION + '/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const LOAD_TIMEOUT = 45_000;

export const FACE_EFFECTS = [
  { id: 'sunglasses', label: 'Sunglasses', kind: 'overlay' },
  { id: 'heart-eyes', label: 'Heart eyes', kind: 'overlay' },
  { id: 'party-hat', label: 'Party hat', kind: 'overlay' },
  { id: 'crown', label: 'Crown', kind: 'overlay' },
  { id: 'mustache', label: 'Mustache', kind: 'overlay' },
  { id: 'clown-nose', label: 'Clown nose', kind: 'overlay' },
  { id: 'cat', label: 'Cat', kind: 'overlay' },
  { id: 'dog', label: 'Dog', kind: 'overlay' },
  { id: 'emoji', label: 'Emoji', kind: 'overlay' },
  { id: 'big-eyes', label: 'Big eyes', kind: 'warp' },
  { id: 'big-mouth', label: 'Big mouth', kind: 'warp' },
  { id: 'tiny-face', label: 'Tiny face', kind: 'warp' },
  { id: 'big-head', label: 'Big head', kind: 'warp' },
  { id: 'alien', label: 'Alien', kind: 'warp' },
  { id: 'squash', label: 'Squash', kind: 'warp' },
];
export const EMOJIS = ['😀', '😂', '😎', '🥳', '😍', '🤡', '🐱', '👽', '🤖', '💩'];
export const defaultEmoji = EMOJIS[0];
export const faceEffectKind = id => FACE_EFFECTS.find(item => item.id === id)?.kind || null;
export const MAX_FACES = 2;
export const MAX_WARP_SLOTS = 6;

// Landmark indices (468-point mesh) that effects use; only these are smoothed.
const L = { eyeROuter: 33, eyeRInner: 133, eyeLOuter: 263, eyeLInner: 362, noseTip: 1, noseBase: 2, lipTop: 0, lipInnerTop: 13, lipInnerBottom: 14, lipBottom: 17, forehead: 10, chin: 152, cheekR: 234, cheekL: 454, mouthR: 61, mouthL: 291 };
const KEYS = Object.values(L);

// ---- Loading ----------------------------------------------------------------------------------------------

let landmarker = null, loadPromise = null, loadedDelegate = '', lastTimestamp = 0;

export const faceModelLoaded = () => Boolean(landmarker);
export const faceDelegate = () => loadedDelegate;

async function create(vision, fileset, delegate) {
  return vision.FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numFaces: MAX_FACES,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
}

async function doLoad(forceCpu) {
  const vision = await import(VISION_URL);
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  if (!forceCpu) {
    try {
      landmarker = await create(vision, fileset, 'GPU');
      loadedDelegate = 'gpu';
      return landmarker;
    } catch {}
  }
  landmarker = await create(vision, fileset, 'CPU');
  loadedDelegate = 'cpu';
  return landmarker;
}

// Resolves once the model is ready (shared by every pipeline); rejects with a short error and may be retried.
export function loadFaceModel(forceCpu = false) {
  if (landmarker && (!forceCpu || loadedDelegate === 'cpu')) return Promise.resolve(landmarker);
  if (!loadPromise) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT); });
    loadPromise = Promise.race([doLoad(forceCpu), timeout])
      .catch(error => { throw new Error(String(error?.message || error || 'load failed').slice(0, 80)); })
      .finally(() => { clearTimeout(timer); loadPromise = null; });
  }
  return loadPromise;
}

// ---- Tracking ---------------------------------------------------------------------------------------------

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createFaceTracker({ onEvent = () => {} } = {}) {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const interval = 1000 / (coarse ? 15 : 20);
  let tracked = [];
  let busy = false, lastDetect = 0, lastVideoTime = -1, lastResult = 0, lastTick = 0, failures = 0, switching = false;

  function integrate(lists, now) {
    const detections = lists.slice(0, MAX_FACES).map(list => {
      const pts = [];
      for (const i of KEYS) pts[i] = { x: list[i].x, y: list[i].y };
      return pts;
    });
    const free = new Set(tracked);
    for (const pts of detections) {
      let best = null, bestDistance = 0.3;
      for (const face of free) {
        const d = dist(face.pts[L.noseTip], pts[L.noseTip]);
        if (d < bestDistance) { best = face; bestDistance = d; }
      }
      if (best) {
        free.delete(best);
        const size = Math.max(0.02, dist(best.pts[L.forehead], best.pts[L.chin]));
        for (const i of KEYS) {
          const p = best.pts[i], q = pts[i];
          // Smooth jitter when still, follow quickly when moving.
          const a = clamp(0.3 + 8 * dist(p, q) / size, 0.3, 1);
          p.x += (q.x - p.x) * a;
          p.y += (q.y - p.y) * a;
        }
        best.lost = false;
      } else if (tracked.length < MAX_FACES + 2) {
        tracked.push({ pts, a: 0, lost: false });
      }
    }
    for (const face of free) face.lost = true;
    lastResult = now;
  }

  async function fallBackToCpu() {
    if (switching) return;
    switching = true;
    try { landmarker = null; loadedDelegate = ''; await loadFaceModel(true); failures = 0; onEvent('face-effect', 'detector cpu'); }
    catch (error) { onEvent('face-effect-error', 'cpu ' + error.message); }
    switching = false;
  }

  return {
    // Run a throttled detection on the current video frame; cheap when nothing is due.
    update(video, now) {
      if (!landmarker || busy || switching) return;
      if (now - lastDetect < interval || video.readyState < 2 || !video.videoWidth || video.currentTime === lastVideoTime) return;
      lastDetect = now;
      lastVideoTime = video.currentTime;
      busy = true;
      try {
        lastTimestamp = Math.max(now, lastTimestamp + 1);
        const result = landmarker.detectForVideo(video, lastTimestamp);
        failures = 0;
        integrate(result?.faceLandmarks || [], now);
      } catch (error) {
        if (++failures === 3) {
          onEvent('face-effect-error', 'detect ' + String(error?.message || error).slice(0, 60));
          if (loadedDelegate === 'gpu') fallBackToCpu();
        }
      } finally {
        busy = false;
      }
    },
    // Smoothed faces with a fade factor `a` (0..1): fades in over 150 ms, out over 200 ms after a face is lost.
    faces(now) {
      const dt = lastTick ? clamp(now - lastTick, 0, 250) : 0;
      lastTick = now;
      const stale = now - lastResult > 600;
      for (const face of tracked) {
        if (stale) face.lost = true;
        face.a = clamp(face.a + (face.lost ? -dt / 200 : dt / 150), 0, 1);
      }
      tracked = tracked.filter(face => !(face.lost && face.a <= 0));
      return tracked.filter(face => face.a > 0);
    },
    reset() { tracked = []; lastVideoTime = -1; },
  };
}

// ---- Geometry ---------------------------------------------------------------------------------------------

function geometry(face, w, h) {
  const P = i => ({ x: face.pts[i].x * w, y: face.pts[i].y * h });
  const eyeR = mid(P(L.eyeROuter), P(L.eyeRInner));
  const eyeL = mid(P(L.eyeLOuter), P(L.eyeLInner));
  const forehead = P(L.forehead), chin = P(L.chin);
  const faceH = dist(forehead, chin);
  const faceW = dist(P(L.cheekR), P(L.cheekL));
  const open = dist(P(L.lipInnerTop), P(L.lipInnerBottom)) / Math.max(1, faceH);
  return {
    P, eyeR, eyeL, forehead, chin, faceH, faceW,
    io: dist(eyeR, eyeL),
    eyeSpan: dist(P(L.eyeROuter), P(L.eyeLOuter)),
    roll: Math.atan2(eyeL.y - eyeR.y, eyeL.x - eyeR.x),
    center: mid(forehead, chin),
    mouth: mid(P(L.lipInnerTop), P(L.lipInnerBottom)),
    mouthW: dist(P(L.mouthR), P(L.mouthL)),
    open,
    alpha: face.a * face.a * (3 - 2 * face.a),
  };
}

// ---- Warps (consumed by the GL shader) --------------------------------------------------------------------

// Fills `data` (MAX_WARP_SLOTS * 4: uv x, uv y, radius in image-height units, strength) and `types` (0 radial, 1 horizontal)
// and returns the slot count. Positive strength bulges, negative pinches.
export function warpSlots(effect, faces, w, h, data, types) {
  let n = 0;
  const add = (p, radius, strength, type, alpha) => {
    if (n >= MAX_WARP_SLOTS || !strength) return;
    data[n * 4] = p.x / w;
    data[n * 4 + 1] = 1 - p.y / h;
    data[n * 4 + 2] = Math.max(0.001, radius / h);
    data[n * 4 + 3] = strength * alpha;
    types[n++] = type;
  };
  for (const face of faces) {
    const g = geometry(face, w, h);
    const a = g.alpha;
    if (effect === 'big-eyes' || effect === 'alien') {
      add(g.eyeR, g.io * 0.42, 0.6, 0, a);
      add(g.eyeL, g.io * 0.42, 0.6, 0, a);
    }
    if (effect === 'alien') add(mid(g.chin, g.mouth), g.faceH * 0.5, -0.55, 0, a);
    if (effect === 'big-mouth') add(g.mouth, g.io * 0.75, 0.55, 0, a);
    if (effect === 'tiny-face') add(g.center, g.faceH * 0.85, -0.5, 0, a);
    if (effect === 'big-head') add(g.center, g.faceH * 1.15, 0.45, 0, a);
    if (effect === 'squash') add(g.center, g.faceH * 1.1, 0.4, 1, a);
  }
  return n;
}

// ---- Overlays (Canvas 2D) ---------------------------------------------------------------------------------

function heart(ctx, size) {
  ctx.beginPath();
  ctx.moveTo(0, size * 0.35);
  ctx.bezierCurveTo(-size * 0.75, -size * 0.1, -size * 0.45, -size * 0.7, 0, -size * 0.3);
  ctx.bezierCurveTo(size * 0.45, -size * 0.7, size * 0.75, -size * 0.1, 0, size * 0.35);
  ctx.closePath();
}

function lens(ctx, cx, cy, width, height) {
  const r = height * 0.45;
  ctx.beginPath();
  ctx.moveTo(cx - width / 2, cy - height / 2);
  ctx.lineTo(cx + width / 2, cy - height / 2);
  ctx.quadraticCurveTo(cx + width / 2, cy + height / 2 + r * 0.4, cx + width * 0.2, cy + height / 2);
  ctx.quadraticCurveTo(cx, cy + height / 2 + r, cx - width * 0.2, cy + height / 2);
  ctx.quadraticCurveTo(cx - width / 2, cy + height / 2 + r * 0.4, cx - width / 2, cy - height / 2);
  ctx.closePath();
}

const drawers = {
  sunglasses(ctx, g) {
    const c = mid(g.eyeR, g.eyeL);
    ctx.translate(c.x, c.y);
    ctx.rotate(g.roll);
    const W = g.eyeSpan * 1.12, lw = W * 0.46, lh = W * 0.27, gap = W * 0.27;
    ctx.fillStyle = '#111';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = Math.max(2, W * 0.035);
    ctx.lineCap = 'round';
    // Bridge and arms.
    ctx.beginPath();
    ctx.moveTo(-gap + lw / 2 - 2, -lh * 0.25);
    ctx.quadraticCurveTo(0, -lh * 0.55, gap - lw / 2 + 2, -lh * 0.25);
    ctx.moveTo(-gap - lw / 2, -lh * 0.3);
    ctx.lineTo(-W * 0.62, -lh * 0.15);
    ctx.moveTo(gap + lw / 2, -lh * 0.3);
    ctx.lineTo(W * 0.62, -lh * 0.15);
    ctx.stroke();
    for (const side of [-1, 1]) {
      const cx = side * gap;
      const grad = ctx.createLinearGradient(0, -lh / 2, 0, lh);
      grad.addColorStop(0, '#3a3f44');
      grad.addColorStop(0.55, '#0c0d0f');
      grad.addColorStop(1, '#000');
      ctx.fillStyle = grad;
      lens(ctx, cx, 0, lw, lh);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      lens(ctx, cx, 0, lw, lh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,.28)';
      ctx.lineWidth = Math.max(2, lw * 0.07);
      ctx.beginPath();
      ctx.moveTo(cx - lw * 0.28, lh * 0.3);
      ctx.lineTo(cx - lw * 0.05, -lh * 0.45);
      ctx.moveTo(cx + lw * 0.02, lh * 0.35);
      ctx.lineTo(cx + lw * 0.14, -lh * 0.1);
      ctx.stroke();
      ctx.restore();
    }
  },

  'heart-eyes'(ctx, g) {
    const size = g.io * 0.62;
    for (const eye of [g.eyeR, g.eyeL]) {
      ctx.save();
      ctx.translate(eye.x, eye.y);
      ctx.rotate(g.roll);
      const grad = ctx.createRadialGradient(-size * 0.2, -size * 0.25, size * 0.05, 0, 0, size * 0.8);
      grad.addColorStop(0, '#ff6b81');
      grad.addColorStop(1, '#d4122e');
      ctx.fillStyle = grad;
      heart(ctx, size);
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, size * 0.06);
      ctx.strokeStyle = '#8f0a1f';
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.beginPath();
      ctx.ellipse(-size * 0.28, -size * 0.3, size * 0.12, size * 0.07, -0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  },

  'party-hat'(ctx, g) {
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll - 0.12);
    const bw = g.faceW * 0.58, hh = g.faceH * 0.9;
    ctx.translate(0, g.faceH * 0.06);
    ctx.beginPath();
    ctx.moveTo(-bw / 2, 0);
    ctx.lineTo(0, -hh);
    ctx.lineTo(bw / 2, 0);
    ctx.closePath();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#7b3fe4';
    ctx.fillRect(-bw, -hh, bw * 2, hh);
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = bw * 0.14;
    for (let k = -1; k <= 4; k++) {
      ctx.beginPath();
      ctx.moveTo(-bw * 0.6, -hh * 0.2 * k + hh * 0.1);
      ctx.lineTo(bw * 0.6, -hh * 0.2 * k - hh * 0.2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.lineWidth = Math.max(2, bw * 0.03);
    ctx.strokeStyle = '#3e1b8f';
    ctx.stroke();
    ctx.fillStyle = '#ff5d8f';
    ctx.beginPath();
    ctx.arc(0, -hh, bw * 0.11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.ellipse(0, 0, bw * 0.52, bw * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();
  },

  crown(ctx, g) {
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    const bw = g.faceW * 0.66, hh = g.faceH * 0.34;
    ctx.translate(0, g.faceH * 0.08);
    const grad = ctx.createLinearGradient(0, -hh, 0, 0);
    grad.addColorStop(0, '#ffe680');
    grad.addColorStop(0.6, '#f5b82e');
    grad.addColorStop(1, '#c98a10');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-bw / 2, 0);
    ctx.lineTo(-bw / 2, -hh * 0.75);
    ctx.lineTo(-bw * 0.25, -hh * 0.4);
    ctx.lineTo(0, -hh);
    ctx.lineTo(bw * 0.25, -hh * 0.4);
    ctx.lineTo(bw / 2, -hh * 0.75);
    ctx.lineTo(bw / 2, 0);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = Math.max(2, bw * 0.025);
    ctx.strokeStyle = '#8a5a00';
    ctx.lineJoin = 'round';
    ctx.stroke();
    const jewels = [[-bw * 0.3, '#e53950'], [0, '#3b82f6'], [bw * 0.3, '#2fbf71']];
    for (const [x, color] of jewels) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, -hh * 0.3, bw * 0.045, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const x of [-bw / 2, 0, bw / 2]) {
      ctx.fillStyle = '#fff3b0';
      ctx.beginPath();
      ctx.arc(x, x === 0 ? -hh : -hh * 0.75, bw * 0.035, 0, Math.PI * 2);
      ctx.fill();
    }
  },

  mustache(ctx, g) {
    const c = mid(g.P(L.noseBase), g.P(L.lipTop));
    ctx.translate(c.x, c.y);
    ctx.rotate(g.roll);
    const w = Math.max(g.mouthW * 1.3, g.io * 0.9), hh = w * 0.34;
    ctx.fillStyle = '#2b1a12';
    ctx.strokeStyle = '#120a06';
    ctx.lineWidth = Math.max(1, w * 0.015);
    for (const side of [1, -1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.beginPath();
      ctx.moveTo(0, -0.25 * hh);
      ctx.bezierCurveTo(0.2 * w, -0.55 * hh, 0.4 * w, -0.4 * hh, 0.48 * w, 0.0);
      ctx.bezierCurveTo(0.54 * w, 0.4 * hh, 0.42 * w, 0.75 * hh, 0.33 * w, 0.5 * hh);
      ctx.bezierCurveTo(0.37 * w, 0.28 * hh, 0.3 * w, 0.2 * hh, 0.2 * w, 0.22 * hh);
      ctx.bezierCurveTo(0.1 * w, 0.28 * hh, 0.04 * w, 0.18 * hh, 0, 0.14 * hh);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  },

  'clown-nose'(ctx, g) {
    const nose = g.P(L.noseTip), r = g.io * 0.23;
    ctx.translate(nose.x, nose.y);
    const grad = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.08, 0, 0, r);
    grad.addColorStop(0, '#ff8a8a');
    grad.addColorStop(0.35, '#e8212b');
    grad.addColorStop(1, '#8e0a12');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.beginPath();
    ctx.ellipse(-r * 0.35, -r * 0.4, r * 0.22, r * 0.13, -0.6, 0, Math.PI * 2);
    ctx.fill();
  },

  cat(ctx, g) {
    ctx.save();
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    const ew = g.faceW * 0.3, eh = g.faceH * 0.34;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * g.faceW * 0.3, g.faceH * 0.08);
      ctx.rotate(side * 0.25);
      ctx.beginPath();
      ctx.moveTo(-ew / 2, 0);
      ctx.lineTo(0, -eh);
      ctx.lineTo(ew / 2, 0);
      ctx.closePath();
      ctx.fillStyle = '#4a4a52';
      ctx.fill();
      ctx.lineWidth = Math.max(2, ew * 0.06);
      ctx.strokeStyle = '#25252b';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-ew * 0.27, -eh * 0.05);
      ctx.lineTo(0, -eh * 0.68);
      ctx.lineTo(ew * 0.27, -eh * 0.05);
      ctx.closePath();
      ctx.fillStyle = '#ffa6c1';
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    const nose = g.P(L.noseTip), s = g.io * 0.14;
    ctx.translate(nose.x, nose.y);
    ctx.rotate(g.roll);
    ctx.fillStyle = '#ff7fa6';
    ctx.strokeStyle = '#c24571';
    ctx.lineWidth = Math.max(1, s * 0.15);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-s, -s * 0.5);
    ctx.lineTo(s, -s * 0.5);
    ctx.lineTo(0, s * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      for (const k of [-1, 0, 1]) {
        ctx.beginPath();
        ctx.moveTo(side * g.faceW * 0.14, s * 0.6 + k * s * 0.5);
        ctx.lineTo(side * g.faceW * 0.62, s * 0.6 + k * g.faceW * 0.1);
        ctx.strokeStyle = 'rgba(0,0,0,.45)';
        ctx.lineWidth = Math.max(3, g.faceW * 0.014);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.lineWidth = Math.max(1.5, g.faceW * 0.007);
        ctx.stroke();
      }
    }
  },

  dog(ctx, g) {
    ctx.save();
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * g.faceW * 0.5, g.faceH * 0.12);
      ctx.rotate(side * 0.3);
      ctx.fillStyle = '#7a4a26';
      ctx.strokeStyle = '#4a2a12';
      ctx.lineWidth = Math.max(2, g.faceW * 0.015);
      ctx.beginPath();
      ctx.ellipse(side * g.faceW * 0.05, g.faceH * 0.2, g.faceW * 0.14, g.faceH * 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    if (g.open > 0.06) {
      const lip = g.P(L.lipBottom);
      ctx.save();
      ctx.translate(lip.x, lip.y);
      ctx.rotate(g.roll);
      const tw = g.mouthW * 0.38, tl = Math.min(g.faceH * 0.22, g.faceH * g.open * 2.2);
      ctx.fillStyle = '#ff6b8a';
      ctx.strokeStyle = '#c23a5c';
      ctx.lineWidth = Math.max(1.5, tw * 0.06);
      ctx.beginPath();
      ctx.moveTo(-tw / 2, -tl * 0.2);
      ctx.lineTo(-tw / 2, tl * 0.5);
      ctx.quadraticCurveTo(0, tl * 1.2, tw / 2, tl * 0.5);
      ctx.lineTo(tw / 2, -tl * 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -tl * 0.1);
      ctx.lineTo(0, tl * 0.6);
      ctx.stroke();
      ctx.restore();
    }
    const nose = g.P(L.noseTip);
    ctx.translate(nose.x, nose.y);
    ctx.rotate(g.roll);
    const rx = g.io * 0.2, ry = g.io * 0.15;
    ctx.fillStyle = '#16120f';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.5)';
    ctx.beginPath();
    ctx.ellipse(-rx * 0.35, -ry * 0.35, rx * 0.3, ry * 0.2, -0.3, 0, Math.PI * 2);
    ctx.fill();
  },
};

// Draws the overlay effect `effect` on every visible face. `emoji` is used by the emoji effect.
export function drawFaceOverlay(ctx, effect, faces, w, h, emoji = defaultEmoji) {
  const fn = effect === 'emoji' ? null : drawers[effect];
  if (!fn && effect !== 'emoji') return;
  for (const face of faces) {
    const g = geometry(face, w, h);
    if (!(g.faceH > 4)) continue;
    ctx.save();
    ctx.globalAlpha = g.alpha;
    try {
      if (fn) fn(ctx, g);
      else {
        const size = Math.max(g.faceW, g.faceH * 0.95) * 1.32;
        ctx.translate(g.center.x, g.center.y);
        ctx.rotate(g.roll);
        ctx.font = size + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emoji, 0, size * 0.06);
      }
    } finally {
      ctx.restore();
    }
  }
}
