import { createConversations } from './conversations.js';
import { addSticker, clearStickers, countStickers, showStickers, stickerMaxBytes, validWebp } from './stickers.js';
import { browserTranslator, serverTranslator, translateText } from './translation.js';
import { androidRecognition, speechRestart, androidStickerImport, androidTranslator, androidVoice } from './android-bridge.js';
import { localizeInterface } from './i18n.js';
import { mediaFormat, mediaLabel, mediaTypes } from './media.js';
import { openPhotoViewer, photoLabel, photoMaxBytes, photoTypes, preparePhoto, validPhoto } from './photos.js';
import { onLongPress, reactionBar, showReactions, validReaction } from './reactions.js';
import { createRinger } from './ringer.js';
import { FILTERS as ALL_FILTERS, createFilterPipeline, cssFilters, defaultIntensity, gpuEffectsKey, gpuEffectsOffered } from './video-filters.js';
import { startSnow } from './snow.js';
import { EMOJIS, FACE_EFFECTS as ALL_FACE_EFFECTS, defaultEmoji, faceModelLoaded, loadFaceModel } from './face-effects.js';
// The Android app draws effects without the GPU, so it only offers colour filters with a canvas version and overlay faces.
const FILTERS = gpuEffectsOffered ? ALL_FILTERS : ALL_FILTERS.filter(item => item.id === 'none' || Object.hasOwn(cssFilters, item.id));
const FACE_EFFECTS = gpuEffectsOffered ? ALL_FACE_EFFECTS : ALL_FACE_EFFECTS.filter(item => item.kind === 'overlay');
if (globalThis.ChatLinguaAndroid) {
  const box = document.getElementById('gpu-effects');
  document.getElementById('gpu-effects-setting').hidden = false;
  try { box.checked = localStorage.getItem(gpuEffectsKey) === 'on'; } catch {}
  box.addEventListener('change', () => {
    try { localStorage.setItem(gpuEffectsKey, box.checked ? 'on' : 'off'); } catch {}
    // The effect lists and drawing mode are chosen at load, so reload now unless a call would be cut off.
    if (!call) return location.reload();
    document.getElementById('gpu-effects-status').textContent = t('Applies after this call, when ChatLingua reopens.');
  });
  // Graphics test (gpu-probe.js): finds which step of the effects drawing fails on this phone.
  const testButton = document.getElementById('gpu-test');
  const testStatus = document.getElementById('gpu-effects-status');
  testButton.hidden = false;
  testButton.addEventListener('click', async () => {
    if (call) { testStatus.textContent = t('Run the graphics test outside a call.'); return; }
    testButton.disabled = true;
    const lines = [];
    try {
      const { runGpuTest } = await import('./gpu-probe.js');
      await runGpuTest({ onStep(name, result) {
        diag('gpu-test', name + ' ' + result);
        lines.push(name + ': ' + result);
        testStatus.textContent = lines.join(' · ');
      } });
      testStatus.textContent = lines.join(' · ') + ' — ' + t('Done. Send diagnostics to share the result.');
    } catch (error) {
      testStatus.textContent = String(error?.message || error);
    }
    testButton.disabled = false;
  });
}

const { locale: interfaceLocale, t } = localizeInterface();

const android = globalThis.ChatLinguaAndroid;
const get = id => document.getElementById(id);
if (android) get('android-download')?.remove();
const ui = Object.fromEntries(['invite', 'status', 'remote', 'placeholder', 'stage-title', 'stage-description',
  'start', 'self', 'local', 'overlay', 'mic', 'camera', 'effects', 'speaker', 'captions', 'end', 'spoken', 'source',
  'target', 'caption-status', 'history', 'chat-toggle', 'chat-label', 'chat-panel', 'chat-status',
  'chat-messages', 'chat-reply', 'mic-device', 'camera-device', 'speaker-device', 'mic-hint', 'speaker-device-label', 'chat-form', 'chat-input', 'chat-send', 'invite-qr', 'invite-qr-code', 'share-qr',
  'flip', 'pip-handle', 'settings', 'fullscreen', 'fullscreen-label', 'chat-badge', 'chat-close', 'chat-previews', 'toast', 'settings-backdrop', 'settings-close', 'sidebar'].map(id => [id, get(id)]));
const icon = path => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
const cameraIcon = icon('<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>');
get('camera-icon').innerHTML = cameraIcon;
ui.camera.querySelector('.icon').innerHTML = cameraIcon;
ui.effects.querySelector('.icon').innerHTML = icon('<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="m19 15 .7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7zM5 3.5l.5 1.2 1.2.5-1.2.5L5 7l-.5-1.3-1.2-.5 1.2-.5z"/>');
ui.flip.querySelector('.icon').innerHTML = icon('<path d="M20 8h-3l-1.5-2h-7L7 8H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2z"/><path d="M15 13.5a3 3 0 0 0-5.2-1.4L9 13m0-3.5V13h3.5M12 15.5a3 3 0 0 0 5.2 1.4L18 16m0 3.5V16h-3.5"/>');
ui.speaker.querySelector('.icon').innerHTML = icon('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>');
ui.mic.querySelector('.icon').innerHTML = icon('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/>');
ui.captions.querySelector('.icon').innerHTML = icon('<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M10 9H8a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2m8-6h-2a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2"/>');
ui['chat-toggle'].querySelector('.icon').innerHTML = icon('<path d="M21 11a8 8 0 0 1-8 8H9l-5 3v-5a8 8 0 0 1-2-6 8 8 0 0 1 8-8h3a8 8 0 0 1 8 8Z"/><path d="M7 9h9m-9 4h6"/>');
get('badge-muted').innerHTML = icon('<path d="M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.7-1.3"/><path d="M19 11v1a7 7 0 0 1-.9 3.4M5 11v1a7 7 0 0 0 11.3 5.5M12 19v3m-3 0h6M3 3l18 18"/>') + '<span></span>';
get('badge-captions').innerHTML = icon('<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M10 9H8a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2m8-6h-2a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2"/>');
for (const [id, label] of [['badge-muted', t('Mic muted')], ['badge-captions', t('Captions on')]]) {
  get(id).setAttribute('aria-label', label);
  get(id).title = label;
}
const expandIcon = icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>');
const collapseIcon = icon('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>');
ui.settings.querySelector('.icon').innerHTML = icon('<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1m0-14.2L17 7M7 17l-2.1 2.1"/>');
get('add-call-contact').querySelector('.icon').innerHTML = icon('<circle cx="9" cy="7" r="3.5"/><path d="M2.5 20v-2a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4v2M19 7v8m-4-4h8"/>');
ui.end.querySelector('.icon').innerHTML = icon('<path d="M3 15v-2a4 4 0 0 1 2-3 15 15 0 0 1 14 0 4 4 0 0 1 2 3v2h-5v-3a11 11 0 0 0-8 0v3z"/>');

const languages = {
  'en-US': 'English', 'es-ES': 'Spanish', 'fr-FR': 'French', 'de-DE': 'German',
  'it-IT': 'Italian', 'pt-BR': 'Portuguese', 'ja-JP': 'Japanese', 'ko-KR': 'Korean',
  'zh-CN': 'Mandarin Chinese', 'ar-SA': 'Arabic', 'hi-IN': 'Hindi',
};
if (interfaceLocale !== 'en') {
  const names = new Intl.DisplayNames([interfaceLocale], { type: 'language' });
  for (const locale of Object.keys(languages)) languages[locale] = names.of(locale.split('-')[0]);
}
for (const [locale, label] of Object.entries(languages)) {
  for (const select of [ui.spoken, ui.source, ui.target]) select.add(new Option(label, locale));
}
const invited = new URL(location.href).searchParams.get('room');
// Each device remembers the languages last chosen on it. A new device starts from its own system language.
// (Joining by invite used to assume Spanish, which made Android captions listen for the wrong language.)
{
  let saved;
  try { saved = JSON.parse(localStorage.getItem('chatlingua-languages') || 'null'); } catch {}
  const known = value => typeof value === 'string' && Object.hasOwn(languages, value);
  const system = navigator.language || 'en-US';
  const device = Object.keys(languages).find(locale => locale.toLowerCase() === system.toLowerCase())
    || Object.keys(languages).find(locale => locale.split('-')[0] === system.split('-')[0].toLowerCase()) || 'en-US';
  ui.spoken.value = known(saved?.spoken) ? saved.spoken : device;
  ui.target.value = known(saved?.target) ? saved.target : ui.spoken.value;
  ui.source.value = known(saved?.source) ? saved.source : (ui.spoken.value === 'en-US' ? 'es-ES' : 'en-US');
  const remember = () => {
    try { localStorage.setItem('chatlingua-languages', JSON.stringify({ spoken: ui.spoken.value, source: ui.source.value, target: ui.target.value })); } catch {}
  };
  for (const select of [ui.spoken, ui.source, ui.target]) select.addEventListener('change', remember);
}
let call;
let captionSession;

// Diagnostics: a short in-memory log of what captions did, sent only when the user taps Send diagnostics.
// It records events and lengths, never what anyone said.
const diagLog = [];
function diag(event, detail = '') {
  diagLog.push(`${new Date().toISOString().slice(11, 23)} ${event}${detail === '' ? '' : ' ' + detail}`);
  if (diagLog.length > 500) diagLog.shift();
}
// The last graphics test (gpu-probe.js keeps it in localStorage). A step still marked running means the app died in it.
function gpuTestResult() {
  try { return JSON.parse(localStorage.getItem('chatlingua-gpu-test') || 'null'); } catch { return null; }
}
if (gpuTestResult()?.running) diag('gpu-test-crashed', gpuTestResult().running);
let inviteId = invited;
let overlayTimer;
let incomingCall;
let contactState;
let refreshingContacts = false;
let refreshAgain = false;
let ringTimer;
let chatConnected = false;
let scheduleContacts = () => {};
let pendingCallAction;
let pushSynced = false;
let askedAndroidNotifications = false;
const ringer = createRinger({ android, t });
const baseTitle = document.title;
let fitOverride, toastTimer;

const deviceKeys = { audio: 'chatlingua-mic', video: 'chatlingua-camera', output: 'chatlingua-speaker' };
const deviceSelects = { audio: ui['mic-device'], video: ui['camera-device'], output: ui['speaker-device'] };
const webSinks = !android && 'setSinkId' in HTMLMediaElement.prototype;
// Keep choices in memory too: storage can be unavailable (e.g. older Android app builds without DOM storage).
const chosenDevices = {};
const savedDevice = kind => {
  if (kind in chosenDevices) return chosenDevices[kind];
  try { return localStorage.getItem(deviceKeys[kind]) || ''; } catch { return ''; }
};
const saveDevice = (kind, id) => {
  chosenDevices[kind] = id;
  try { localStorage.setItem(deviceKeys[kind], id); } catch {}
};
ui['speaker-device-label'].hidden = !android?.audioOutputs && !webSinks;

function fillDevices(kind, items, label) {
  const select = deviceSelects[kind];
  select.replaceChildren(new Option(t('Default'), ''));
  items.forEach((item, index) => select.add(new Option(item.name || t(label, { number: index + 1 }), item.id)));
  const wanted = savedDevice(kind);
  select.value = items.some(item => item.id === wanted) ? wanted : '';
}

async function refreshDevices() {
  let devices = [];
  try { devices = await navigator.mediaDevices.enumerateDevices(); } catch {}
  const pick = type => devices.filter(item => item.kind === type && item.deviceId && !['default', 'communications'].includes(item.deviceId))
    .map(item => ({ id: item.deviceId, name: item.label }));
  fillDevices('audio', pick('audioinput'), 'Microphone {number}');
  fillDevices('video', pick('videoinput'), 'Camera {number}');
  ui.flip.hidden = deviceSelects.video.options.length < 3;
  if (android?.audioOutputs) {
    let outputs = [];
    try { outputs = JSON.parse(android.audioOutputs()); } catch {}
    fillDevices('output', outputs.map(item => ({ id: item.id, name: t(item.name) + (item.product ? ' – ' + item.product : '') })), 'Speaker {number}');
  } else if (webSinks) {
    fillDevices('output', pick('audiooutput'), 'Speaker {number}');
  }
  updateMicHint();
}

function updateMicHint() {
  ui['mic-hint'].hidden = !!android || !deviceSelects.audio.value || !!captionSession?.localSpeech;
}

function mediaConstraints(kind, exact) {
  const id = savedDevice(kind);
  const device = id ? { deviceId: exact ? { exact: id } : { ideal: id } } : {};
  return kind === 'audio' ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...device } }
    : { video: id ? device : true };
}

async function applyOutput(id) {
  if (android?.setAudioOutput) android.setAudioOutput(id);
  else if (webSinks) await ui.remote.setSinkId(id);
}

// The raw camera track is session.camera; the outgoing video track (raw, or the filter pipeline's canvas track) lives in session.stream.
const inputTrack = (session, kind) => kind === 'video' ? session.camera : session.stream.getAudioTracks()[0];

async function switchInput(kind) {
  const select = deviceSelects[kind];
  saveDevice(kind, select.value);
  updateMicHint();
  const session = call;
  if (!session) return;
  const old = inputTrack(session, kind);
  const previous = old?.getSettings().deviceId;
  const busy = error => ['NotReadableError', 'AbortError', 'TrackStartError'].includes(error?.name);
  const attempt = async constraints => {
    // A camera that was just released can stay busy for a moment on phones, so retry with a short backoff.
    for (let tries = 0; ; tries++) {
      try { return (await navigator.mediaDevices.getUserMedia(constraints)).getTracks()[0]; }
      catch (error) {
        if (!busy(error) || tries >= 5) throw error;
        await new Promise(resolve => setTimeout(resolve, 200 * (tries + 1)));
      }
    }
  };
  const open = () => attempt(mediaConstraints(kind, true));
  // Phones generally cannot open two cameras at once, so release the current one first.
  const releaseFirst = kind === 'video' && (android || navigator.maxTouchPoints > 0);
  let fresh;
  try {
    try {
      if (releaseFirst && old) old.stop();
      fresh = await open();
    } catch (error) {
      if (!old || (!releaseFirst && !busy(error))) throw error;
      if (!releaseFirst) old.stop();
      try { fresh = await open(); }
      catch (retry) {
        const restore = await attempt(kind === 'audio'
          ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, deviceId: previous } }
          : { video: { deviceId: previous } });
        await replaceTrack(session, kind, old, restore);
        throw retry;
      }
    }
    if (call !== session) return fresh.stop();
    await replaceTrack(session, kind, old, fresh);
  } catch {
    if (call === session) status(t(kind === 'audio' ? 'Could not switch to that microphone.' : 'Could not switch to that camera.'), 'error');
    const current = inputTrack(session, kind)?.getSettings().deviceId;
    const known = [...select.options].some(option => option.value === current);
    saveDevice(kind, known ? current : '');
  }
  refreshDevices();
}

async function setOutgoingVideo(session, fresh) {
  const old = session.stream.getVideoTracks()[0];
  fresh.enabled = old ? old.enabled : true;
  const sender = session.peer.getSenders().find(item => item.track?.kind === 'video');
  if (sender) await sender.replaceTrack(fresh);
  if (old) session.stream.removeTrack(old);
  session.stream.addTrack(fresh);
  ui.local.srcObject = session.stream;
  updateMirror();
  return old;
}

async function replaceTrack(session, kind, old, fresh) {
  if (call !== session) return fresh.stop();
  if (kind === 'video') {
    fresh.enabled = old ? old.enabled : true;
    session.camera = fresh;
    if (session.pipeline) {
      // The outgoing canvas track stays the same; only its source changes.
      session.pipeline.setSource(fresh);
      old?.stop();
      updateMirror();
    } else {
      await setOutgoingVideo(session, fresh);
      old?.stop();
    }
    return;
  }
  const enabled = old ? old.enabled : true;
  fresh.enabled = enabled;
  const sender = session.peer.getSenders().find(item => item.track?.kind === kind);
  if (sender) await sender.replaceTrack(fresh);
  if (old) session.stream.removeTrack(old);
  session.stream.addTrack(fresh);
  old?.stop();
  if (captionSession?.recognition) {
    // Android pipes the call stream through an AudioContext; desktop on-device recognition is started with the track itself.
    captionSession.recognition.useStream?.(session.stream);
    if (captionSession.localSpeech) captionSession.recognition.abort();
  }
}

deviceSelects.audio.addEventListener('change', () => switchInput('audio'));
deviceSelects.video.addEventListener('change', () => switchInput('video'));
deviceSelects.output.addEventListener('change', async () => {
  saveDevice('output', deviceSelects.output.value);
  try { await applyOutput(deviceSelects.output.value); }
  catch { status(t('Could not switch to that speaker.'), 'error'); }
});
if (android) {
  globalThis.androidAudioDevicesChanged = refreshDevices;
  deviceSelects.output.addEventListener('focus', refreshDevices);
}
navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
refreshDevices();

function status(message, state = 'idle') {
  ui.status.textContent = message;
  ui.status.dataset.state = state;
}

async function apiRequest(path, { method = 'GET', token, body, keepalive = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: body && JSON.stringify(body), keepalive });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(t(data.error)), { status: response.status });
  return data;
}

const request = (path, options) => apiRequest('/api/rooms' + path, options);
const contactsRequest = (path, body) => apiRequest('/api/contacts' + path, {
  method: body ? 'POST' : 'GET',
  body,
});

function contactStatus(message) {
  get('contact-status').textContent = message;
}

function showIncoming() {
  incomingCall = !call && !ui.start.disabled ? contactState?.incoming[0] : undefined;
  clearTimeout(ringTimer);
  if (incomingCall) {
    // Accept and Decline are on the page behind it.
    closeProfile();
    closeMyPicture();
    closeAddShared();
    // Look again when it stops ringing. The time left is only right if this device's clock is.
    const left = incomingCall.expires - Date.now();
    ringTimer = setTimeout(refreshContacts, left > 0 && left <= 45_000 ? left + 500 : 20_000);
  }
  // Already answered from the notification, so it must not ring again.
  const answering = Boolean(incomingCall) && pendingCallAction?.action === 'answer' && pendingCallAction.room === incomingCall.room;
  get('incoming-call').hidden = !incomingCall || answering;
  if (incomingCall && !answering) {
    get('incoming-label').textContent = t('Incoming call from {name}', { name: incomingCall.label });
    ringer.start(incomingCall);
  } else {
    ringer.stop();
  }
  if (pendingCallAction && incomingCall?.room === pendingCallAction.room) {
    const { action, room } = pendingCallAction;
    pendingCallAction = undefined;
    setTimeout(() => globalThis.chatlinguaCallAction(action, room), 0);
  }
}

async function declineIncoming() {
  if (!incomingCall) return;
  ringer.stop();
  try {
    await contactsRequest('/decline', { room: incomingCall.room });
    await refreshContacts();
  } catch (error) {
    contactStatus(error.message);
  }
}

function answerIncoming() {
  if (!incomingCall) return;
  ringer.stop();
  start({ incoming: incomingCall });
}

// Called by the Android notification actions, the push service worker and ?answer= links.
globalThis.chatlinguaCallAction = (action, room) => {
  if (incomingCall?.room === room) {
    if (action === 'answer') answerIncoming();
    else if (action === 'decline') declineIncoming();
  } else if (typeof room === 'string') {
    // The contact list may not have loaded yet (cold start); apply it once the ring shows up.
    const pending = pendingCallAction = { action, room };
    if (action === 'answer' && !call && !ui.start.disabled) {
      diag('call', 'answered, finding it');
      showConnecting();
      findRing(pending);
    } else setTimeout(() => { if (pendingCallAction === pending) pendingCallAction = undefined; }, 15_000);
  }
};

// Shows the call screen before there is a call, so answering or calling never looks as if nothing happened.
function showConnecting(contact) {
  setInCall(true);
  ui.start.hidden = get('join-link').hidden = true;
  ui['stage-title'].textContent = contact ? t('Calling {name}', { name: contact.label }) : t('Connecting…');
  ui['stage-description'].textContent = contact ? t('Waiting for your contact to accept.') : t('Establishing the video call.');
}

