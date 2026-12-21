// Outgoing camera effects: a raw camera track is drawn through a WebGL (or Canvas 2D) filter into a canvas
// whose captured track replaces the camera track in the call. The caller owns (and stops) the raw track.
import { MAX_WARP_SLOTS, createFaceTracker, defaultEmoji, drawFaceOverlay, faceDelegate, faceEffectKind, loadFaceModel, useCpuFaceModel, warpSlots } from './face-effects.js';

export const FILTERS = [
  { id: 'none', label: 'None' },
  { id: 'beauty', label: 'Beauty' },
  { id: 'glow', label: 'Glow' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'vivid', label: 'Vivid' },
  { id: 'mono', label: 'Black & white' },
  { id: 'noir', label: 'Noir' },
  { id: 'vintage', label: 'Vintage' },
  { id: 'comic', label: 'Comic' },
  { id: 'sketch', label: 'Sketch' },
  { id: 'pixel', label: 'Pixel' },
  { id: 'thermal', label: 'Thermal' },
];

export const defaultIntensity = id => id === 'beauty' ? 0.7 : id === 'glow' ? 0.8 : 1;

const MAX_SIDE = 1280;

const vertexSource = `attribute vec2 aPos;
varying vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const header = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uK;
uniform float uTime;
uniform vec4 uW[${MAX_WARP_SLOTS}];
uniform float uWT[${MAX_WARP_SLOTS}];
uniform float uWN;
uniform float uAspect;
// Funhouse warps: radial bulge/pinch (type 0) or horizontal stretch (type 1) around face landmarks, applied to every sample.
vec2 warp(vec2 p) {
  if (uWN < 0.5) return p;
  for (int i = 0; i < ${MAX_WARP_SLOTS}; i++) {
    if (float(i) >= uWN) break;
    vec4 w = uW[i];
    vec2 d = (p - w.xy) * vec2(uAspect, 1.0);
    float r2 = dot(d, d) / (w.z * w.z);
    if (r2 < 1.0) {
      float f = (1.0 - r2) * (1.0 - r2);
      if (uWT[i] > 0.5) p.x = w.x + (p.x - w.x) * (1.0 - w.w * f);
      else p = w.xy + (p - w.xy) * (1.0 - w.w * f);
    }
  }
  return p;
}
float uScale() { return max(1.0, (1.0 / uTexel.y) / 720.0); }
vec3 src(vec2 p) { return texture2D(uTex, warp(p)).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float vignette(vec2 uv, float strength) { vec2 d = uv - 0.5; return 1.0 - strength * smoothstep(0.25, 0.85, dot(d, d) * 2.2); }
float edge(vec2 uv, float s) {
  vec2 t = uTexel * s;
  float tl = luma(src(uv + vec2(-t.x, t.y))), tc = luma(src(uv + vec2(0.0, t.y))), tr = luma(src(uv + vec2(t.x, t.y)));
  float ml = luma(src(uv + vec2(-t.x, 0.0))), mr = luma(src(uv + vec2(t.x, 0.0)));
  float bl = luma(src(uv + vec2(-t.x, -t.y))), bc = luma(src(uv + vec2(0.0, -t.y))), br = luma(src(uv + vec2(t.x, -t.y)));
  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  return sqrt(gx * gx + gy * gy);
}
vec3 saturate3(vec3 c, float s) { return mix(vec3(luma(c)), c, s); }
`;
const footer = `
void main() {
  vec3 o = src(vUv);
  vec3 f = effect(vUv, o);
  gl_FragColor = vec4(mix(o, clamp(f, 0.0, 1.0), uK), 1.0);
}`;

// Average of two rings of 8 taps around a point.
const ringBlur = `
vec3 ringBlur(vec2 uv, float r1, float r2) {
  vec3 sum = src(uv);
  float total = 1.0;
  mat2 rot = mat2(0.70710678, 0.70710678, -0.70710678, 0.70710678);
  vec2 d = vec2(1.0, 0.0);
  for (int i = 0; i < 8; i++) { sum += src(uv + d * uTexel * r1); d = rot * d; total += 1.0; }
  d = vec2(0.92387953, 0.38268343);
  for (int i = 0; i < 8; i++) { sum += src(uv + d * uTexel * r2); d = rot * d; total += 1.0; }
  return sum / total;
}`;

