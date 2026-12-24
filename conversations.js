import { androidRecognition, androidSpeechBusy, androidTranslator } from './android-bridge.js';
import { safetyCode } from './chat-crypto.js';
import { maxText, openChatStore, voiceMaxSeconds } from './chat-store.js';
import { createChatSync } from './chat-sync.js';
import { cleanMediaName, mediaFormat, mediaKind, mediaLabel, mediaTypes } from './media.js';
import { openPhotoViewer, photoLabel, preparePhoto, validPhoto } from './photos.js';
import { onLongPress, reactionBar, showReactions } from './reactions.js';
import { addSticker, showStickers, validWebp } from './stickers.js';
import { serverTranslator, translateText } from './translation.js';

const blockedText = {
  'not-contact': 'This person is no longer a contact.',
  'not-mutual': '{name} needs to add you first.',
  'no-device': '{name} needs to open ChatLingua first.',
  full: 'Their inbox is full. Your message is queued.',
};
const delivery = {
  queued: ['Queued', '◷'], sent: ['Sent', '✓'], delivered: ['Delivered', '✓✓'],
  read: ['Read', '✓✓'], expired: ['Expired', '!'], failed: ['Failed', '!'],
};
const onlineSetting = 'chatlingua.savedChatOnlineTranslation';
// Smaller than in calls, because a file waits on the server.
const mediaMaxBytes = 10_000_000;