// Loads the contact list until it has the answered call; showIncoming then answers it. Gives up if the call is gone.
async function findRing(pending) {
  const giveUp = Date.now() + 15_000;
  for (let missing = 0; missing < 3 && Date.now() < giveUp;) {
    if (await refreshContacts()) missing++;
    if (pendingCallAction !== pending) return;
    await new Promise(resolve => setTimeout(resolve, 700));
    if (pendingCallAction !== pending) return;
  }
  pendingCallAction = undefined;
  if (call || ui.start.disabled) return;
  setInCall(false);
  lobby();
  status(t('Call ended'));
}

const pushSupported = !android && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function updateNotificationButton() {
  get('enable-notifications').hidden = android || !globalThis.Notification || !contactState || Notification.permission !== 'default';
}

async function syncPush() {
  if (!pushSupported || pushSynced || !contactState || Notification.permission !== 'granted') return;
  pushSynced = true;
  try {
    const { key } = await apiRequest('/api/contacts/push-key');
    if (!key) return;
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)),
    });
    await contactsRequest('/push-subscribe', { ...subscription.toJSON(), messages: messageNotifications });
  } catch {
    pushSynced = false;
  }
}

// Hands the Android Firebase token to the server so rings can wake the app when it is closed.
let fcmBusyUntil = 0;
let lastFcmToken;
async function syncFcm(token) {
  if (!android || !contactState || Date.now() < fcmBusyUntil) return;
  try {
    token ??= android.fcmToken?.();
    if (typeof token !== 'string' || !token) return;
    let last = lastFcmToken;
    try { last ??= localStorage.getItem('fcmToken'); } catch {}
    const registered = token + (messageNotifications ? ' messages' : '');
    if (last === registered) return;
    fcmBusyUntil = Date.now() + 60_000;
    await contactsRequest('/fcm-register', { token, messages: messageNotifications });
    fcmBusyUntil = 0;
    lastFcmToken = registered;
    try { localStorage.setItem('fcmToken', registered); } catch {}
  } catch {}
}
let pendingFcmToken;
globalThis.chatlinguaFcmToken = token => {
  if (typeof token !== 'string' || !token) return;
  if (contactState) syncFcm(token);
  else pendingFcmToken = token;
};

let logoTaps = [];
document.querySelector('.brand').addEventListener('click', () => {
  if (call || ui.start.disabled) { logoTaps = []; return; }
  const now = performance.now();
  logoTaps = logoTaps.filter(time => now - time <= 4000);
  logoTaps.push(now);
  if (logoTaps.length < 7) return;
  logoTaps = [];
  const enable = localStorage.getItem('chatlingua.savedChat') === '0';
  localStorage.setItem('chatlingua.savedChat', enable ? '1' : '0');
  toast(t(enable ? 'Saved chat is on.' : 'Saved chat is off.'));
  setTimeout(() => location.reload(), 900);
});

const conversations = createConversations({
  t, interfaceLocale, sourceLocale: () => ui.spoken.value,
  targetLocale: () => ui.target.value, showOriginal: () => get('show-originals').checked,
  canCall: () => !call && !ui.start.disabled, callContact: contact => start({ contact }), openSettings: () => openSettings(true),
  onConnection(connected) {
    if (connected === chatConnected) return;
    chatConnected = connected;
    // Something may have started ringing before the connection was there.
    if (connected) callsChanged();
    scheduleContacts();
  },
  onCalls: callsChanged,
  onUnread: () => showUnreadContacts(),
  async clearNotification(code) {
    if (android) return android.clearMessages?.(code);
    if (!pushSupported) return;
    const registration = await navigator.serviceWorker.getRegistration();
    for (const notification of await registration?.getNotifications({ tag: 'chat-' + code }) ?? []) notification.close();
  },
});
// Android apps before 0.1.9 can't show them.
const messageNotifications = Boolean(conversations) && (!android || typeof android.clearMessages === 'function');
// Called by Android and the push service worker when a message notification is tapped.
globalThis.chatlinguaOpenChat = code => {
  if (/^[a-f0-9]{12}$/.test(code)) conversations?.open(code);
};

const initialOf = label => ([...label.trim()][0] ?? '?').toLocaleUpperCase(interfaceLocale);

// Fills a round picture: the person's own picture, over what is shown without one.
function showPicture(node, code, picture, fallback) {
  const shown = JSON.stringify([code, picture, fallback]);
  if (node.dataset.shown === shown) return;
  node.dataset.shown = shown;
  if (fallback.startsWith('<')) node.innerHTML = icon(fallback); else node.textContent = fallback;
  if (!picture) return;
  const image = new Image();
  image.alt = '';
  image.addEventListener('error', () => {
    image.remove();
    if (node.dataset.shown === shown) node.dataset.shown = '';
  });
  image.src = '/api/contacts/picture/' + code + '/' + picture;
  node.append(image);
}

function showUnreadContacts() {
  for (const message of get('contact-list').querySelectorAll('.contact-message')) {
    const line = message.parentElement.querySelector('.contact-line');
    const name = line.querySelector('.contact-name').textContent;
    const count = conversations.unread(line.dataset.code);
    const badge = message.querySelector('.badge');
    badge.hidden = !count;
    badge.textContent = count || '';
    message.setAttribute('aria-label', count ? t('Message {name}, {count} unread', { name, count }) : t('Message {name}', { name }));
  }
}

// ---- A contact's profile page ----
const profilePage = get('contact-profile');
let profileContact;
function openProfile(code) {
  profileContact = contactState?.contacts.find(contact => contact.code === code);
  if (!profileContact || call) return;
  get('profile-status').textContent = '';
  get('profile-label').value = profileContact.label;
  get('profile-actions').querySelector('.conversation-open')?.remove();
  const message = conversations?.contactButton(profileContact);
  if (message) get('profile-actions').append(message);
  updateProfile();
  profilePage.showModal();
  get('profile-name').focus();
}
function closeProfile() {
  if (!profilePage.open) return;
  const { code } = profileContact;
  profileContact = undefined;
  profilePage.close();
  get('contact-list').querySelector(`[data-code="${code}"]`)?.focus();
}
// Shows the newest list in the open profile. A name that is being typed stays.
function updateProfile() {
  if (!profileContact) return;
  const latest = contactState.contacts.find(contact => contact.code === profileContact.code);
  if (!latest) return closeProfile();
  const input = get('profile-label');
  if (input.value === profileContact.label) input.value = latest.label;
  profileContact = latest;
  const { label, code, added } = latest;
  showPicture(get('profile-initial'), code, latest.picture, initialOf(label));
  get('profile-name').textContent = label;
  get('profile-code').textContent = code;
  get('profile-added').textContent = added
    ? t('Added {date}', { date: new Date(added).toLocaleDateString(interfaceLocale, { dateStyle: 'medium' }) }) : '';
  get('profile-call').disabled = Boolean(call) || ui.start.disabled;
  get('profile-call').setAttribute('aria-label', t('Call {name}', { name: label }));
  get('profile-remove').setAttribute('aria-label', t('Remove {name}', { name: label }));
}
get('profile-close').addEventListener('click', closeProfile);
// Escape, and Back on Android.
profilePage.addEventListener('cancel', event => {
  event.preventDefault();
  closeProfile();
});
get('profile-call').addEventListener('click', () => start({ contact: profileContact }));
get('profile-rename').addEventListener('submit', async event => {
  event.preventDefault();
  const { code } = profileContact;
  const label = get('profile-label').value.trim();
  if (!label) return;
  let result;
  try {
    await contactsRequest('/save', { code, label });
    await refreshContacts();
    result = t('Contact saved.');
  } catch (error) { result = error.message; }
  if (profileContact?.code === code) get('profile-status').textContent = result;
});
get('profile-remove').addEventListener('click', async () => {
  const { code, label } = profileContact;
  if (!window.confirm(t('Remove {name}?', { name: label }))) return;
  try {
    await contactsRequest('/remove', { code });
    if (profileContact?.code === code) closeProfile();
    await refreshContacts();
    contactStatus(t('Contact removed.'));
  } catch (error) {
    if (profileContact?.code === code) get('profile-status').textContent = error.message;
  }
});

// ---- Your own picture ----
const myPicture = get('my-picture');
const pictureSize = 320;
let savingPicture = false;
function updateMyPicture() {
  const { code, picture } = contactState;
  for (const id of ['my-picture-small', 'my-picture-large']) {
    showPicture(get(id), code, picture, '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>');
  }
  get('my-picture-open').hidden = false;
  get('my-picture-choose').disabled = savingPicture;
  get('my-picture-remove').disabled = savingPicture;
  get('my-picture-remove').hidden = !picture;
}
function closeMyPicture() {
  if (!myPicture.open) return;
  myPicture.close();
  get('my-picture-open').focus();
}
// The middle of the photo as a small square JPEG. Drawing it again also leaves out details such as where it was taken.
async function squarePicture(file) {
  const photo = await createImageBitmap(file);
  const side = Math.min(photo.width, photo.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pictureSize;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, pictureSize, pictureSize);
  context.imageSmoothingQuality = 'high';
  context.drawImage(photo, (photo.width - side) / 2, (photo.height - side) / 2, side, side, 0, 0, pictureSize, pictureSize);
  photo.close();
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('No picture'))), 'image/jpeg', .85));
}
async function savePicture(file) {
  if (savingPicture) return;
  const say = message => { get('my-picture-status').textContent = t(message); };
  savingPicture = true;
  updateMyPicture();
  say('Saving…');
  try {
    let body;
    if (file) {
      try { body = await squarePicture(file); } catch { return say('This photo can’t be opened. Choose another one.'); }
    }
    const response = await fetch('/api/contacts/picture', { method: file ? 'PUT' : 'DELETE', body });
    if (!response.ok) throw new Error('Not saved');
    // Shown now rather than with the next list, which may already be on its way with the old one.
    contactState.picture = (await response.json()).picture ?? null;
    say(file ? 'Picture saved.' : 'Picture removed.');
  } catch {
    say('Picture could not be saved.');
  } finally {
    savingPicture = false;
    updateMyPicture();
  }
}
get('my-picture-open').addEventListener('click', () => {
  if (call) return;
  get('my-picture-status').textContent = '';
  myPicture.showModal();
  get('my-picture-title').focus();
});
get('my-picture-close').addEventListener('click', closeMyPicture);
myPicture.addEventListener('cancel', event => {
  // Closing the file chooser without a photo sends a cancel event too.
  if (event.target !== myPicture) return;
  event.preventDefault();
  closeMyPicture();
});
get('my-picture-choose').addEventListener('click', () => {
  if (android && typeof android.canPickFiles !== 'function') {
    get('my-picture-status').textContent = t('Update the Android app to choose a photo.');
    return;
  }
  get('my-picture-file').click();
});
get('my-picture-file').addEventListener('change', event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (file) savePicture(file);
});
get('my-picture-remove').addEventListener('click', () => {
  if (window.confirm(t('Remove your picture?'))) savePicture();
});

// ---- Sharing your contact, and adding someone from their link ----
const contactLink = /^#add=([a-f0-9]{12})\.([a-f0-9]{24})$/;
const myNameKey = 'chatlingua.myName';
get('share-contact').addEventListener('click', async () => {
  let link;
  try {
    const { code, token } = await contactsRequest('/invite', {});
    // After #, so the code isn't sent to the server or kept in its logs.
    link = location.origin + '/#add=' + code + '.' + token;
  } catch (error) {
    return contactStatus(error.message);
  }
  if (android?.share) return android.share(link);
  if (navigator.share) {
    try {
      return await navigator.share({ text: t('Add me on ChatLingua:'), url: link });
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(link);
    contactStatus(t('Link copied. Send it to the person you want to add.'));
  } catch {
    contactStatus(link);
  }
});
const addShared = get('add-shared');
let sharedContact;
function closeAddShared() {
  sharedContact = undefined;
  if (addShared.open) addShared.close();
}
get('add-shared-close').addEventListener('click', closeAddShared);
addShared.addEventListener('cancel', event => {
  event.preventDefault();
  closeAddShared();
});
// Opens once the contact list has loaded, which first sets up a contact code for someone who has none.
async function openSharedLink() {
  const [, code, invite] = contactLink.exec(location.hash) ?? [];
  if (!code) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (!contactState) {
    try { await contactsRequest('/profile', {}); } catch {}
    // Another refresh may be on its way.
    for (let i = 0; i < 3 && !contactState; i++) await refreshContacts() || await new Promise(resolve => setTimeout(resolve, 1000));
    if (!contactState) return contactStatus(t('Could not open the contact link. Try again.'));
  }
  if (code === contactState.code) return contactStatus(t('This is your own contact link.'));
  const known = contactState.contacts.find(contact => contact.code === code);
  if (known) return openProfile(code);
  if (call) return;
  sharedContact = { code, invite };
  get('add-shared-status').textContent = '';
  get('add-shared-name').value = '';
  try { get('add-shared-mine').value = localStorage.getItem(myNameKey) || ''; } catch {}
  addShared.showModal();
  get('add-shared-name').focus();
}
get('add-shared-form').addEventListener('submit', async event => {
  event.preventDefault();
  const shared = sharedContact;
  if (!shared) return;
  const label = get('add-shared-name').value.trim();
  const myLabel = get('add-shared-mine').value.trim();
  if (!label || !myLabel) return;
  try { localStorage.setItem(myNameKey, myLabel); } catch {}
  try {
    const { both } = await contactsRequest('/save', { code: shared.code, label, invite: shared.invite, myLabel });
    await reloadContacts();
    if (sharedContact !== shared) return;
    closeAddShared();
    contactStatus(both ? t('{name} is now in your contacts, and you are in theirs.', { name: label })
      : t('Contact saved. The link has expired, so ask {name} to add you too.', { name: label }));
  } catch (error) {
    if (sharedContact === shared) get('add-shared-status').textContent = error.message;
  }
});
addEventListener('hashchange', () => { if (contactLink.test(location.hash) && contactState) openSharedLink(); });

function renderContacts(state) {
  const list = get('contact-list');
  const unchanged = contactState && JSON.stringify(contactState.contacts) === JSON.stringify(state.contacts);
  contactState = state;
  conversations?.setContacts(state);
  get('setup-contacts').hidden = true;
  get('contact-details').hidden = false;
  get('my-code').value = state.code;
  if (!unchanged) {
    // A rebuilt list must not take the focus away from someone using the keyboard.
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.code;
    list.replaceChildren(...state.contacts.map(contact => {
      const item = document.createElement('li');
      const line = document.createElement('button');
      line.type = 'button';
      line.className = 'contact-line';
      line.dataset.code = contact.code;
      const initial = document.createElement('span');
      initial.className = 'contact-initial';
      initial.setAttribute('aria-hidden', 'true');
      showPicture(initial, contact.code, contact.picture, initialOf(contact.label));
      const name = document.createElement('span');
      name.className = 'contact-name';
      name.dir = 'auto';
      name.textContent = contact.label;
      line.append(initial, name);
      line.addEventListener('click', () => openProfile(contact.code));
      item.append(line);
      const shortcut = (className, label, shape, action) => {
        const node = document.createElement('button');
        node.type = 'button';
        node.className = 'contact-shortcut ' + className;
        node.setAttribute('aria-label', label);
        node.innerHTML = icon(shape);
        node.addEventListener('click', action);
        item.append(node);
        return node;
      };
      if (conversations) {
        const unread = document.createElement('span');
        unread.className = 'badge';
        unread.setAttribute('aria-hidden', 'true');
        shortcut('contact-message', t('Message {name}', { name: contact.label }),
          '<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z"/>', () => conversations.open(contact.code)).append(unread);
      }
      shortcut('contact-call', t('Call {name}', { name: contact.label }),
        '<rect x="2" y="6" width="13" height="12" rx="3"/><path d="m15 10.5 7-4v11l-7-4"/>', () => start({ contact }));
      return item;
    }));
    if (focused) list.querySelector(`[data-code="${focused}"]`)?.focus();
    // Someone without contacts needs the form first.
    if (!state.contacts.length) get('contact-add').open = true;
  }
  for (const dial of list.querySelectorAll('.contact-call')) dial.disabled = Boolean(call) || ui.start.disabled;
  showUnreadContacts();
  updateProfile();
  updateMyPicture();
  showIncoming();
  updateNotificationButton();
  syncPush();
  syncFcm(pendingFcmToken);
  pendingFcmToken = undefined;
  if (android?.requestNotificationPermission && !askedAndroidNotifications) {
    askedAndroidNotifications = true;
    // Someone who said no to call notifications is asked once more after turning on chat.
    if (messageNotifications) android.requestMessageNotifications();
    else android.requestNotificationPermission();
  }
}

// A call started or stopped ringing, here or at the person being called.
function callsChanged() {
  if (call) call.checkRingAt = 0;
  else if (refreshingContacts) refreshAgain = true; // the answer on its way may be too old
  else refreshContacts();
}

// Returns true if the list was loaded.
async function refreshContacts() {
  if (refreshingContacts) return;
  refreshingContacts = true;
  try {
    renderContacts(await contactsRequest(''));
    return true;
  } catch (error) {
    if (error.status !== 401) contactStatus(t('Could not refresh contacts. Retrying when the app is open.'));
  } finally {
    refreshingContacts = false;
    if (refreshAgain) {
      refreshAgain = false;
      callsChanged();
    }
  }
}

// Unlike refreshContacts, waits for a refresh already on its way, whose answer may predate a change just saved, then loads again.
async function reloadContacts() {
  while (refreshingContacts) await new Promise(resolve => setTimeout(resolve, 100));
  return refreshContacts();
}

function setupContacts() {
  if (get('contacts').hidden) return;
  get('setup-contacts').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await contactsRequest('/profile', {});
      await refreshContacts();
    } catch (error) {
      contactStatus(error.message);
    } finally {
      button.disabled = false;
    }
  });
  get('copy-code').addEventListener('click', async () => {
    const input = get('my-code');
    try {
      await navigator.clipboard.writeText(input.value);
      contactStatus(t('Contact code copied.'));
    } catch {
      input.focus();
      input.select();
    }
  });
  get('contact-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await contactsRequest('/save', {
        code: get('contact-code').value.trim().toLowerCase(),
        label: get('contact-name').value.trim(),
      });
      form.reset();
      await refreshContacts();
      contactStatus(t('Contact saved.'));
    } catch (error) {
      contactStatus(error.message);
    }
  });
  get('accept-call').addEventListener('click', answerIncoming);
  get('decline-call').addEventListener('click', declineIncoming);
  get('enable-notifications').addEventListener('click', async () => {
    try {
      const result = await Notification.requestPermission();
      contactStatus(result === 'granted' ? t('Notifications enabled.')
        : result === 'denied' ? t('Notifications are blocked in your browser settings.') : '');
    } catch {}
    updateNotificationButton();
    syncPush();
  });
  if (pushSupported) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'answer') globalThis.chatlinguaCallAction('answer', event.data.room);
      if (event.data?.type === 'chat') globalThis.chatlinguaOpenChat(event.data.code);
    });
  }
  const answerRoom = new URL(location.href).searchParams.get('answer');
  if (answerRoom) {
    history.replaceState(null, '', location.pathname);
    if (/^[a-f0-9]{36}$/.test(answerRoom)) globalThis.chatlinguaCallAction('answer', answerRoom);
  }
  const chat = /^#chat=(.+)$/.exec(location.hash)?.[1];
  if (contactLink.test(location.hash)) refreshContacts().then(openSharedLink);
  if (chat) {
    history.replaceState(null, '', location.pathname + location.search);
    globalThis.chatlinguaOpenChat(chat);
  }
  refreshContacts();
  // While connected, the server says when something rings. Without a connection, stay below the 45-second ring lifetime.
  let pollTimer;
  const schedulePoll = () => {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      if (contactState && !call) refreshContacts();
      schedulePoll();
    }, chatConnected ? 300_000 : document.hidden ? 30_000 : 20_000);
  };
  schedulePoll();
  scheduleContacts = schedulePoll;
  window.addEventListener('online', () => {
    if (!call) refreshContacts();
    schedulePoll();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !call) refreshContacts();
    schedulePoll();
  });
}

function inviteUrl() {
  const url = new URL('/', location.origin);
  url.searchParams.set('room', call.id);
  return url;
}

function qrModules(text) {
  const qr = globalThis.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return { count: qr.getModuleCount(), dark: (row, col) => qr.isDark(row, col) };
}

