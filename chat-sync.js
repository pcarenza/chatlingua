// Keeps saved chats in step with the server: encrypts and sends the queue, receives, confirms and retries.
// The message frames are described at the top of messages.js.
import { decryptMessage, decryptPart, encryptMessage, encryptPart, filePart } from './chat-crypto.js';

const pingEvery = 30_000;
const replyWithin = 15_000;
const longestWait = 60_000;
// How often to try again when a contact can't be messaged, for example because they haven't added me back.
const blockedRetry = 5 * 60_000;
const batch = 100;
const day = 86_400_000;
// How often to try again to fetch files that didn't come.
const downloadRetry = 5 * 60_000;
const partTag = 16;
// What the server can say about a file that decides what happens to the message.
const uploadProblems = ['not-contact', 'not-mutual', 'full', 'invalid'];

// profile is my contact code. onChange(code) runs when a chat changed, onStatus(online) when the connection does,
// onCalls() when a call started or stopped ringing, and onProgress(code, id, percent) while a file is on its way. Progress
// is only told to the screen, never saved, and percent is undefined once there is nothing to show.
export function createChatSync({ store, profile, onChange = () => {}, onStatus = () => {}, onCalls = () => {}, onProgress = () => {} }) {
  const stopping = new AbortController();
  const { signal } = stopping;
  // Every tab can write messages, but only the one holding the lock sends and receives.
  const channel = new BroadcastChannel('chatlingua-chat');
  let link;
  let leader = false;
  let connected;
  let grace;
  const report = online => {
    clearTimeout(grace);
    connected = online;
    onStatus(online);
    if (!signal.aborted) channel.postMessage({ profile, online });
  };
  let wake = () => {};
  // Which tabs are on screen, so the server knows whether a message needs a notification.
  const tab = crypto.randomUUID();
  const shown = new Set();
  const others = new Set();
  // A tab that is closed or crashes may not get to say so, but it always loses its lock.
  const lockOf = id => 'chatlingua-tab-' + id;
  let present = false;
  const see = (id, visible) => {
    if (visible) shown.add(id); else shown.delete(id);
    link?.visible();
    if (id === tab || others.has(id)) return;
    others.add(id);
    navigator.locks.request(lockOf(id), { signal }, () => {
      others.delete(id);
      shown.delete(id);
      link?.visible();
    }).catch(() => {});
  };
  const tellShown = visible => {
    if (!present) return;
    see(tab, visible);
    if (!signal.aborted) channel.postMessage({ profile, tab, visible });
  };
  const onVisibility = () => tellShown(!document.hidden);
  const onPageHide = () => tellShown(false);

  const changed = chat => {
    onChange(chat);
    if (!signal.aborted) channel.postMessage({ changed: chat });
  };
  const progress = (chat, id, percent) => {
    onProgress(chat, id, percent);
    if (!signal.aborted) channel.postMessage({ progress: { chat, id, percent } });
  };
  const push = () => {
    if (link) link.push(); else if (!signal.aborted) channel.postMessage({ push: true });
  };
  channel.onmessage = ({ data }) => {
    if (data.profile === profile) {
      if (data.askStatus && leader && connected !== undefined) channel.postMessage({ profile, online: connected });
      if (!leader && typeof data.online === 'boolean') onStatus(data.online);
      if (data.calls) onCalls();
      if (data.tab) see(data.tab, data.visible);
      if (data.askShown) onVisibility();
    }
    if (data.changed) onChange(data.changed);
    if (data.progress) onProgress(data.progress.chat, data.progress.id, data.progress.percent);
    if (data.push) link?.push();
  };

  // Once a day, deletes messages that are too old. It goes by the server's clock, and does nothing if this device's clock
  // is far off, because the times saved with the messages would be wrong too.
  let cleaned;
  async function cleanUp() {
    // Half a day, so reconnecting doesn't repeat it and the daily timer is never too early.
    if (cleaned !== undefined && Math.abs(Date.now() - cleaned) < day / 2) return;
    const response = await fetch('/version', { cache: 'no-store' });
    const now = Date.parse(response.headers.get('Date'));
    if (!response.ok || !(Math.abs(now - Date.now()) < day)) return;
    for (const chat of await store.prune(now)) changed(chat);
    await store.pruneFiles();
    cleaned = Date.now();
  }

  // Best effort: a file left on the server is deleted after 7 days anyway.
  const forget = (sender, id) => {
    if (!signal.aborted) fetch('/api/files/' + sender + '/' + id, { method: 'DELETE', signal: AbortSignal.timeout(30_000) }).catch(() => {});
  };

  // Runs one connection and resolves when it ends.
  async function connect() {
    const me = await store.identity(profile);
    const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/messages/socket');
    const waiting = new Map();
    const timers = new Set();
    let ready = false;
    let over = false;
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    // Ends uploads and downloads with the connection.
    const stopped = new AbortController();

    const end = code => {
      if (over) return;
      over = true;
      stopped.abort();
      for (const timer of timers) clearTimeout(timer);
      for (const { reject } of [...waiting.values()]) reject(new Error('Disconnected'));
      link = undefined;
      signal.removeEventListener('abort', end);
      // Don't wait for a dead connection to finish closing.
      socket.close();
      if (ready) report(false);
      finish({ ready, replaced: code === 4001 });
    };
    const cancel = timer => {
      clearTimeout(timer);
      timers.delete(timer);
    };
    const later = (work, delay) => {
      const timer = setTimeout(() => { timers.delete(timer); work(); }, delay);
      timers.add(timer);
      return timer;
    };
    const tell = (type, frame) => socket.send(JSON.stringify({ type, ...frame }));
    // Sends a frame and waits for the answer given under the same name.
    const ask = (name, type, frame) => new Promise((resolve, reject) => {
      if (over) return reject(new Error('Disconnected'));
      const timer = later(() => end(), replyWithin);
      const settle = action => value => { cancel(timer); waiting.delete(name); action(value); };
      waiting.set(name, { resolve: settle(resolve), reject: settle(reject) });
      tell(type, frame);
    });
    const answer = (name, value) => waiting.get(name)?.resolve(value);

    // Uploads the parts of a file that the server is missing. Returns undefined when it is all there, { cancelled } if the
    // message was deleted meanwhile, or { code } for why it can't be done. Aborting stop ends the part being sent.
    async function upload({ seq, id, chat, file: { key, size } }, stop) {
      const data = await store.file(chat, 'me', id);
      if (data?.length !== size) return await store.pending(seq) ? { code: 'invalid' } : { cancelled: true };
      const parts = Math.ceil(size / filePart);
      const send = (path, init, ...cancel) => fetch('/api/files/' + path, { ...init, signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(60_000), ...cancel]) });
      const problem = async response => {
        const { code } = await response.json().catch(() => ({}));
        return { code: uploadProblems.includes(code) ? code : 'upload' };
      };
      const start = await send(id, { method: 'POST', body: JSON.stringify({ to: chat, size: size + parts * partTag, parts }) });
      if (!start.ok) return problem(start);
      const { missing } = await start.json();
      let done = parts - missing.length;
      progress(chat, id, Math.floor(done / parts * 100));
      for (const part of missing) {
        if (!await store.pending(seq)) {
          forget(profile, id);
          return { cancelled: true };
        }
        const bytes = await encryptPart(data.subarray(part * filePart, (part + 1) * filePart), { key, id, part, parts });
        const saved = await send(id + '/' + part, { method: 'PUT', body: bytes }, stop.signal);
        // Gone from the server: deleted by the user meanwhile, or it ran out of time.
        if (saved.status === 404 && !await store.pending(seq)) return { cancelled: true };
        if (!saved.ok) return problem(saved);
        progress(chat, id, Math.floor(++done / parts * 100));
      }
    }

    // Files are uploaded one at a time, in the order they were queued and apart from the messages. Texts go out meanwhile,
    // and a message about a file is sent once the file is all there. A file that can't be uploaded is tried again later.
    const uploaded = new Set();
    const failedUploads = new Set();
    const blockedUploads = new Set();
    const missingAnswers = new Map();
    let uploadRunning = false;
    let uploadAgain = false;
    let uploadRetry;
    // The file being uploaded.
    let current;
    const uploadLater = () => {
      uploadRetry ??= later(() => {
        uploadRetry = undefined;
        failedUploads.clear();
        blockedUploads.clear();
        uploadFiles();
      }, blockedRetry);
    };
    async function uploadFiles() {
      uploadAgain = true;
      if (uploadRunning) {
        // A file that was deleted meanwhile stops at once.
        const running = current;
        if (running) store.pending(running.seq).then(pending => { if (!pending) running.stop.abort(); }).catch(() => {});
        return;
      }
      uploadRunning = true;
      try {
        while (!over) {
          uploadAgain = false;
          const item = (await store.queued()).find(({ id, chat, payload }) => payload.type === 'file' &&
            !uploaded.has(id) && !failedUploads.has(id) && !blockedUploads.has(chat));
          if (!item) {
            if (uploadAgain) continue;
            break;
          }
          const { seq, id, chat } = item;
          current = { seq, stop: new AbortController() };
          // A failed upload must not end the connection, or the same file would hold up everyone's messages each time.
          const problem = await upload({ seq, id, chat, file: item.payload.file }, current.stop).catch(async error => {
            if (over) throw error;
            if (await store.pending(seq)) return { code: 'upload' };
            forget(profile, id);
            return { cancelled: true };
          });
          current = undefined;
          if (!problem) {
            uploaded.add(id);
            sendQueue();
            continue;
          }
          progress(chat, id, undefined);
          if (problem.code === 'invalid') {
            await store.failed(id);
            changed(chat);
          } else if (['not-contact', 'not-mutual', 'full'].includes(problem.code)) {
            blockedUploads.add(chat);
            uploadLater();
            await store.setBlocked(chat, problem.code);
            changed(chat);
          } else if (!problem.cancelled) {
            failedUploads.add(id);
            uploadLater();
          }
        }
      } catch {
        end();
      } finally {
        uploadRunning = false;
        current = undefined;
      }
    }

    // Returns undefined once the server has it, or the reason it can't be sent. A message about a file is only sent once
    // the file is uploaded.
    async function sendItem({ seq, id, chat, payload: queued }) {
      let devices = (await store.contact(chat))?.devices ?? [];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!devices.length) {
          const reply = await ask('keys:' + chat, 'keys', { profile: chat });
          if (reply.code) return reply;
          devices = reply.devices;
          if (!devices.length) return { code: 'no-device' };
        }
        // The server allows one device per person for now.
        const { id: device, key } = devices.at(-1);
        const payload = await store.startSending(seq, device);
        if (!payload) {
          if (queued.type === 'file') forget(profile, id);
          return;
        }
        const body = await encryptMessage(payload, {
          id, privateKey: me.privateKey, from: me, to: { profile: chat, device, key },
        });
        // A new sticker is a message like any other, so it makes a notification. Edits, reactions and deletes don't.
        const reply = await ask('send:' + id, 'send', { id, to: chat, device, body,
          ...payload.type === 'file' ? { file: true } : payload.type !== 'text' && { quiet: true } });
        if (reply.code !== 'device-changed') return reply.code ? reply : undefined;
        devices = reply.devices;
      }
      return { code: 'no-device' };
    }

    // One message at a time, so they arrive in order. A contact who can't be messaged doesn't hold up the others.
    let sending = false;
    let again = false;
    let retryTimer;
    const sendLater = delay => {
      cancel(retryTimer);
      retryTimer = later(sendQueue, delay);
    };
    async function sendQueue() {
      again = true;
      if (sending) return;
      sending = true;
      const skipped = new Set();
      try {
        while (!over) {
          if (again) skipped.clear();
          again = false;
          const queued = await store.queued();
          // A voice message's words, and a reaction to my own message, wait until the message itself has gone, so they
          // never arrive first.
          const item = queued.find(({ id, chat, payload }) => !skipped.has(chat) && (payload.type !== 'file' || uploaded.has(id)) &&
            (!['transcript', 'reaction'].includes(payload.type) || !queued.some(other => other.id === payload.target)));
          if (!item) {
            if (again) continue;
            break;
          }
          const problem = await sendItem(item);
          if (problem?.code === 'rate') {
            sendLater(problem.retry);
            return;
          }
          if (problem?.code === 'file-missing') {
            // Upload it again, but not forever.
            uploaded.delete(item.id);
            const times = (missingAnswers.get(item.id) ?? 0) + 1;
            if (times < 3) missingAnswers.set(item.id, times);
            else {
              missingAnswers.delete(item.id);
              failedUploads.add(item.id);
              uploadLater();
            }
            uploadFiles();
            continue;
          }
          if (!problem) {
            // If it has to be sent again, the server may no longer have the file.
            uploaded.delete(item.id);
            if ((await store.contact(item.chat))?.blocked) await store.setBlocked(item.chat, undefined);
          } else if (problem.code === 'invalid' || problem.code === 'too-long') {
            await store.failed(item.id);
          } else {
            skipped.add(item.chat);
            await store.setBlocked(item.chat, problem.code);
          }
          changed(item.chat);
        }
        if (skipped.size) sendLater(blockedRetry);
      } catch {
        // Nothing is lost: whatever wasn't confirmed is still queued.
        end();
      } finally {
        sending = false;
      }
    }

    // Files are fetched one at a time in the background, so they never hold up messages. A failure is tried again later.
    const downloads = new Map();
    // Files the device had no room for, which are not fetched again until the next connection.
    const noRoom = new Set();
    let downloading = false;
    // Returns true if a smaller file came meanwhile and should go first. This one carries on where it stopped.
    async function fetchFile(item) {
      const { chat, id, file, stop } = item;
      const parts = Math.ceil(file.size / filePart);
      const gone = async () => {
        await store.fileGone(chat, id);
        changed(chat);
      };
      item.data ??= new Uint8Array(file.size);
      item.part ??= 0;
      while (item.part < parts) {
        const { part } = item;
        if ([...downloads.values()].some(other => other.file.size < file.size)) return true;
        const response = await fetch('/api/files/' + chat + '/' + id + '/' + part,
          { signal: AbortSignal.any([stopped.signal, stop.signal, AbortSignal.timeout(60_000)]) });
        if (response.status === 404) return gone();
        if (!response.ok) throw new Error('Not available now');
        const encrypted = new Uint8Array(await response.arrayBuffer());
        const length = Math.min(filePart, file.size - part * filePart);
        let plain;
        try {
          if (encrypted.length !== length + partTag) throw new Error('Wrong length');
          plain = await decryptPart(encrypted, { key: file.key, id, part, parts });
        } catch {
          // Altered on the way, or not what the sender said. The server's copy is no use to anyone.
          forget(chat, id);
          return gone();
        }
        item.data.set(plain, part * filePart);
        item.part++;
        progress(chat, id, Math.floor(item.part / parts * 100));
      }
      // The sender's copy is no use now. If it can't be deleted, it expires.
      if (await store.saveFile(chat, id, item.data)) forget(chat, id);
      changed(chat);
    }
    async function runDownloads() {
      if (downloading) return;
      downloading = true;
      try {
        // Files that were added in the same moment are all there to choose from.
        await Promise.resolve();
        // The smallest first, so a big file doesn't keep small ones waiting. Files added meanwhile are visited too.
        while (!over && downloads.size) {
          const [name, item] = [...downloads].reduce((best, next) => (next[1].file.size < best[1].file.size ? next : best));
          try {
            if (await fetchFile(item)) continue;
          } catch (error) {
            // Otherwise the next connection or the timer tries again.
            if (error?.name === 'QuotaExceededError') noRoom.add(name);
          }
          progress(item.chat, item.id, undefined);
          downloads.delete(name);
        }
      } finally {
        downloading = false;
      }
    }
    function download(chat, id, file) {
      if (over || noRoom.has(chat + '/' + id) || downloads.has(chat + '/' + id)) return;
      downloads.set(chat + '/' + id, { chat, id, file, stop: new AbortController() });
      runDownloads();
    }
    async function downloadWaiting() {
      for (const { chat, id, file } of await store.waitingFiles()) download(chat, id, file);
    }

    async function sendRead() {
      const messages = await store.readPending();
      for (let start = 0; start < messages.length; start += batch) tell('read', { messages: messages.slice(start, start + batch) });
    }

    const handlers = {
      ready() {
        ready = true;
        report(true);
        link.push();
        const fetchAgain = () => {
          downloadWaiting().catch(() => {});
          later(fetchAgain, downloadRetry);
        };
        fetchAgain();
        // Not urgent: if it fails, the next connection or the next day tries again.
        const clean = () => {
          cleanUp().catch(() => {});
          later(clean, day);
        };
        clean();
      },
      async message({ id, from, device, key, body, at }) {
        let payload;
        try {
          payload = await decryptMessage(body, { id, privateKey: me.privateKey, from: { profile: from, device, key }, to: me });
        } catch { /* saved as unreadable */ }
        const { download: fetching, removed } = await store.receive(from, { id, key, at, payload });
        // Only after saving. If this is lost, the server sends the message again and the repeat is ignored.
        tell('received', { messages: [{ from, id }] });
        changed(from);
        if (fetching) download(from, id, payload.file);
        downloads.get(from + '/' + removed)?.stop.abort();
      },
      async sent({ id, to, at }) {
        await store.sent(id, at);
        answer('send:' + id, {});
        changed(to);
      },
      async keys({ profile: code, devices }) {
        await store.setDevices(code, devices);
        changed(code);
        if (waiting.has('keys:' + code)) answer('keys:' + code, { devices });
        else {
          // They may have just added me, so a refused file can go now.
          blockedUploads.delete(code);
          sendQueue();
          uploadFiles();
        }
      },
      async receipts({ receipts }) {
        for (const chat of await store.receipts(receipts)) changed(chat);
        tell('receipts-saved', { receipts });
        if (receipts.some(({ state }) => state === 'resend')) {
          sendQueue();
          uploadFiles();
        }
      },
      calls() {
        onCalls();
        if (!signal.aborted) channel.postMessage({ profile, calls: true });
      },
      'read-saved': ({ messages }) => store.readSaved(messages),
      async error({ code, id, profile: contact, devices, retry }) {
        if (code === 'device-key') {
          await store.resetIdentity();
          return end();
        }
        if (devices) await store.setDevices(contact, devices);
        answer(id ? 'send:' + id : 'keys:' + contact, { code, devices, retry });
      },
    };

    let pong = true;
    const ping = () => {
      if (!pong) return end();
      pong = false;
      socket.send('ping');
      later(ping, pingEvery);
    };
    socket.onopen = () => {
      if (over) return;
      tell('hello', { device: me.device, key: me.key });
      link.visible();
      later(ping, pingEvery);
    };
    // Frames are handled strictly in order. If one can't be saved, reconnecting gets it again.
    let queue = Promise.resolve();
    socket.onmessage = ({ data }) => {
      if (data === 'pong') { pong = true; return; }
      queue = queue.then(() => {
        const frame = JSON.parse(data);
        if (!over && Object.hasOwn(handlers, frame.type)) return handlers[frame.type](frame);
      }).catch(() => end());
    };
    socket.onclose = ({ code }) => end(code);
    later(() => { if (!ready) end(); }, replyWithin);
    signal.addEventListener('abort', end);
    let told;
    link = {
      visible() {
        const visible = shown.size > 0;
        if (visible !== told && socket.readyState === WebSocket.OPEN) tell('visible', { visible: told = visible });
      },
      push() {
        if (!ready) return;
        sendQueue();
        uploadFiles();
        sendRead().catch(() => end());
      },
    };
    if (signal.aborted) end();
    return finished;
  }

  async function run() {
    leader = true;
    grace = setTimeout(() => report(false), 3500);
    let wait = 1000;
    while (!signal.aborted) {
      const { ready, replaced } = await connect().catch(() => ({}));
      if (signal.aborted) return;
      if (ready) wait = 1000;
      if (replaced) wait = longestWait;
      await new Promise(resolve => {
        const timer = setTimeout(resolve, wait * (0.75 + Math.random() / 2));
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wait = Math.min(wait * 2, longestWait);
    }
  }
  const onOnline = () => wake();

  // Saves a change first, then sends it if there is a connection.
  const act = save => async (chat, ...details) => {
    const value = await save(chat, ...details);
    changed(chat);
    push();
    return value;
  };

  return {
    start() {
      channel.postMessage({ profile, askStatus: true, askShown: true });
      navigator.locks.request(lockOf(tab), { signal }, () => new Promise(resolve => {
        present = true;
        signal.addEventListener('abort', resolve);
        onVisibility();
      })).catch(() => {});
      addEventListener('online', onOnline);
      document.addEventListener('visibilitychange', onVisibility);
      addEventListener('pagehide', onPageHide);
      addEventListener('pageshow', onVisibility);
      // Asks the browser not to clear saved chats when space runs low.
      navigator.storage?.persist?.().catch(() => {});
      navigator.locks.request('chatlingua-chat', { signal }, run).catch(() => {});
    },
    stop() {
      removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onPageHide);
      removeEventListener('pageshow', onVisibility);
      tellShown(false);
      clearTimeout(grace);
      stopping.abort();
      wake();
      channel.close();
    },
    send: act(store.addText), // (code, { text, locale, replyTo })
    edit: act(store.editText), // (code, id, { text, locale })
    sendFile: act(store.addFile), // (code, { kind, data, replyTo })
    sendTranscript: act(store.addTranscript), // (code, voice message id, { text, locale })
    react: act(store.react), // (code, id, { mine, emoji }), without an emoji to take it back
    remove: act(async (chat, id) => { if (await store.deleteText(chat, id)) forget(profile, id); }), // (code, id)
    retry: act(store.retryText), // (code, id), after "expired" or "failed"
    async markRead(chat) {
      if (!await store.markRead(chat)) return;
      changed(chat);
      push();
    },
  };
}
