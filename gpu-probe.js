// Graphics test for camera effects. It runs the steps the effects pipeline relies on one at a time, each in a fresh
// WebGL canvas, and records which one loses the context, throws, or never returns. Progress is written to localStorage
// before each step, so if the app crashes, the step that was running is known after it reopens.
// Results hold only step names, timings and GPU names: never camera pixels.

import { FILTERS, createFilterPipeline } from './video-filters.js';

const storeKey = 'chatlingua-gpu-test';
const settle = 1500; // ms to watch for a delayed context loss after each step

export function readGpuTest() {
  try { return JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch { return null; }
}

function save(state) {
  try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch {}
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function freshGL(kind = 'webgl2') {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const gl = canvas.getContext(kind, { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('no ' + kind);
  const watch = { lost: false };
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); watch.lost = true; });
  return { canvas, gl, watch };
}

function texture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const name of ['TEXTURE_WRAP_S', 'TEXTURE_WRAP_T']) gl.texParameteri(gl.TEXTURE_2D, gl[name], gl.CLAMP_TO_EDGE);
  for (const name of ['TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl[name], gl.LINEAR);
  return tex;
}

function upload(gl, source, sub = false) {
  texture(gl);
  if (sub) {
    // Allocate at the source's own size (a portrait camera is 360x640), then fill it.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.videoWidth || source.width, source.videoHeight || source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.finish();
  return gl.getError();
}

// Draws a source with a one-line shader and reads a pixel back, 30 times (about a second), so the GPU really runs it.
// getSource() is called each frame and may return a promise; done(source) releases it.
async function drawAndRead(getSource, done = () => {}, flipY = false, { frames: count = 30, size, onFrame } = {}) {
  const { canvas, gl, watch } = freshGL();
  if (size) { canvas.width = size[0]; canvas.height = size[1]; gl.viewport(0, 0, size[0], size[1]); }
  if (flipY) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const compile = (type, text) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    return shader;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, 'attribute vec2 aPos; varying vec2 vUv; void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }'));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, 'precision mediump float; varying vec2 vUv; uniform sampler2D uTex; void main() { gl_FragColor = texture2D(uTex, vUv); }'));
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link failed');
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  texture(gl);
  const pixel = new Uint8Array(4);
  let frames = 0;
  for (; frames < count && !watch.lost; frames++) {
    const source = await getSource();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    done(source);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (onFrame) onFrame(gl, canvas.width, canvas.height, frames);
    else gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    await wait(33);
  }
  return { watch, detail: 'frames=' + frames };
}

// Sends a video track from one local connection to another on this phone, through the real video encoder and decoder,
// as a call does. Returns the connections (the caller closes them) and what the sender's encoder reported.
async function loopback(track, seconds) {
  const a = new RTCPeerConnection(), b = new RTCPeerConnection();
  a.onicecandidate = event => event.candidate && b.addIceCandidate(event.candidate).catch(() => {});
  b.onicecandidate = event => event.candidate && a.addIceCandidate(event.candidate).catch(() => {});
  const shown = document.createElement('video');
  shown.muted = true;
  shown.playsInline = true;
  b.ontrack = event => { shown.srcObject = event.streams[0]; shown.play().catch(() => {}); };
  a.addTrack(track, new MediaStream([track]));
  await a.setLocalDescription(await a.createOffer());
  await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription(await b.createAnswer());
  await a.setRemoteDescription(b.localDescription);
  await wait(seconds * 1000);
  let detail = 'state=' + a.connectionState;
  try {
    for (const report of (await a.getStats()).values()) {
      if (report.type === 'outbound-rtp' && report.kind === 'video') {
        detail += ` encoded=${report.framesEncoded ?? 0} encoder=${report.encoderImplementation || '?'}`;
      }
    }
    for (const report of (await b.getStats()).values()) {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        detail += ` decoded=${report.framesDecoded ?? 0} decoder=${report.decoderImplementation || '?'}`;
      }
    }
  } catch {}
  shown.srcObject = null;
  return { pcs: [a, b], detail };
}