function showInviteQr(show) {
  ui['invite-qr-code'].replaceChildren();
  ui['invite-qr'].hidden = !show || !globalThis.qrcode;
  if (ui['invite-qr'].hidden) return;
  const quiet = 4, { count, dark } = qrModules(inviteUrl().href), size = count + quiet * 2;
  let path = '';
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (dark(row, col)) path += 'M' + (col + quiet) + ' ' + (row + quiet) + 'h1v1h-1z';
  ui['invite-qr-code'].innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges" role="img" aria-label="' + t('Scan to join') + '"><rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>';
  ui['share-qr'].hidden = !android?.shareImage && !canShareFiles();
  const code = typeof call?.code === 'string' && /^[A-Z0-9]{6}$/.test(call.code) ? call.code : '';
  get('invite-code').hidden = !code;
  get('invite-code-value').textContent = code && code.slice(0, 3) + '-' + code.slice(3);
}

function qrCanvas(text) {
  const quiet = 4, scale = 10, { count, dark } = qrModules(text), size = (count + quiet * 2) * scale;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size, size);
  context.fillStyle = '#000';
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (dark(row, col)) context.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
  return canvas;
}

function canShareFiles() {
  try {
    return Boolean(navigator.canShare?.({ files: [new File([''], 'chatlingua-invite.png', { type: 'image/png' })] }));
  } catch {
    return false;
  }
}

async function shareQr() {
  const url = inviteUrl().href, canvas = qrCanvas(url);
  if (android?.shareImage) return android.shareImage(canvas.toDataURL('image/png').split(',')[1], url);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  const files = [new File([blob], 'chatlingua-invite.png', { type: 'image/png' })];
  await navigator.share({ files, text: url }).catch(() => {});
}

function lobby() {
  showInviteQr(false);
  ui.placeholder.hidden = false;
  ui['stage-title'].textContent = inviteId ? t('You’re invited') : t('Start a conversation');
  ui['stage-description'].textContent = inviteId ? t('Allow camera and microphone access to join the call.') : t('Create a room and share the invite link with one person.');
  ui.start.hidden = false;
  ui.start.textContent = inviteId ? t('Join call') : t('Create room');
  get('join-link').hidden = Boolean(inviteId);
}

function activateControls(active) {
  for (const button of [ui.mic, ui.camera, ui.effects, ui.flip, ui.speaker, ui.captions, ui['chat-toggle'], ui.end]) button.disabled = !active;
  ui.invite.hidden = !active || call?.role !== 'host' || Boolean(call.contact);
  ui.invite.textContent = android ? t('Share invite link') : t('Copy invite link');
  showInviteQr(!ui.invite.hidden && !call.paired);
  const add = get('add-call-contact');
  add.hidden = !active || get('contacts').hidden || Boolean(call?.contact || call?.incoming);
  add.disabled = !active || call?.channel?.readyState !== 'open';
}

function retryableSignal(error) {
  return error instanceof TypeError || [429, 502, 503, 504].includes(error.status);
}

// Notes how the call is connected, without any addresses: host is direct, relay goes through a server.
async function logRoute(peer) {
  try {
    const stats = new Map([...await peer.getStats()]);
    const pair = stats.get([...stats.values()].find(({ type }) => type === 'transport')?.selectedCandidatePairId);
    if (pair) diag('call', 'route ' + stats.get(pair.localCandidateId)?.candidateType + ' to ' + stats.get(pair.remoteCandidateId)?.candidateType
      + ', round trip ' + Math.round(pair.currentRoundTripTime * 1000) + ' ms');
  } catch { /* only for diagnostics */ }
}

// The offer or answer with the addresses found so far, which saves sending those separately. Right after
// setLocalDescription, the ones looked up in advance are a moment away.
async function description(peer) {
  await new Promise(resolve => setTimeout(resolve, 20));
  return peer.localDescription;
}

function signal(session, type, payload) {
  const send = async () => {
    if (typeof payload === 'function') payload = await payload();
    for (let attempt = 0; call === session; attempt++) {
      try {
        return await request('/' + session.id + '/signals', {
          token: session.token, method: 'POST', body: { type, payload },
        });
      } catch (error) {
        if (!retryableSignal(error) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * 2 ** attempt));
      }
    }
  };
  // Offers, answers and camera changes go in order. A phone can have dozens of network addresses (candidates), and one at
  // a time the last ones would take seconds, so they only wait for what came before them, not for each other.
  const pending = session.outbound.then(send);
  if (type !== 'candidate') session.outbound = pending.catch(() => {});
  return pending;
}

function mediaState(session) {
  return {
    camera: session.stream.getVideoTracks()[0]?.enabled !== false,
    mic: session.stream.getAudioTracks()[0]?.enabled !== false,
    captions: captionSession?.call === session,
  };
}

function sendMediaState(session) {
  if (session?.paired && call === session) signal(session, 'media', mediaState(session)).catch(() => {});
}

function showRemoteBadges(session) {
  const live = session && call === session && session.peer.connectionState === 'connected';
  const muted = Boolean(live && session.remoteMic === false);
  const captions = Boolean(live && session.remoteCaptions);
  get('badge-muted').hidden = !muted;
  get('badge-captions').hidden = !captions;
  get('remote-badges').hidden = !muted && !captions;
  placeRemoteBadges();
}

// Keep the partner's badges in the lower right of the partner's video, whether it fills the stage or sits in the small window.
function placeRemoteBadges() {
  const badges = get('remote-badges');
  if (badges.hidden) return;
  const stage = badges.parentElement.getBoundingClientRect();
  if (!stage.width) return;
  let right, bottom;
  if (ui.remote.classList.contains('pip')) {
    const box = ui.remote.getBoundingClientRect();
    // Leave room for the resize handle when it sits in that corner.
    const handle = !ui['pip-handle'].hidden && ui['pip-handle'].dataset.corner === 'br' ? 26 : 0;
    right = box.right - 5 - handle;
    bottom = box.bottom - 5;
  } else {
    right = stage.right - 10;
    bottom = stage.bottom - 10;
    const controls = document.querySelector('.controls').getBoundingClientRect();
    if (controls.height && controls.top < bottom && controls.bottom > stage.top) bottom = controls.top - 6;
    // Stay clear of your own small window if it is parked in the lower right.
    if (!ui.self.hidden) {
      const self = ui.self.getBoundingClientRect();
      if (self.right > right - 40 && self.bottom > bottom - 40 && self.top < bottom) bottom = self.top - 6;
    }
  }
  badges.style.left = (right - stage.left) + 'px';
  badges.style.top = (bottom - stage.top) + 'px';
}

function showRemote(session) {
  showRemoteBadges(session);
  const live = session.peer.connectionState === 'connected';
  ui.placeholder.hidden = live && session.remoteCamera;
  if (!ui.placeholder.hidden) setSwapped(false);
  if (!live) return;
  ui['stage-title'].textContent = t('Camera is off');
  ui['stage-description'].textContent = t('Your call partner can still talk.');
}

const maxChatLength = 1000;
let unreadChat = 0;

function languageCode(locale) {
  return locale.split('-')[0];
}

function closeTranslator(session) {
  const active = session.translation;
  session.translation = undefined;
  active?.translator?.destroy();
}

function getTranslator(session, source, target) {
  const active = session.translation;
  if (active?.source === source && active.target === target) return active.ready;
  closeTranslator(session);
  const model = { source, target };
  session.translation = model;
  model.ready = (async () => {
    try {
      let translator;
      if (android) translator = await androidTranslator(source, target);
      else {
        try {
          translator = await browserTranslator(source, target);
        } catch {
          translator = serverTranslator(source, target);
        }
      }
      if (call !== session || session.translation !== model) {
        translator.destroy();
        return;
      }
      model.translator = translator;
      return translator;
    } catch {
      if (session.translation === model) session.translation = undefined;
    }
  })();
  return model.ready;
}

function translatePendingChat(session) {
  if (!session || !session.pendingChat.size) return;
  for (const [message, entry] of session.pendingChat) {
    const target = ui.target.value;
    const source = languageCode(entry.locale);
    if (source === languageCode(target)) {
      entry.sender.textContent = t('Partner');
      session.pendingChat.delete(message);
      continue;
    }
    if (entry.translating === target) continue;
    entry.translating = target;
    entry.sender.textContent = t('{sender} · {language}', { sender: t('Partner'), language: t('Original') });
    getTranslator(session, source, languageCode(target)).then(async translator => {
      if (!translator || call !== session || entry.translating !== target) return;
      const translated = await translateText(translator, entry.text);
      if (call !== session || entry.translating !== target || ui.target.value !== target || !translated?.trim()) return;
      entry.body.textContent = translated;
      const record = chatRecords.get(message.dataset.id);
      if (record) {
        record.translated = true;
        renderOriginal(record);
        if (selectedChat === record) selectChat(record);
      }
      if (entry.preview?.isConnected) entry.preview.querySelector('.preview-text').textContent = translated;
      const language = translator.online ? t('{language}, translated online', { language: languages[target] }) : languages[target];
      entry.sender.textContent = t('{sender} · {language}', { sender: t('Partner'), language });
      session.pendingChat.delete(message);
    }).catch(() => {
      // Keep the original when the device cannot translate this message.
    }).finally(() => {
      if (entry.translating === target) entry.translating = undefined;
    });
  }
}

function prepareChat() {
  const session = call;
  if (!session) return;
  if (session.pendingChat.size) return translatePendingChat(session);
  const source = languageCode(session.remoteLocale || ui.source.value);
  const target = languageCode(ui.target.value);
  if (source !== target) getTranslator(session, source, target);
}

function updateChatAvailability() {
  const ready = call?.channel?.readyState === 'open';
  ui['chat-input'].disabled = !ready;
  ui['chat-send'].disabled = !ready || !ui['chat-input'].value.trim();
  ui['chat-status'].textContent = ready ? '' : t('Chat opens when your call connects.');
  ui['chat-status'].hidden = Boolean(ready);
  get('sticker-toggle').disabled = !ready;
  get('media-attach').disabled = !ready;
  get('photo-attach').disabled = !ready;
  get('partner-diagnostics').disabled = !ready;
  if (!ready) closeStickerPicker();
}

function setUnread(count) {
  unreadChat = count;
  ui['chat-badge'].hidden = !count;
  ui['chat-badge'].textContent = count > 9 ? '9+' : String(count);
  if (count) ui['chat-toggle'].setAttribute('aria-label', t('Chat, {count} unread', { count }));
  else ui['chat-toggle'].removeAttribute('aria-label');
  document.title = count ? '(' + count + ') ' + baseTitle : baseTitle;
}

function openChat(open, focus, focusInput = true) {
  ui['chat-panel'].hidden = !open;
  if (!open) closeStickerPicker();
  ui['chat-toggle'].setAttribute('aria-expanded', String(open));
  if (open) {
    setUnread(0);
    ui['chat-previews'].replaceChildren();
    ui['chat-messages'].scrollTop = ui['chat-messages'].scrollHeight;
    prepareChat();
    if (focusInput) ui['chat-input'].focus();
  } else if (focus) ui['chat-toggle'].focus();
}

function previewName() {
  return call?.contact?.label || call?.incoming?.label || t(call?.role === 'host' ? 'Guest' : 'Host');
}

function showChatPreview(text) {
  const box = ui['chat-previews'];
  const bubble = document.createElement('button');
  bubble.type = 'button';
  bubble.className = 'chat-preview';
  bubble.dir = 'auto';
  const name = document.createElement('strong');
  name.textContent = previewName() + ': ';
  const body = document.createElement('span');
  body.className = 'preview-text';
  body.textContent = text;
  bubble.append(name, body);
  bubble.addEventListener('click', () => openChat(true));
  box.append(bubble);
  while (box.childElementCount > 3) box.firstElementChild.remove();
  setTimeout(() => {
    bubble.classList.add('fade');
    setTimeout(() => bubble.remove(), 450);
  }, 5000);
  return bubble;
}

const chatRecords = new Map();
const chatIdPattern = /^[\w-]+$/;
let selectedChat;
let compose;
let statusTimer;
const chatBar = document.createElement('div');
chatBar.className = 'chat-actions';
chatBar.setAttribute('role', 'toolbar');
chatBar.addEventListener('click', event => event.stopPropagation());

function newChatId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function validChatId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && chatIdPattern.test(id);
}

function displayedText(record) {
  if (record.deleted) return t('Message deleted');
  if (record.media) return chatMediaLabel(record.media);
  return record.sticker ? t('Sticker') : record.body.textContent;
}

function snippet(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 80 ? clean.slice(0, 80).trimEnd() + '…' : clean;
}

function senderName(record) {
  return record.fromSelf ? t('You') : t('Partner');
}

// Translated messages can also show what the partner actually wrote: one at a time from the message
// menu, or always with the setting. A choice made on one message wins over the setting.
const originalVisible = record => Boolean(record.translated && !record.deleted && (record.showOriginal ?? get('show-originals').checked));

function renderOriginal(record) {
  const log = ui['chat-messages'];
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  record.article.querySelector('.chat-original')?.remove();
  if (!originalVisible(record)) return;
  const original = document.createElement('div');
  original.className = 'chat-original';
  original.dir = 'auto';
  if (record.locale) original.lang = record.locale;
  original.textContent = record.text;
  record.body.after(original);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function toggleOriginal(record) {
  record.showOriginal = !originalVisible(record);
  selectChat(undefined);
  renderOriginal(record);
}

try { get('show-originals').checked = localStorage.getItem('chatlingua-originals') === '1'; } catch {}
get('show-originals').addEventListener('change', event => {
  try { localStorage.setItem('chatlingua-originals', event.currentTarget.checked ? '1' : '0'); } catch {}
  for (const record of chatRecords.values()) {
    record.showOriginal = undefined;
    renderOriginal(record);
  }
});

function flashChatStatus(text) {
  const status = ui['chat-status'];
  clearTimeout(statusTimer);
  status.textContent = text;
  status.hidden = false;
  statusTimer = setTimeout(updateChatAvailability, 3000);
}

function selectChat(record) {
  if (selectedChat) {
    selectedChat.article.classList.remove('selected');
    selectedChat.article.removeAttribute('aria-pressed');
  }
  chatBar.remove();
  selectedChat = record;
  if (!record) return;
  record.article.classList.add('selected');
  record.article.setAttribute('aria-pressed', 'true');
  chatBar.replaceChildren();
  chatBar.setAttribute('aria-label', t('Message actions'));
  chatBar.append(reactionBar(t, record.reactions?.me, emoji => reactToChat(record, emoji)));
  const actions = [['Reply', replyToChat]];
  if (!record.media || navigator.canShare) actions.push(['Forward', record.media ? forwardMedia : record.sticker ? forwardSticker : forwardChat]);
  if (record.translated) actions.unshift([originalVisible(record) ? 'Hide original' : 'Show original', toggleOriginal]);
  if (record.fromSelf) {
    if (!record.sticker && !record.media) actions.push(['Edit', editChat]);
    actions.push(['Delete', deleteChat]);
  } else if (record.sticker && record.blob) actions.push(['Save sticker', saveSticker]);
  for (const [label, handler] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t(label);
    button.addEventListener('click', () => handler(record));
    chatBar.append(button);
  }
  record.article.after(chatBar);
  chatBar.scrollIntoView({ block: 'nearest' });
}

function resetChatState() {
  selectChat(undefined);
  for (const record of chatRecords.values()) releaseSticker(record);
  stickerTransfers.clear();
  closeStickerPicker();
  chatRecords.clear();
  clearCompose();
  clearTimeout(statusTimer);
}

function renderCompose() {
  const banner = ui['chat-reply'];
  banner.hidden = !compose;
  ui['chat-send'].textContent = compose?.mode === 'edit' ? t('Save') : t('Send');
  if (!compose) return;
  const record = chatRecords.get(compose.id);
  const editing = compose.mode === 'edit';
  banner.querySelector('.reply-label').textContent = editing ? t('Editing message') : senderName(record);
  banner.querySelector('.reply-snippet').textContent = snippet(editing ? record.text : displayedText(record));
  banner.querySelector('button').setAttribute('aria-label', editing ? t('Cancel editing') : t('Cancel reply'));
}

function clearCompose() {
  if (compose?.mode === 'edit') {
    ui['chat-input'].value = '';
    updateChatAvailability();
  }
  compose = undefined;
  renderCompose();
}

function replyToChat(record) {
  if (compose?.mode === 'edit') ui['chat-input'].value = '';
  compose = { mode: 'reply', id: record.id };
  selectChat(undefined);
  renderCompose();
  updateChatAvailability();
  ui['chat-input'].focus();
}

function editChat(record) {
  compose = { mode: 'edit', id: record.id };
  selectChat(undefined);
  ui['chat-input'].value = record.text;
  renderCompose();
  updateChatAvailability();
  ui['chat-input'].focus();
}

async function forwardChat(record) {
  const text = record.fromSelf ? record.text : record.body.textContent;
  selectChat(undefined);
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    flashChatStatus(t('Message copied'));
  } catch {
    flashChatStatus(t('Could not forward this message.'));
  }
}