const effects = {
  beauty: `
vec3 effect(vec2 uv, vec3 o) {
  float s = uScale();
  float r1 = 2.5 * s, r2 = 5.5 * s;
  float sigma = 0.11;
  float inv = 1.0 / (2.0 * sigma * sigma);
  vec3 sum = o;
  float total = 1.0;
  mat2 rot = mat2(0.70710678, 0.70710678, -0.70710678, 0.70710678);
  vec2 d = vec2(1.0, 0.0);
  for (int i = 0; i < 8; i++) {
    vec3 c = src(uv + d * uTexel * r1);
    vec3 dc = c - o;
    float w = exp(-dot(dc, dc) * inv);
    sum += c * w; total += w; d = rot * d;
  }
  d = vec2(0.92387953, 0.38268343);
  for (int i = 0; i < 8; i++) {
    vec3 c = src(uv + d * uTexel * r2);
    vec3 dc = c - o;
    float w = 0.7 * exp(-dot(dc, dc) * inv);
    sum += c * w; total += w; d = rot * d;
  }
  vec3 smoothed = sum / total;
  float cb = -0.168736 * smoothed.r - 0.331264 * smoothed.g + 0.5 * smoothed.b + 0.5;
  float cr = 0.5 * smoothed.r - 0.418688 * smoothed.g - 0.081312 * smoothed.b + 0.5;
  float skin = smoothstep(0.27, 0.32, cb) * (1.0 - smoothstep(0.50, 0.55, cb))
             * smoothstep(0.49, 0.54, cr) * (1.0 - smoothstep(0.68, 0.73, cr));
  float amount = mix(0.2, 1.0, skin) * 0.9;
  vec3 c = mix(o, smoothed, amount);
  c = c * 1.04 + 0.015;
  c += vec3(0.02, 0.008, -0.01) * skin;
  return saturate3(c, 1.06);
}`,
  glow: ringBlur + `
vec3 effect(vec2 uv, vec3 o) {
  float s = uScale();
  vec3 b = ringBlur(uv, 5.0 * s, 11.0 * s);
  vec3 bright = max(b - 0.35, 0.0) * 1.6 + b * 0.25;
  vec3 c = vec3(1.0) - (vec3(1.0) - o) * (vec3(1.0) - bright);
  return saturate3(c * 1.03, 1.05);
}`,
  warm: `vec3 effect(vec2 uv, vec3 o) { return o * vec3(1.09, 1.0, 0.86) + vec3(0.025, 0.012, 0.0); }`,
  cool: `vec3 effect(vec2 uv, vec3 o) { return o * vec3(0.88, 0.98, 1.12) + vec3(0.0, 0.0, 0.015); }`,
  vivid: `vec3 effect(vec2 uv, vec3 o) { vec3 c = saturate3(o, 1.5); return (c - 0.5) * 1.12 + 0.5; }`,
  mono: `vec3 effect(vec2 uv, vec3 o) { return vec3(luma(o)); }`,
  noir: `vec3 effect(vec2 uv, vec3 o) {
  float l = (luma(o) - 0.5) * 1.6 + 0.5;
  return vec3(l * vignette(uv, 0.75));
}`,
  vintage: `vec3 effect(vec2 uv, vec3 o) {
  vec3 sepia = vec3(dot(o, vec3(0.393, 0.769, 0.189)), dot(o, vec3(0.349, 0.686, 0.168)), dot(o, vec3(0.272, 0.534, 0.131)));
  vec3 c = mix(o, sepia, 0.75);
  c = c * 0.86 + 0.09;
  c *= vignette(uv, 0.5);
  c += (hash(uv * 800.0 + fract(uTime)) - 0.5) * 0.07;
  return c;
}`,
  comic: `vec3 effect(vec2 uv, vec3 o) {
  vec3 c = saturate3(o, 1.25);
  c = floor(c * 4.0 + 0.5) / 4.0;
  float e = edge(uv, max(1.0, uScale()));
  return mix(c, vec3(0.0), smoothstep(0.25, 0.6, e));
}`,
  sketch: `vec3 effect(vec2 uv, vec3 o) {
  float e = edge(uv, max(1.0, uScale()));
  float l = 1.0 - smoothstep(0.05, 0.55, e) * 0.95;
  return vec3(l);
}`,
  pixel: `vec3 effect(vec2 uv, vec3 o) {
  vec2 grid = 1.0 / (uTexel * 9.0 * uScale());
  return src((floor(uv * grid) + 0.5) / grid);
}`,
  thermal: `vec3 effect(vec2 uv, vec3 o) {
  float l = clamp(luma(o), 0.0, 1.0);
  vec3 c = mix(vec3(0.0, 0.0, 0.15), vec3(0.1, 0.0, 0.7), smoothstep(0.0, 0.25, l));
  c = mix(c, vec3(0.8, 0.0, 0.4), smoothstep(0.25, 0.45, l));
  c = mix(c, vec3(1.0, 0.45, 0.0), smoothstep(0.45, 0.65, l));
  c = mix(c, vec3(1.0, 0.95, 0.1), smoothstep(0.65, 0.85, l));
  return mix(c, vec3(1.0), smoothstep(0.85, 1.0, l));
}`,
};

