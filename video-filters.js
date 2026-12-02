// Outgoing camera effects: a raw camera track is drawn through a WebGL (or Canvas 2D) filter into a canvas
// whose captured track replaces the camera track in the call. The caller owns (and stops) the raw track.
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
float uScale() { return max(1.0, (1.0 / uTexel.y) / 720.0); }
vec3 src(vec2 p) { return texture2D(uTex, p).rgb; }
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
const cssFilters = {
  beauty: 'blur(1px) brightness(1.05) saturate(1.05)',
  glow: 'blur(5px) brightness(1.15) saturate(1.1)',
  warm: 'sepia(0.3) saturate(1.2) brightness(1.03)',
  cool: 'hue-rotate(12deg) saturate(0.95) brightness(1.02)',
  vivid: 'saturate(1.6) contrast(1.12)',
  mono: 'grayscale(1)',
  noir: 'grayscale(1) contrast(1.6) brightness(0.9)',
  vintage: 'sepia(0.7) contrast(0.88) brightness(1.06)',
};

export function createFilterPipeline({ onLog = () => {} } = {}) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
  document.body.append(video);

  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  let gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
    || canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true });
  let ctx2d = null;
  if (!gl) ctx2d = canvas.getContext('2d', { alpha: false });
  if (!gl && !ctx2d) {
    video.remove();
    throw new Error('Canvas rendering is unavailable');
  }
  onLog(gl ? (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl') : 'canvas2d');

  let filter = 'none', intensity = 1, stopped = false, lost = false;
  let programs = new Map(), quad = null, texture = null;
  let lastTime = -1, lastDraw = 0, lastDims = '';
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
    const fs = compile(gl.FRAGMENT_SHADER, header + body + footer);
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
    canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); lost = true; onLog('context-lost'); });
    canvas.addEventListener('webglcontextrestored', () => {
      try { initGL(); lost = false; onLog('context-restored'); } catch (error) { onLog('context-error ' + error.message); }
    });
  }

  function fitCanvas() {
    const width = video.videoWidth, height = video.videoHeight;
    const dims = width + 'x' + height;
    if (dims === lastDims) return;
    lastDims = dims;
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const w = Math.max(2, Math.round(width * scale)), h = Math.max(2, Math.round(height * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  function drawGL() {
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
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function draw2D() {
    const css = cssFilters[filter];
    ctx2d.filter = 'none';
    ctx2d.globalAlpha = 1;
    ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (css && 'filter' in ctx2d && intensity > 0) {
      ctx2d.filter = css;
      ctx2d.globalAlpha = intensity;
      ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
      ctx2d.filter = 'none';
      ctx2d.globalAlpha = 1;
    }
  }

  let failures = 0;
  function draw(timed) {
    if (stopped || lost || video.readyState < 2 || !video.videoWidth) return;
    // The primary loops only draw new video frames; the timer only draws when they have stalled.
    const now = performance.now();
    if (timed) { if (now - lastDraw < 80) return; }
    else if (video.currentTime === lastTime && now - lastDraw < 80) return;
    lastTime = video.currentTime;
    lastDraw = now;
    try {
      fitCanvas();
      if (gl) drawGL(); else draw2D();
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
  schedule();
  interval = setInterval(() => draw(true), 33);

  const track = canvas.captureStream(30).getVideoTracks()[0];

  return {
    track,
    setSource(raw) {
      if (stopped) return;
      lastDims = '';
      lastTime = -1;
      video.srcObject = new MediaStream([raw]);
      video.play().catch(() => {});
      // A source swapped while the old frame callback is pending keeps the loop alive; restart it if it stalled.
      if (loopKind === 'rvfc' && video.cancelVideoFrameCallback) { video.cancelVideoFrameCallback(loopHandle); schedule(); }
    },
    setFilter(id) {
      filter = Object.hasOwn(effects, id) ? id : 'none';
      if (gl && !lost && effects[filter]) {
        try { program(filter); } catch (error) { onLog('shader-error ' + filter + ' ' + error.message); filter = 'none'; }
      }
      lastTime = -1;
      lastDraw = 0;
    },
    setIntensity(value) {
      intensity = Math.min(1, Math.max(0, Number(value) || 0));
      lastDraw = 0;
    },
    get mode() { return gl ? 'webgl' : 'canvas2d'; },
    stop() {
      if (stopped) return;
      stopped = true;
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
      canvas.width = canvas.height = 1;
    },
  };
}