function setReaction(record, who, emoji) {
  record.reactions = { ...record.reactions, [who]: emoji };
  const log = ui['chat-messages'];
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  showReactions(record.article, [[t('You'), record.reactions.me], [t('Partner'), record.reactions.them]]);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function reactToChat(record, emoji) {
  selectChat(undefined);
  try {
    if (call?.channel?.readyState !== 'open') throw new Error('Not connected');
    call.channel.send(JSON.stringify({ type: 'chat-reaction', id: record.id, emoji }));
  } catch {
    flashChatStatus(t('Message could not be sent. Try again.'));
    return;
  }
  setReaction(record, 'me', emoji);
}

function handleChatReaction({ id, emoji }) {
  const record = validChatId(id) && chatRecords.get(id);
  if (!record || record.deleted || (emoji !== null && !validReaction(emoji))) return;
  setReaction(record, 'them', emoji);
}

function markDeleted(record) {
  if (selectedChat === record) selectChat(undefined);
  if (compose?.id === record.id) clearCompose();
  record.deleted = true;
  showReactions(record.article, []);
  releaseSticker(record);
  record.article.classList.add('deleted');
  record.article.removeAttribute('tabindex');
  record.article.querySelector('.chat-quote')?.remove();
  record.body.textContent = t('Message deleted');
  renderOriginal(record);
  record.sender.textContent = senderName(record);
  record.sender.parentElement.querySelector('.chat-edited').textContent = '';
  refreshQuotes(record);
  const pending = call?.pendingChat.get(record.article);
  if (pending) {
    pending.translating = undefined;
    pending.preview?.remove();
    call.pendingChat.delete(record.article);
  }
}

function deleteChat(record) {
  const channel = call?.channel;
  if (channel?.readyState !== 'open' || !window.confirm(t('Delete this message for both of you?'))) return;
  try {
    channel.send(JSON.stringify({ type: 'chat-delete', id: record.id }));
  } catch {
    flashChatStatus(t('Message could not be sent. Try again.'));
    return;
  }
  markDeleted(record);
}

function markEdited(record) {
  record.edited = true;
  record.article.querySelector('.chat-edited').textContent = ' · ' + t('edited');
  refreshQuotes(record);
}

// Keep reply quotes in step with edits and deletions of the message they quote.
function refreshQuotes(record) {
  for (const quote of ui['chat-messages'].querySelectorAll('.chat-quote')) {
    if (quote.dataset.target === record.id) quote.querySelector('span').textContent = snippet(displayedText(record));
  }
}

function jumpToChat(id) {
  const target = chatRecords.get(id);
  if (!target) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.article.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  target.article.classList.remove('flash');
  void target.article.offsetWidth;
  target.article.classList.add('flash');
  setTimeout(() => target.article.classList.remove('flash'), 1600);
}

function addChatMessage(text, fromSelf, locale, options = {}) {
  const message = document.createElement('article');
  message.className = fromSelf ? 'chat-message from-self' : 'chat-message';
  message.tabIndex = 0;
  const head = document.createElement('small');
  const sender = document.createElement('span');
  sender.textContent = fromSelf ? t('You') : t('Partner');
  const edited = document.createElement('span');
  edited.className = 'chat-edited';
  head.append(sender, edited);
  const body = document.createElement('div');
  body.dir = 'auto';
  body.textContent = text;
  let id = options.id;
  if (!validChatId(id) || chatRecords.has(id)) id = newChatId();
  const sticker = Boolean(options.sticker);
  if (sticker) body.textContent = t('Sticker');
  const record = { id, article: message, sender, body, fromSelf, text, locale, deleted: false, edited: false, sticker, media: options.media };
  message.dataset.id = id;
  const quoted = options.replyTo && chatRecords.get(options.replyTo);
  if (options.replyTo) {
    const quote = document.createElement('div');
    quote.className = 'chat-quote';
    quote.dir = 'auto';
    const name = document.createElement('strong');
    name.textContent = quoted ? senderName(quoted) : '';
    const quoteText = document.createElement('span');
    quoteText.textContent = quoted ? snippet(displayedText(quoted)) : t('Original message unavailable');
    quote.append(name, quoteText);
    if (quoted) quote.dataset.target = options.replyTo;
    message.append(quote);
  }
  message.append(head, body);
  chatRecords.set(id, record);
  const log = ui['chat-messages'];
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  log.append(message);
  if (chatRecords.size > 200) {
    const oldest = log.querySelector('.chat-message');
    call?.pendingChat.get(oldest)?.preview?.remove();
    call?.pendingChat.delete(oldest);
    if (selectedChat?.article === oldest) selectChat(undefined);
    if (compose?.id === oldest.dataset.id) clearCompose();
    const oldRecord = chatRecords.get(oldest.dataset.id);
    if (oldRecord) releaseSticker(oldRecord);
    chatRecords.delete(oldest.dataset.id);
    oldest.remove();
  }
  if (!fromSelf && locale && call && !sticker) {
    call.pendingChat.set(message, { text, locale, sender, body });
    translatePendingChat(call);
  }
  if (fromSelf || atBottom) log.scrollTop = log.scrollHeight;
  if (!fromSelf && (ui['chat-panel'].hidden || document.hidden)) setUnread(unreadChat + 1);
  if (!fromSelf && ui['chat-panel'].hidden) {
    const preview = showChatPreview(sticker ? t('Sticker') : body.textContent);
    const entry = call?.pendingChat.get(message);
    if (entry) entry.preview = preview;
  }
}

function handleChatEdit(session, message) {
  const record = validChatId(message.id) && chatRecords.get(message.id);
  if (!record || record.fromSelf || record.deleted || record.media) return;
  if (typeof message.text !== 'string' || message.text.length > maxChatLength || !message.text.trim()) return;
  const text = message.text.trim();
  const locale = Object.hasOwn(languages, message.locale) ? message.locale : record.locale || session.remoteLocale;
  const old = session.pendingChat.get(record.article);
  if (old) old.translating = undefined;
  record.text = text;
  record.locale = locale;
  record.body.textContent = text;
  record.translated = false;
  renderOriginal(record);
  if (selectedChat === record) selectChat(record);
  record.sender.textContent = t('Partner');
  markEdited(record);
  if (old?.preview?.isConnected) old.preview.querySelector('.preview-text').textContent = text;
  if (locale) {
    session.pendingChat.set(record.article, { text, locale, sender: record.sender, body: record.body, preview: old?.preview });
    translatePendingChat(session);
  }
}

function handleChatDelete(message) {
  const record = validChatId(message.id) && chatRecords.get(message.id);
  if (!record || record.fromSelf || record.deleted) return;
  markDeleted(record);
}

function handleChatSubmit(event) {
  event.preventDefault();
  const input = ui['chat-input'];
  const text = input.value.trim();
  const channel = call?.channel;
  if (!text || text.length > maxChatLength || channel?.readyState !== 'open') return;
  const editing = compose?.mode === 'edit' ? chatRecords.get(compose.id) : undefined;
  if (compose?.mode === 'edit' && !editing) return;
  const id = editing ? editing.id : newChatId();
  const replyTo = compose?.mode === 'reply' && chatRecords.has(compose.id) ? compose.id : undefined;
  const payload = editing
    ? { type: 'chat-edit', id, text, locale: ui.spoken.value }
    : { type: 'chat', id, text, locale: ui.spoken.value };
  if (replyTo) payload.replyTo = replyTo;
  try {
    channel.send(JSON.stringify(payload));
  } catch {
    ui['chat-status'].textContent = t('Message could not be sent. Try again.');
    ui['chat-status'].hidden = false;
    return;
  }
  if (editing) {
    editing.text = text;
    editing.body.textContent = text;
    markEdited(editing);
  } else addChatMessage(text, true, undefined, { id, replyTo });
  compose = undefined;
  renderCompose();
  input.value = '';
  updateChatAvailability();
  input.focus();
}

function handleChatLogClick(event) {
  if (chatBar.contains(event.target) || event.target.closest?.('.chat-media, .chat-photo')) return;
  const quote = event.target.closest?.('.chat-quote');
  if (quote?.dataset.target) {
    jumpToChat(quote.dataset.target);
    return;
  }
  const article = event.target.closest?.('.chat-message');
  if (!article) return selectChat(undefined);
  const record = chatRecords.get(article.dataset.id);
  if (!record || record.deleted) return selectChat(undefined);
  if (String(window.getSelection?.() ?? '')) return;
  selectChat(selectedChat === record ? undefined : record);
}

ui['chat-messages'].addEventListener('click', handleChatLogClick);
// A long press opens the message menu, with the reactions, instead of selecting text.
onLongPress(ui['chat-messages'], target => {
  const record = chatRecords.get(target.closest('.chat-message')?.dataset.id);
  if (!record || record.deleted) return false;
  if (selectedChat !== record) selectChat(record);
  return true;
});
ui['chat-messages'].addEventListener('keydown', event => {
  if (event.key === 'Escape' && selectedChat) {
    const article = selectedChat.article;
    selectChat(undefined);
    article.focus();
    event.stopPropagation();
  } else if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('.chat-message')) {
    event.preventDefault();
    const record = chatRecords.get(event.target.dataset.id);
    if (record && !record.deleted) selectChat(selectedChat === record ? undefined : record);
  }
});
ui['chat-reply'].querySelector('button').addEventListener('click', () => {
  clearCompose();
  ui['chat-input'].focus();
});

// ---- Stickers: local IndexedDB library, picker, and chunked transfer over the data channel ----
// Stickers work on every device; the WhatsApp folder hint is only useful in phone browsers.
const phoneBrowser = !android && matchMedia('(pointer: coarse)').matches;
const stickerChunkBytes = 4500;
const stickerMaxChunks = 224;

function base64Bytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x2000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(binary);
}

const stickerUi = {
  settings: get('sticker-settings'), count: get('sticker-count'), status: get('sticker-status'),
  importButton: get('sticker-import'), importHint: get('sticker-import-hint'), add: get('sticker-add'), fileHint: get('sticker-file-hint'),
  file: get('sticker-file'), clear: get('sticker-clear'), toggle: get('sticker-toggle'),
  picker: get('sticker-picker'), grid: get('sticker-grid'), empty: get('sticker-empty'),
};
const nativeStickerImport = typeof globalThis.ChatLinguaAndroid?.importStickers === 'function';
const nativeStickerFiles = typeof globalThis.ChatLinguaAndroid?.pickStickerFiles === 'function';
let stickerBusy = false;
let pickerUrls = [];
const stickerTransfers = new Map();

function stickerCountText(count) {
  return count === 1 ? t('1 sticker') : t('{count} stickers', { count });
}

async function refreshStickerCount() {
  try {
    stickerUi.count.textContent = stickerCountText(await countStickers());
  } catch {
    stickerUi.count.textContent = '';
  }
}

function setStickerBusy(busy) {
  stickerBusy = busy;
  for (const button of [stickerUi.importButton, stickerUi.add, stickerUi.clear]) button.disabled = busy;
}

{
  stickerUi.settings.hidden = false;
  stickerUi.toggle.hidden = false;
  stickerUi.toggle.querySelector('.icon').innerHTML = icon('<circle cx="12" cy="12" r="9.5"/><path d="M8 14.5a5 5 0 0 0 8 0M9 9.5h.01M15 9.5h.01"/>');
  stickerUi.importButton.hidden = !nativeStickerImport;
  stickerUi.importHint.hidden = !nativeStickerImport;
  // Older Android apps can't pick files from the page at all.
  stickerUi.add.hidden = android && !nativeStickerFiles;
  stickerUi.fileHint.hidden = !phoneBrowser;
  // Phone browsers need a non-image type to open Files instead of Photos; desktops can filter to WebP.
  if (!phoneBrowser) stickerUi.file.accept = 'image/webp,.webp';
  refreshStickerCount();

  stickerUi.importButton.addEventListener('click', () => nativeStickerImportRun('folder'));
  async function nativeStickerImportRun(mode) {
    if (stickerBusy) return;
    setStickerBusy(true);
    stickerUi.status.textContent = t('Importing stickers…');
    let added = 0;
    try {
      const { count, error } = await androidStickerImport(async base64 => {
        try {
          if (await addSticker(base64Bytes(base64)) === 'added') added++;
        } catch {}
      }, mode);
      if (error === 'cancelled') stickerUi.status.textContent = t('Import cancelled.');
      else if (error === 'empty' || (!error && !count)) stickerUi.status.textContent = mode === 'files' ? t('No stickers found in those files.') : t('No stickers found in that folder.');
      else if (error) stickerUi.status.textContent = t('Could not import stickers.');
      else stickerUi.status.textContent = (added === 1 ? t('Added 1 sticker') : t('Added {count} stickers', { count: added }));
    } catch {
      stickerUi.status.textContent = t('Could not import stickers.');
    }
    setStickerBusy(false);
    refreshStickerCount();
  }
  // The Android WebView has no web file picker, so the app uses its own; browsers use the file input.
  stickerUi.add.addEventListener('click', () => nativeStickerFiles ? nativeStickerImportRun('files') : stickerUi.file.click());
  stickerUi.file.addEventListener('change', async () => {
    const files = [...stickerUi.file.files];
    stickerUi.file.value = '';
    if (!files.length || stickerBusy) return;
    setStickerBusy(true);
    stickerUi.status.textContent = t('Importing stickers…');
    let added = 0;
    let failed = false;
    try {
      for (const file of files) {
        if (file.size > stickerMaxBytes) continue;
        const result = await addSticker(new Uint8Array(await file.arrayBuffer()));
        if (result === 'added') added++;
        if (result === 'full') break;
      }
    } catch {
      failed = true;
    }
    stickerUi.status.textContent = failed ? t('Could not import stickers.') : (added === 1 ? t('Added 1 sticker') : t('Added {count} stickers', { count: added }));
    setStickerBusy(false);
    refreshStickerCount();
  });
  stickerUi.clear.addEventListener('click', async () => {
    if (stickerBusy || !window.confirm(t('Remove all stickers from this device?'))) return;
    try { await clearStickers(); } catch {}
    stickerUi.status.textContent = '';
    refreshStickerCount();
  });
}

function stickerPickerOpen() {
  return !stickerUi.picker.hidden;
}

function closeStickerPicker(focus) {
  stickerUi.picker.hidden = true;
  stickerUi.toggle.setAttribute('aria-expanded', 'false');
  stickerUi.grid.replaceChildren();
  for (const url of pickerUrls) URL.revokeObjectURL(url);
  pickerUrls = [];
  if (focus) stickerUi.toggle.focus();
}

async function openStickerPicker() {
  stickerUi.picker.hidden = false;
  stickerUi.toggle.setAttribute('aria-expanded', 'true');
  const shown = await showStickers({
    grid: stickerUi.grid, empty: stickerUi.empty, label: t('Sticker'), stillOpen: stickerPickerOpen,
    pick(sticker) {
      closeStickerPicker();
      sendSticker(sticker);
    },
  });
  if (!shown) return;
  pickerUrls = shown.urls;
  (shown.buttons[0] || get('sticker-open-settings')).focus();
}

stickerUi.toggle.addEventListener('click', () => {
  if (stickerPickerOpen()) closeStickerPicker(true);
  else openStickerPicker();
});
get('sticker-open-settings').addEventListener('click', () => {
  closeStickerPicker();
  openSettings(true);
});

function setStickerImage(record, blob) {
  if (record.deleted) return;
  record.blob = blob;
  record.url = URL.createObjectURL(blob);
  const image = document.createElement('img');
  image.className = 'chat-sticker';
  image.alt = t('Sticker');
  image.src = record.url;
  record.body.replaceChildren(image);
  const log = ui['chat-messages'];
  if (record.fromSelf || log.scrollHeight - log.scrollTop - log.clientHeight < 200) {
    image.addEventListener('load', () => { log.scrollTop = log.scrollHeight; }, { once: true });
  }
}

function releaseSticker(record) {
  if (record.url) URL.revokeObjectURL(record.url);
  record.url = undefined;
  record.blob = undefined;
  record.channel?.close();
  record.channel = undefined;
  const transfer = stickerTransfers.get(record.id);
  if (transfer) {
    clearTimeout(transfer.timer);
    stickerTransfers.delete(record.id);
  }
}

async function waitForDrain(channel) {
  channel.bufferedAmountLowThreshold = 256_000;
  while (channel.bufferedAmount > 1_000_000) {
    if (channel.readyState !== 'open') throw new Error('closed');
    await new Promise(resolve => {
      const done = () => {
        channel.removeEventListener('bufferedamountlow', done);
        channel.removeEventListener('close', done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 2000);
      channel.addEventListener('bufferedamountlow', done);
      channel.addEventListener('close', done);
    });
  }
}

async function sendSticker(sticker) {
  const channel = call?.channel;
  if (channel?.readyState !== 'open') return;
  const id = newChatId();
  const replyTo = compose?.mode === 'reply' && chatRecords.has(compose.id) ? compose.id : undefined;
  try {
    const bytes = new Uint8Array(await sticker.blob.arrayBuffer());
    if (!validWebp(bytes) || channel.readyState !== 'open') throw new Error('invalid');
    const header = { type: 'sticker', id, hash: sticker.hash, size: bytes.length };
    if (replyTo) header.replyTo = replyTo;
    channel.send(JSON.stringify(header));
    addChatMessage('', true, undefined, { id, replyTo, sticker: true });
    setStickerImage(chatRecords.get(id), sticker.blob);
    if (compose?.mode === 'reply') clearCompose();
    let count = 0;
    for (let offset = 0; offset < bytes.length; offset += stickerChunkBytes, count++) {
      await waitForDrain(channel);
      channel.send(JSON.stringify({ type: 'sticker-chunk', id, index: count, data: bytesBase64(bytes.subarray(offset, offset + stickerChunkBytes)) }));
    }
    channel.send(JSON.stringify({ type: 'sticker-end', id, count }));
  } catch {
    flashChatStatus(t('Sticker could not be sent.'));
  }
}

function failSticker(id) {
  const transfer = stickerTransfers.get(id);
  if (!transfer) return;
  stickerTransfers.delete(id);
  clearTimeout(transfer.timer);
  if (!transfer.record.deleted) transfer.record.body.textContent = t('Sticker could not be received.');
}

function handleStickerMessage(message) {
  const id = message.id;
  if (!validChatId(id)) return;
  if (message.type === 'sticker') {
    if (chatRecords.has(id) || stickerTransfers.has(id) || stickerTransfers.size >= 8) return;
    if (typeof message.hash !== 'string' || !/^[0-9a-f]{64}$/.test(message.hash)) return;
    if (!Number.isInteger(message.size) || message.size < 12 || message.size > stickerMaxBytes) return;
    addChatMessage('', false, undefined, { id, replyTo: validChatId(message.replyTo) ? message.replyTo : undefined, sticker: true });
    const record = chatRecords.get(id);
    const timer = setTimeout(() => failSticker(id), 30_000);
    stickerTransfers.set(id, { record, size: message.size, chunks: [], received: 0, timer });
    return;
  }
  const transfer = stickerTransfers.get(id);
  if (!transfer) return;
  try {
    if (message.type === 'sticker-chunk') {
      const { index, data } = message;
      if (!Number.isInteger(index) || index < 0 || index >= stickerMaxChunks || transfer.chunks[index]) throw new Error('bad chunk');
      if (typeof data !== 'string' || data.length > 6000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('bad data');
      const bytes = base64Bytes(data);
      transfer.received += bytes.length;
      if (transfer.received > transfer.size) throw new Error('too large');
      transfer.chunks[index] = bytes;
    } else if (message.type === 'sticker-end') {
      const { count } = message;
      if (!Number.isInteger(count) || count < 1 || count > stickerMaxChunks) throw new Error('bad count');
      const parts = Array.from({ length: count }, (_, i) => transfer.chunks[i]);
      if (parts.some(part => !part) || transfer.chunks.length !== count || transfer.received !== transfer.size) throw new Error('incomplete');
      const bytes = new Uint8Array(transfer.size);
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.length; }
      if (!validWebp(bytes)) throw new Error('not webp');
      stickerTransfers.delete(id);
      clearTimeout(transfer.timer);
      setStickerImage(transfer.record, new Blob([bytes], { type: 'image/webp' }));
    }
  } catch {
    failSticker(id);
  }
}

async function saveSticker(record) {
  selectChat(undefined);
  if (!record.blob) return flashChatStatus(t('Could not import stickers.'));
  try {
    const result = await addSticker(new Uint8Array(await record.blob.arrayBuffer()));
    if (result === 'full' || result === 'invalid') throw new Error(result);
    flashChatStatus(t('Sticker saved'));
    refreshStickerCount();
  } catch {
    flashChatStatus(t('Could not import stickers.'));
  }
}

async function forwardSticker(record) {
  selectChat(undefined);
  if (record.blob && navigator.canShare) {
    const file = new File([record.blob], 'sticker.webp', { type: 'image/webp' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
  }
  flashChatStatus(t('Could not forward this message.'));
}

// ---- Music and short videos: sent straight to the partner on their own data channel, so a large file
// doesn't hold up captions and chat ----
const mediaMaxBytes = 50_000_000;
const mediaChunkBytes = 16_384;
let mediaSending = false;

// Photos and GIFs travel the same way, but only in calls: saved chat has its own message kind for them.
const isPhoto = media => Object.hasOwn(photoTypes, media.format);
const chatMediaLabel = media => isPhoto(media) ? photoLabel(photoTypes[media.format], t) : mediaLabel(media);
const mediaMime = format => Object.hasOwn(mediaTypes, format) ? mediaTypes[format] : photoTypes[format];

function showPhoto(record, follow) {
  const image = document.createElement('img');
  image.className = 'chat-photo';
  image.alt = chatMediaLabel(record.media);
  image.tabIndex = 0;
  image.setAttribute('role', 'button');
  const open = () => record.blob && openPhotoViewer(record.blob, image.alt, t);
  image.addEventListener('click', open);
  image.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  });
  image.addEventListener('error', () => { if (record.url) mediaNote(record, t('This device can’t show this photo.')); });
  const log = ui['chat-messages'];
  if (follow) image.addEventListener('load', () => { log.scrollTop = log.scrollHeight; }, { once: true });
  image.src = record.url;
  record.body.replaceChildren(image);
}

function showMedia(record, blob) {
  if (record.deleted) return;
  const log = ui['chat-messages'];
  const follow = record.fromSelf || log.scrollHeight - log.scrollTop - log.clientHeight < 200;
  record.blob = blob;
  record.url = URL.createObjectURL(blob);
  if (isPhoto(record.media)) return showPhoto(record, follow);
  const name = document.createElement('span');
  name.className = 'chat-media-name';
  name.textContent = chatMediaLabel(record.media);
  const player = document.createElement(record.media.format === 'mp4' ? 'video' : 'audio');
  player.className = 'chat-media';
  player.controls = true;
  player.playsInline = true;
  player.preload = 'metadata';
  player.setAttribute('aria-label', record.media.name);
  player.addEventListener('play', () => {
    for (const other of log.querySelectorAll('.chat-media')) if (other !== player) other.pause();
  });
  player.addEventListener('error', () => { if (record.url) mediaNote(record, t('This device can’t play this file.')); });
  if (follow) player.addEventListener('loadedmetadata', () => { log.scrollTop = log.scrollHeight; }, { once: true });
  player.src = record.url;
  record.body.replaceChildren(name, player);
}

function mediaNote(record, text) {
  if (record.deleted) return;
  record.body.querySelector('.chat-media-status')?.remove();
  if (!text) return;
  const note = document.createElement('span');
  note.className = 'chat-media-status';
  note.textContent = text;
  record.body.append(note);
}

function mediaProgress(record, done) {
  const text = t(record.fromSelf ? 'Sending… {percent}%' : 'Receiving… {percent}%', { percent: Math.floor(done / record.media.size * 100) });
  if (record.progress === text) return;
  record.progress = text;
  mediaNote(record, text);
}

async function sendMedia(file, photo = false) {
  const session = call;
  if (session?.channel?.readyState !== 'open') return;
  if (photo ? !session.remotePhotos : !session.remoteMedia) {
    return flashChatStatus(t(photo ? 'Your partner needs the latest version of ChatLingua to receive photos.' : 'Your partner needs the latest version of ChatLingua to receive files.'));
  }
  if (mediaSending) return flashChatStatus(t('Wait for the current file to finish sending.'));
  if (!photo && file.size > mediaMaxBytes) return flashChatStatus(t('Files can be up to 50 MB.'));
  mediaSending = true;
  let record;
  try {
    let format, blob = file;
    if (photo) {
      // Made smaller first, and without where it was taken. A GIF is sent as it is.
      try {
        const prepared = await preparePhoto(file);
        blob = prepared.blob;
        format = prepared.mime === photoTypes.gif ? 'gif' : 'jpg';
      } catch (error) {
        return flashChatStatus(t(error.message));
      }
    } else format = await mediaFormat(file).catch(() => undefined);
    if (call !== session) return;
    if (!format) return flashChatStatus(t('Choose an MP3, M4A or MP4 file.'));
    const media = { format, name: photo ? 'photo.' + format : file.name.slice(0, 120) || format, size: blob.size };
    const id = newChatId();
    const replyTo = compose?.mode === 'reply' && chatRecords.has(compose.id) ? compose.id : undefined;
    const channel = session.peer.createDataChannel('media');
    addChatMessage(chatMediaLabel(media), true, undefined, { id, replyTo, media });
    record = chatRecords.get(id);
    record.channel = channel;
    showMedia(record, blob.slice(0, blob.size, mediaMime(format)));
    if (compose?.mode === 'reply') clearCompose();
    mediaProgress(record, 0);
    diag('media-send', format + ' bytes=' + file.size);
    const received = new Promise((resolve, reject) => {
      channel.onmessage = event => { if (event.data === 'done') resolve(); };
      channel.onclose = () => reject(new Error('closed'));
    });
    received.catch(() => {});
    if (channel.readyState !== 'open') {
      await Promise.race([new Promise(resolve => { channel.onopen = resolve; }), received]);
    }
    channel.send(JSON.stringify({ id, replyTo, ...media }));
    for (let start = 0; start < blob.size; start += 1_048_576) {
      const block = await blob.slice(start, start + 1_048_576).arrayBuffer();
      for (let offset = 0; offset < block.byteLength; offset += mediaChunkBytes) {
        await waitForDrain(channel);
        channel.send(block.slice(offset, offset + mediaChunkBytes));
        mediaProgress(record, Math.max(0, start + offset - channel.bufferedAmount));
      }
    }
    await received;
    channel.close();
    mediaNote(record, '');
    diag('media-sent');
  } catch (error) {
    diag('media-error', String(error.message).slice(0, 60));
    if (record) mediaNote(record, t('File could not be sent.'));
    record?.channel?.close();
  } finally {
    mediaSending = false;
  }
}

function receiveMedia(session, channel) {
  let record;
  let parts = [];
  let pending = 0;
  let received = 0;
  channel.binaryType = 'arraybuffer';
  channel.onclose = () => {
    if (record && received < record.media.size) mediaNote(record, t('File could not be received.'));
  };
  channel.onmessage = async event => {
    if (call !== session) return channel.close();
    if (!record) {
      let header;
      try { header = JSON.parse(event.data); } catch {}
      const { id, format, name, size, replyTo } = header || {};
      const photo = Object.hasOwn(photoTypes, format);
      if (!validChatId(id) || chatRecords.has(id) || !(photo || Object.hasOwn(mediaTypes, format)) || typeof name !== 'string'
        || !name || name.length > 120 || (photo && name !== 'photo.' + format) || !Number.isInteger(size) || size < 12
        || size > (photo ? photoMaxBytes : mediaMaxBytes)) return channel.close();
      const media = { format, name, size };
      addChatMessage(chatMediaLabel(media), false, undefined, { id, replyTo: validChatId(replyTo) ? replyTo : undefined, media });
      record = chatRecords.get(id);
      record.channel = channel;
      mediaProgress(record, 0);
      return;
    }
    if (!(event.data instanceof ArrayBuffer) || received + event.data.byteLength > record.media.size) return channel.close();
    parts.push(event.data);
    received += event.data.byteLength;
    pending += event.data.byteLength;
    if (pending > 4_000_000) {
      // Let the browser move what has arrived out of memory.
      parts = [new Blob(parts)];
      pending = 0;
    }
    if (received < record.media.size) return mediaProgress(record, received);
    const blob = new Blob(parts, { type: mediaMime(record.media.format) });
    parts = [];
    // A photo is only shown if it really is one.
    if (isPhoto(record.media) && !validPhoto(new Uint8Array(await blob.arrayBuffer()), blob.type)) {
      mediaNote(record, t('This device can’t show this photo.'));
      diag('media-invalid', record.media.format);
    } else {
      showMedia(record, blob);
      diag('media-received', record.media.format + ' bytes=' + received);
    }
    if (channel.readyState === 'open') channel.send('done');
  };
}

async function forwardMedia(record) {
  selectChat(undefined);
  if (!record.blob) return flashChatStatus(t('Could not forward this message.'));
  const file = new File([record.blob], record.media.name, { type: mediaMime(record.media.format) });
  try {
    if (!navigator.canShare({ files: [file] })) throw new Error('unsupported');
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error?.name !== 'AbortError') flashChatStatus(t('Could not forward this message.'));
  }
}

