// Face effects for the outgoing camera: MediaPipe Face Landmarker tracking (loaded lazily from a pinned CDN),
// Canvas 2D overlays, and funhouse warp parameters for the WebGL shader in video-filters.js.
// Landmarks are used only in memory to place effects; they are never stored, sent or logged.
const MEDIAPIPE_VERSION = '1.2.3';
const VISION_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MEDIAPIPE_VERSION + '/vision_bundle.mjs';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MEDIAPIPE_VERSION + '/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const LOAD_TIMEOUT = 45_000;

export const FACE_EFFECTS = [
  { id: 'antlers', label: 'Reindeer', kind: 'overlay' },
  { id: 'santa', label: 'Santa', kind: 'overlay' },
  { id: 'frost-grump', label: 'Frost grump', kind: 'overlay' },
  { id: 'sunglasses', label: 'Sunglasses', kind: 'overlay' },
  { id: 'heart-eyes', label: 'Heart eyes', kind: 'overlay' },
  { id: 'party-hat', label: 'Party hat', kind: 'overlay' },
  { id: 'crown', label: 'Crown', kind: 'overlay' },
  { id: 'mustache', label: 'Mustache', kind: 'overlay' },
  { id: 'clown-nose', label: 'Clown nose', kind: 'overlay' },
  { id: 'cat', label: 'Cat', kind: 'overlay' },
  { id: 'dog', label: 'Dog', kind: 'overlay' },
  { id: 'rainbow', label: 'Rainbow mouth', kind: 'overlay' },
  { id: 'fire', label: 'Fire breath', kind: 'overlay' },
  { id: 'flowers', label: 'Flower crown', kind: 'overlay' },
  { id: 'butterflies', label: 'Butterflies', kind: 'overlay' },
  { id: 'lasers', label: 'Laser eyes', kind: 'overlay' },
  { id: 'tears', label: 'Cartoon tears', kind: 'overlay' },
  { id: 'potato', label: 'Potato', kind: 'overlay' },
  { id: 'mouth-eyes', label: 'Mouth eyes', kind: 'overlay' },
  { id: 'face-swap', label: 'Face swap', kind: 'overlay' },
  { id: 'emoji', label: 'Emoji', kind: 'overlay' },
  { id: 'baby', label: 'Baby face', kind: 'warp' },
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
// Mouth opening that triggers effects; a toothy smile measures about 0.07.
const MOUTH_OPEN = 0.1;

// ---- Loading ----------------------------------------------------------------------------------------------

let landmarker = null, loadPromise = null, loadedDelegate = '', lastTimestamp = 0;

// The Android app's WebView lost its graphics within a second of every GPU face model start (Pixel 9a, Android 17,
// Dec 2026), freezing the camera and then crashing the app, so the app always uses the CPU model. Elsewhere the
// model moves to the CPU once a page has lost a WebGL context (see useCpuFaceModel).
let cpuOnly = Boolean(globalThis.ChatLinguaAndroid);

export const faceModelLoaded = () => Boolean(landmarker);

export function useCpuFaceModel() {
  if (cpuOnly) return;
  cpuOnly = true;
  if (loadedDelegate !== 'gpu') return;
  try { landmarker?.close(); } catch {}
  landmarker = null;
  loadedDelegate = '';
}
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
  forceCpu ||= cpuOnly;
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
    if (effect === 'baby') {
      add(g.eyeR, g.io * 0.45, 0.65, 0, a);
      add(g.eyeL, g.io * 0.45, 0.65, 0, a);
      add(mid(g.chin, g.mouth), g.faceH * 0.5, -0.45, 0, a);
    }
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

// ---- Playful overlays -------------------------------------------------------------------------------------

const TAU = Math.PI * 2;
const hash = n => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };

function star(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.closePath();
  ctx.fill();
}

