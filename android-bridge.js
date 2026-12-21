const android = globalThis.ChatLinguaAndroid;
let nextId = 0;
const translations = new Map();

globalThis.androidTranslationResult = (id, value) => finishTranslation(id, value);
globalThis.androidTranslationError = (id, message) => finishTranslation(id, undefined, new Error(message));

function finishTranslation(id, value, error) {
  const pending = translations.get(id);
  if (!pending) return;
  translations.delete(id);
  clearTimeout(pending.timeout);
  if (error) pending.reject(error);
  else pending.resolve(value);
}

function operation(id, send, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finishTranslation(id, undefined, new Error('Android translation timed out.')), timeoutMs);
    translations.set(id, { resolve, reject, timeout });
    send();
  });
}

export async function androidTranslator(source, target) {
  const owner = ++nextId;
  try {
    await operation(owner, () => android.prepare(owner, source, target), 180_000);
  } catch (error) {
    android.release(owner);
    throw error;
  }
  return {
    translate(text) {
      const id = ++nextId;
      return operation(id, () => android.translate(id, owner, text), 15_000);
    },
    destroy() { android.release(owner); },
  };
}

let active;
// True while live captions (or another recording) are using Android's recognizer; only one session can run.
export const androidSpeechBusy = () => Boolean(active);
globalThis.androidSpeechReady = id => {
  if (active?.id === id) active.onready();
};
globalThis.androidSpeechResult = (id, text) => {
  if (active?.id === id) active.onresult(text);
};
globalThis.androidSpeechError = (id, message) => {
  if (active?.id === id) active.onerror(message);
};
globalThis.androidSpeechEnd = id => {
  if (active?.id === id) active.onend();
};

// Boosts quiet microphones (up to 4x) so the recognizer doesn't miss soft speech. Takes the loudest
// sample of each audio block and returns the gain for it; loud blocks lower the gain immediately.
export function createSpeechGain() {
  let level = 0.125;
  return blockPeak => {
    if (blockPeak > level) level = blockPeak;
    else if (blockPeak > 0.02) level += (blockPeak - level) * 0.03;
    return Math.min(4, Math.max(1, 0.5 / level));
  };
}

// Decides every 5 seconds whether to restart Android's recognizer, which can go silent without an error.
// quietChecks counts checks in a row with almost no sound; sinceText is the time since the last recognized text.
// A pause is the best moment, because a restart then cuts nobody off. A noisy room may never have one,
// so after 45 seconds of sound without any text, restart anyway.
export function speechRestart({ heardSound, quietChecks, sinceText, expiring }) {
  if (expiring && quietChecks >= 2) return 'renewed';
  if (heardSound && (sinceText >= 45_000 || (sinceText >= 30_000 && quietChecks >= 1))) return 'stalled';
  return '';
}

export function androidRecognition(stream, locale, callbacks) {
  const context = new AudioContext({ sampleRate: 16000 });
  let input = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(1024, 1, 1);
  const session = { id: 0, ...callbacks };
  // For diagnostics: how much audio reached the recognizer and how loud it was.
  let frames = 0;
  let peak = 0;
  let gain = 1;
  const speechGain = createSpeechGain();
  processor.onaudioprocess = event => {
    if (active !== session) return;
    const samples = event.inputBuffer.getChannelData(0);
    frames++;
    let blockPeak = 0;
    for (let i = 0; i < samples.length; i++) blockPeak = Math.max(blockPeak, Math.abs(samples[i]));
    peak = Math.max(peak, blockPeak);
    gain = speechGain(blockPeak);
    const pcm = new Uint8Array(samples.length * 2);
    const view = new DataView(pcm.buffer);
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i] * gain));
      view.setInt16(i * 2, sample * (sample < 0 ? 32768 : 32767), true);
    }
    android.feed(btoa(String.fromCharCode(...pcm)));
  };
  input.connect(processor);
  processor.connect(context.destination);
  return {
    stats() {
      const text = `audio=${context.state} frames=${frames} peak=${peak.toFixed(3)} gain=${gain.toFixed(1)} active=${active === session}`;
      this.lastPeak = peak;
      frames = 0;
      peak = 0;
      return text;
    },
    useStream(next) {
      input.disconnect();
      input = context.createMediaStreamSource(next);
      input.connect(processor);
    },
    start() {
      session.id = ++nextId;
      active = session;
      context.resume().catch(() => {});
      android.start(session.id, locale, context.sampleRate);
    },
    abort() {
      if (active !== session) return;
      active = undefined;
      android.stop(session.id);
      session.onend();
    },
    destroy() {
      this.abort();
      context.close().catch(() => {});
    },
  };
}

// Spoken translations in the Android app, shaped like the small part of speechSynthesis that app.js uses.
const speaking = new Map();
globalThis.androidSpeakStart = id => speaking.get(id)?.onstart?.();
globalThis.androidSpeakEnd = id => {
  const utterance = speaking.get(id);
  speaking.delete(id);
  utterance?.onend?.();
};
// The phone has no speech engine: finish everything that was waiting to be spoken.
globalThis.androidSpeakUnavailable = () => {
  const pending = [...speaking.values()];
  speaking.clear();
  for (const utterance of pending) utterance.onend?.();
};
export const androidVoice = typeof android?.speak === 'function' ? {
  get speaking() { return speaking.size > 0; },
  speak(utterance) {
    const id = ++nextId;
    speaking.set(id, utterance);
    android.speak(id, utterance.text, utterance.lang || '', utterance.rate || 1);
  },
  cancel() {
    const pending = [...speaking.values()];
    speaking.clear();
    android.stopSpeaking();
    for (const utterance of pending) utterance.onend?.();
  },
  getVoices: () => [],
} : undefined;

let stickerImport;
globalThis.androidStickerFile = base64 => {
  if (!stickerImport || typeof base64 !== 'string') return;
  try { stickerImport.pending = stickerImport.pending.then(() => stickerImport?.onFile(base64)).catch(() => {}); } catch {}
};
globalThis.androidStickerImportDone = (count, error) => {
  const current = stickerImport;
  if (!current) return;
  current.pending.then(() => finishStickerImport(current, { count: Number(count) || 0, error: String(error || '') }));
};

function finishStickerImport(current, result) {
  if (stickerImport !== current) return;
  stickerImport = undefined;
  clearTimeout(current.timeout);
  current.resolve(result);
}

// mode 'folder' imports a whole folder; 'files' lets the user pick individual stickers.
export function androidStickerImport(onFile, mode = 'folder') {
  const method = mode === 'files' ? 'pickStickerFiles' : 'importStickers';
  if (typeof android?.[method] !== 'function' || stickerImport) return Promise.resolve({ count: 0, error: 'failed' });
  return new Promise(resolve => {
    const current = { onFile, resolve, pending: Promise.resolve() };
    current.timeout = setTimeout(() => finishStickerImport(current, { count: 0, error: 'failed' }), 600_000);
    stickerImport = current;
    try { android[method](); } catch { finishStickerImport(current, { count: 0, error: 'failed' }); }
  });
}