// Canvas 2D fallback using CSS filters; effects without an entry are passed through unchanged.
export const cssFilters = {
  beauty: 'blur(1px) brightness(1.05) saturate(1.05)',
  glow: 'blur(5px) brightness(1.15) saturate(1.1)',
  warm: 'sepia(0.3) saturate(1.2) brightness(1.03)',
  cool: 'hue-rotate(12deg) saturate(0.95) brightness(1.02)',
  vivid: 'saturate(1.6) contrast(1.12)',
  mono: 'grayscale(1)',
  noir: 'grayscale(1) contrast(1.6) brightness(0.9)',
  vintage: 'sepia(0.7) contrast(0.88) brightness(1.06)',
};

// On a Pixel 9a with Android 17 (WebView 161, Dec 2026) the app's WebView lost its WebGL context within a second of every
// effects start, freezing the camera and then crashing the app (the WebView's GPU runs inside the app). The graphics test
// (gpu-probe.js) showed WebGL drawing itself is fine there, but not inside the usual output: a canvas recorded with
// captureStream and redrawn from video frame callbacks. So the Android app uses a 'generator' output instead: a plain
// timer loop, each finished frame read back to the CPU and written to a MediaStreamTrackGenerator. Browsers keep the
// captureStream output. Set once this page loses a WebGL context; after that, every pipeline draws with canvas 2D.
const androidApp = Boolean(globalThis.ChatLinguaAndroid);
const generatorSupported = typeof globalThis.MediaStreamTrackGenerator === 'function' && typeof globalThis.VideoFrame === 'function';
// A developer switch in Settings (Android app only) brings back the old captureStream output for testing; it applies on reload.
export const gpuEffectsKey = 'chatlingua-gpu-effects';
let legacyOutput = false;
try { legacyOutput = localStorage.getItem(gpuEffectsKey) === 'on'; } catch {}
const androidGenerator = androidApp && !legacyOutput && generatorSupported;
let glBroken = androidApp && !legacyOutput && !generatorSupported;

// Whether an effect can be drawn without WebGL is decided up front only in the Android app; elsewhere all are offered.
export const gpuEffectsOffered = !glBroken;

// Graphics test variants (gpu-probe.js): plain draws the camera with a one-line shader, noWarp leaves out the face-warp
// loop, noCopy skips copying the WebGL canvas into the 2D canvas that becomes the video.
const plainFragment = 'precision mediump float; varying vec2 vUv; uniform sampler2D uTex; void main() { gl_FragColor = texture2D(uTex, vUv); }';
const headerNoWarp = header.replace(/vec2 warp\(vec2 p\) \{[\s\S]*?\n\}\n/, 'vec2 warp(vec2 p) { return p; }\n');