export function createConversations({ t, interfaceLocale, sourceLocale, targetLocale, showOriginal, canCall, callContact,
  openSettings = () => {}, onConnection = () => {}, onCalls = () => {}, onUnread = () => {}, clearNotification = () => {} }) {
  try {
    // On unless it was turned off by tapping the logo seven times.
    if (localStorage.getItem('chatlingua.savedChat') === '0') return;
  } catch { return; }

  const make = (tag, label, parent) => {
    const node = document.createElement(tag);
    if (label) node.textContent = t(label);
    parent?.append(node);
    return node;
  };
  const button = (label, parent, action) => {
    const node = make('button', label, parent);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const dialog = make('dialog', '', document.body);
  dialog.className = 'conversation';
  const header = make('header', '', dialog);
  const title = make('h2', '', header);
  title.id = 'conversation-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const dial = button('Call', header, () => {
    if (!active || !canCall()) return;
    callContact(active.contact);
  });
  button('Close', header, () => close());
  const status = make('p', '', dialog);
  status.setAttribute('role', 'status');
  const safety = make('details', '', dialog);
  make('summary', 'Safety code', safety);
  const codeText = make('p', '', safety);
  const older = button('Load earlier messages', dialog, () => {
    active.limit += 50;
    refresh(true);
  });
  const log = make('div', '', dialog);
  log.className = 'conversation-log';
  log.setAttribute('role', 'log');
  log.setAttribute('aria-label', t('Chat messages'));
  log.tabIndex = 0;
  // Focus shows a message's reactions and actions, as a tap does.
  onLongPress(log, target => {
    const row = target.closest('.chat-message');
    const actions = row?.querySelector(':scope > footer');
    if (!actions) return false;
    row.focus({ preventScroll: true });
    actions.scrollIntoView({ block: 'nearest' });
    return true;
  });
  const kept = make('p', 'Messages are kept on this device for 30 days.', log);
  kept.className = 'conversation-kept';
  const options = make('details', '', dialog);
  make('summary', 'Translation', options);
  if (!globalThis.ChatLinguaAndroid) {
    const label = make('label', '', options);
    const checkbox = make('input', '', label);
    checkbox.type = 'checkbox';
    checkbox.checked = localStorage.getItem(onlineSetting) === '1';
    label.append(' ' + t('Allow online translation for saved chats'));
    make('p', 'Online translation sends the message text to Cloudflare.', options);
    function updatePreference() {
      checkbox.checked = localStorage.getItem(onlineSetting) === '1';
      active?.attempts.clear();
      active?.rows.forEach(entry => { entry.signature = ''; });
      refresh();
    }
    checkbox.addEventListener('change', () => {
      localStorage.setItem(onlineSetting, checkbox.checked ? '1' : '0');
      updatePreference();
    });
    window.addEventListener('storage', event => {
      if (event.key === onlineSetting || event.key === null) updatePreference();
    });
  } else {
    make('p', 'Saved messages are translated on this device.', options);
  }
  const picker = make('div', '', dialog);
  picker.className = 'sticker-picker';
  picker.id = 'conversation-stickers';
  picker.setAttribute('role', 'dialog');
  picker.setAttribute('aria-label', t('Stickers'));
  picker.hidden = true;
  const grid = make('div', '', picker);
  grid.className = 'sticker-grid';
  const empty = make('div', '', picker);
  empty.className = 'sticker-empty';
  empty.hidden = true;
  make('p', 'No stickers yet. Add them in Settings.', empty);
  // Settings are behind this dialog, so it has to close first.
  button('Settings', empty, () => {
    close();
    openSettings();
  });
  const form = make('form', '', dialog);
  const context = make('div', '', form);
  const stickerButton = button('', form, () => (picker.hidden ? openPicker() : closePicker(true)));
  stickerButton.className = 'sticker-toggle';
  stickerButton.setAttribute('aria-label', t('Stickers'));
  stickerButton.setAttribute('aria-expanded', 'false');
  stickerButton.setAttribute('aria-controls', picker.id);
  stickerButton.innerHTML = '<span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M8 14.5a5 5 0 0 0 8 0M9 9.5h.01M15 9.5h.01"/></svg></span>';
  const attach = button('', form, () => {
    // Older Android builds cannot open a file picker.
    const android = globalThis.ChatLinguaAndroid;
    if (android && typeof android.canPickFiles !== 'function') return showError('Update the Android app to send music and videos.');
    chooser.click();
  });
  attach.className = 'media-attach';
  attach.setAttribute('aria-label', t('Send music or video'));
  attach.innerHTML = '<span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>';
  const chooser = make('input', '', form);
  chooser.type = 'file';
  chooser.accept = '.mp3,.m4a,.mp4,audio/*,video/mp4';
  chooser.hidden = true;
  chooser.addEventListener('change', () => {
    const [file] = chooser.files;
    chooser.value = '';
    if (file && active) sendMedia(active, file);
  });
  const photoButton = button('', form, () => {
    const android = globalThis.ChatLinguaAndroid;
    if (android && typeof android.canPickFiles !== 'function') return showError('Update the Android app to send photos.');
    photoChooser.click();
  });
  photoButton.className = 'photo-attach';
  photoButton.setAttribute('aria-label', t('Send a photo'));
  photoButton.innerHTML = '<span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg></span>';
  // After the chooser for sound and video, which tests and other code find first.
  const photoChooser = make('input', '', form);
  photoChooser.type = 'file';
  photoChooser.accept = 'image/*';
  photoChooser.hidden = true;
  photoChooser.addEventListener('change', () => {
    const [file] = photoChooser.files;
    photoChooser.value = '';
    if (file && active) sendPhoto(active, file);
  });
  const input = make('textarea', '', form);
  input.rows = 2;
  input.maxLength = maxText;
  input.required = true;
  input.placeholder = t('Write a message');
  input.setAttribute('aria-label', input.placeholder);
  const send = make('button', 'Send', form);
  // Stands where Send is while the text box is empty, as in WhatsApp.
  const mic = button('', form, () => active && startRecording(active));
  mic.className = 'voice-record';
  mic.setAttribute('aria-label', t('Record a voice message'));
  mic.innerHTML = '<span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></span>';
  const recorderBar = make('div', '', form);
  recorderBar.className = 'voice-recorder';
  recorderBar.hidden = true;
  const recordDot = make('span', '', recorderBar);
  recordDot.className = 'voice-dot';
  recordDot.setAttribute('aria-hidden', 'true');
  const recordTime = make('span', '', recorderBar);
  recordTime.setAttribute('role', 'timer');
  button('Cancel', recorderBar, () => stopRecording(false));
  const recordSend = button('Send', recorderBar, () => stopRecording(true));
  recordSend.className = 'voice-send';
  // The words recognised so far while recording (stage 8). A div, because the form hides its other children then.
  const recordText = make('div', '', form);
  recordText.className = 'voice-live';
  recordText.hidden = true;
  recordText.setAttribute('aria-live', 'polite');
  function updateVoice() {
    const voice = !input.value.trim() && active?.mode !== 'edit';
    send.hidden = voice;
    mic.hidden = !voice;
  }
  const error = make('p', '', dialog);
  error.setAttribute('role', 'alert');
  error.hidden = true;

  let profile, store, sync, active, online, ready;
  // A chat to open once its contact is known and no call is in the way.
  let wanted;
  let contacts = new Map();
  let counts = {};
  let unreadVersion = 0;
  const buttons = new Map();
  const showError = (message = '') => {
    error.hidden = !message;
    error.textContent = message && t(message);
  };
  function labelButton(node, contact) {
    const count = counts[contact.code];
    node.textContent = count ? t('Message ({count})', { count }) : t('Message');
    node.setAttribute('aria-label', count
      ? t('Message {name}, {count} unread', { name: contact.label, count })
      : t('Message {name}', { name: contact.label }));
  }
  async function refreshUnread() {
    const version = ++unreadVersion;
    const latest = await store.unread();
    if (version !== unreadVersion) return;
    counts = latest;
    for (const [code, node] of buttons) labelButton(node, contacts.get(code));
    onUnread();
  }
  const incoming = document.getElementById('incoming-call');
  const anchor = document.createComment('incoming-call');
  incoming.before(anchor);
  const drafts = new Map();
  const draftsKey = () => 'chatlingua.savedChatDrafts.' + profile;
  function readDrafts() {
    if (!profile) return {};
    try {
      const parsed = JSON.parse(localStorage.getItem(draftsKey()) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  function loadDraft(code) {
    const entry = readDrafts()[code];
    if (!entry || typeof entry !== 'object') return {};
    const text = typeof entry.text === 'string' ? entry.text : '';
    const mode = entry.mode === 'edit' || entry.mode === 'reply' ? entry.mode : undefined;
    const message = mode && entry.message && typeof entry.message === 'object'
      ? { id: entry.message.id, text: entry.message.text, label: entry.message.label }
      : undefined;
    return { text, mode: message ? mode : undefined, message };
  }
  function saveDraft(code, draft) {
    if (!profile) return;
    try {
      const map = readDrafts();
      if (draft?.text || draft?.mode) {
        map[code] = {
          text: draft.text || '',
          ...(draft.mode ? {
            mode: draft.mode,
            message: draft.message ? { id: draft.message.id, text: draft.message.text, label: draft.message.label } : undefined,
          } : {}),
        };
      } else {
        delete map[code];
      }
      if (Object.keys(map).length) localStorage.setItem(draftsKey(), JSON.stringify(map));
      else localStorage.removeItem(draftsKey());
    } catch {}
  }
  const viewport = document.querySelector('meta[name=viewport]');
  const defaultViewport = viewport.content;
  function close() {
    stopRecording(false);
    if (!active) return;
    Object.assign(active.draft, { text: input.value, mode: active.mode, message: active.message });
    saveDraft(active.contact.code, active.draft);
    viewport.content = defaultViewport;
    closePicker();
    active.observer?.disconnect();
    for (const { row } of active.rows.values()) row.release?.();
    active.download.abort();
    for (const translator of active.translators.values()) translator.destroy();
    anchor.after(incoming);
    active = undefined;
    dialog.close();
    log.replaceChildren(kept);
    codeText.textContent = '';
    input.value = '';
    setMode();
  }
  // Escape and Android's Back close the sticker picker before the conversation.
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!picker.hidden) closePicker(true); else close();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || picker.hidden) return;
    event.preventDefault();
    closePicker(true);
  });
  let pickerUrls = [];
  let pickerVersion = 0;
  function closePicker(focus) {
    pickerVersion++;
    picker.hidden = true;
    stickerButton.setAttribute('aria-expanded', 'false');
    grid.replaceChildren();
    for (const url of pickerUrls) URL.revokeObjectURL(url);
    pickerUrls = [];
    if (focus) stickerButton.focus();
  }
  async function openPicker() {
    const screen = active;
    const version = ++pickerVersion;
    picker.hidden = false;
    stickerButton.setAttribute('aria-expanded', 'true');
    const shown = await showStickers({
      grid, empty, label: t('Sticker'), stillOpen: () => version === pickerVersion && active === screen,
      pick(sticker) {
        closePicker();
        sendSticker(screen, sticker);
      },
    });
    if (!shown) return;
    pickerUrls = shown.urls;
    (shown.buttons[0] ?? empty.querySelector('button')).focus();
  }
  // Sends at once. A started reply is answered with the sticker; the text being written stays.
  async function sendSticker(screen, sticker) {
    const replyTo = screen.mode === 'reply' ? screen.message.id : undefined;
    showError();
    try {
      await ready;
      const data = new Uint8Array(await sticker.blob.arrayBuffer());
      if (!validWebp(data)) throw new Error('Not a sticker');
      await sync.sendFile(screen.contact.code, { kind: 'sticker', data, replyTo });
      sent(screen, replyTo);
    } catch {
      if (active === screen) showError('Sticker could not be sent.');
    }
  }
  // Sound or video, sent at once like a sticker.
  async function sendMedia(screen, file) {
    const replyTo = screen.mode === 'reply' ? screen.message.id : undefined;
    showError();
    // Checked before the file is read.
    if (file.size > mediaMaxBytes) return showError('Files in saved chat can be up to 10 MB.');
    try {
      const format = await mediaFormat(file).catch(() => undefined);
      if (active !== screen) return;
      if (!format) return showError('Choose an MP3, M4A or MP4 file.');
      const data = new Uint8Array(await file.arrayBuffer());
      await ready;
      const name = cleanMediaName(file.name, format);
      await sync.sendFile(screen.contact.code, { kind: mediaKind(format), mime: mediaTypes[format], name, data, replyTo });
      sent(screen, replyTo);
    } catch (error) {
      if (active === screen) showError(error?.name === 'QuotaExceededError' ? 'There is not enough space on this device.' : 'File could not be sent.');
    }
  }
  // A photo or GIF, sent at once like a sticker. Photos are made smaller first, and lose where they were taken.
  async function sendPhoto(screen, file) {
    const replyTo = screen.mode === 'reply' ? screen.message.id : undefined;
    showError();
    try {
      let photo;
      try {
        photo = await preparePhoto(file);
      } catch (error) {
        if (active === screen) showError(error.message);
        return;
      }
      if (active !== screen) return;
      const data = new Uint8Array(await photo.blob.arrayBuffer());
      await ready;
      await sync.sendFile(screen.contact.code, { kind: 'photo', mime: photo.mime, data, replyTo });
      sent(screen, replyTo);
    } catch (error) {
      if (active === screen) showError(error?.name === 'QuotaExceededError' ? 'There is not enough space on this device.' : 'Photo could not be sent.');
    }
  }
  // ---- Voice messages: recorded here and sent like a song ----
  const voiceTypes = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
  const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  let recording;
  async function startRecording(screen) {
    if (recording) return;
    showError();
    const mime = globalThis.MediaRecorder && voiceTypes.find(type => MediaRecorder.isTypeSupported(type));
    if (!navigator.mediaDevices?.getUserMedia || !mime) return showError('This device can’t record voice messages.');
    const current = recording = { screen, chunks: [], mime: mime.split(';')[0] };
    form.classList.add('recording');
    recorderBar.hidden = false;
    recordTime.textContent = t('Starting the microphone…');
    recordSend.disabled = true;
    try {
      current.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      if (recording !== current) return;
      stopRecording(false);
      return showError('ChatLingua could not use the microphone.');
    }
    // Cancelled while the microphone was starting.
    if (recording !== current) return current.stream.getTracks().forEach(track => track.stop());
    try {
      current.recorder = new MediaRecorder(current.stream, { mimeType: mime, audioBitsPerSecond: 32_000 });
      current.recorder.addEventListener('dataavailable', event => { if (event.data.size) current.chunks.push(event.data); });
      current.recorder.addEventListener('stop', () => finishRecording(current));
      current.recorder.start(1000);
    } catch {
      stopRecording(false);
      return showError('This device can’t record voice messages.');
    }
    current.started = Date.now();
    recordSend.disabled = false;
    startTranscript(current);
    const tick = () => {
      const seconds = Math.floor((Date.now() - current.started) / 1000);
      recordTime.textContent = clock(Math.min(seconds, voiceMaxSeconds)) + ' / ' + clock(voiceMaxSeconds);
      if (seconds >= voiceMaxSeconds) stopRecording(true);
    };
    tick();
    current.timer = setInterval(tick, 250);
    recordSend.focus();
  }
  // Ends the recording; the microphone is released at once. With send, the recording is sent once the recorder has finished.
  function stopRecording(sendIt) {
    const current = recording;
    if (!current) return;
    recording = undefined;
    current.send = sendIt;
    current.seconds = current.started ? Math.round((Date.now() - current.started) / 1000) : 0;
    clearInterval(current.timer);
    form.classList.remove('recording');
    recorderBar.hidden = true;
    recordText.hidden = true;
    recordText.textContent = '';
    current.transcriptDone = stopTranscript(current, sendIt);
    if (current.recorder?.state === 'recording') current.recorder.stop();
    current.stream?.getTracks().forEach(track => track.stop());
    if (active === current.screen) (sendIt ? input : mic).focus();
  }
  // ---- Transcript while recording (stage 8): the sender's device writes down the words, in their spoken language ----
  function startTranscript(current) {
    const locale = current.locale = current.screen.contact.languages?.spoken || sourceLocale();
    current.finals = [];
    current.interim = '';
    current.restarts = 0;
    const show = () => {
      if (recording !== current) return;
      recordText.textContent = [...current.finals, current.interim].join(' ').trim();
      recordText.hidden = !recordText.textContent;
    };
    if (globalThis.ChatLinguaAndroid) {
      // Live captions in a call already use the recognizer: send this voice message without text.
      if (androidSpeechBusy()) return;
      // Fed from the recording's own microphone stream, so the recorder and the recognizer share one microphone.
      const recognition = androidRecognition(current.stream, locale, {
        onready() {},
        onresult(text) { if (text?.trim()) { current.finals.push(text.trim()); show(); } },
        onerror() {},
        onend() {
          // The recognizer ends after a pause; start it again while still recording.
          if (recording === current && ++current.restarts < 30) setTimeout(() => { if (recording === current) recognition.start(); }, 200);
          else current.transcriptEnded?.();
        },
      });
      current.recognition = recognition;
      recognition.start();
      return;
    }
    const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    if (!Recognition) return;
    const recognition = new Recognition();
    recognition.lang = locale;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = event => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) { if (result[0].transcript.trim()) current.finals.push(result[0].transcript.trim()); }
        else interim += result[0].transcript;
      }
      current.interim = interim;
      show();
    };
    // Errors that won't go away (no permission, unsupported language) stop the restarts, so they can't loop.
    recognition.onerror = event => { if (/not-allowed|not-supported|network/.test(event.error)) current.recognitionFailed = true; };
    recognition.onend = () => {
      if (recording === current && !current.recognitionFailed && ++current.restarts < 30) { try { recognition.start(); } catch {} }
      else current.transcriptEnded?.();
    };
    current.recognition = recognition;
    try { recognition.start(); } catch { current.recognition = undefined; }
  }
  // Waits up to 1.5 s for the last words, then releases the recognizer. Resolves with the text, or '' when cancelled.
  function stopTranscript(current, keep) {
    const recognition = current.recognition;
    if (!recognition) return Promise.resolve('');
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        current.transcriptEnded = undefined;
        if (recognition.destroy) recognition.destroy();
        else try { recognition.abort(); } catch {}
        resolve(keep ? current.finals.join(' ').trim() : '');
      };
      const timer = setTimeout(finish, keep ? 1500 : 0);
      current.transcriptEnded = finish;
      if (!keep) return;
      // A browser recognizer finalises what it heard on stop(); Android's ends by itself once the microphone stops.
      if (!recognition.destroy) try { recognition.stop(); } catch { finish(); }
    });
  }

  async function finishRecording(current) {
    const { screen } = current;
    if (!current.send || active !== screen) return;
    if (current.seconds < 1) return showError('The recording was too short.');
    const replyTo = screen.mode === 'reply' ? screen.message.id : undefined;
    try {
      const blob = new Blob(current.chunks, { type: current.mime });
      if (blob.size > mediaMaxBytes) return showError('Files in saved chat can be up to 10 MB.');
      const data = new Uint8Array(await blob.arrayBuffer());
      await ready;
      const seconds = Math.min(voiceMaxSeconds, current.seconds);
      const message = await sync.sendFile(screen.contact.code, { kind: 'voice', mime: current.mime, seconds, data, replyTo });
      sent(screen, replyTo);
      // The words follow on their own; a voice message is never held back or lost because of them.
      const text = (await current.transcriptDone)?.slice(0, maxText).trim();
      if (text && message?.id && current.locale) {
        sync.sendTranscript(screen.contact.code, message.id, { text, locale: current.locale }).catch(() => {});
      }
    } catch (error) {
      if (active === screen) showError(error?.name === 'QuotaExceededError' ? 'There is not enough space on this device.' : 'Voice message could not be sent.');
    }
  }
  function sent(screen, replyTo) {
    if (active !== screen) return;
    if (replyTo && screen.message?.id === replyTo) setMode();
    screen.scrollToEnd = true;
    refresh();
  }
  function setMode(mode, message, persist = true) {
    context.replaceChildren();
    if (active) {
      active.mode = mode;
      active.message = message;
    }
    send.textContent = t(mode === 'edit' ? 'Save' : 'Send');
    // Edits are for text only.
    stickerButton.disabled = attach.disabled = photoButton.disabled = mode === 'edit';
    if (mode === 'edit') closePicker();
    if (mode) {
      make('span', mode === 'edit' ? 'Editing message' : 'Replying to message', context);
      if (mode === 'reply') make('blockquote', '', context).textContent = message.text ?? message.label ?? t('Sticker');
      button(mode === 'edit' ? 'Cancel editing' : 'Cancel reply', context, () => {
        if (mode === 'edit') input.value = '';
        setMode();
        input.focus();
      });
      if (mode === 'edit') input.value = message.text;
      input.focus();
    }
    updateVoice();
    if (active && persist) {
      Object.assign(active.draft, { text: input.value, mode, message });
      saveDraft(active.contact.code, active.draft);
    }
  }
  input.addEventListener('input', () => {
    updateVoice();
    if (!active) return;
    active.draft.text = input.value;
    saveDraft(active.contact.code, active.draft);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const screen = active;
    const text = input.value.trim();
    if (!screen || !text || send.disabled) return;
    const draft = screen.draft;
    draft.sending = true;
    send.disabled = true;
    input.readOnly = true;
    showError();
    try {
      await ready;
      const locale = screen.contact.languages?.spoken || sourceLocale();
      if (screen.mode === 'edit') await sync.edit(screen.contact.code, screen.message.id, { text, locale });
      else await sync.send(screen.contact.code, { text, locale, replyTo: screen.message?.id });
      Object.assign(draft, { text: '', mode: undefined, message: undefined });
      saveDraft(screen.contact.code, draft);
      if (active?.draft === draft) {
        input.value = '';
        active.scrollToEnd = true;
        refresh();
        setMode();
      }
    } catch {
      if (active?.draft === draft) showError('Could not save the message.');
    } finally {
      draft.sending = false;
      if (active?.draft === draft) {
        send.disabled = false;
        input.readOnly = false;
        input.focus();
      }
    }
  });

  const targetFor = screen => screen.contact.languages?.target || targetLocale();
  const onlineAllowed = () => localStorage.getItem(onlineSetting) === '1';

  async function savedBrowserTranslator(source, target, signal) {
    const api = globalThis.Translator;
    const pair = { sourceLanguage: source, targetLanguage: target };
    const unsupported = !api || await api.availability?.(pair) === 'unavailable';
    if (unsupported) {
      if (!onlineAllowed()) throw new Error('online-disabled');
      return serverTranslator(source, target);
    }
    try {
      return await api.create({ ...pair, signal });
    } catch (error) {
      if (signal.aborted || error.name === 'NotAllowedError') throw error;
      // A cold download can fail while Chrome still offers this pair. Retry once locally.
      if (await api.availability?.(pair) !== 'downloadable') throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
      signal.throwIfAborted();
      return api.create({ ...pair, signal });
    }
  }

  function queueTranslation(screen, message, target, retry = false) {
    const revision = JSON.stringify([message.id, message.edited, message.text, message.locale, target]);
    if (!retry && screen.attempts.has(revision)) return;
    screen.attempts.add(revision);
    screen.queue = screen.queue.then(async () => {
      if (active !== screen || targetFor(screen) !== target) return;
      const source = message.locale.split('-')[0];
      const language = target.split('-')[0];
      const pair = source + ':' + language;
      let translator = screen.translators.get(pair);
      if (translator?.online && !onlineAllowed()) {
        screen.translators.delete(pair);
        translator = undefined;
      }
      if (!translator) {
        if (globalThis.ChatLinguaAndroid) {
          for (const previous of screen.translators.values()) previous.destroy();
          screen.translators.clear();
          translator = await androidTranslator(source, language);
        } else translator = await savedBrowserTranslator(source, language, screen.download.signal);
        if (active !== screen) { translator?.destroy(); return; }
        screen.translators.set(pair, translator);
      }
      if (targetFor(screen) !== target || (translator.online && !onlineAllowed())) return;
      let text;
      try {
        text = await translateText(translator, message.text);
      } catch (error) {
        if (screen.translators.get(pair) === translator) screen.translators.delete(pair);
        translator.destroy();
        throw error;
      }
      if (!text?.trim()) throw new Error();
      if (active === screen && targetFor(screen) === target &&
          await store.saveTranslation(message, { text, target, online: !!translator.online })) {
        await refresh();
      }
    }).catch(reason => {
      if (active === screen && targetFor(screen) === target) showError(reason.message === 'online-disabled'
        ? 'For online translation, enable “Allow online translation for saved chats” under Translation.'
        : 'Tap the message and choose Translate to retry the language download.');
    });
  }

  // Loads a row's file only once the row is close to being seen, so a long chat doesn't read all its stickers at once.
  function whenNear(screen, row, load) {
    if (!globalThis.IntersectionObserver) return load();
    screen.observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        screen.observer.unobserve(entry.target);
        entry.target.load();
      }
    }, { root: log, rootMargin: '300px' });
    row.load = load;
    screen.observer.observe(row);
  }

  // The quote or reply preview of a sticker, sound or video.
  const fileLabel = file => file.kind === 'sticker' ? t('Sticker')
    : file.kind === 'photo' ? photoLabel(file.mime, t)
    : file.kind === 'voice' ? '🎤 ' + t('Voice message') + ' · ' + clock(file.seconds)
    : mediaLabel({ format: file.mime === mediaTypes.mp4 ? 'mp4' : 'm4a', name: file.name });

  // A sticker, photo, sound or video. When the message changes, the row is updated in place by row.update, so that a player which is
  // playing, or an image that is shown, is never replaced. row.showNote shows a change of progress.
  function renderFile(row, body, message) {
    const screen = active;
    const { kind } = message.file;
    // Stickers and photos are images; sound and video have a name and a player.
    const media = kind !== 'sticker' && kind !== 'photo';
    const withNote = kind !== 'sticker';
    row.classList.add('chat-file');
    row.tabIndex = 0;
    row.addEventListener('click', event => { if (!event.target.closest('button, audio, video, .chat-photo')) row.focus(); });
    let current = message;
    let player, url, photo;
    let released = false;
    let started = false;
    let unavailable = false;
    let unplayable = false;
    if (media) {
      const name = make('span', '', body);
      name.className = 'chat-media-name';
      name.textContent = fileLabel(message.file);
    }
    const note = make('span', '', body);
    if (withNote) note.className = 'chat-media-status';
    const noteText = () => {
      const { waiting, gone } = current.file;
      const percent = screen.progress.get(current.id);
      if (gone || unavailable) return t('This file is no longer available.');
      if (waiting) return percent === undefined ? t('Loading…') : t('Receiving… {percent}%', { percent });
      if (unplayable) return kind === 'photo' ? t('This device can’t show this photo.') : t('This device can’t play this file.');
      return withNote && current.from === 'me' && current.state === 'queued' && percent !== undefined ? t('Sending… {percent}%', { percent }) : '';
    };
    row.showNote = () => {
      note.textContent = noteText();
      note.hidden = !note.textContent;
    };

    const actions = make('footer', '', row);
    let actionsFor;
    const showActions = () => {
      const { from, state, file: { waiting, gone } } = current;
      const mine = from === 'me';
      const retry = mine && ['expired', 'failed'].includes(state);
      const save = kind === 'sticker' && !mine && !waiting && !gone;
      // Buttons are only replaced when they change, so one that has focus keeps it.
      const key = [mine, retry, save, current.reactions?.me?.emoji].join();
      if (actionsFor === key) return;
      actionsFor = key;
      actions.replaceChildren();
      addReactionBar(actions, current);
      button('Reply', actions, () => setMode('reply', { id: current.id, label: fileLabel(current.file) }));
      if (save) {
        button('Save sticker', actions, async () => {
          showError();
          try {
            const data = await store.file(current.chat, current.from, current.id);
            const result = data && await addSticker(data);
            if (result !== 'added' && result !== 'duplicate') throw new Error('Not saved');
            status.textContent = t('Sticker saved');
          } catch {
            showError('Could not import stickers.');
          }
        });
      }
      if (mine) {
        button('Delete', actions, () => {
          if (confirm(t('Delete this message for both of you?'))) act('remove', current.id);
        });
        if (retry) button('Retry', actions, () => act('retry', current.id));
      }
    };

    row.release = () => {
      released = true;
      screen.observer?.unobserve(row);
      if (player) {
        player.pause();
        player.removeAttribute('src');
        player.load();
      }
      if (url) URL.revokeObjectURL(url);
      url = photo = undefined;
    };
    async function load() {
      let data;
      try { data = await store.file(current.chat, current.from, current.id); } catch { /* shown as unavailable */ }
      if (released || active !== screen) return;
      if (!data) {
        unavailable = true;
        return row.showNote();
      }
      // Only what really is a JPEG or GIF is ever shown.
      if (kind === 'photo' && !validPhoto(data, current.file.mime)) {
        unplayable = true;
        return row.showNote();
      }
      const blob = new Blob([data], { type: current.file.mime });
      url = URL.createObjectURL(blob);
      if (kind === 'photo') photo = blob;
      const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 200;
      if (media) {
        player = make(current.file.kind === 'video' ? 'video' : 'audio');
        player.className = 'chat-media';
        player.controls = true;
        player.playsInline = true;
        player.preload = 'metadata';
        player.setAttribute('aria-label', current.file.name ?? fileLabel(current.file));
        // One at a time.
        player.addEventListener('play', () => {
          for (const other of log.querySelectorAll('.chat-media')) if (other !== player) other.pause();
        });
        player.addEventListener('error', () => {
          if (released) return;
          unplayable = true;
          row.showNote();
        });
        if (follow) player.addEventListener('loadedmetadata', () => { log.scrollTop = log.scrollHeight; }, { once: true });
        player.src = url;
        note.before(player);
      } else {
        const image = make('img');
        image.className = kind === 'photo' ? 'chat-photo' : 'chat-sticker';
        image.alt = fileLabel(current.file);
        image.src = url;
        if (kind === 'photo') {
          const open = () => photo && openPhotoViewer(photo, fileLabel(current.file), t);
          image.tabIndex = 0;
          image.setAttribute('role', 'button');
          image.addEventListener('click', open);
          image.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            open();
          });
          image.addEventListener('error', () => {
            if (released) return;
            unplayable = true;
            row.showNote();
          });
        }
        if (follow) image.addEventListener('load', () => { log.scrollTop = log.scrollHeight; }, { once: true });
        body.append(image);
      }
      row.showNote();
    }
    // The file is read once the row is near, and once it has arrived.
    const start = () => {
      if (started || current.file.waiting || current.file.gone) return;
      started = true;
      whenNear(screen, row, load);
    };
    row.update = (next, quoted) => {
      current = next;
      showTime(row.querySelector('time'), next);
      showReceipt(row.querySelector('small'), next);
      showQuote(row, next, quoted);
      showActions();
      showTranscript(row, actions, next, screen);
      showGiven(row, next);
      row.showNote();
      start();
    };
    showActions();
    showTranscript(row, actions, message, screen);
    showGiven(row, message);
    row.showNote();
    start();
    return row;
  }

  // The words of a voice message under its player (stage 8): mine as said, theirs translated like a typed message.
  // Rebuilt on each update; the player above it is never touched.
  function showTranscript(row, actions, message, screen) {
    let box = row.querySelector(':scope > .voice-transcript');
    if (message.file?.kind !== 'voice' || !message.text || message.deleted) return box?.remove();
    if (!box) {
      box = make('div');
      box.className = 'voice-transcript';
      actions.before(box);
    }
    box.replaceChildren();
    const text = make('p', '', box);
    text.dir = 'auto';
    text.textContent = message.text;
    const target = targetFor(screen);
    if (message.from === 'me' || !message.locale || message.locale.split('-')[0] === target.split('-')[0]) return;
    if (message.translation?.target === target) {
      text.textContent = message.translation.text;
      if (message.translation.online) text.title = t('Translated online');
      const original = make('p', '', box);
      original.className = 'chat-original';
      original.dir = 'auto';
      original.textContent = message.text;
      original.hidden = !showOriginal();
      const toggle = button(original.hidden ? 'Show original' : 'Hide original', box, () => {
        original.hidden = !original.hidden;
        toggle.textContent = t(original.hidden ? 'Show original' : 'Hide original');
      });
      toggle.className = 'voice-transcript-toggle';
    } else {
      // The original shows while it is being translated.
      text.classList.add('translating');
      const retry = button('Translate', box, () => queueTranslation(screen, message, target, true));
      retry.className = 'voice-transcript-toggle';
      queueTranslation(screen, message, target);
    }
  }

  function addReactionBar(actions, message) {
    // A message that never arrived can't be reacted to.
    if (['expired', 'failed'].includes(message.state)) return;
    actions.append(reactionBar(t, message.reactions?.me?.emoji, emoji => {
      document.activeElement?.blur();
      act('react', message.id, { mine: message.from === 'me', emoji });
    }));
  }
  const showGiven = (row, { reactions }) =>
    showReactions(row, [[t('You'), reactions?.me?.emoji], [active.contact.label, reactions?.them?.emoji]]);

  function showTime(time, message) {
    time.dateTime = new Date(message.at).toISOString();
    time.textContent = new Date(message.at).toLocaleString(interfaceLocale, { dateStyle: 'short', timeStyle: 'short' });
  }
  // Updates the ticks of my message, or adds or removes them.
  function showReceipt(meta, message) {
    let receipt = meta.querySelector('.conversation-receipt');
    if (message.from !== 'me' || message.deleted || !delivery[message.state]) return receipt?.remove();
    receipt ??= make('span', '', meta);
    const [label, ticks] = delivery[message.state];
    receipt.className = 'conversation-receipt';
    receipt.dataset.state = message.state;
    receipt.textContent = ticks;
    receipt.title = t(label);
    receipt.setAttribute('aria-label', t(label));
  }
  // The quote of the message this one answers, between the line above and the text.
  function showQuote(row, message, quoted) {
    let quote = row.querySelector(':scope > blockquote');
    if (!message.replyTo || message.deleted) return quote?.remove();
    if (!quote) {
      quote = make('blockquote');
      row.querySelector('small').after(quote);
    }
    quote.textContent = quoted?.deleted ? t('Message deleted') : quoted?.file ? fileLabel(quoted.file) : quoted?.text ?? t('Original message unavailable');
  }

  function renderMessage(message, quoted) {
    const mine = message.from === 'me';
    const row = make('article');
    row.className = 'chat-message' + (mine ? ' from-self' : '') + (message.deleted ? ' deleted' : '');
    const meta = make('small', '', row);
    const time = make('time', '', meta);
    showTime(time, message);
    if (message.edited && !message.deleted) meta.append(' · ' + t('edited'));
    showReceipt(meta, message);
    showQuote(row, message, quoted);
    const body = make('div', '', row);
    body.dir = 'auto';
    body.textContent = message.deleted ? t('Message deleted')
      : message.kind === 'key-changed' ? t('Your contact’s encryption key changed.')
      : message.kind === 'unreadable' ? t('This message could not be decrypted.')
      : message.kind === 'unsupported' ? t('Update ChatLingua to see this.')
      // A voice message's words are shown under its player (showTranscript), not here.
      : message.file ? '' : message.text;
    if (message.kind || message.deleted) return row;
    if (message.file) return renderFile(row, body, message);

    const original = make('div', '', row);
    original.className = 'chat-original';
    original.dir = 'auto';
    original.hidden = true;
    original.textContent = message.text;
    row.tabIndex = 0;
    row.addEventListener('click', event => { if (!event.target.closest('button')) row.focus(); });
    const actions = make('footer', '', row);
    addReactionBar(actions, message);
    showGiven(row, message);
    button('Reply', actions, () => setMode('reply', message));
    const screen = active;
    const target = targetFor(screen);
    if (!mine && message.locale && message.locale.split('-')[0] !== target.split('-')[0]) {
      if (message.translation?.target === target) {
        body.textContent = message.translation.text;
        if (message.translation.online) body.title = t('Translated online');
        original.hidden = !showOriginal();
        const toggle = button(original.hidden ? 'Show original' : 'Hide original', actions, () => {
          original.hidden = !original.hidden;
          toggle.textContent = t(original.hidden ? 'Show original' : 'Hide original');
        });
      } else {
        button('Translate', actions, () => queueTranslation(screen, message, target, true));
        queueTranslation(screen, message, target);
      }
    }
    if (mine) {
      button('Edit', actions, () => setMode('edit', message));
      button('Delete', actions, () => {
        if (confirm(t('Delete this message for both of you?'))) act('remove', message.id);
      });
      if (['expired', 'failed'].includes(message.state)) button('Retry', actions, () => act('retry', message.id));
    }
    return row;
  }

  function act(action, id, ...details) {
    const screen = active;
    showError();
    sync[action](screen.contact.code, id, ...details).catch(() => {
      if (active === screen) showError('Could not save the message.');
    });
  }
  async function refresh(loadingOlder = false) {
    const screen = active;
    if (!screen) return;
    const version = ++screen.version;
    try {
      await ready;
      const code = screen.contact.code;
      const [history, peer] = await Promise.all([store.history(code, { limit: screen.limit + 1 }), store.contact(code)]);
      const key = peer?.keys?.at(-1);
      const safetyValue = key && await safetyCode(await store.identity(profile), { profile: code, key });
      if (active !== screen || version !== screen.version) return;
      title.textContent = screen.contact.label;
      status.textContent = Object.hasOwn(blockedText, peer?.blocked)
        ? t(blockedText[peer.blocked], { name: screen.contact.label })
        : online !== false ? '' : t('Offline. Messages will send when you reconnect.');
      codeText.textContent = safetyValue || t('Available after exchanging messages.');
      older.hidden = history.length <= screen.limit;
      if (!older.hidden) history.shift();
      kept.hidden = !older.hidden;
      const prevHeight = log.scrollHeight;
      const prevTop = log.scrollTop;
      const follow = prevHeight - prevTop - log.clientHeight < 35;
      const target = targetFor(screen);
      if (screen.lastTarget !== target) {
        screen.lastTarget = target;
        screen.attempts.clear();
      }
      const byId = new Map(history.map(message => [message.id, message]));
      const next = new Map();
      let cursor = kept.nextSibling;
      for (const message of history) {
        const id = message.from + ':' + message.id;
        const quote = byId.get(message.replyTo);
        const signature = JSON.stringify([message, quote, targetFor(screen), showOriginal()]);
        const old = screen.rows.get(id);
        // A file's row is updated where it is, so its player keeps playing.
        const inPlace = old?.signature !== signature && old?.row.update && message.file && !message.deleted;
        if (inPlace) old.row.update(message, quote);
        const row = inPlace || old?.signature === signature ? old.row : renderMessage(message, quote);
        if (old && old.row === cursor && old.row !== row) old.row.replaceWith(row);
        else if (row !== cursor) {
          // Moving a player would pause it, so the rows in front of it move instead.
          if (row.querySelector('audio, video') && cursor && cursor.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) {
            const before = [];
            for (let node = cursor; node !== row; node = node.nextSibling) before.push(node);
            row.after(...before);
          } else log.insertBefore(row, cursor);
        }
        if (old && old.row !== row) {
          old.row.remove();
          old.row.release?.();
        }
        cursor = row.nextSibling;
        next.set(id, { row, signature });
      }
      for (const [id, { row }] of screen.rows) {
        if (next.has(id)) continue;
        row.remove();
        row.release?.();
      }
      screen.rows = next;
      if (loadingOlder) log.scrollTop = prevTop + log.scrollHeight - prevHeight;
      else if (follow || screen.scrollToEnd) log.scrollTop = log.scrollHeight;
      screen.scrollToEnd = false;
      if (document.hidden) return;
      clearNotification(code);
      if (history.some(message => message.unread)) await sync.markRead(code);
    } catch {
      if (active === screen) showError('Could not load the conversation.');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });

  function show(contact) {
    stopRecording(false);
    if (!ready) initialize();
    const draft = drafts.get(contact.code) || loadDraft(contact.code);
    drafts.set(contact.code, draft);
    active = { draft, contact, limit: 50, rows: new Map(), version: 0, progress: new Map(),
      download: new AbortController(), attempts: new Set(), translators: new Map(), queue: Promise.resolve() };
    title.textContent = contact.label;
    status.textContent = '';
    older.hidden = true;
    safety.open = options.open = false;
    send.disabled = input.readOnly = !!draft.sending;
    showError();
    dialog.prepend(incoming);
    viewport.content = defaultViewport + ', interactive-widget=resizes-content';
    dialog.showModal();
    setMode(draft?.mode, draft?.message, false);
    input.value = draft?.text || '';
    updateVoice();
    input.focus();
    refresh();
  }
  function showWanted() {
    const contact = contacts.get(wanted);
    if (!contact || !canCall()) return;
    wanted = undefined;
    if (active?.contact.code === contact.code) return refresh();
    close();
    show(contact);
  }

  function initialize() {
    const owner = profile;
    ready = openChatStore().then(database => {
      if (profile !== owner) return database.close();
      store = database;
      sync = createChatSync({ store, profile, onChange(code) {
        refreshUnread().catch(() => {});
        if (active?.contact.code === code) refresh();
      }, onProgress(code, id, percent) {
        if (active?.contact.code !== code) return;
        if (percent === undefined) active.progress.delete(id); else active.progress.set(id, percent);
        for (const from of ['me', 'them']) active.rows.get(from + ':' + id)?.row.showNote?.();
      }, onStatus(connected) {
        online = connected;
        onConnection(connected);
        refresh();
      }, onCalls });
      sync.start();
      return refreshUnread();
    });
    ready.catch(() => { if (owner === profile) ready = undefined; });
  }

  return {
    close,
    unread: code => counts[code] ?? 0,
    // Opens the chat with this contact, for example from a notification.
    open(code) {
      wanted = code;
      showWanted();
    },
    setContacts(state) {
      contacts = new Map(state.contacts.map(contact => [contact.code, contact]));
      if (!contacts.has(wanted)) wanted = undefined;
      for (const code of buttons.keys()) if (!contacts.has(code)) buttons.delete(code);
      if (active) {
        const updated = contacts.get(active.contact.code);
        if (updated) {
          const previous = targetFor(active);
          active.contact = updated;
          if (targetFor(active) !== previous) refresh();
        }
        else close();
      }
      dial.disabled = !canCall();
      if (active) title.textContent = active.contact.label;
      if (profile === state.code) return showWanted();
      close();
      sync?.stop();
      store?.close();
      sync = store = undefined;
      counts = {};
      online = undefined;
      onConnection(false);
      unreadVersion++;
      drafts.clear();
      profile = state.code;
      initialize();
      showWanted();
    },
    contactButton(contact) {
      const node = button('Message', null, () => {
        const current = contacts.get(contact.code);
        if (current) show(current);
      });
      node.className = 'conversation-open';
      buttons.set(contact.code, node);
      labelButton(node, contact);
      return node;
    },
  };
}