// Runs every step and returns the results. onStep(name, result) reports progress for the screen and the diagnostics log.
export async function runGpuTest({ onStep = () => {} } = {}) {
  const state = { started: new Date().toISOString(), running: '', steps: [] };
  save(state);
  let stream, video;
  const step = async (name, run) => {
    state.running = name;
    save(state);
    const begin = performance.now();
    let result;
    try {
      const out = await Promise.race([run(), wait(8000).then(() => ({ result: 'timeout' }))]);
      if (out?.watch) await wait(settle);
      result = out?.result || (out?.watch?.lost ? 'context-lost' : 'ok');
      if (out?.detail) result += ' ' + out.detail;
    } catch (error) {
      result = 'error ' + String(error?.message || error).slice(0, 80);
    }
    const entry = { name, result, ms: Math.round(performance.now() - begin) };
    state.steps.push(entry);
    state.running = '';
    save(state);
    onStep(name, entry.result);
    return entry;
  };

  try {
    await step('webgl2-create', async () => {
      const { gl, watch } = freshGL();
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      return { watch, detail: String(gpu).slice(0, 80) };
    });
    await step('webgl2-clear-read', async () => {
      const { gl, watch } = freshGL();
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return { watch, detail: pixel[0] === 255 ? 'red' : 'wrong ' + pixel.join(',') };
    });
    await step('upload-canvas2d', async () => {
      const source = document.createElement('canvas');
      source.width = 640;
      source.height = 360;
      source.getContext('2d').fillRect(0, 0, 640, 360);
      const { gl, watch } = freshGL();
      return { watch, detail: 'gl-error=' + upload(gl, source) };
    });

    await step('camera-open', async () => {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 }, audio: false });
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      for (let i = 0; i < 50 && video.readyState < 2; i++) await wait(100);
      return { detail: video.videoWidth + 'x' + video.videoHeight };
    });

    // The camera steps, from the effects pipeline's own path to the alternatives that could replace it.
    await step('canvas2d-draw-video', async () => {
      const out = document.createElement('canvas');
      out.width = 640;
      out.height = 360;
      out.getContext('2d').drawImage(video, 0, 0, 640, 360);
      return {};
    });
    await step('video-texImage2D-webgl2', async () => {
      const { gl, watch } = freshGL();
      return { watch, detail: 'gl-error=' + upload(gl, video) };
    });
    await step('video-texSubImage2D-webgl2', async () => {
      const { gl, watch } = freshGL();
      return { watch, detail: 'gl-error=' + upload(gl, video, true) };
    });
    await step('video-texImage2D-webgl1', async () => {
      const { gl, watch } = freshGL('webgl');
      return { watch, detail: 'gl-error=' + upload(gl, video) };
    });
    await step('imagebitmap-texImage2D', async () => {
      const bitmap = await createImageBitmap(video);
      const { gl, watch } = freshGL();
      const error = upload(gl, bitmap);
      bitmap.close();
      return { watch, detail: 'gl-error=' + error };
    });
    await step('canvas-copy-texImage2D', async () => {
      const copy = document.createElement('canvas');
      copy.width = 640;
      copy.height = 360;
      copy.getContext('2d').drawImage(video, 0, 0, 640, 360);
      const { gl, watch } = freshGL();
      return { watch, detail: 'gl-error=' + upload(gl, copy) };
    });
    await step('videoframe-texImage2D', async () => {
      if (typeof VideoFrame === 'undefined') return { result: 'unsupported' };
      const frame = new VideoFrame(video);
      const { gl, watch } = freshGL();
      const error = upload(gl, frame);
      frame.close();
      return { watch, detail: 'gl-error=' + error };
    });
    // Drawing with the camera as the source (what every effect does) versus an ordinary picture made from it.
    await step('draw-read-plain-canvas', () => {
      const plain = document.createElement('canvas');
      plain.width = 640;
      plain.height = 360;
      plain.getContext('2d').fillRect(0, 0, 320, 180);
      return drawAndRead(() => plain);
    });
    await step('draw-read-camera-video', () => drawAndRead(() => video));
    await step('draw-read-camera-canvas-copy', () => {
      const copy = document.createElement('canvas');
      copy.width = video.videoWidth;
      copy.height = video.videoHeight;
      const ctx = copy.getContext('2d');
      return drawAndRead(() => { ctx.drawImage(video, 0, 0); return copy; });
    });
    // The two setup details only the effects use: flipping frames on upload, and a hidden video element on the page.
    await step('draw-read-camera-video-flipY', () => drawAndRead(() => video, undefined, true));
    await step('draw-read-hidden-page-video', async () => {
      const hidden = document.createElement('video');
      hidden.muted = true;
      hidden.playsInline = true;
      hidden.autoplay = true;
      hidden.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
      document.body.append(hidden);
      hidden.srcObject = new MediaStream([stream.getVideoTracks()[0]]);
      await hidden.play().catch(() => {});
      for (let i = 0; i < 30 && hidden.readyState < 2; i++) await wait(100);
      try { return await drawAndRead(() => hidden); }
      finally { hidden.srcObject = null; hidden.remove(); }
    });
    // Is recording any canvas as video (captureStream) while WebGL works the trigger? 3 seconds, as in the failing steps.
    await step('draw-read-while-recording', async () => {
      const recorded = document.createElement('canvas');
      recorded.width = 640;
      recorded.height = 360;
      const ctx = recorded.getContext('2d');
      const sink = document.createElement('video');
      sink.muted = true;
      sink.srcObject = recorded.captureStream(30);
      sink.play().catch(() => {});
      let n = 0;
      const timer = setInterval(() => { ctx.fillStyle = n++ % 2 ? '#222' : '#555'; ctx.fillRect(0, 0, 640, 360); }, 33);
      try { return await drawAndRead(() => video, undefined, false, { frames: 90 }); }
      finally { clearInterval(timer); sink.srcObject.getTracks().forEach(track => track.stop()); sink.srcObject = null; }
    });
    // The possible fix: read each finished frame back and feed it into a generated video track, sent through the encoder.
    await step('draw-read-to-track-generator', async () => {
      const Generator = globalThis.MediaStreamTrackGenerator;
      if (!Generator || typeof VideoFrame === 'undefined') return { result: 'unsupported' };
      const generator = new Generator({ kind: 'video' });
      const writer = generator.writable.getWriter();
      const w = video.videoWidth, h = video.videoHeight;
      const buffer = new Uint8Array(w * h * 4);
      const sending = loopback(generator, 3.5);
      const drawn = await drawAndRead(() => video, undefined, false, { frames: 90, size: [w, h], onFrame(gl, width, height, i) {
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
        const frame = new VideoFrame(buffer, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: i * 33333 });
        writer.write(frame).catch(() => {});
      } });
      const { pcs, detail } = await sending;
      for (const pc of pcs) pc.close();
      generator.stop();
      return { watch: drawn.watch, detail: drawn.detail + ' ' + detail };
    });
    await step('draw-read-camera-imagebitmap', () => drawAndRead(() => createImageBitmap(video), bitmap => bitmap.close()));

    // The real effects pipeline, forced onto WebGL. A loss is seen through its 'context-lost' log line.
    const pipelineRun = async (filter, seconds, send, options = {}) => {
      const watch = { lost: false, at: '' };
      // The earlier steps test the old captureStream output unless a step asks for the generator.
      const debug = { output: 'capture', ...options };
      const pipeline = createFilterPipeline({ forceGL: true, debug, onLog: detail => { if (/context-lost/.test(detail)) { watch.lost = true; watch.at ||= state.running; } } });
      let pcs = [];
      try {
        if (!pipeline.mode.startsWith('webgl')) return { result: 'no-webgl' };
        pipeline.setSource(stream.getVideoTracks()[0]);
        if (typeof filter === 'function') await filter(pipeline, watch);
        else pipeline.setFilter(filter);
        let detail = '';
        if (send) {
          ({ pcs, detail } = await loopback(send === 'raw' ? stream.getVideoTracks()[0] : pipeline.track, seconds));
        } else await wait(seconds * 1000);
        return { watch, detail: [detail, watch.at && 'lost-in ' + watch.at].filter(Boolean).join(' ') };
      } finally {
        for (const pc of pcs) pc.close();
        pipeline.stop();
      }
    };
    // The new Android output: the real effects (Beauty, then a face overlay) through the generator and the encoder.
    await step('generator-beauty-encoder-5s', () => pipelineRun('beauty', 5, 'effects', { output: 'generator' }));
    await step('generator-comic-sunglasses-encoder-5s', () => pipelineRun(async pipeline => {
      pipeline.setFilter('comic');
      await pipeline.setFaceEffect('sunglasses').catch(() => {});
    }, 5, 'effects', { output: 'generator' }));
    // Which part of the effects drawing loses the context: the shader (plain vs real, with or without the face-warp
    // loop) or the copy of the WebGL canvas into the 2D canvas.
    await step('shader-plain-copy-3s', () => pipelineRun('beauty', 3, false, { plain: true }));
    await step('shader-plain-nocopy-3s', () => pipelineRun('beauty', 3, false, { plain: true, noCopy: true }));
    await step('beauty-nowarp-copy-3s', () => pipelineRun('beauty', 3, false, { noWarp: true }));
    await step('beauty-warp-nocopy-3s', () => pipelineRun('beauty', 3, false, { noCopy: true }));
    // Ways to get the effects picture into the video without drawing the WebGL canvas into a 2D canvas.
    await step('copy-direct-encoder-5s', () => pipelineRun('beauty', 5, 'effects', { copy: 'direct' }));
    await step('copy-bitmap-3s', () => pipelineRun('beauty', 3, false, { copy: 'bitmap' }));
    await step('copy-readpixels-3s', () => pipelineRun('beauty', 3, false, { copy: 'readpixels' }));
    await step('pipeline-shaders', () => pipelineRun(async (pipeline, watch) => {
      // Every colour effect in turn, 400 ms each; the step name records which one was on when it failed.
      for (const { id } of FILTERS) {
        if (watch.lost) break;
        state.running = 'pipeline-shaders:' + id;
        save(state);
        pipeline.setFilter(id);
        await wait(400);
      }
      state.running = 'pipeline-shaders';
    }, 0.5));
    await step('pipeline-beauty-5s', () => pipelineRun('beauty', 5));
    await step('encoder-raw-camera-5s', () => pipelineRun('none', 5, 'raw'));
    await step('pipeline-beauty-encoder-5s', () => pipelineRun('beauty', 5, 'effects'));
    await step('video-texImage2D-repeated', async () => {
      // The pipeline uploads every frame; a fault that needs many uploads shows up here.
      const { gl, watch } = freshGL();
      texture(gl);
      for (let i = 0; i < 60 && !watch.lost; i++) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        await wait(33);
      }
      return { watch };
    });
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    state.finished = new Date().toISOString();
    state.running = '';
    save(state);
  }
  return state;
}