// forceGL (graphics test only) tries WebGL even where it is normally off; a loss then still falls back to canvas 2D.
export function createFilterPipeline({ onLog = () => {}, onEvent = () => {}, forceGL = false, debug = {} } = {}) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
  document.body.append(video);

  // The GL canvas does the warp and colour filter; the 2D output canvas receives it, gets the overlays and is the captured track.
  const canvas = document.createElement('canvas');
  const out = document.createElement('canvas');
  canvas.width = out.width = 640;
  canvas.height = out.height = 360;
  // debug.output ('capture' or 'generator') lets the graphics test pick the output; otherwise the platform decides.
  const generator = debug.output ? debug.output === 'generator' : androidGenerator;
  // The generator output reads the 2D canvas back every frame, so keep that canvas on the CPU.
  const ctx2d = out.getContext('2d', generator ? { alpha: false, willReadFrequently: true } : { alpha: false });
  let gl = ctx2d && (forceGL || !glBroken) ? (canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
    || canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true })) : null;
  if (gl?.isContextLost()) gl = null;
  if (!ctx2d) {
    video.remove();
    throw new Error('Canvas rendering is unavailable');
  }
  onLog(gl ? (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl') : 'canvas2d');

  let filter = 'none', intensity = 1, stopped = false;
  let faceEffect = 'none', faceEmoji = defaultEmoji, faceToken = 0, tracker = null;
  const warpData = new Float32Array(MAX_WARP_SLOTS * 4), warpTypes = new Float32Array(MAX_WARP_SLOTS);
  let programs = new Map(), quad = null, texture = null;
  let lastTime = -1, lastDraw = 0, lastDims = '';
  let bitmapBusy = false, pixels = null;
  let loopHandle = 0, loopKind = '', interval = 0;
  const start = performance.now();

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error('Shader: ' + log);
    }
    return shader;
  }

  function program(id) {
    let entry = programs.get(id);
    if (entry) return entry;
    const body = effects[id];
    const prog = gl.createProgram();
    const vs = compile(gl.VERTEX_SHADER, vertexSource);
    const fs = compile(gl.FRAGMENT_SHADER, debug.plain ? plainFragment : (debug.noWarp ? headerNoWarp : header) + body + footer);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error('Program: ' + log);
    }
    entry = {
      prog,
      tex: gl.getUniformLocation(prog, 'uTex'),
      texel: gl.getUniformLocation(prog, 'uTexel'),
      k: gl.getUniformLocation(prog, 'uK'),
      time: gl.getUniformLocation(prog, 'uTime'),
      warp: gl.getUniformLocation(prog, 'uW'),
      warpType: gl.getUniformLocation(prog, 'uWT'),
      warpCount: gl.getUniformLocation(prog, 'uWN'),
      aspect: gl.getUniformLocation(prog, 'uAspect'),
    };
    programs.set(id, entry);
    return entry;
  }

  function initGL() {
    programs = new Map();
    quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }
  if (gl) {
    initGL();
    // stop() releases the context on purpose; only a loss while running means the GPU path is unreliable here.
    canvas.addEventListener('webglcontextlost', () => {
      if (stopped) return;
      // The graphics test forces WebGL on purpose; its losses must not switch the app's own effects to canvas 2D.
      if (!forceGL) glBroken = true;
      gl = null;
      lastTime = -1;
      lastDraw = 0;
      onLog('context-lost fallback canvas2d');
      onEvent('video-filter-fallback', 'canvas2d');
      // The GPU face model is the likeliest cause; reload it on the CPU so face overlays keep working.
      useCpuFaceModel();
      if (faceEffect !== 'none') loadFaceModel().then(() => onEvent('face-effect', 'detector cpu'), error => onEvent('face-effect-error', 'cpu ' + error.message));
    });
  }

  function fitCanvas() {
    const width = video.videoWidth, height = video.videoHeight;
    const dims = width + 'x' + height;
    if (dims === lastDims) return;
    lastDims = dims;
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const w = Math.max(2, Math.round(width * scale)), h = Math.max(2, Math.round(height * scale));
    for (const target of [canvas, out]) {
      if (target.width !== w) target.width = w;
      if (target.height !== h) target.height = h;
    }
    tracker?.reset();
  }

  function drawGL(faces) {
    const id = effects[filter] ? filter : null;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    // 'none' (or an unknown id) is drawn with the cheapest program: the trivial mono shader at zero intensity.
    const entry = program(id || 'mono');
    gl.useProgram(entry.prog);
    gl.uniform1i(entry.tex, 0);
    gl.uniform2f(entry.texel, 1 / canvas.width, 1 / canvas.height);
    gl.uniform1f(entry.k, id ? intensity : 0);
    gl.uniform1f(entry.time, (performance.now() - start) / 1000);
    const slots = faceEffectKind(faceEffect) === 'warp' ? warpSlots(faceEffect, faces, canvas.width, canvas.height, warpData, warpTypes) : 0;
    gl.uniform1f(entry.warpCount, slots);
    gl.uniform1f(entry.aspect, canvas.width / canvas.height);
    if (slots) {
      gl.uniform4fv(entry.warp, warpData);
      gl.uniform1fv(entry.warpType, warpTypes);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (generator || debug.noCopy || debug.copy === 'direct') return;
    ctx2d.globalAlpha = 1;
    if (debug.copy === 'bitmap') {
      // Snapshot the WebGL canvas, then draw the snapshot.
      if (bitmapBusy) return;
      bitmapBusy = true;
      createImageBitmap(canvas).then(bitmap => {
        if (!stopped) ctx2d.drawImage(bitmap, 0, 0, out.width, out.height);
        bitmap.close();
      }, () => {}).finally(() => { bitmapBusy = false; });
      return;
    }
    if (debug.copy === 'readpixels') {
      // Read the pixels back to the CPU and paste them (upside down; only the test sees it).
      const { width, height } = canvas;
      if (!pixels || pixels.width !== width || pixels.height !== height) pixels = new ImageData(width, height);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.data.buffer));
      ctx2d.putImageData(pixels, 0, 0);
      return;
    }
    ctx2d.drawImage(canvas, 0, 0, out.width, out.height);
  }

  function draw2D() {
    const css = cssFilters[filter];
    ctx2d.filter = 'none';
    ctx2d.globalAlpha = 1;
    ctx2d.drawImage(video, 0, 0, out.width, out.height);
    if (css && 'filter' in ctx2d && intensity > 0) {
      ctx2d.filter = css;
      ctx2d.globalAlpha = intensity;
      ctx2d.drawImage(video, 0, 0, out.width, out.height);
      ctx2d.filter = 'none';
      ctx2d.globalAlpha = 1;
    }
  }

  // ---- Generator output: the finished picture as VideoFrames, with no recorded canvas ----
  let rows = null, frameData = null, writer = null, writing = false, emitted = 0, writeErrors = 0;
  // Reads the WebGL picture back (bottom row first) into frameData, top row first; onto the 2D canvas when asked.
  function readBack(toCanvas) {
    const { width, height } = canvas;
    const size = width * height * 4;
    if (!rows || rows.length !== size) { rows = new Uint8Array(size); frameData = new Uint8ClampedArray(size); }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rows);
    const stride = width * 4;
    for (let y = 0; y < height; y++) frameData.set(rows.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
    if (toCanvas) ctx2d.putImageData(new ImageData(frameData, width, height), 0, 0);
  }
  // Sends the current picture: straight from the read-back pixels, or from the 2D canvas (2D drawing or overlays).
  function emit(fromReadBack) {
    if (!writer || writing) return;
    const { width, height } = out;
    const data = fromReadBack ? frameData : ctx2d.getImageData(0, 0, width, height).data;
    let frame;
    try { frame = new VideoFrame(data, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: Math.round(performance.now() * 1000) }); }
    catch (error) { if (failures++ === 0) onLog('frame-error ' + error.message); return; }
    writing = true;
    emitted++;
    writer.write(frame).catch(error => { frame.close(); if (writeErrors++ === 0) onLog('write-error ' + String(error?.message || error).slice(0, 60)); })
      .finally(() => { writing = false; });
  }

  let failures = 0, overlayErrors = 0;
  function draw(timed) {
    if (stopped || video.readyState < 2 || !video.videoWidth) return;
    // The primary loops only draw new video frames; the timer only draws when they have stalled.
    const now = performance.now();
    if (timed) { if (now - lastDraw < 80) return; }
    else if (video.currentTime === lastTime && now - lastDraw < 80) return;
    lastTime = video.currentTime;
    lastDraw = now;
    try {
      fitCanvas();
      let faces = [];
      if (tracker && faceEffect !== 'none') {
        tracker.update(video, now);
        faces = tracker.faces(now);
      }
      const drewGL = Boolean(gl);
      if (gl) drawGL(faces); else draw2D();
      const overlay = faces.length && faceEffectKind(faceEffect) === 'overlay';
      // The generator output keeps the WebGL picture off the 2D canvas unless an overlay has to go on top of it.
      if (generator && drewGL) readBack(overlay);
      if (overlay) {
        try { drawFaceOverlay(ctx2d, faceEffect, faces, out.width, out.height, faceEmoji); }
        catch (error) { if (overlayErrors++ === 0) onEvent('face-effect-error', 'draw ' + String(error.message).slice(0, 60)); }
      }
      if (generator) emit(drewGL && !overlay);
      failures = 0;
    } catch (error) {
      if (failures++ === 0) onLog('draw-error ' + error.message);
      if (failures > 3 && gl && filter !== 'none') { filter = 'none'; onLog('filter-disabled'); }
    }
  }

  function schedule() {
    if (stopped) return;
    if ('requestVideoFrameCallback' in video) {
      loopKind = 'rvfc';
      loopHandle = video.requestVideoFrameCallback(() => { draw(false); schedule(); });
    } else {
      loopKind = 'raf';
      loopHandle = requestAnimationFrame(() => { draw(false); schedule(); });
    }
  }
  // The generator output draws from a plain timer only (video frame callbacks were part of what failed on the Pixel 9a).
  if (generator) interval = setInterval(() => draw(false), 33);
  else {
    schedule();
    interval = setInterval(() => draw(true), 33);
  }

  // Graphics test 'direct': the WebGL canvas itself is the video, with no copy into the 2D canvas.
  let track;
  if (generator) {
    track = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = track.writable.getWriter();
    onLog('output generator');
    // For diagnostics: how many frames the output produced in its first 3 seconds, and from which drawing path.
    setTimeout(() => { if (!stopped) onLog(`generator frames=${emitted} video=${video.readyState}/${video.videoWidth}x${video.videoHeight} gl=${Boolean(gl)} filter=${filter}`); }, 3000);
  } else track = (debug.copy === 'direct' && gl ? canvas : out).captureStream(30).getVideoTracks()[0];

  return {
    track,
    setSource(raw) {
      if (stopped) return;
      lastDims = '';
      lastTime = -1;
      video.srcObject = new MediaStream([raw]);
      video.play().catch(() => {});
      // A source swapped while the old frame callback is pending keeps the loop alive; restart it if it stalled.
      if (!generator && loopKind === 'rvfc' && video.cancelVideoFrameCallback) { video.cancelVideoFrameCallback(loopHandle); schedule(); }
    },
    setFilter(id) {
      filter = Object.hasOwn(effects, id) ? id : 'none';
      if (gl && effects[filter]) {
        try { program(filter); } catch (error) { onLog('shader-error ' + filter + ' ' + error.message); filter = 'none'; }
      }
      lastTime = -1;
      lastDraw = 0;
    },
    setIntensity(value) {
      intensity = Math.min(1, Math.max(0, Number(value) || 0));
      lastDraw = 0;
    },
    // Resolves when the face effect is active (the model loads on first use); rejects if it cannot load.
    // A newer call supersedes an older one, which then resolves without changing anything.
    async setFaceEffect(id) {
      const token = ++faceToken;
      if (faceEffectKind(id) === null) {
        faceEffect = 'none';
        lastDraw = 0;
        return;
      }
      try { await loadFaceModel(); }
      catch (error) {
        if (token === faceToken) faceEffect = 'none';
        onEvent('face-effect-error', error.message);
        throw error;
      }
      if (stopped || token !== faceToken) return;
      tracker ||= createFaceTracker({ onEvent });
      tracker.reset();
      faceEffect = id;
      lastDraw = 0;
      onEvent('face-effect', id + ' ' + faceDelegate());
    },
    setFaceEmoji(emoji) {
      faceEmoji = typeof emoji === 'string' && emoji ? emoji : defaultEmoji;
      lastDraw = 0;
    },
    get faceEffect() { return faceEffect; },
    get mode() { return (gl ? 'webgl' : 'canvas2d') + (generator ? ' generator' : ''); },
    stop() {
      if (stopped) return;
      stopped = true;
      faceToken++;
      faceEffect = 'none';
      tracker = null;
      clearInterval(interval);
      if (loopKind === 'rvfc') video.cancelVideoFrameCallback?.(loopHandle);
      else cancelAnimationFrame(loopHandle);
      track.stop();
      video.pause();
      video.srcObject = null;
      video.remove();
      if (gl) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        gl = null;
      }
      canvas.width = canvas.height = out.width = out.height = 1;
    },
  };
}