function flower(ctx, x, y, r, petals, color, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.strokeStyle = 'rgba(0,0,0,.25)';
  ctx.lineWidth = Math.max(1, r * 0.06);
  for (let p = 0; p < petals; p++) {
    ctx.rotate(TAU / petals);
    ctx.beginPath();
    ctx.ellipse(0, -r * 0.55, r * 0.32, r * 0.5, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.28, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function flameTongue(ctx, len, wid, sway) {
  ctx.beginPath();
  ctx.moveTo(-wid / 2, 0);
  ctx.quadraticCurveTo(-wid * 0.6 + sway * 0.5, len * 0.55, sway, len);
  ctx.quadraticCurveTo(wid * 0.6 + sway * 0.5, len * 0.55, wid / 2, 0);
  ctx.closePath();
  ctx.fill();
}

function teardrop(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x, y - r * 1.6);
  ctx.quadraticCurveTo(x + r * 1.1, y, x, y + r);
  ctx.quadraticCurveTo(x - r * 1.1, y, x, y - r * 1.6);
  ctx.closePath();
  ctx.fill();
}

// Reused offscreen canvases for the pasted-feature effects (never allocated per frame).
const SNAP_EFFECTS = new Set(['potato', 'mouth-eyes', 'face-swap']);
const SNAP_MAX = 960, PATCH = 160;
let snapCanvas = null, snapCtx = null, patchCanvas = null, patchCtx = null, patchMask = null;

function makeCanvas(w, h) {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

// Copies the frame as it is before any overlay is drawn, shrunk if large. Shared by every face of the frame.
function captureSnapshot(ctx, env) {
  const source = ctx.canvas;
  if (!source) return;
  const k = Math.min(1, SNAP_MAX / Math.max(env.w, env.h));
  const sw = Math.max(1, Math.round(env.w * k)), sh = Math.max(1, Math.round(env.h * k));
  if (!snapCanvas) { snapCanvas = makeCanvas(sw, sh); snapCtx = snapCanvas.getContext('2d'); }
  if (snapCanvas.width !== sw) snapCanvas.width = sw;
  if (snapCanvas.height !== sh) snapCanvas.height = sh;
  snapCtx.clearRect(0, 0, sw, sh);
  snapCtx.drawImage(source, 0, 0, sw, sh);
  env.snap = snapCanvas;
  env.k = sw / env.w;
}

// Cuts the oval-feathered region `src` ({x, y, w, h, rot} in frame pixels) out of the snapshot and draws it into `dst`.
function pastePatch(ctx, env, src, dst) {
  if (!env.snap || !(src.w > 1) || !(src.h > 1) || !(dst.w > 1) || !(dst.h > 1)) return;
  if (!patchCanvas) {
    patchCanvas = makeCanvas(PATCH, PATCH);
    patchCtx = patchCanvas.getContext('2d');
    patchMask = patchCtx.createRadialGradient(PATCH / 2, PATCH / 2, 0, PATCH / 2, PATCH / 2, PATCH / 2);
    patchMask.addColorStop(0, 'rgba(0,0,0,1)');
    patchMask.addColorStop(0.55, 'rgba(0,0,0,1)');
    patchMask.addColorStop(1, 'rgba(0,0,0,0)');
  }
  const r = Math.hypot(src.w, src.h) / 2;
  const x0 = Math.max(0, Math.floor(src.x - r)), y0 = Math.max(0, Math.floor(src.y - r));
  const x1 = Math.min(env.w, Math.ceil(src.x + r)), y1 = Math.min(env.h, Math.ceil(src.y + r));
  if (x1 <= x0 || y1 <= y0) return;
  const k = env.k;
  patchCtx.setTransform(1, 0, 0, 1, 0, 0);
  patchCtx.globalCompositeOperation = 'source-over';
  patchCtx.clearRect(0, 0, PATCH, PATCH);
  patchCtx.translate(PATCH / 2, PATCH / 2);
  patchCtx.rotate(-src.rot);
  patchCtx.scale(PATCH / src.w, PATCH / src.h);
  patchCtx.drawImage(env.snap, x0 * k, y0 * k, (x1 - x0) * k, (y1 - y0) * k, x0 - src.x, y0 - src.y, x1 - x0, y1 - y0);
  patchCtx.setTransform(1, 0, 0, 1, 0, 0);
  patchCtx.globalCompositeOperation = 'destination-in';
  patchCtx.fillStyle = patchMask;
  patchCtx.fillRect(0, 0, PATCH, PATCH);
  patchCtx.globalCompositeOperation = 'source-over';
  ctx.save();
  ctx.translate(dst.x, dst.y);
  ctx.rotate(dst.rot);
  ctx.drawImage(patchCanvas, -dst.w / 2, -dst.h / 2, dst.w, dst.h);
  ctx.restore();
}

// Source box (in frame pixels) of the person's live mouth.
function mouthBox(g) {
  const c = mid(g.P(L.lipTop), g.P(L.lipBottom));
  const w = Math.max(g.mouthW * 1.5, g.io * 0.6);
  const h = Math.max(g.mouthW * 0.6, dist(g.P(L.lipTop), g.P(L.lipBottom)) * 1.5 + g.mouthW * 0.25);
  return { x: c.x, y: c.y, w, h, rot: g.roll };
}

function eyeBox(g, eye) {
  return { x: eye.x, y: eye.y, w: g.io * 0.85, h: g.io * 0.58, rot: g.roll };
}

const RAINBOW = ['#ff3b3b', '#ff9a1f', '#ffe53b', '#3fd35a', '#3b9cff', '#8a5bff'];
const FLOWER_COLORS = ['#ff6fa5', '#ffffff', '#ffd23f', '#b57bff', '#ff8a3d', '#6ec6ff'];

Object.assign(drawers, {
  rainbow(ctx, g, env) {
    const now = env.now;
    // Big sparkly cartoon eyes, always shown.
    for (const [eye, side] of [[g.eyeR, 0], [g.eyeL, 1]]) {
      ctx.save();
      ctx.translate(eye.x, eye.y);
      ctx.rotate(g.roll);
      const r = g.io * 0.27;
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#2a1a5e';
      ctx.lineWidth = Math.max(1.5, r * 0.12);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#4b2bb8';
      ctx.beginPath();
      ctx.arc(0, r * 0.05, r * 0.62, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#0d0624';
      ctx.beginPath();
      ctx.arc(0, r * 0.05, r * 0.34, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(-r * 0.25, -r * 0.2, r * 0.2, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(r * 0.22, r * 0.25, r * 0.1, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#ffe85c';
      star(ctx, r * 1.0, -r * 0.95, r * 0.4 * (0.6 + 0.4 * Math.sin(now * 0.006 + side * 2)));
      ctx.restore();
    }
    const s = clamp((g.open - MOUTH_OPEN) / 0.06, 0, 1);
    if (!s) return;
    const m = g.mouth, len = env.h - m.y;
    if (len < 4) return;
    const N = 14, xs = [], ws = [], ys = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      ys.push(m.y + t * len);
      xs.push(m.x + Math.sin(t * 5 - now * 0.006) * g.mouthW * 0.35 * t);
      ws.push(g.mouthW * (0.9 + 0.5 * t));
    }
    ctx.globalAlpha *= s;
    for (let b = 0; b < RAINBOW.length; b++) {
      const a = b / 6 - 0.5 - 0.004, c = (b + 1) / 6 - 0.5 + 0.004;
      ctx.fillStyle = RAINBOW[b];
      ctx.beginPath();
      for (let i = 0; i <= N; i++) { if (i) ctx.lineTo(xs[i] + a * ws[i], ys[i]); else ctx.moveTo(xs[i] + a * ws[i], ys[i]); }
      for (let i = N; i >= 0; i--) ctx.lineTo(xs[i] + c * ws[i], ys[i]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#fff6a8';
    for (let i = 0; i < 5; i++) {
      const t = (now * 0.0004 + i / 5) % 1, idx = Math.min(N, Math.round(t * N));
      const x = xs[idx] + Math.sin(i * 3.1) * ws[idx] * 0.7;
      star(ctx, x, ys[idx], g.mouthW * 0.16 * Math.sin(Math.PI * t));
    }
  },

  fire(ctx, g, env) {
    const now = env.now;
    ctx.save();
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * g.faceW * 0.27, -g.faceH * 0.08);
      ctx.scale(side, 1);
      ctx.rotate(0.3);
      const bw = g.faceW * 0.12, hh = g.faceH * 0.2;
      ctx.fillStyle = '#e0262c';
      ctx.strokeStyle = '#7a0d12';
      ctx.lineWidth = Math.max(1.5, bw * 0.12);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-bw / 2, 0);
      ctx.quadraticCurveTo(-bw * 0.3, -hh * 0.6, bw * 0.4, -hh);
      ctx.quadraticCurveTo(bw * 0.15, -hh * 0.4, bw / 2, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    const a = clamp((g.open - MOUTH_OPEN) / 0.05, 0, 1);
    if (!a) return;
    const s = clamp((g.open - MOUTH_OPEN) / 0.25, 0, 1);
    const base = g.faceH * (0.35 + 0.9 * s);
    ctx.translate(g.mouth.x, g.mouth.y);
    ctx.rotate(g.roll);
    ctx.globalAlpha *= a;
    const layers = [['#e8321a', 5, 1], ['#ff8a1f', 4, 0.78], ['#ffd84a', 3, 0.5]];
    layers.forEach(([color, n, scale], li) => {
      ctx.fillStyle = color;
      for (let i = 0; i < n; i++) {
        const flick = 0.75 + 0.25 * Math.abs(Math.sin(now * 0.012 + i * 1.7 + li * 0.9));
        ctx.save();
        ctx.rotate((i - (n - 1) / 2) * 0.3);
        flameTongue(ctx, base * scale * flick, g.mouthW * 0.45 * (0.6 + 0.8 * s) * (0.9 + 0.3 * scale), Math.sin(now * 0.01 + i * 2 + li) * g.mouthW * 0.12);
        ctx.restore();
      }
    });
  },

  flowers(ctx, g, env) {
    const now = env.now;
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    const N = 9, curveY = u => g.faceH * (-0.07 + 0.14 * u * u);
    ctx.strokeStyle = '#3f9a4a';
    ctx.lineWidth = Math.max(2, g.faceW * 0.03);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const u = i / 12 - 1, x = u * g.faceW * 0.52;
      if (i) ctx.lineTo(x, curveY(u)); else ctx.moveTo(x, curveY(u));
    }
    ctx.stroke();
    for (let k = 0; k < N; k++) {
      const u = k / (N - 1) * 2 - 1, x = u * g.faceW * 0.52, y = curveY(u);
      const tangent = Math.atan2(g.faceH * 0.24 * u, g.faceW * 0.52);
      ctx.fillStyle = k % 2 ? '#2f8a3b' : '#48b055';
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(tangent + side * 0.9);
        ctx.beginPath();
        ctx.ellipse(g.faceW * 0.06, 0, g.faceW * 0.075, g.faceW * 0.03, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }
    for (let k = 0; k < N; k++) {
      const u = k / (N - 1) * 2 - 1, x = u * g.faceW * 0.52, y = curveY(u);
      const r = g.faceW * (0.07 + 0.05 * hash(k + 1)) * (1 + 0.04 * Math.sin(now * 0.003 + k));
      flower(ctx, x, y, r, 5 + Math.floor(hash(k + 7) * 2), FLOWER_COLORS[(k * 5) % FLOWER_COLORS.length], hash(k + 3) * TAU);
    }
  },

  butterflies(ctx, g, env) {
    const now = env.now;
    ctx.translate(g.forehead.x, g.forehead.y);
    ctx.rotate(g.roll);
    const colors = [['#ff8a3d', '#ffd23f'], ['#4aa8ff', '#9be7ff'], ['#c45bff', '#ffa6e8'], ['#ff5d8f', '#ffd1dc']];
    colors.forEach(([c1, c2], i) => {
      const theta = now * (0.0007 + 0.00015 * i) + i * TAU / 4;
      const x = Math.cos(theta) * g.faceW * (0.62 + 0.08 * i);
      const y = -g.faceH * 0.14 - Math.abs(Math.sin(theta)) * g.faceH * 0.34 + Math.sin(now * 0.004 + i) * g.faceH * 0.02;
      const sz = g.faceW * (0.12 + 0.015 * (i % 2));
      const flap = 0.3 + 0.7 * Math.abs(Math.cos(now * 0.014 + i * 1.3));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.sin(theta) * 0.3 * Math.sign(Math.cos(theta) || 1));
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.scale(side * flap, 1);
        ctx.fillStyle = c1;
        ctx.strokeStyle = 'rgba(40,20,50,.7)';
        ctx.lineWidth = Math.max(1, sz * 0.05);
        ctx.beginPath();
        ctx.ellipse(sz * 0.55, -sz * 0.3, sz * 0.6, sz * 0.5, 0.4, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(sz * 0.4, sz * 0.4, sz * 0.4, sz * 0.34, -0.4, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = c2;
        ctx.beginPath();
        ctx.arc(sz * 0.6, -sz * 0.35, sz * 0.18, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#2a1a30';
      ctx.beginPath();
      ctx.ellipse(0, 0, sz * 0.09, sz * 0.5, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    });
  },

  lasers(ctx, g, env) {
    const now = env.now;
    const len = Math.hypot(env.w, env.h) * 1.2;
    const f = 1 + 1.2 * clamp((g.open - MOUTH_OPEN) / 0.1, 0, 1);
    ctx.lineCap = 'round';
    for (const [eye, side] of [[g.eyeR, -1], [g.eyeL, 1]]) {
      const ang = side > 0 ? g.roll + 0.3 : g.roll + Math.PI - 0.3;
      const pulse = 1 + 0.08 * Math.sin(now * 0.03 + side);
      const ex = eye.x + Math.cos(ang) * len, ey = eye.y + Math.sin(ang) * len;
      for (const [color, k] of [['rgba(255,40,40,.25)', 0.3], ['rgba(255,60,60,.6)', 0.16], ['rgba(255,235,235,.95)', 0.06]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.5, g.io * k * f * pulse);
        ctx.beginPath();
        ctx.moveTo(eye.x, eye.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      const r = g.io * 0.3 * f * pulse;
      const grad = ctx.createRadialGradient(eye.x, eye.y, 0, eye.x, eye.y, r);
      grad.addColorStop(0, 'rgba(255,255,255,.95)');
      grad.addColorStop(0.35, 'rgba(255,70,70,.7)');
      grad.addColorStop(1, 'rgba(255,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, r, 0, TAU);
      ctx.fill();
    }
  },

  tears(ctx, g, env) {
    const now = env.now;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [eye, out] of [[g.eyeR, -1], [g.eyeL, 1]]) {
      ctx.save();
      ctx.translate(eye.x, eye.y);
      ctx.rotate(g.roll);
      const N = 12, endY = g.io * 0.12 + g.faceH * 0.85;
      let ex = 0;
      const path = () => {
        ctx.beginPath();
        for (let i = 0; i <= N; i++) {
          const t = i / N;
          const x = out * g.io * 0.12 * t + Math.sin(t * 7 - now * 0.008) * g.io * 0.04 * t;
          const y = g.io * 0.12 + t * g.faceH * 0.85;
          ex = x;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
      };
      ctx.strokeStyle = 'rgba(110,195,255,.85)';
      ctx.lineWidth = Math.max(2, g.io * 0.2);
      path();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.lineWidth = Math.max(1, g.io * 0.06);
      ctx.setLineDash([g.io * 0.15, g.io * 0.25]);
      ctx.lineDashOffset = -now * 0.15;
      path();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(110,195,255,.9)';
      ctx.beginPath();
      ctx.arc(0, g.io * 0.1, g.io * 0.13, 0, TAU);
      ctx.fill();
      for (let k = 0; k < 3; k++) {
        const phase = (now * 0.0007 + k / 3) % 1;
        ctx.save();
        ctx.globalAlpha *= 1 - phase;
        ctx.fillStyle = '#8fd3ff';
        teardrop(ctx, ex + (k - 1) * g.io * 0.08, endY + phase * g.faceH * 0.3, g.io * 0.09 * (1 - phase * 0.5));
        ctx.restore();
      }
      ctx.restore();
    }
  },

  potato(ctx, g, env) {
    ctx.save();
    ctx.translate(g.center.x, g.center.y);
    ctx.rotate(g.roll);
    const rx = g.faceW * 0.8, ry = g.faceH * 0.78;
    const grad = ctx.createRadialGradient(-rx * 0.3, -ry * 0.35, ry * 0.1, 0, 0, ry * 1.1);
    grad.addColorStop(0, '#e2b878');
    grad.addColorStop(1, '#a9783c');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#6e4a22';
    ctx.lineWidth = Math.max(2, rx * 0.04);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const th = i / 40 * TAU, v = 1 + 0.05 * Math.sin(3 * th + 1) + 0.035 * Math.sin(5 * th + 2);
      const x = Math.cos(th) * rx * v, y = Math.sin(th) * ry * v;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(90,60,25,.55)';
    for (const [sx, sy, sr] of [[-0.45, -0.55, 0.05], [0.1, -0.7, 0.04], [0.5, -0.45, 0.06], [-0.7, 0.1, 0.045], [0.72, 0.15, 0.05], [-0.5, 0.65, 0.04], [0.45, 0.7, 0.05], [0.0, 0.85, 0.035]]) {
      ctx.beginPath();
      ctx.ellipse(sx * rx, sy * ry, sr * rx * 1.3, sr * rx, 0.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    const grow = 1.3;
    for (const eye of [g.eyeR, g.eyeL]) {
      const src = eyeBox(g, eye);
      pastePatch(ctx, env, src, { x: eye.x, y: eye.y, w: src.w * grow, h: src.h * grow, rot: g.roll });
    }
    const m = mouthBox(g);
    pastePatch(ctx, env, m, { x: m.x, y: m.y, w: m.w * 1.25, h: m.h * 1.25, rot: g.roll });
  },

  'mouth-eyes'(ctx, g, env) {
    const m = mouthBox(g);
    const w = g.io * 1.35, h = Math.min(g.io * 1.1, w * m.h / m.w * 1.15);
    for (const eye of [g.eyeR, g.eyeL]) pastePatch(ctx, env, m, { x: eye.x, y: eye.y, w, h, rot: g.roll });
  },

  'face-swap'(ctx, g, env) {
    if (env.geoms.length < 2) {
      ctx.translate(g.forehead.x, g.forehead.y - g.faceH * 0.3);
      ctx.rotate(g.roll);
      const s = g.faceH * 0.1;
      ctx.lineWidth = Math.max(1.5, s * 0.16);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const side of [-1, 1]) {
        ctx.fillStyle = side < 0 ? '#ffd36b' : '#ffb8a0';
        ctx.strokeStyle = '#5a3a1a';
        ctx.beginPath();
        ctx.arc(side * s * 2, 0, s, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#5a3a1a';
        for (const e of [-1, 1]) { ctx.beginPath(); ctx.arc(side * s * 2 + e * s * 0.35, -s * 0.2, s * 0.1, 0, TAU); ctx.fill(); }
        ctx.beginPath();
        ctx.arc(side * s * 2, s * 0.1, s * 0.4, 0.2, Math.PI - 0.2);
        ctx.stroke();
      }
      ctx.strokeStyle = '#fff';
      ctx.fillStyle = '#fff';
      ctx.lineWidth = Math.max(1.5, s * 0.2);
      for (const dir of [1, -1]) {
        const y = -dir * s * 0.5, x1 = dir * s * 0.6;
        ctx.beginPath();
        ctx.moveTo(-x1, y);
        ctx.quadraticCurveTo(0, y - dir * s * 0.5, x1, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x1 + dir * s * 0.1, y);
        ctx.lineTo(x1 - dir * s * 0.2, y - s * 0.28);
        ctx.lineTo(x1 - dir * s * 0.2, y + s * 0.28);
        ctx.closePath();
        ctx.fill();
      }
      return;
    }
    const o = env.geoms[(env.index + 1) % env.geoms.length];
    if (o === g) return;
    const src = { x: o.center.x, y: o.center.y + o.faceH * 0.02, w: o.faceW * 1.0, h: o.faceH * 1.05, rot: o.roll };
    const dst = { x: g.center.x, y: g.center.y + g.faceH * 0.02, w: g.faceW * 1.05, h: g.faceH * 1.1, rot: g.roll };
    pastePatch(ctx, env, src, dst);
  },
});

// ---- Christmas overlays -----------------------------------------------------------------------------------

// Puts the origin at `p`, turned with the face, and returns a function that places face points in that space.
function faceSpace(ctx, g, p) {
  ctx.translate(p.x, p.y);
  ctx.rotate(g.roll);
  const c = Math.cos(g.roll), s = Math.sin(g.roll);
  return q => ({ x: (q.x - p.x) * c + (q.y - p.y) * s, y: (q.y - p.y) * c - (q.x - p.x) * s });
}

function snowBand(ctx, width, height, bumps, curve) {
  ctx.beginPath();
  for (let i = 0; i < bumps; i++) {
    const u = i / (bumps - 1) * 2 - 1, r = height * (0.52 + 0.1 * hash(i + 4));
    const x = u * width / 2, y = curve * u * u;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

function icicle(ctx, x, y, width, length) {
  ctx.beginPath();
  ctx.moveTo(x - width / 2, y);
  ctx.quadraticCurveTo(x - width * 0.12, y + length * 0.55, x, y + length);
  ctx.quadraticCurveTo(x + width * 0.2, y + length * 0.5, x + width / 2, y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

Object.assign(drawers, {
  antlers(ctx, g) {
    faceSpace(ctx, g, g.forehead);
    const W = g.faceW, H = g.faceH;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 0.84);
      // Ear.
      ctx.save();
      ctx.translate(W * 0.44, H * 0.06);
      ctx.rotate(-0.35);
      for (const [color, k] of [['#6f4423', 1], ['#e8b48c', 0.58]]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(W * 0.16 * k, -H * 0.13 * k, W * 0.36 * k, -H * 0.02 * k);
        ctx.quadraticCurveTo(W * 0.18 * k, H * 0.1 * k, 0, 0);
        ctx.fill();
      }
      ctx.restore();
      // Antler: a main beam with three points, drawn dark first and then lighter on top.
      const beam = [
        [0.17, 0.06, 0.24, -0.26, 0.5, -0.32, 0.5, -0.66, 0.085],
        [0.27, -0.17, 0.2, -0.3, 0.2, -0.36, 0.23, -0.44, 0.06],
        [0.42, -0.3, 0.56, -0.32, 0.64, -0.38, 0.68, -0.5, 0.058],
        [0.49, -0.46, 0.42, -0.56, 0.38, -0.6, 0.37, -0.7, 0.05],
      ];
      for (const [color, k] of [['#4b2b12', 1.4], ['#a06a38', 1], ['#c99458', 0.36]]) {
        ctx.strokeStyle = color;
        for (const [x0, y0, x1, y1, x2, y2, x3, y3, thick] of beam) {
          ctx.lineWidth = Math.max(1, W * thick * k);
          ctx.beginPath();
          ctx.moveTo(W * x0, H * y0);
          ctx.bezierCurveTo(W * x1, H * y1, W * x2, H * y2, W * x3, H * y3);
          ctx.stroke();
        }
      }
      // Holly at the root.
      ctx.fillStyle = '#23803a';
      for (const turn of [-0.7, 0.5]) {
        ctx.save();
        ctx.translate(W * 0.17, H * 0.03);
        ctx.rotate(turn);
        ctx.beginPath();
        ctx.ellipse(W * 0.075, 0, W * 0.08, W * 0.035, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#e0262c';
      for (const [x, y] of [[0.14, 0.02], [0.2, 0.045], [0.16, 0.065]]) {
        ctx.beginPath();
        ctx.arc(W * x, H * y, W * 0.028, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  },

  santa(ctx, g, env) {
    const W = g.faceW, H = g.faceH;
    ctx.save();
    const at = faceSpace(ctx, g, g.mouth);
    const chin = at(g.chin).y, lip = at(mid(g.P(L.noseBase), g.P(L.lipTop))).y, side = at(g.center).y;
    const rx = W * 0.55, ry = chin - side + H * 0.3;
    const white = ctx.createLinearGradient(0, side, 0, side + ry);
    white.addColorStop(0, '#ffffff');
    white.addColorStop(1, '#dfe5ee');
    ctx.fillStyle = white;
    // Curls round the edge.
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) {
      const a = i / 12 * Math.PI, r = W * (0.075 + 0.05 * Math.sin(a));
      const x = Math.cos(a) * rx * 0.94, y = side + Math.sin(a) * ry * 0.92;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
    // The beard, with a hole that opens with the mouth.
    ctx.beginPath();
    ctx.moveTo(-rx, side);
    ctx.bezierCurveTo(-rx, side + ry * 1.3, rx, side + ry * 1.3, rx, side);
    ctx.bezierCurveTo(rx * 0.72, side + H * 0.1, W * 0.3, lip, 0, lip);
    ctx.bezierCurveTo(-W * 0.3, lip, -rx * 0.72, side + H * 0.1, -rx, side);
    ctx.closePath();
    ctx.ellipse(0, H * 0.012, g.mouthW * 0.56, H * (0.045 + g.open * 0.62), 0, 0, TAU);
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(140,155,180,.55)';
    ctx.lineWidth = Math.max(1, W * 0.012);
    ctx.lineCap = 'round';
    for (const [x, y, s] of [[-0.3, 0.5, 1], [0.3, 0.5, -1], [-0.14, 0.78, 1], [0.14, 0.78, -1], [0, 0.95, 1], [-0.4, 0.25, 1], [0.4, 0.25, -1]]) {
      const cx = x * W, cy = side + y * ry, r = W * 0.07;
      ctx.beginPath();
      ctx.moveTo(cx - s * r, cy - r);
      ctx.quadraticCurveTo(cx - s * r, cy + r, cx + s * r * 0.8, cy + r * 0.7);
      ctx.stroke();
    }
    // Moustache.
    const mw = Math.max(g.mouthW * 0.85, W * 0.3), mh = H * 0.12;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(140,155,180,.75)';
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(0, lip);
      ctx.scale(s, 1);
      ctx.beginPath();
      ctx.moveTo(0, -mh * 0.35);
      ctx.bezierCurveTo(mw * 0.35, -mh * 0.8, mw * 0.8, -mh * 0.1, mw * 1.08, -mh * 0.45);
      ctx.bezierCurveTo(mw * 1.05, mh * 0.65, mw * 0.45, mh * 0.85, 0, mh * 0.3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // Hat. The tip hangs down whichever way the head tilts.
    faceSpace(ctx, g, g.forehead);
    ctx.translate(0, H * 0.03);
    const bw = W * 1.04, hh = H * 0.62, swing = Math.sin(env.now * 0.0022) * W * 0.02 - Math.sin(g.roll) * W * 0.12;
    const tipX = bw * 0.62 + swing, tipY = -hh * 0.12;
    const red = ctx.createLinearGradient(-bw / 2, -hh, bw / 2, 0);
    red.addColorStop(0, '#ee3b3f');
    red.addColorStop(1, '#a80f1b');
    ctx.fillStyle = red;
    ctx.strokeStyle = '#7d0913';
    ctx.lineWidth = Math.max(1.5, W * 0.014);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-bw * 0.47, 0);
    ctx.bezierCurveTo(-bw * 0.42, -hh * 0.75, -bw * 0.12, -hh * 1.12, bw * 0.16, -hh);
    ctx.bezierCurveTo(bw * 0.46, -hh * 0.9, bw * 0.6, -hh * 0.6, tipX + bw * 0.03, tipY);
    ctx.lineTo(tipX - bw * 0.06, tipY);
    ctx.bezierCurveTo(bw * 0.5, -hh * 0.42, bw * 0.44, -hh * 0.5, bw * 0.38, -hh * 0.5);
    ctx.quadraticCurveTo(bw * 0.46, -hh * 0.25, bw * 0.47, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(bw * 0.38, -hh * 0.5);
    ctx.quadraticCurveTo(bw * 0.24, -hh * 0.66, bw * 0.06, -hh * 0.62);
    ctx.stroke();
    ctx.fillStyle = '#cfd6e2';
    ctx.save();
    ctx.translate(0, H * 0.018);
    snowBand(ctx, bw, H * 0.15, 11, H * 0.05);
    ctx.restore();
    ctx.fillStyle = '#ffffff';
    snowBand(ctx, bw, H * 0.14, 11, H * 0.05);
    const pom = ctx.createRadialGradient(tipX - W * 0.03, tipY, W * 0.01, tipX, tipY + W * 0.05, W * 0.11);
    pom.addColorStop(0, '#ffffff');
    pom.addColorStop(1, '#d5dce7');
    ctx.fillStyle = pom;
    ctx.beginPath();
    ctx.arc(tipX, tipY + W * 0.05, W * 0.1, 0, TAU);
    ctx.fill();
  },

  // An original winter grouch: frozen skin, heavy ice brows, icicles and a berry nose.
  'frost-grump'(ctx, g, env) {
    const W = g.faceW, H = g.faceH;
    const at = faceSpace(ctx, g, g.center);
    const talk = clamp((g.open - 0.03) / 0.15, 0, 1);
    // Tints the skin and keeps the person's own expression underneath.
    ctx.save();
    ctx.scale(W * 0.56, H * 0.56);
    const skin = ctx.createRadialGradient(0, 0, 0.7, 0, 0, 1);
    skin.addColorStop(0, 'rgba(70,130,255,.8)');
    skin.addColorStop(1, 'rgba(70,130,255,0)');
    ctx.globalCompositeOperation = 'color';
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.restore();

    const ice = ctx.createLinearGradient(0, -H * 0.5, 0, H * 0.75);
    ice.addColorStop(0, '#f4fbff');
    ice.addColorStop(1, '#8cc4f5');
    ctx.lineJoin = ctx.lineCap = 'round';
    const outline = () => { ctx.fillStyle = ice; ctx.strokeStyle = '#3f6fb5'; ctx.lineWidth = Math.max(1, W * 0.012); };
    outline();
    // Icicle beard, longest in the middle. It shivers.
    const chin = at(g.chin).y;
    for (let i = 0; i < 9; i++) {
      const u = i / 4 - 1, shiver = Math.sin(env.now * 0.03 + i * 2) * W * 0.004;
      icicle(ctx, u * W * 0.4 + shiver, chin - H * 0.02 - u * u * H * 0.2, W * 0.12, H * (0.34 - 0.2 * Math.abs(u)) * (0.8 + 0.4 * hash(i + 2)));
    }
    // Snow drift on top, with two crooked ice horns.
    const top = at(g.forehead).y;
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(s * W * 0.27, top);
      ctx.scale(s, -1);
      ctx.rotate(-0.25);
      icicle(ctx, 0, 0, W * 0.15, H * (s < 0 ? 0.36 : 0.27));
      ctx.restore();
    }
    ctx.save();
    ctx.translate(0, top + H * 0.02);
    ctx.fillStyle = '#c3daf3';
    snowBand(ctx, W * 0.8, H * 0.15, 8, H * 0.07);
    ctx.translate(0, -H * 0.02);
    ctx.fillStyle = '#ffffff';
    snowBand(ctx, W * 0.8, H * 0.14, 8, H * 0.07);
    ctx.restore();
    // Brows: down and together when quiet, up when it complains.
    outline();
    [[at(g.eyeR), -1], [at(g.eyeL), 1]].forEach(([eye, s]) => {
      ctx.save();
      ctx.translate(eye.x + s * W * 0.02, eye.y - H * (0.1 + 0.05 * talk));
      ctx.scale(s, 1);
      ctx.rotate(-0.42 + 0.22 * talk);
      ctx.beginPath();
      ctx.moveTo(-W * 0.17, -H * 0.045);
      ctx.lineTo(-W * 0.15, H * 0.05);
      ctx.lineTo(W * 0.02, H * 0.035);
      ctx.lineTo(W * 0.2, H * 0.03);
      ctx.lineTo(W * 0.24, -H * 0.05);
      ctx.lineTo(W * 0.07, -H * 0.06);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });
    // Grumpy creases beside the mouth.
    const mouth = at(g.mouth);
    ctx.strokeStyle = 'rgba(40,70,140,.75)';
    ctx.lineWidth = Math.max(1.5, W * 0.02);
    for (const s of [-1, 1]) {
      const x = mouth.x + s * g.mouthW * 0.62;
      ctx.beginPath();
      ctx.moveTo(x - s * W * 0.03, mouth.y - H * 0.05);
      ctx.quadraticCurveTo(x + s * W * 0.05, mouth.y, x + s * W * 0.03, mouth.y + H * 0.09);
      ctx.stroke();
    }
    // Berry nose with a drip frozen to it.
    const nose = at(g.P(L.noseTip)), r = g.io * 0.21;
    outline();
    icicle(ctx, nose.x + r * 0.25, nose.y + r * 0.7, r * 0.55, r * 1.1);
    const berry = ctx.createRadialGradient(nose.x - r * 0.35, nose.y - r * 0.4, r * 0.08, nose.x, nose.y, r);
    berry.addColorStop(0, '#f0a8ff');
    berry.addColorStop(0.4, '#9b3fd0');
    berry.addColorStop(1, '#4f1580');
    ctx.fillStyle = berry;
    ctx.beginPath();
    ctx.arc(nose.x, nose.y, r, 0, TAU);
    ctx.fill();
  },
});

// Drawing a large emoji as text is slow, so draw it once and reuse the picture.
const EMOJI_BOX = 512, EMOJI_FONT = 380;
let emojiCanvas, emojiDrawn;
function emojiImage(emoji) {
  if (emojiDrawn === emoji) return emojiCanvas;
  emojiCanvas ||= makeCanvas(EMOJI_BOX, EMOJI_BOX);
  const ctx = emojiCanvas.getContext('2d');
  ctx.clearRect(0, 0, EMOJI_BOX, EMOJI_BOX);
  ctx.font = EMOJI_FONT + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, EMOJI_BOX / 2, EMOJI_BOX / 2 + EMOJI_FONT * 0.06);
  emojiDrawn = emoji;
  return emojiCanvas;
}

// Draws the overlay effect `effect` on every visible face. `emoji` is used by the emoji effect; `now` drives animation.
export function drawFaceOverlay(ctx, effect, faces, w, h, emoji = defaultEmoji, now = performance.now()) {
  const fn = effect === 'emoji' ? null : drawers[effect];
  if (!fn && effect !== 'emoji') return;
  const geoms = [];
  for (const face of faces) {
    const g = geometry(face, w, h);
    if (g.faceH > 4) geoms.push(g);
  }
  const env = { now, w, h, geoms, index: 0, snap: null, k: 1 };
  // Pasted-feature effects sample one snapshot of the untouched frame, taken before any face is drawn.
  if (SNAP_EFFECTS.has(effect) && geoms.length && (effect !== 'face-swap' || geoms.length > 1)) captureSnapshot(ctx, env);
  geoms.forEach((g, index) => {
    env.index = index;
    ctx.save();
    ctx.globalAlpha = g.alpha;
    try {
      if (fn) fn(ctx, g, env);
      else {
        const size = Math.max(g.faceW, g.faceH * 0.95) * 1.32;
        ctx.translate(g.center.x, g.center.y);
        ctx.rotate(g.roll);
        const box = size * EMOJI_BOX / EMOJI_FONT;
        ctx.drawImage(emojiImage(emoji), -box / 2, -box / 2, box, box);
      }
    } finally {
      ctx.restore();
    }
  });
}