get('media-attach').querySelector('.icon').innerHTML = icon('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>');
get('media-attach').addEventListener('click', () => {
  // Older Android builds cannot open a file picker.
  if (android && typeof android.canPickFiles !== 'function') return flashChatStatus(t('Update the Android app to send music and videos.'));
  get('media-file').click();
});
get('media-file').addEventListener('change', event => {
  const [file] = event.currentTarget.files;
  event.currentTarget.value = '';
  if (file) sendMedia(file);
});
get('photo-attach').querySelector('.icon').innerHTML = icon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>');
get('photo-attach').addEventListener('click', () => {
  if (android && typeof android.canPickFiles !== 'function') return flashChatStatus(t('Update the Android app to send photos.'));
  get('photo-file').click();
});
get('photo-file').addEventListener('change', event => {
  const [file] = event.currentTarget.files;
  event.currentTarget.value = '';
  if (file) sendMedia(file, true);
});

function sendCaption(session, message) {
  if (session.channel?.readyState === 'open') session.channel.send(JSON.stringify(message));
}

let contactExchangeTimer;
function contactExchangeStatus(message, offer = false) {
  clearTimeout(contactExchangeTimer);
  if (message && !offer) contactExchangeTimer = setTimeout(() => contactExchangeStatus(''), 5000);
  get('contact-exchange').hidden = !message;
  get('contact-exchange-status').textContent = message;
  get('accept-contact').hidden = !offer;
  get('decline-contact').hidden = !offer;
}

async function saveCallContact(code) {
  await contactsRequest('/save', { code, label: t('Call partner · {code}', { code: code.slice(-4) }), keepLabel: true });
  if (call) call.partnerCode = code;
  await saveContactLanguages(code).catch(() => {});
  await refreshContacts();
}

const callContactCode = () => call?.contact?.code || call?.incoming?.code || call?.partnerCode;
function currentLanguages() {
  return { spoken: ui.spoken.value, source: ui.source.value, target: ui.target.value };
}
function saveContactLanguages(code) {
  const languages = currentLanguages();
  const saved = contactState?.contacts.find(contact => contact.code === code);
  if (saved) saved.languages = languages;
  return contactsRequest('/languages', { code, ...languages });
}
let languageSaveTimer;
function rememberContactLanguages() {
  const code = callContactCode();
  if (!code) return;
  clearTimeout(languageSaveTimer);
  languageSaveTimer = setTimeout(() => saveContactLanguages(code).catch(() => {}), 1000);
}
function applyContactLanguages(code) {
  const languages = contactState?.contacts.find(contact => contact.code === code)?.languages;
  if (!languages) return;
  for (const key of ['spoken', 'source', 'target']) {
    if (Object.hasOwn(languages, key) && [...ui[key].options].some(option => option.value === languages[key])) ui[key].value = languages[key];
  }
}

async function requestCallContact() {
  const session = call;
  if (!session || session.contactRequest || session.channel?.readyState !== 'open') return;
  const button = get('add-call-contact');
  button.disabled = true;
  try {
    const { code } = await contactsRequest('/profile', {});
    if (call !== session || session.channel?.readyState !== 'open') return;
    session.contactRequest = crypto.randomUUID();
    sendCaption(session, { type: 'contact-request', id: session.contactRequest, code });
    if (!session.contactOffer) contactExchangeStatus(t('Contact request sent. Waiting for your call partner.'));
  } catch (error) {
    if (call !== session) return;
    session.contactRequest = undefined;
    button.disabled = false;
    contactExchangeStatus(error.message || t('Could not send contact request.'), Boolean(session.contactOffer));
  }
}

async function acceptCallContact() {
  const session = call;
  const offer = session?.contactOffer;
  if (!offer) return;
  const button = get('accept-contact');
  button.disabled = true;
  try {
    const { code } = await contactsRequest('/profile', {});
    await saveCallContact(offer.code);
    if (call !== session) return;
    sendCaption(session, { type: 'contact-accept', id: offer.id, code });
    session.contactOffer = undefined;
    get('add-call-contact').disabled = true;
    contactExchangeStatus(t('Contact saved. Rename it in Contacts.'));
  } catch (error) {
    if (call === session) contactExchangeStatus(error.message || t('Could not save contact.'), true);
  } finally {
    button.disabled = false;
  }
}

function handleContactMessage(session, message) {
  if (get('contacts').hidden || typeof message.id !== 'string' || message.id.length > 64) return;
  if (message.type === 'contact-decline') {
    if (session.contactRequest !== message.id) return;
    session.contactRequest = undefined;
    get('add-call-contact').disabled = false;
    if (!session.contactOffer) contactExchangeStatus(t('Contact request declined.'));
    return;
  }
  if (typeof message.code !== 'string' || !/^[a-f0-9]{12}$/.test(message.code)) return;
  if (message.type === 'contact-request' && !session.contactOffer) {
    session.contactOffer = message;
    contactExchangeStatus(t('Your call partner wants to add you as a contact.'), true);
  }
  if (message.type === 'contact-accept' && session.contactRequest === message.id) {
    session.contactRequest = undefined;
    saveCallContact(message.code).then(() => {
      if (call !== session) return;
      session.contactOffer = undefined;
      contactExchangeStatus(t('Contact saved. Rename it in Contacts.'));
    }).catch(error => {
      if (call !== session) return;
      get('add-call-contact').disabled = false;
      contactExchangeStatus(error.message || t('Could not save contact.'));
    });
  }
}

function connectChannel(session, channel) {
  session.channel = channel;
  channel.onopen = () => {
    if (call !== session) return;
    updateChatAvailability();
    get('add-call-contact').disabled = false;
    // media: this version can receive files on a separate data channel.
    sendCaption(session, { type: 'language', locale: ui.spoken.value, media: 1, photos: 1, web: buildVersion, app: appVersion });
    if (companion) sendCaption(session, { type: 'companion', act: 'show' });
    diag('channel-open', `spoken=${ui.spoken.value} source=${ui.source.value} target=${ui.target.value}`);
  };
  channel.onclose = () => {
    if (call === session) {
      updateChatAvailability();
      get('add-call-contact').disabled = true;
    }
  };
  channel.onmessage = event => {
    if (call !== session || typeof event.data !== 'string' || event.data.length > 8192) return;
    try {
      const message = JSON.parse(event.data);
      if (typeof message?.type === 'string' && message.type.startsWith('contact-')) {
        handleContactMessage(session, message);
        return;
      }
      if (message?.type === 'sticker' || message?.type === 'sticker-chunk' || message?.type === 'sticker-end') {
        handleStickerMessage(message);
        return;
      }
      if (message?.type === 'chat') {
        if (typeof message.text === 'string' && message.text.length <= maxChatLength && message.text.trim()) {
          const locale = Object.hasOwn(languages, message.locale) ? message.locale : session.remoteLocale;
          addChatMessage(message.text.trim(), false, locale, {
            id: message.id,
            replyTo: validChatId(message.replyTo) ? message.replyTo : undefined,
          });
        }
        return;
      }
      if (message?.type === 'chat-edit') return handleChatEdit(session, message);
      if (message?.type === 'chat-delete') return handleChatDelete(message);
      if (message?.type === 'chat-reaction') return handleChatReaction(message);
      if (message?.type === 'companion') return handleCompanion(session, message);
      if (message?.type === 'diag-request') return answerDiagnosticsRequest(session);
      if (message.type === 'diag-code' && typeof message.code === 'string') {
        const code = message.code.replace(/[^\w-]/g, '').slice(0, 20);
        get('partner-diagnostics-status').textContent = code ? t('Partner’s diagnostics code: {code}', { code }) : t('Your partner could not send diagnostics.');
      }
      if (!message || !Object.hasOwn(languages, message.locale)) return;
      if (message.type === 'language') {
        if (message.media) session.remoteMedia = true;
        if (message.photos) session.remotePhotos = true;
        if (typeof message.web === 'string' && !session.remoteVersion) {
          session.remoteVersion = versionText(message.web, typeof message.app === 'string' ? message.app : '');
          showVersions();
        }
        session.remoteLocale = message.locale;
        if (!captionSession && ui.source.value !== message.locale) {
          ui.source.value = message.locale;
          rememberContactLanguages();
        }
      }
      if (message.type === 'caption' && typeof message.text === 'string') {
        diag('caption-in', `${message.locale} chars=${message.text.trim().length} captionsOn=${Boolean(captionSession)}`);
        showCaption(message);
      }
      if (message.type === 'language') diag('partner-language', message.locale);
    } catch {
      // Ignore messages outside the call data protocol.
    }
  };
}

async function applySignal(session, { type, payload }) {
  const peer = session.peer;
  if (type === 'candidate') {
    if (peer.remoteDescription) await peer.addIceCandidate(payload);
    else session.candidates.push(payload);
  }
  if (type === 'offer' || type === 'answer') {
    diag('call', 'received ' + type);
    if (peer.remoteDescription?.type === payload.type && peer.remoteDescription.sdp === payload.sdp) return;
    await peer.setRemoteDescription(payload);
    for (const candidate of session.candidates.splice(0)) await peer.addIceCandidate(candidate);
    if (type === 'offer') {
      await peer.setLocalDescription(await peer.createAnswer());
      await signal(session, 'answer', () => description(peer));
    }
  }
  if (type === 'media') {
    session.remoteCamera = payload?.camera !== false;
    // Older apps send only the camera; treat a missing mic or captions field as unmuted and captions off.
    session.remoteMic = payload?.mic !== false;
    session.remoteCaptions = payload?.captions === true;
    showRemote(session);
  }
}

// An established call lost its connection, for example when a phone changed networks. Keep trying for
// a minute; the host sends a fresh offer every 10 seconds and the guest answers it.
function reconnect(session) {
  status(t('Reconnecting'));
  if (session.reconnectUntil) return;
  session.reconnectUntil = Date.now() + 60_000;
  const attempt = async () => {
    if (call !== session || session.peer.connectionState === 'connected') return;
    if (Date.now() >= session.reconnectUntil) return leave(t('The call connection was interrupted.'), 'error');
    session.reconnectTimer = setTimeout(attempt, 10_000);
    if (session.role !== 'host') return;
    diag('reconnect');
    try {
      await session.peer.setLocalDescription(await session.peer.createOffer({ iceRestart: true }));
      await signal(session, 'offer', () => description(session.peer));
    } catch (error) {
      diag('reconnect-error', String(error.message).slice(0, 60));
    }
  };
  // A brief drop often recovers by itself.
  session.reconnectTimer = setTimeout(attempt, 2000);
}

async function poll(session) {
  if (call !== session) return;
  try {
    const result = await request('/' + session.id + '/signals?after=' + session.cursor, { token: session.token });
    if (call !== session) return;
    if (!result.paired && session.contact && Date.now() >= session.checkRingAt) {
      session.checkRingAt = Date.now() + 3000;
      const ring = await contactsRequest('/status', { room: session.id });
      if (call !== session) return;
      if (ring.state === 'declined') return leave(t('Call declined'));
      if (ring.state === 'expired') return leave(t('No answer'));
    }
    if (result.paired && !session.paired) {
      session.paired = true;
      diag('call', 'both here');
      session.hurryUntil = Date.now() + 15_000;
      showInviteQr(false);
      status(t('Connecting'));
      ui['stage-title'].textContent = t('Connecting…');
      ui['stage-description'].textContent = t('Establishing the video call.');
      if (session.role === 'host') {
        connectChannel(session, session.peer.createDataChannel('captions'));
        await session.peer.setLocalDescription(await session.peer.createOffer());
        await signal(session, 'offer', () => description(session.peer));
      }
      signal(session, 'media', mediaState(session)).catch(() => {});
    }
    for (const message of result.messages) {
      if (call !== session) return;
      try {
        await applySignal(session, message.data);
      } catch (error) {
        // A late answer or candidate from an earlier reconnect attempt must not end the call.
        if (!session.wasConnected) throw error;
        diag('signal-error', String(error.message).slice(0, 60));
      }
      session.cursor = message.sequence;
    }
    session.signalFailureAt = undefined;
  } catch (error) {
    if (call !== session) return;
    // The server forgets a room when one phone stops checking in, but the call itself may still be fine.
    // When the other person hangs up, the data channel closes as well.
    const stillTalking = session.peer.connectionState === 'connected' && session.channel?.readyState === 'open';
    if (error.status === 410 && stillTalking) {
      if (!session.roomGone) diag('room-gone');
      session.roomGone = true;
    } else if (error.status === 410 || error.status === 403) return leave(t('Call ended'));
    else if (!retryableSignal(error)) return leave(t('The call connection was interrupted.'), 'error');
    session.signalFailureAt ??= Date.now();
    if (session.peer.connectionState !== 'connected' && Date.now() - session.signalFailureAt >= 20_000) {
      return leave(t('The call server could not reconnect.'), 'error');
    }
  }
  // Connecting takes a few messages back and forth, so check more often until it is done.
  const hurry = !session.wasConnected && Date.now() < session.hurryUntil;
  if (call === session) session.pollTimer = setTimeout(() => poll(session), hurry ? 250 : 950);
}

function leave(message, state = 'idle') {
  const session = call;
  if (!session) return;
  diag('leave', String(message).slice(0, 60));
  call = undefined;
  setInCall(false);
  clearTimeout(session.pollTimer);
  clearTimeout(session.reconnectTimer);
  closeTranslator(session);
  session.pendingChat.clear();
  stopCaptions();
  session.peer?.close();
  session.stream.getTracks().forEach(track => track.stop());
  session.camera?.stop();
  session.pipeline?.stop();
  session.pipeline = null;
  faceRequest++;
  setFaceBusy(false);
  stopCompanion();
  setSnow(false);
  openEffects(false);
  request('/' + session.id + '/leave', { token: session.token, method: 'POST', keepalive: true }).catch(() => {});
  ui.local.srcObject = ui.remote.srcObject = null;
  ui.remote.muted = false;
  showRemoteBadges();
  setSwapped(false);
  android?.callEnded?.();
  if (androidFullscreen.on) { androidFullscreen.on = false; updateFullscreen(); }
  document.body.classList.remove('android-pip');
  ui.speaker.setAttribute('aria-pressed', 'true');
  ui.self.hidden = true;
  layoutPip();
  ui.history.replaceChildren();
  resetChatState();
  ui['chat-messages'].replaceChildren();
  ui['chat-input'].value = '';
  setUnread(0);
  ui['chat-previews'].replaceChildren();
  openChat(false);
  updateChatAvailability();
  inviteId = null;
  if (invited) history.replaceState(null, '', location.pathname);
  activateControls(false);
  get('interface-language').disabled = false;
  contactExchangeStatus('');
  lobby();
  status(message, state);
  if (contactState) {
    renderContacts(contactState);
    refreshContacts();
  }
}

async function start({ contact, incoming } = {}) {
  if (call || ui.start.disabled) return;
  conversations?.close();
  closeProfile();
  closeMyPicture();
  closeAddShared();
  ui.start.disabled = true;
  get('interface-language').disabled = true;
  if (contactState) renderContacts(contactState);
  diag('call', contact ? 'calling' : incoming ? 'answering' : inviteId ? 'joining' : 'new room');
  if (contact || incoming) showConnecting(contact);
  status(t('Requesting camera and microphone'));
  let stream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('Camera and microphone require HTTPS or localhost.'));
    stream = await navigator.mediaDevices.getUserMedia({ ...mediaConstraints('video'), ...mediaConstraints('audio') });
    diag('call', 'camera ready');
    refreshDevices();
    const info = incoming
      ? await contactsRequest('/accept', { room: incoming.room })
      : await request(!contact && inviteId ? '/' + encodeURIComponent(inviteId) + '/join' : '', { method: 'POST' });
    const session = { ...info, stream, candidates: [], cursor: 0, outbound: Promise.resolve(), pendingChat: new Map(), remoteCamera: true };
    diag('call', 'room ready');
    session.contact = contact;
    session.incoming = incoming;
    applyContactLanguages(contact?.code || incoming?.code);
    session.checkRingAt = 0;
    session.camera = stream.getVideoTracks()[0];
    call = session;
    setInCall(true);
    if (contact) await contactsRequest('/ring', { code: contact.code, room: session.id, hostToken: session.token });
    const peer = session.peer = new RTCPeerConnection({
      iceServers: info.iceServers,
      // One connection for sound, video and chat instead of three, and look for addresses before the other side is there.
      bundlePolicy: 'max-bundle', iceCandidatePoolSize: 1,
    });
    if (filterPref.id !== 'none' && session.camera) {
      try {
        session.pipeline = makePipeline(session.camera);
        session.stream = new MediaStream([...stream.getAudioTracks(), session.pipeline.track]);
        diag('video-filter', filterPref.id + ' ' + session.pipeline.mode);
      } catch (error) {
        session.pipeline?.stop();
        session.pipeline = null;
        diag('video-filter-error', error.message);
      }
    }
    for (const track of session.stream.getTracks()) peer.addTrack(track, session.stream);
    if (facePref.id !== 'none') applyEffects();
    peer.ontrack = event => { ui.remote.srcObject = event.streams[0]; };
    peer.ondatachannel = ({ channel }) => channel.label === 'media' ? receiveMedia(session, channel) : connectChannel(session, channel);
    peer.onicecandidate = event => {
      if (event.candidate && call === session) signal(session, 'candidate', event.candidate.toJSON()).catch(() => {});
    };
    peer.onconnectionstatechange = () => {
      if (call !== session) return;
      diag('connection', peer.connectionState);
      if (['disconnected', 'failed'].includes(peer.connectionState)) {
        if (session.wasConnected) return reconnect(session);
        if (peer.connectionState === 'failed') return leave(t('Could not connect the video call.'), 'error');
        status(t('Reconnecting'));
      }
      if (peer.connectionState === 'connected') {
        logRoute(peer);
        // Keeps the call running (and offers picture-in-picture) when the Android app goes to the background.
        if (!session.wasConnected) android?.callStarted?.();
        session.wasConnected = true;
        clearTimeout(session.reconnectTimer);
        session.reconnectUntil = undefined;
        status(t('In call'), 'live');
        showRemote(session);
      }
    };
    ui.local.srcObject = session.stream;
    updateMirror();
    updateEffectsUi();
    if (deviceSelects.output.value || webSinks) applyOutput(deviceSelects.output.value).catch(() => {});
    ui.self.hidden = false;
    layoutPip();
    ui.start.hidden = true;
    get('join-link').hidden = true;
    ui.mic.setAttribute('aria-pressed', 'true');
    ui.camera.setAttribute('aria-pressed', 'true');
    ui.remote.muted = false;
    ui.speaker.setAttribute('aria-pressed', 'true');
    activateControls(true);
    ui['stage-title'].textContent = contact ? t('Calling {name}', { name: contact.label }) : info.role === 'host' ? t('Waiting for someone to join') : t('Connecting…');
    ui['stage-description'].textContent = contact ? t('Waiting for your contact to accept.') : info.role === 'host' ? t('Copy the invite link and send it to your call partner.') : t('Establishing the video call.');
    status(contact ? t('Ringing') : info.role === 'host' ? t('Waiting for guest') : t('Connecting'));
    poll(session);
  } catch (error) {
    const message = error.name === 'NotAllowedError' ? t('Allow camera and microphone access to continue.')
      : error.name === 'NotFoundError' ? t('A camera and microphone are required.') : error.message;
    if (call) leave(message, 'error');
    else {
      stream?.getTracks().forEach(track => track.stop());
      if (contact || incoming) {
        setInCall(false);
        lobby();
      }
      if (error.status === 410 || error.status === 404) {
        inviteId = null;
        history.replaceState(null, '', location.pathname);
        lobby();
      }
      status(message, 'error');
    }
  } finally {
    ui.start.disabled = false;
    get('interface-language').disabled = Boolean(call);
    if (contactState) renderContacts(contactState);
  }
}

function captionStatus(message) {
  // Keep status wording but drop recognized words (after a colon) from the log.
  diag('status', String(message).replace(/:.*$/s, ': …'));
  ui['caption-status'].textContent = message;
}

function stopCaptions(message = t('Turn on captions during the call.')) {
  const current = captionSession;
  stopSpeaking();
  captionSession = undefined;
  updateMicHint();
  if (current?.recognition?.destroy) current.recognition.destroy();
  else current?.recognition?.abort();
  for (const select of [ui.spoken, ui.source, ui.target]) select.disabled = false;
  ui.captions.setAttribute('aria-pressed', 'false');
  ui.overlay.hidden = true;
  sendMediaState(current?.call);
  clearTimeout(overlayTimer);
  captionStatus(message);
}

// ---- Spoken translations: the device's own voice reads translated captions aloud ----
const voice = {
  // The Android app speaks through Android's own voice. Its WebView's speechSynthesis exists but never speaks, so never use it there.
  synth: androidVoice || (android ? undefined : globalThis.speechSynthesis),
  pending: 0,
  quietUntil: 0,
  enabled: () => get('speak-captions').checked,
};
let voices = [];
function loadVoices() { voices = voice.synth?.getVoices() || []; }
if (voice.synth) {
  get('voice-settings').hidden = false;
  loadVoices();
  voice.synth.addEventListener?.('voiceschanged', loadVoices);
  try {
    get('speak-captions').checked = localStorage.getItem('chatlingua-speak') === '1';
    const duck = localStorage.getItem('chatlingua-speak-duck');
    if (duck !== null && [...get('speak-duck').options].some(o => o.value === duck)) get('speak-duck').value = duck;
  } catch {}
  get('speak-captions').addEventListener('change', event => {
    try { localStorage.setItem('chatlingua-speak', event.target.checked ? '1' : '0'); } catch {}
    if (!event.target.checked) stopSpeaking();
  });
  get('speak-duck').addEventListener('change', event => {
    try { localStorage.setItem('chatlingua-speak-duck', event.target.value); } catch {}
  });
}

function bestVoice(locale) {
  const lang = locale.split('-')[0];
  const matches = voices.filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang));
  const exact = matches.filter(v => v.lang.replace('_', '-').toLowerCase() === locale.toLowerCase());
  const pool = exact.length ? exact : matches;
  // Prefer the nicer neural/network voices when the device has them.
  return pool.find(v => /natural|neural|google|premium|enhanced/i.test(v.name)) || pool.find(v => v.localService) || pool[0];
}

function setPartnerVolume(level) {
  ui.remote.volume = Math.max(0, Math.min(1, level));
}

function stopSpeaking() {
  voice.synth?.cancel();
  voice.pending = 0;
  setPartnerVolume(1);
}

function speakCaption(text, locale) {
  if (!voice.synth || !voice.enabled() || !text.trim()) return diag('speak-skipped', `engine=${Boolean(voice.synth)} on=${voice.enabled()}`);
  diag('speak', locale);
  // Falling behind: drop what's queued and read the newest phrase.
  if (voice.pending >= 2) { voice.synth.cancel(); voice.pending = 0; setPartnerVolume(1); }
  const utterance = androidVoice ? { text } : new SpeechSynthesisUtterance(text);
  utterance.lang = locale;
  const chosen = bestVoice(locale);
  if (chosen) utterance.voice = chosen;
  utterance.rate = 1.05;
  voice.pending++;
  utterance.onstart = () => { diag('speak-start'); setPartnerVolume(Number(get('speak-duck').value)); };
  let finished = false;
  // If the device never reports the end of speech, give up after a generous time so captions and volume recover.
  const deadline = setTimeout(() => done(), 4000 + text.length * 100);
  const done = () => {
    if (finished) return;
    finished = true;
    diag('speak-done');
    clearTimeout(deadline);
    voice.pending = Math.max(0, voice.pending - 1);
    // Keep ignoring your own microphone briefly so the tail of the voice isn't captioned.
    voice.quietUntil = Date.now() + 700;
    if (!voice.pending) setPartnerVolume(1);
  };
  utterance.onend = done;
  utterance.onerror = done;
  voice.synth.speak(utterance);
}

// True while the device is talking, so your captions don't transcribe the generated voice.
function voiceIsSpeaking() {
  return Boolean(voice.synth && voice.enabled() && (voice.pending > 0 || Date.now() < voice.quietUntil));
}

function showCaption({ text, locale }) {
  const current = captionSession;
  if (!current || !text.trim()) return;
  current.queue = current.queue.then(async () => {
    if (captionSession !== current) return;
    let display = text;
    let label = languages[locale];
    let displayLocale = locale;
    const model = current.call.translation;
    diag('caption-translate', `from=${locale} source=${current.source} target=${current.target} model=${model ? model.source + '>' + model.target + (model.translator ? (model.translator.online ? ' online' : ' ready') : ' not-ready') : 'none'}`);
    if (locale === current.source && model?.source === languageCode(locale) && model.target === languageCode(current.target) && model.translator) {
      try {
        display = await model.translator.translate(text);
        label = languages[current.target];
        displayLocale = current.target;
      } catch {
        label = t('{sender} · {language}', { sender: label, language: t('Original') });
        if (!current.speechFailed) captionStatus(t('Translation failed for this phrase. Showing the original caption.'));
      }
    } else if (locale.split('-')[0] !== current.target.split('-')[0]) {
      if (locale !== current.source && !current.speechFailed) captionStatus(t('The speaker’s language changed. Turn captions off, update “They speak”, and turn captions back on.'));
      label = t('{sender} · {language}', { sender: label, language: t('Original') });
    }
    if (captionSession !== current) return;
    const entry = document.createElement('article');
    const language = document.createElement('small');
    language.textContent = label;
    entry.append(language, document.createTextNode(display));
    ui.history.append(entry);
    if (ui.history.childElementCount > 60) ui.history.firstElementChild.remove();
    ui.history.scrollTop = ui.history.scrollHeight;
    ui.overlay.textContent = display;
    ui.overlay.hidden = false;
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => { ui.overlay.hidden = true; }, 6500);
    diag('caption-shown', displayLocale === locale ? 'original' : 'translated ' + displayLocale);
    // Only speak real translations; if it wasn't translated, the listener already heard the original voice.
    if (displayLocale !== locale) speakCaption(display, displayLocale);
  }).catch(() => {
    if (captionSession === current) captionStatus(t('A caption could not be translated. Listening for the next phrase.'));
  });
}

function listen(current) {
  if (!current.recognition || current.speechFailed || current.listening || !current.call.stream.getAudioTracks()[0].enabled) {
    return diag('listen-skipped', `recognition=${Boolean(current.recognition)} failed=${Boolean(current.speechFailed)} listening=${Boolean(current.listening)} mic=${current.call.stream.getAudioTracks()[0]?.enabled}`);
  }
  diag('listen');
  try {
    if (current.localSpeech) current.recognition.start(current.call.stream.getAudioTracks()[0]);
    else current.recognition.start();
    current.listening = true;
    current.listenStarted = Date.now();
  } catch {
    current.listening = false;
    if (!speechHiccup(current, 'could not start')) speechUnavailable(current, t('could not start'));
    else setTimeout(() => { if (captionSession === current) listen(current); }, current.retryDelay || 1000);
  }
}

// Errors that retrying cannot fix: no permission or no language support (Android codes 9, 12, 13).
const permanentSpeechErrors = new Set(['not-allowed', 'service-not-allowed', 'language-not-supported', 'service unavailable', '9', '12', '13']);
const maxSpeechRetries = 8;

// Treats a recognizer error as temporary: schedules the next restart with backoff.
// Returns false when it has failed too many times in a row and should give up.
function speechHiccup(current, error) {
  current.speechErrors = (current.speechErrors || 0) + 1;
  if (current.speechErrors > maxSpeechRetries) return false;
  current.retryDelay = Math.min(500 * 2 ** (current.speechErrors - 1), 8000);
  diag('recognition-retry', `${error} attempt=${current.speechErrors} delay=${current.retryDelay}`);
  if (current.speechErrors >= 2) captionStatus(t('Speech recognition paused for a moment. Reconnecting.'));
  return true;
}

function speechRecovered(current) {
  current.speechErrors = 0;
  current.heardSound = false;
  current.quietChecks = 0;
  current.lastHeard = Date.now();
}

// Android ends a recognition session after 5 minutes, even mid-sentence, so start a new one early.
const sessionExpiring = current => Date.now() - current.listenStarted > 200_000;

// Restarts Android's recognizer when it has gone silent or is about to expire. Called every 5 seconds.
function restartIfStalled(current, peak) {
  if (!current.listening) {
    current.heardSound = false;
    current.quietChecks = 0;
    return;
  }
  current.lastHeard ||= Date.now();
  current.quietChecks = peak < 0.03 ? (current.quietChecks || 0) + 1 : 0;
  if (peak > 0.05 && !voiceIsSpeaking()) current.heardSound = true;
  const reason = speechRestart({
    heardSound: current.heardSound, quietChecks: current.quietChecks,
    sinceText: Date.now() - current.lastHeard, expiring: sessionExpiring(current),
  });
  if (!reason) return;
  diag('recognition-' + reason);
  current.heardSound = false;
  current.quietChecks = 0;
  current.lastHeard = Date.now();
  current.recognition.abort();
}

function speechUnavailable(current, reason) {
  current.speechFailed = true;
  const retry = android ? t('Turn captions off and back on to retry.') : t('Open the call in Google Chrome and turn captions on to retry.');
  captionStatus(t('Your speech could not be transcribed ({reason}). Incoming captions are still on.', { reason: t(reason) }) + ' ' + retry);
}

async function prepareLocalSpeech(Recognition, locale) {
  if (!Recognition?.available || !Recognition.install || !('processLocally' in Recognition.prototype)) return false;
  const options = { langs: [locale], processLocally: true, quality: 'conversation' };
  try {
    const availability = await Recognition.available(options);
    if (availability === 'available') return true;
    if (availability === 'unavailable') return false;
    return await Recognition.install(options);
  } catch {
    return false;
  }
}

async function prepareTranslation(current, source, target) {
  if (source === target) return;
  const translator = await getTranslator(current.call, source, target);
  current.translationUnavailable = !translator;
}

async function toggleCaptions() {
  if (!call) return;
  if (captionSession) return stopCaptions(t('Captions are off.'));
  const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  const current = {
    call, spoken: ui.spoken.value, source: ui.source.value, target: ui.target.value,
    queue: Promise.resolve(),
  };
  captionSession = current;
  diag('captions-on', `spoken=${current.spoken} source=${current.source} target=${current.target} android=${Boolean(android)} speak=${get('speak-captions').checked} channel=${call.channel?.readyState}`);
  for (const select of [ui.spoken, ui.source, ui.target]) select.disabled = true;
  ui.captions.setAttribute('aria-pressed', 'true');
  sendMediaState(call);
  const sourceLanguage = current.source.split('-')[0];
  const targetLanguage = current.target.split('-')[0];
  try {
    captionStatus(t('Preparing captions. This may download language packs.'));
    current.translationReady = prepareTranslation(current, sourceLanguage, targetLanguage);
    const onText = text => {
      diag('heard', `chars=${text.trim().length}`);
      speechRecovered(current);
      // A phrase just finished, so this is the safest moment to renew an Android session near its limit.
      if (android && current.listening && sessionExpiring(current)) {
        diag('recognition-renewed', 'after-phrase');
        current.recognition.abort();
      }
      if (captionSession !== current) return diag('drop', 'captions-session-changed');
      if (!current.call.stream.getAudioTracks()[0].enabled) return diag('drop', 'mic-muted');
      if (!text.trim()) return diag('drop', 'empty');
      if (voiceIsSpeaking()) return diag('drop', 'voice-speaking');
      if (current.call.channel?.readyState !== 'open') {
        diag('drop', 'channel-' + current.call.channel?.readyState);
        return captionStatus(t('Your microphone is transcribing. Waiting for the call connection to send captions.'));
      }
      diag('caption-out', `${current.spoken} chars=${text.trim().length}`);
      sendCaption(current.call, { type: 'caption', locale: current.spoken, text: text.slice(0, 600) });
      current.sentCaption = true;
      captionStatus(t('Your speech was sent as a caption. Waiting for your partner’s next phrase.'));
    };
    const onError = error => {
      diag('recognition-error', error);
      if (captionSession !== current || ['no-speech', 'aborted'].includes(error)) return;
      if (permanentSpeechErrors.has(String(error)) || !speechHiccup(current, error)) speechUnavailable(current, error);
    };
    const onEnd = () => {
      diag('recognition-end', current.recognition?.stats?.() || '');
      current.listening = false;
      const delay = current.retryDelay || 300;
      current.retryDelay = 0;
      if (captionSession === current) setTimeout(() => {
        if (captionSession === current) listen(current);
      }, delay);
    };
    if (android) {
      current.recognition = androidRecognition(current.call.stream, current.spoken, {
        onready() {
          diag('recognition-ready');
          if (captionSession === current && !current.sentCaption) {
            captionStatus(t('Android speech recognition is ready. Speak a short phrase, then pause.'));
          }
        },
        onresult: onText, onerror: onError, onend: onEnd,
      });
      // Every 5 seconds, note whether microphone audio is reaching the recognizer.
      const micTimer = setInterval(() => {
        if (captionSession !== current) return clearInterval(micTimer);
        diag('mic', current.recognition.stats());
        restartIfStalled(current, current.recognition.lastPeak);
      }, 5000);
    } else if (Recognition) {
      const recognition = current.recognition = new Recognition();
      current.localSpeech = await prepareLocalSpeech(Recognition, current.spoken);
      if (captionSession !== current) return;
      if (current.localSpeech) recognition.processLocally = true;
      updateMicHint();
      recognition.lang = current.spoken;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onaudiostart = () => {
        if (captionSession === current && !current.sentCaption) captionStatus(t('Microphone active. Speak a short phrase, then pause.'));
      };
      recognition.onspeechstart = () => {
        if (captionSession === current && !current.sentCaption) captionStatus(t('Speech detected. Waiting for a complete phrase.'));
      };
      recognition.onresult = event => {
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          if (result.isFinal) onText(result[0].transcript);
          else if (captionSession === current && result[0].transcript.trim()) {
            captionStatus(t('Speech recognized: {text}', { text: result[0].transcript.slice(0, 100) }));
          }
        }
      };
      recognition.onerror = event => onError(event.error);
      recognition.onend = onEnd;
    }
    if (!current.recognition) speechUnavailable(current, t('unsupported browser'));
    else {
      captionStatus(android ? t('Starting Android speech recognition…') : t('Starting speech recognition…'));
      current.translationReady.then(() => {
        if (captionSession === current && !current.speechFailed && current.translationUnavailable) {
          if (!current.sentCaption) captionStatus(t('Translation is unavailable. Incoming captions will show the original language.'));
        }
      });
    }
    sendCaption(current.call, { type: 'language', locale: current.spoken });
    listen(current);
  } catch (error) {
    if (captionSession === current) speechUnavailable(current, error.message || t('setup failed'));
  }
}

// Uploads this device's diagnostics (never speech or chat text) and returns the short code.
async function uploadDiagnostics() {
  const report = {
    sent: new Date().toISOString(),
    app: android ? 'android-app' : 'browser',
    bridge: android ? Object.keys(globalThis.ChatLinguaAndroid || {}).filter(key => typeof globalThis.ChatLinguaAndroid[key] === 'function').join(',') : '',
    userAgent: navigator.userAgent,
    interface: interfaceLocale,
    languages: { spoken: ui.spoken.value, source: ui.source.value, target: ui.target.value },
    inCall: Boolean(call), captionsOn: Boolean(captionSession), channel: call?.channel?.readyState || 'none',
    speak: get('speak-captions').checked,
    version: versionText(buildVersion, appVersion), partnerVersion: call?.remoteVersion || '',
    log: diagLog,
    gpuTest: gpuTestResult(),
  };
  const response = await fetch('/api/diagnostics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) });
  if (!response.ok) throw new Error();
  const { code } = await response.json();
  return code;
}

// Asks the partner's device to send its diagnostics; their code appears here.
get('partner-diagnostics').addEventListener('click', () => {
  if (call?.channel?.readyState !== 'open') return;
  const status = get('partner-diagnostics-status');
  status.textContent = t('Waiting for your partner…');
  // Older versions don't answer.
  setTimeout(() => {
    if (status.textContent === t('Waiting for your partner…')) status.textContent = t('No answer. Your partner may need the latest version of ChatLingua.');
  }, 30000);
  sendCaption(call, { type: 'diag-request' });
});

async function answerDiagnosticsRequest(session) {
  if (session.diagSending) return;
  session.diagSending = true;
  diag('partner-requested-diagnostics');
  let code = '';
  try { code = await uploadDiagnostics(); } catch {}
  session.diagSending = false;
  if (call === session) sendCaption(session, { type: 'diag-code', code });
  get('diagnostics-status').textContent = code ? t('Your partner asked for diagnostics. Sent code: {code}', { code }) : '';
}

get('send-diagnostics').addEventListener('click', async event => {
  const button = event.currentTarget;
  const status = get('diagnostics-status');
  button.disabled = true;
  status.textContent = t('Sending…');
  try {
    const code = await uploadDiagnostics();
    status.textContent = t('Sent. Tell the developer this code: {code}', { code });
  } catch {
    status.textContent = t('Could not send diagnostics. Try again.');
  }
  button.disabled = false;
});

ui['chat-toggle'].addEventListener('click', () => openChat(ui['chat-panel'].hidden));
ui['chat-close'].addEventListener('click', () => openChat(false, true));

// Phones: swipe the open chat to the right to put it aside, swipe left on the video to bring it back.
{
  const phone = matchMedia('(max-width: 760px) and (pointer: coarse)');
  const panel = ui['chat-panel'];
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The chat is a drawer: it tracks the finger 1:1 in both directions, then settles open or shut by distance and speed.
  const width = () => panel.offsetWidth || innerWidth;
  const slide = (x, ms = 0) => {
    panel.style.transition = ms && !reduced() ? `transform ${ms}ms cubic-bezier(.22, .9, .3, 1)` : 'none';
    panel.style.transform = x ? `translateX(${x}px)` : '';
  };
  const settle = (open, velocity = 0) => {
    const from = new DOMMatrix(getComputedStyle(panel).transform).m41;
    const to = open ? 0 : width();
    // Faster flicks finish faster, like a native drawer.
    const ms = Math.round(Math.min(320, Math.max(140, Math.abs(to - from) / Math.max(.6, Math.abs(velocity)))));
    slide(to, ms);
    pull.hidden = true;
    if (open) return;
    setTimeout(() => {
      openChat(false);
      slide(0);
      pull.hidden = !(call && phone.matches);
    }, reduced() ? 0 : ms);
  };

  // Grab tab on the right edge while the chat is aside: drag it (or tap it) to pull the chat back.
  const pull = document.createElement('button');
  pull.type = 'button';
  pull.className = 'chat-pull';
  pull.hidden = true;
  pull.setAttribute('aria-label', t('Show chat'));
  pull.addEventListener('click', () => { if (!swipe) { openChat(true, false, false); slide(width()); requestAnimationFrame(() => settle(true)); } });
  panel.parentElement.append(pull);
  new MutationObserver(() => { if (!swipe) pull.hidden = !(call && phone.matches && panel.hidden && document.body.classList.contains('in-call')); })
    .observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(() => { pull.hidden = !(call && phone.matches && panel.hidden && document.body.classList.contains('in-call')); })
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });

  let swipe;
  const start = (event, mode) => {
    if (event.pointerType !== 'touch' || !phone.matches || !call || swipe) return;
    swipe = { id: event.pointerId, mode, x: event.clientX, y: event.clientY, dx: 0, locked: false, samples: [[event.timeStamp, event.clientX]] };
  };
  panel.addEventListener('pointerdown', event => {
    // Leave the text box, buttons and sticker grid alone so typing and tapping still work.
    if (event.target.closest('input, textarea, button, .sticker-picker, .chat-actions, .chat-media, .chat-photo')) return;
    start(event, 'hide');
  });
  pull.addEventListener('pointerdown', event => start(event, 'show'));
  ui.remote.closest('.stage').addEventListener('pointerdown', event => {
    if (!panel.hidden || event.target.closest('.pip, .pip-handle, .chat-preview, button')) return;
    start(event, 'show');
  });
  document.addEventListener('pointermove', event => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Mostly vertical movement is scrolling, not a swipe; so is a swipe the wrong way.
      if (Math.abs(dx) < Math.abs(dy) * 1.2 || (swipe.mode === 'hide' ? dx < 0 : dx > 0)) { swipe = undefined; return; }
      swipe.locked = true;
      if (swipe.mode === 'show') { openChat(true, false, false); pull.hidden = true; }
    }
    event.preventDefault();
    swipe.dx = dx;
    swipe.samples.push([event.timeStamp, event.clientX]);
    if (swipe.samples.length > 5) swipe.samples.shift();
    const w = width();
    slide(swipe.mode === 'hide' ? Math.min(w, Math.max(0, dx)) : Math.min(w, Math.max(0, w + dx)));
  }, { passive: false });
  // A cancelled touch (the browser took over the gesture) still settles from wherever the finger left the drawer.
  const end = event => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const { mode, dx, locked, samples } = swipe;
    swipe = undefined;
    if (!locked) return;
    const [t0, x0] = samples[0];
    const [t1, x1] = samples[samples.length - 1];
    const velocity = (x1 - x0) / Math.max(1, t1 - t0); // px per ms, positive = rightwards
    const w = width();
    if (mode === 'hide') settle(!(velocity > .4 || (velocity > -.2 && dx > w / 3)), velocity);
    else settle(velocity < -.4 || (velocity < .2 && -dx > w / 3), velocity);
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !ui['chat-panel'].hidden) setUnread(0); });

function setInCall(active) {
  document.body.classList.toggle('in-call', active);
  fitOverride = undefined;
  openSettings(false);
  if (!active && document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {});
  if (!active && document.webkitFullscreenElement) document.webkitExitFullscreen?.();
  updateFit();
}

function openSettings(open, focus) {
  document.body.classList.toggle('settings-open', open);
  ui['settings-backdrop'].hidden = !open;
  ui.settings.setAttribute('aria-expanded', String(open));
  document.querySelector('.call').inert = open;
  document.querySelector('.topbar').inert = open;
  if (open) {
    ui.sidebar.setAttribute('role', 'dialog');
    ui.sidebar.setAttribute('aria-modal', 'true');
  } else {
    ui.sidebar.removeAttribute('role');
    ui.sidebar.removeAttribute('aria-modal');
  }
  if (open) ui['settings-close'].focus();
  else if (focus) ui.settings.focus();
}

function toast(text) {
  ui.toast.textContent = text;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 1200);
}

function bigVideo() { return swapped ? ui.local : ui.remote; }

function updateFit() {
  const big = bigVideo();
  const { videoWidth: vw, videoHeight: vh } = big;
  const box = big.parentElement.getBoundingClientRect();
  // Full screen crops to fill unless the person double-tapped for Fit.
  const full = androidFullscreen.on || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  let fill = fitOverride ? fitOverride === 'fill' : full;
  if (!fitOverride && !full && vw && vh && box.width && box.height) {
    const ratio = (vw / vh) / (box.width / box.height);
    fill = Math.max(ratio, 1 / ratio) < 1.25;
  }
  big.classList.toggle('fill', fill);
  (swapped ? ui.remote : ui.local).classList.remove('fill');
}

const fullscreenRoot = document.documentElement;
const requestFullscreen = fullscreenRoot.requestFullscreen || fullscreenRoot.webkitRequestFullscreen;
// The Android app has no page full screen; it hides the phone's status and navigation bars instead (newer app versions only).
const androidFullscreen = { supported: typeof android?.setFullscreen === 'function', on: false };
ui.fullscreen.hidden = android ? !androidFullscreen.supported : !requestFullscreen;
ui.fullscreen.querySelector('.icon').innerHTML = expandIcon;
function updateFullscreen() {
  const on = androidFullscreen.on || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  ui['fullscreen-label'].textContent = t(on ? 'Exit full screen' : 'Full screen');
  ui.fullscreen.querySelector('.icon').innerHTML = on ? collapseIcon : expandIcon;
  fitOverride = undefined;
  updateFit();
}
ui.fullscreen.addEventListener('click', () => {
  if (androidFullscreen.supported) {
    androidFullscreen.on = !androidFullscreen.on;
    android.setFullscreen(androidFullscreen.on);
    return updateFullscreen();
  }
  if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else Promise.resolve(requestFullscreen.call(fullscreenRoot)).catch(() => {});
});
for (const type of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(type, updateFullscreen);
ui.settings.addEventListener('click', () => openSettings(!document.body.classList.contains('settings-open')));
ui['settings-close'].addEventListener('click', () => openSettings(false, true));
ui['settings-backdrop'].addEventListener('click', () => openSettings(false, true));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || !call) return;
  if (document.body.classList.contains('settings-open')) openSettings(false, true);
  else if (stickerPickerOpen()) closeStickerPicker(true);
  else if (!ui['chat-panel'].hidden) openChat(false, true);
});
for (const video of [ui.remote, ui.local]) {
  for (const type of ['loadedmetadata', 'resize']) video.addEventListener(type, updateFit);
  video.addEventListener('dblclick', () => {
    if (call && video === bigVideo()) toggleFit();
  });
}
function toggleFit() {
  fitOverride = bigVideo().classList.contains('fill') ? 'fit' : 'fill';
  updateFit();
  toast(t(fitOverride === 'fill' ? 'Fill' : 'Fit'));
}
if (globalThis.ResizeObserver) {
  const root = document.documentElement.style;
  new ResizeObserver(() => {
    layoutPip();
    updateFit();
    root.setProperty('--controls-h', document.querySelector('.controls').offsetHeight + 'px');
  }).observe(ui.remote.parentElement);
  new ResizeObserver(() => {
    root.setProperty('--controls-h', document.querySelector('.controls').offsetHeight + 'px');
    layoutPip();
  }).observe(document.querySelector('.controls'));
  new ResizeObserver(() => root.setProperty('--overlay-h', (ui.overlay.hidden ? 0 : ui.overlay.offsetHeight) + 'px')).observe(ui.overlay);
  new ResizeObserver(() => root.setProperty('--chat-h', ui['chat-panel'].offsetHeight + 'px')).observe(ui['chat-panel']);
}
// Mirror the self view only for front-facing (or unknown, i.e. webcam) cameras; the outgoing stream is never mirrored.
const backCamera = /back|rear|environment/i;
function updateMirror() {
  const track = call?.camera;
  const facing = track?.getSettings?.().facingMode;
  ui.local.classList.toggle('mirror', facing ? facing === 'user' : !backCamera.test(track?.label || ''));
}

// Camera effects: the choices are saved and applied to the outgoing camera track (see video-filters.js and face-effects.js).
// A pipeline exists only while a colour filter or a face effect is active; otherwise the raw camera track is sent.
const filterKey = 'chatlingua-video-filter', faceKey = 'chatlingua-face-effect';
const filterPref = { id: 'none', intensity: defaultIntensity('beauty') };
const facePref = { id: 'none', emoji: defaultEmoji };
try {
  const saved = JSON.parse(localStorage.getItem(filterKey) || '{}');
  if (FILTERS.some(item => item.id === saved.id)) filterPref.id = saved.id;
  if (Number.isFinite(saved.intensity)) filterPref.intensity = Math.min(1, Math.max(0, saved.intensity));
} catch {}
try {
  const saved = JSON.parse(localStorage.getItem(faceKey) || '{}');
  if (FACE_EFFECTS.some(item => item.id === saved.id)) facePref.id = saved.id;
  if (EMOJIS.includes(saved.emoji)) facePref.emoji = saved.emoji;
} catch {}
const saveFilterPref = () => { try { localStorage.setItem(filterKey, JSON.stringify(filterPref)); } catch {} };
const saveFacePref = () => { try { localStorage.setItem(faceKey, JSON.stringify(facePref)); } catch {} };
const effectsPanel = get('effects-panel'), effectsGrid = get('effects-grid'), effectsSlider = get('effects-intensity');
const faceGrid = get('face-grid'), emojiGrid = get('emoji-grid'), faceLoading = get('face-loading');
const effectChips = new Map(), faceChips = new Map(), emojiChips = new Map();
const makeChip = (parent, label, onClick) => {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.textContent = label;
  chip.addEventListener('click', onClick);
  parent.append(chip);
  return chip;
};
for (const item of FILTERS) effectChips.set(item.id, makeChip(effectsGrid, t(item.label), () => chooseFilter(item.id)));
for (const item of [{ id: 'none', label: 'None' }, ...FACE_EFFECTS]) faceChips.set(item.id, makeChip(faceGrid, t(item.label), () => chooseFace(item.id)));
for (const emoji of EMOJIS) {
  const chip = makeChip(emojiGrid, emoji, () => chooseEmoji(emoji));
  chip.setAttribute('aria-label', emoji);
  emojiChips.set(emoji, chip);
}

const wantsPipeline = () => filterPref.id !== 'none' || facePref.id !== 'none';
let faceBusy = false, faceRequest = 0;

function makePipeline(raw) {
  const pipeline = createFilterPipeline({ onLog: detail => diag('video-filter-mode', detail), onEvent: (type, detail) => {
    diag(type, detail);
    if (type === 'video-filter-fallback') toast(t('Some effects aren’t available on this device.'));
  } });
  try {
    pipeline.setSource(raw);
    pipeline.setFilter(filterPref.id);
    pipeline.setIntensity(filterPref.intensity);
    pipeline.setFaceEmoji(facePref.emoji);
  } catch (error) {
    pipeline.stop();
    throw error;
  }
  return pipeline;
}

function updateEffectsUi() {
  for (const [id, chip] of effectChips) chip.setAttribute('aria-pressed', String(id === filterPref.id));
  for (const [id, chip] of faceChips) {
    chip.setAttribute('aria-pressed', String(id === facePref.id));
    if (faceBusy && id === facePref.id) chip.setAttribute('aria-busy', 'true'); else chip.removeAttribute('aria-busy');
  }
  for (const [emoji, chip] of emojiChips) chip.setAttribute('aria-pressed', String(emoji === facePref.emoji));
  emojiGrid.hidden = facePref.id !== 'emoji';
  faceLoading.hidden = !faceBusy;
  effectsSlider.value = String(Math.round(filterPref.intensity * 100));
  effectsSlider.disabled = filterPref.id === 'none';
  ui.effects.setAttribute('aria-pressed', String(wantsPipeline()));
}

function setFaceBusy(busy) {
  if (faceBusy === busy) return;
  faceBusy = busy;
  updateEffectsUi();
}

function openEffects(open) {
  effectsPanel.hidden = !open;
  ui.effects.setAttribute('aria-expanded', String(open));
}

// The face model could not load: fall back to no face effect (the colour filter keeps working).
function faceFailed(id) {
  if (facePref.id !== id) return;
  toast(t('Face effects could not load.'));
  facePref.id = 'none';
  faceBusy = false;
  saveFacePref();
  updateEffectsUi();
  applyEffects();
}

// Switch the face effect on an existing pipeline without blocking the effects queue while the model loads.
function startFace(session, pipeline) {
  const id = facePref.id, request = ++faceRequest;
  pipeline.setFaceEmoji(facePref.emoji);
  if (id === 'none') {
    pipeline.setFaceEffect('none');
    setFaceBusy(false);
    return;
  }
  setFaceBusy(true);
  pipeline.setFaceEffect(id).then(() => {
    if (request === faceRequest) setFaceBusy(false);
  }, () => {
    if (request !== faceRequest || call !== session) return;
    faceFailed(id);
  });
}

let effectsQueue = Promise.resolve();
function applyEffects() {
  const session = call;
  if (!session?.camera) return;
  effectsQueue = effectsQueue.then(async () => {
    if (call !== session) return;
    try {
      if (!wantsPipeline()) {
        faceRequest++;
        setFaceBusy(false);
        const pipeline = session.pipeline;
        if (!pipeline) return diag('video-filter', 'none raw');
        await setOutgoingVideo(session, session.camera);
        session.pipeline = null;
        pipeline.stop();
        diag('video-filter', 'none raw');
        return;
      }
      if (!session.pipeline && filterPref.id === 'none' && !faceModelLoaded()) {
        // Face effect only: keep sending the raw camera until the model is ready, then switch in.
        const request = ++faceRequest, id = facePref.id;
        setFaceBusy(true);
        loadFaceModel().then(() => {
          if (request === faceRequest && call === session) applyEffects();
        }, error => {
          diag('face-effect-error', error.message);
          if (request === faceRequest && call === session) faceFailed(id);
        });
        return;
      }
      if (session.pipeline) {
        session.pipeline.setFilter(filterPref.id);
        session.pipeline.setIntensity(filterPref.intensity);
        diag('video-filter', filterPref.id + ' ' + session.pipeline.mode);
      } else {
        const pipeline = makePipeline(session.camera);
        try { await setOutgoingVideo(session, pipeline.track); }
        catch (error) { pipeline.stop(); throw error; }
        session.pipeline = pipeline;
        diag('video-filter', filterPref.id + ' ' + pipeline.mode);
      }
      startFace(session, session.pipeline);
    } catch (error) {
      diag('video-filter-error', error.message);
      if (call === session) status(t('Could not apply that effect.'), 'error');
    }
  });
}

function chooseFilter(id) {
  if (id !== filterPref.id) {
    filterPref.id = id;
    filterPref.intensity = defaultIntensity(id);
  }
  saveFilterPref();
  updateEffectsUi();
  applyEffects();
}

function chooseFace(id) {
  facePref.id = id;
  saveFacePref();
  updateEffectsUi();
  applyEffects();
}

function chooseEmoji(emoji) {
  facePref.emoji = emoji;
  saveFacePref();
  updateEffectsUi();
  call?.pipeline?.setFaceEmoji(emoji);
}

// Companion: a small 3D character drawn over the call. It is never part of the sent video: each person's page draws
// its own and follows what the other does to it, through 'companion' messages on the call's data channel.
// act 'show' offers it to the other person; the other acts belong to companion.js.
const companionGrid = get('companion-grid'), companionChips = new Map();
let companion = null, companionRequest = 0, companionLoading = false;
for (const [id, label] of [['none', t('None')], ['kiki', 'Kiki']]) companionChips.set(id, makeChip(companionGrid, label, () => {
  if (call) call.companionOff = id === 'none';
  if (id === 'none') setSnow(false);
  chooseCompanion(id);
}));
companionChips.get('kiki').translate = false;
// Snow falls on this screen only, with or without Kiki.
let stopSnow = null;
const snowChip = makeChip(companionGrid, t('Snow'), () => setSnow(!stopSnow));
function setSnow(on) {
  if (on && !stopSnow && call) stopSnow = startSnow(ui.remote.closest('.stage'));
  if (!on) { stopSnow?.(); stopSnow = null; }
  showExtras();
}
// None means neither is on.
function showExtras() {
  snowChip.setAttribute('aria-pressed', String(Boolean(stopSnow)));
  if (stopSnow) companionChips.get('none').setAttribute('aria-pressed', 'false');
  else companionChips.get('none').setAttribute('aria-pressed', String(companionChips.get('kiki').getAttribute('aria-pressed') !== 'true'));
}

function showCompanionChoice(id, loading = false) {
  for (const [key, chip] of companionChips) {
    chip.setAttribute('aria-pressed', String(key === id));
    chip.toggleAttribute('aria-busy', false);
    if (loading && key === id) chip.setAttribute('aria-busy', 'true');
  }
  showExtras();
}

// It stands on the captions, or on the controls when there are none.
function companionFloor() {
  const stage = ui.remote.closest('.stage').getBoundingClientRect();
  const tops = [document.querySelector('.controls').getBoundingClientRect().top];
  if (!ui.overlay.hidden) tops.push(ui.overlay.getBoundingClientRect().top);
  return Math.max(Math.min(...tops, stage.bottom) - stage.top - 6, stage.height * .35);
}

function stopCompanion() {
  companionRequest++;
  companionLoading = false;
  if (companion) {
    const { frames, averageMs, worstMs } = companion.stats();
    diag('companion-stop', `frames=${frames} avg=${averageMs.toFixed(1)} worst=${worstMs.toFixed(0)}`);
    companion.stop();
    companion = null;
  }
  showCompanionChoice('none');
}

function handleCompanion(session, message) {
  if (message.act !== 'show') return companion?.receive(message);
  // Someone who turned it off does not get it back until they choose it.
  if (!companion && !companionLoading && !session.companionOff) chooseCompanion('kiki', true);
}

async function chooseCompanion(id, invited = false) {
  const session = call;
  if (id !== 'none' && (companion || companionLoading || !session)) return;
  stopCompanion();
  if (id === 'none') return;
  const request = companionRequest;
  companionLoading = true;
  showCompanionChoice(id, true);
  try {
    const { startCompanion } = await import('./companion.js');
    if (request !== companionRequest) return;
    const started = await startCompanion({
      stage: ui.remote.closest('.stage'),
      label: t('Kiki, your companion. Tap to play.'),
      floor: companionFloor,
      // Keep clear of the handle that pulls the chat in.
      edge: () => document.querySelector('.chat-pull')?.offsetWidth || 0,
      onShare: message => { if (call === session) sendCaption(session, { type: 'companion', ...message }); },
      onLost: () => {
        diag('companion-lost');
        session.companionOff = true;
        stopCompanion();
        toast(t('The companion was turned off to protect the call.'));
      },
    });
    if (request !== companionRequest) return started.stop();
    companion = started;
    companionLoading = false;
    showCompanionChoice(id);
    diag('companion-start', id + (invited ? ' invited' : ''));
    if (invited) toast(t('Your partner brought Kiki. You can turn Kiki off in Effects.'));
    else sendCaption(session, { type: 'companion', act: 'show' });
  } catch (error) {
    if (request !== companionRequest) return;
    diag('companion-error', String(error?.message || error).slice(0, 60));
    session.companionOff = true;
    stopCompanion();
    toast(t('The companion could not start.'));
  }
}
showCompanionChoice('none');

ui.effects.addEventListener('click', () => openEffects(effectsPanel.hidden));
effectsSlider.addEventListener('input', () => {
  filterPref.intensity = Number(effectsSlider.value) / 100;
  call?.pipeline?.setIntensity(filterPref.intensity);
  saveFilterPref();
});
document.addEventListener('pointerdown', event => {
  if (!effectsPanel.hidden && !effectsPanel.contains(event.target) && !ui.effects.contains(event.target)) openEffects(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !effectsPanel.hidden) {
    openEffects(false);
    ui.effects.focus();
  }
});
updateEffectsUi();

let flipping = false;
async function flipCamera() {
  const select = deviceSelects.video;
  const options = [...select.options].filter(option => option.value);
  if (!call || flipping || options.length < 2) return;
  flipping = true;
  ui.flip.disabled = true;
  try {
    const track = call.camera;
    const settings = track?.getSettings?.() || {};
    const side = text => backCamera.test(text) ? 'environment' : /front|user/i.test(text) ? 'user' : '';
    const currentSide = settings.facingMode || side(track?.label || '');
    const index = Math.max(0, options.findIndex(option => option.value === settings.deviceId));
    let next = currentSide ? options.find(option => option.value !== settings.deviceId && side(option.textContent) && side(option.textContent) !== currentSide) : undefined;
    next ||= options[(index + 1) % options.length];
    select.value = next.value;
    await switchInput('video');
  } finally {
    flipping = false;
    ui.flip.disabled = !call;
  }
}
ui.flip.addEventListener('click', flipCamera);

// Small picture-in-picture preview: drag to move (snaps to a corner), corner handle to resize, tap to swap big/small.
const pipKey = 'chatlingua-pip';
const pipMargin = 16;
let swapped = false;
let pipDragged = false;
const pip = { corner: 'tr', width: 0 };
try { Object.assign(pip, JSON.parse(localStorage.getItem(pipKey) || '{}')); } catch {}
if (!['tl', 'tr', 'bl', 'br'].includes(pip.corner)) pip.corner = 'tr';
const savePip = () => { try { localStorage.setItem(pipKey, JSON.stringify(pip)); } catch {} };
const stageBox = () => ui.self.parentElement.getBoundingClientRect();
const smallVideo = () => swapped ? ui.remote : ui.self;

function pipWidth(box) {
  const wanted = Number(pip.width) > 0 ? Number(pip.width) : Math.min(180, Math.max(96, box.width * .23));
  return Math.round(Math.max(80, Math.min(wanted, box.width * .5, box.height * .5 * 4 / 3)));
}

function pipPosition(corner, width, box) {
  const height = width * 3 / 4;
  const controls = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--controls-h')) || 88;
  const top = corner === 'tl' && !ui.invite.hidden ? 56 : pipMargin;
  const x = corner[1] === 'l' ? pipMargin : box.width - width - pipMargin;
  const y = corner[0] === 't' ? top : box.height - controls - height - pipMargin;
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function placePip(x, y, width, corner) {
  const style = ui.self.parentElement.style;
  style.setProperty('--pip-w', width + 'px');
  style.setProperty('--pip-x', x + 'px');
  style.setProperty('--pip-y', y + 'px');
  const handle = ui['pip-handle'];
  const facing = (corner[0] === 't' ? 'b' : 't') + (corner[1] === 'l' ? 'r' : 'l');
  handle.dataset.corner = facing;
  handle.style.left = (facing[1] === 'l' ? x : x + width - 44) + 'px';
  handle.style.top = (facing[0] === 't' ? y : y + width * 3 / 4 - 44) + 'px';
  placeRemoteBadges();
}

function layoutPip() {
  if (ui.self.hidden) { ui['pip-handle'].hidden = true; return; }
  const box = stageBox();
  if (!box.width) return;
  const width = pipWidth(box);
  const { x, y } = pipPosition(pip.corner, width, box);
  ui['pip-handle'].hidden = false;
  placePip(x, y, width, pip.corner);
}

function setSwapped(value) {
  swapped = value;
  ui.self.classList.toggle('pip', !swapped);
  ui.remote.classList.toggle('pip', swapped);
  for (const element of [ui.self, ui.remote]) {
    const small = element.classList.contains('pip');
    element.title = small ? t('Swap videos') : '';
    if (small) {
      element.setAttribute('aria-label', t('Swap videos'));
      element.setAttribute('role', 'button');
      element.setAttribute('tabindex', '0');
    } else {
      element.removeAttribute('aria-label');
      element.removeAttribute('role');
      element.removeAttribute('tabindex');
    }
  }
  updateFit();
  layoutPip();
  placeRemoteBadges();
}
setSwapped(false);
addEventListener('resize', placeRemoteBadges);

function swapVideos() {
  if (!call || ui.self.hidden) return;
  if (!swapped && (!ui.placeholder.hidden || !ui.remote.srcObject)) return;
  setSwapped(!swapped);
}

function attachPip(element) {
  let drag;
  element.addEventListener('pointerdown', event => {
    if (!element.classList.contains('pip') || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const box = stageBox();
    const rect = element.getBoundingClientRect();
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left - box.left, top: rect.top - box.top, width: rect.width, moved: false };
    element.setPointerCapture(event.pointerId);
  });
  element.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    placePip(drag.left + dx, drag.top + dy, drag.width, pip.corner);
  });
  const end = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved } = drag;
    drag = undefined;
    if (event.type === 'pointercancel') return layoutPip();
    if (moved) {
      const box = stageBox();
      const rect = element.getBoundingClientRect();
      const cx = rect.left - box.left + rect.width / 2;
      const cy = rect.top - box.top + rect.height / 2;
      pip.corner = (cy < box.height / 2 ? 't' : 'b') + (cx < box.width / 2 ? 'l' : 'r');
      savePip();
      layoutPip();
      pipDragged = true;
      setTimeout(() => { pipDragged = false; }, 0);
    } else swapVideos();
  };
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
  element.addEventListener('keydown', event => {
    if (element.classList.contains('pip') && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); swapVideos(); }
  });
  element.addEventListener('click', event => { if (pipDragged) event.stopImmediatePropagation(); }, true);
}
attachPip(ui.self);
attachPip(ui.remote);

{
  const handle = ui['pip-handle'];
  handle.setAttribute('aria-label', t('Resize preview'));
  handle.addEventListener('keydown', event => {
    const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    const box = stageBox();
    const max = Math.min(box.width * .5, box.height * .5 * 4 / 3);
    pip.width = Math.max(80, Math.min(max, pipWidth(box) + direction * 16));
    savePip();
    layoutPip();
  });
  let resize;
  handle.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const box = stageBox();
    const rect = smallVideo().getBoundingClientRect();
    const corner = pip.corner;
    resize = { id: event.pointerId, box, corner, anchorX: corner[1] === 'r' ? rect.right : rect.left, anchorY: corner[0] === 't' ? rect.top : rect.bottom };
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('active');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', event => {
    if (!resize || event.pointerId !== resize.id) return;
    const { box, corner } = resize;
    const byWidth = Math.abs(event.clientX - resize.anchorX);
    const byHeight = Math.abs(event.clientY - resize.anchorY) * 4 / 3;
    const max = Math.min(box.width * .5, box.height * .5 * 4 / 3);
    pip.width = Math.round(Math.max(80, Math.min(max, Math.max(byWidth, byHeight))));
    const { x, y } = pipPosition(corner, pip.width, box);
    placePip(x, y, pip.width, corner);
  });
  const finish = event => {
    if (!resize || event.pointerId !== resize.id) return;
    resize = undefined;
    handle.classList.remove('active');
    savePip();
    layoutPip();
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
}

get('add-call-contact').addEventListener('click', requestCallContact);
get('accept-contact').addEventListener('click', acceptCallContact);
get('decline-contact').addEventListener('click', () => {
  if (!call?.contactOffer) return;
  sendCaption(call, { type: 'contact-decline', id: call.contactOffer.id });
  call.contactOffer = undefined;
  contactExchangeStatus(call.contactRequest ? t('Contact request sent. Waiting for your call partner.') : '');
});
ui['chat-input'].addEventListener('input', updateChatAvailability);
for (const select of [ui.source, ui.target]) {
  select.addEventListener('change', () => {
    if (!ui['chat-panel'].hidden) prepareChat();
  });
}
for (const select of [ui.spoken, ui.source, ui.target]) select.addEventListener('change', rememberContactLanguages);
ui['chat-form'].addEventListener('submit', handleChatSubmit);
ui.start.addEventListener('click', () => start());
ui.end.addEventListener('click', () => leave(t('You left the call')));
ui.captions.addEventListener('click', toggleCaptions);
ui.spoken.addEventListener('change', () => {
  if (call) sendCaption(call, { type: 'language', locale: ui.spoken.value });
});
ui['share-qr'].addEventListener('click', shareQr);
ui.invite.addEventListener('click', async () => {
  const url = inviteUrl();
  if (android) return android.share(url.href);
  try {
    await navigator.clipboard.writeText(url.href);
    ui.invite.textContent = t('Invite copied');
  } catch {
    window.prompt(t('Copy this invite link'), url.href);
  }
});
for (const [button, kind] of [[ui.mic, 'audio'], [ui.camera, 'video']]) {
  button.addEventListener('click', () => {
    const session = call;
    const track = session.stream.getTracks().find(item => item.kind === kind);
    track.enabled = !track.enabled;
    if (kind === 'video' && session.camera) session.camera.enabled = track.enabled;
    button.setAttribute('aria-pressed', String(track.enabled));
    sendMediaState(session);
    if (kind === 'audio' && captionSession?.recognition) {
      if (track.enabled) listen(captionSession);
      else captionSession.recognition.abort();
    }
  });
}
ui.speaker.addEventListener('click', () => {
  ui.remote.muted = !ui.remote.muted;
  ui.speaker.setAttribute('aria-pressed', String(!ui.remote.muted));
});
function inviteTarget(link) {
  try {
    const url = new URL(link);
    return url.origin === location.origin && url.pathname === '/' && /^[a-f0-9]{36}$/.test(url.searchParams.get('room')) ? url.href : null;
  } catch {
    return null;
  }
}

function pasteInvite() {
  const link = window.prompt(t('Paste your ChatLingua invite link'));
  if (!link) return;
  const href = inviteTarget(link);
  if (href) location.assign(href);
  else status(t('Enter an invite link for this ChatLingua site.'), 'error');
}

let jsQrLoad;
const loadJsQr = () => globalThis.jsQR ? Promise.resolve() : jsQrLoad ||= new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = '/vendor/jsQR.js';
  script.onload = resolve;
  script.onerror = () => { jsQrLoad = null; reject(new Error('jsQR')); };
  document.head.append(script);
});

async function scanInvite() {
  const dialog = get('scan-dialog'), video = get('scan-video'), note = get('scan-status');
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d', { willReadFrequently: true });
  const detector = globalThis.BarcodeDetector ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
  let stream, timer, done = false, busy = false;
  const finish = action => {
    done = true;
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    if (dialog.open) dialog.close();
    action?.();
  };
  const form = get('scan-code-form'), input = get('scan-code'), submit = get('scan-code-submit');
  input.value = '';
  submit.disabled = false;
  video.hidden = false;
  form.onsubmit = async event => {
    event.preventDefault();
    const code = input.value.toUpperCase().replace(/[\s-]/g, '');
    if (!code || submit.disabled) return;
    submit.disabled = true;
    try {
      const { room } = await apiRequest('/api/code', { method: 'POST', body: { code } });
      if (!/^[a-f0-9]{36}$/.test(room)) throw new Error('room');
      finish(() => location.assign('/?room=' + room));
    } catch (error) {
      note.textContent = error.status === 429 ? t('Too many attempts. Try again later.')
        : error.status === 404 ? t('That code isn\'t valid or has expired.') : t('Could not check the code. Try again.');
      submit.disabled = false;
    }
  };
  get('scan-cancel').onclick = () => finish();
  get('scan-paste').onclick = () => finish(pasteInvite);
  dialog.oncancel = () => finish();
  note.textContent = t('Point the camera at the invite QR code.');
  dialog.showModal();
  try {
    await loadJsQr();
    const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (done) return media.getTracks().forEach(track => track.stop());
    stream = media;
    video.srcObject = stream;
    await video.play().catch(() => {});
  } catch {
    if (!done) {
      video.hidden = true;
      note.textContent = t('Camera unavailable. Enter an invite code or paste the link instead.');
      input.focus();
    }
    return;
  }
  timer = setInterval(async () => {
    if (done || busy || !video.videoWidth) return;
    busy = true;
    try {
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      let text = detector ? (await detector.detect(canvas).catch(() => []))[0]?.rawValue || '' : '';
      if (!text) {
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        text = globalThis.jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data || '';
      }
      if (done || !text) return;
      const href = inviteTarget(text);
      if (href) finish(() => location.assign(href));
      else note.textContent = t('That QR code is not a ChatLingua invite for this site.');
    } finally {
      busy = false;
    }
  }, 150);
}

get('join-link').addEventListener('click', scanInvite);
window.addEventListener('pagehide', () => leave(t('You left the call')));
document.addEventListener('visibilitychange', () => { if (call) diag('app', document.hidden ? 'hidden' : 'visible'); });

// The Android app can keep one page open for days. Reload it for a new version, but only while idle.
const buildVersion = 'dev'; // Replaced by build-site.js.

// Versions for troubleshooting: this device's are shown in Settings, and the partner's once their call data arrives.
function androidAppVersion() {
  if (!android) return '';
  try { if (typeof android.appVersion === 'function') return String(android.appVersion()).slice(0, 40); } catch {}
  return typeof android.canPickFiles === 'function' ? '0.1.4' : t('older than 0.1.4');
}
const appVersion = androidAppVersion();
function versionText(web, app) {
  const site = t('Web {version}', { version: String(web).replace(/[^\w.-]/g, '').slice(0, 8) || '?' });
  return app ? site + ' · ' + t('Android app {version}', { version: String(app).slice(0, 40) }) : site + ' · ' + t('browser');
}
function showVersions() {
  get('version-self').textContent = t('This device: {version}', { version: versionText(buildVersion, appVersion) });
  get('version-partner').textContent = call?.remoteVersion ? t('Partner: {version}', { version: call.remoteVersion }) : '';
}
showVersions();

// Android app: offer a newer published version.
let latestApp;
async function checkAppUpdate() {
  if (!android) return;
  try {
    const result = await fetch('https://chatlingua-download.pcarenza.workers.dev/version.json', { cache: 'no-store' });
    const { code, name } = await result.json();
    // Versions before 0.1.5 don't report their version code.
    const installed = Number(/\((\d+)\)/.exec(appVersion)?.[1]) || (typeof android.canPickFiles === 'function' ? 5 : 4);
    if (!Number.isInteger(code) || code <= installed) return;
    latestApp = { code, name: String(name).slice(0, 20) };
    const [laterCode, laterUntil] = (localStorage.getItem('chatlingua-update-later') || '').split(':').map(Number);
    if (laterCode === code && laterUntil > Date.now()) return;
    get('app-update-label').textContent = t('ChatLingua {version} is available for Android.', { version: latestApp.name });
    get('app-update').hidden = false;
  } catch {}
}
get('app-update-get').addEventListener('click', async () => {
  if (typeof android.openDownload === 'function') return android.openDownload();
  // Older apps can't open outside links, so the address is copied instead.
  const url = location.origin + '/app';
  let copied = true;
  try { await navigator.clipboard.writeText(url); } catch { copied = false; }
  get('app-update-label').textContent = t(copied ? 'Link copied. Paste it into Chrome to download: {url}' : 'Open this address in Chrome to download: {url}', { url });
});
get('app-update-later').addEventListener('click', () => {
  localStorage.setItem('chatlingua-update-later', latestApp.code + ':' + (Date.now() + 86_400_000));
  get('app-update').hidden = true;
});
checkAppUpdate();
setInterval(checkAppUpdate, 3_600_000);
globalThis.androidPictureInPicture = active => document.body.classList.toggle('android-pip', Boolean(active));

// Android's Back button closes one thing at a time, the topmost first. It never declines or ends a call.
function backAction() {
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (dialog) return () => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  if (document.body.classList.contains('settings-open')) return () => openSettings(false);
  if (!effectsPanel.hidden) return () => openEffects(false);
  if (stickerPickerOpen()) return () => closeStickerPicker();
  if (!ui['chat-panel'].hidden) return selectedChat ? () => selectChat(undefined) : () => openChat(false);
}
// Returns whether something was closed. If not, the app shrinks a call or goes to the background.
globalThis.androidBack = () => {
  const close = backAction();
  close?.();
  return Boolean(close);
};
if (android?.handleBack) {
  // Without a call or anything open, Back stays with Android.
  let handled = false;
  const update = () => {
    const now = Boolean(backAction()) || document.body.classList.contains('in-call');
    if (now !== handled) android.handleBack(handled = now);
  };
  const observer = new MutationObserver(update);
  observer.observe(document.body, { attributeFilter: ['class'] });
  for (const layer of [effectsPanel, stickerUi.picker, ui['chat-panel'], ...document.querySelectorAll('dialog')]) {
    observer.observe(layer, { attributeFilter: ['hidden', 'open'] });
  }
  update();
}
const idle = () => !call && !pendingCallAction && !ui.start.disabled && !document.hidden && get('incoming-call').hidden
  && !document.querySelector('dialog[open]') && !document.activeElement?.matches('input, textarea, select');
async function updateWhenIdle() {
  if (buildVersion === 'dev' || !idle()) return;
  try {
    const result = await fetch('/version', { cache: 'no-store' });
    const latest = result.ok && (await result.text()).trim();
    if (latest && latest !== buildVersion && idle()) location.reload();
  } catch {}
}
setInterval(updateWhenIdle, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(updateWhenIdle, 3000); });
lobby();
setupContacts();
