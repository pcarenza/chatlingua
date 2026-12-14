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

// profile is my contact code. onChange(code) runs when a chat changed, onStatus(online) when the connection does, and
// onCalls() when a call started or stopped ringing.
export function createChatSync({ store, profile, onChange = () => {}, onStatus = () => {}, onCalls = () => {} }) {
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
    // message was deleted meanwhile, or { code } for why it can't be done.
    async function upload({ seq, id, chat, file: { key, size } }) {
      const data = await store.file(chat, 'me', id);
      if (data?.length !== size) return await store.pending(seq) ? { code: 'invalid' } : { cancelled: true };
      const parts = Math.ceil(size / filePart);
      const send = (path, init) => fetch('/api/files/' + path, { ...init, signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(60_000)]) });
      const problem = async response => {
        const { code } = await response.json().catch(() => ({}));
        return { code: uploadProblems.includes(code) ? code : 'upload' };
      };
      const start = await send(id, { method: 'POST', body: JSON.stringify({ to: chat, size: size + parts * partTag, parts }) });
      if (!start.ok) return problem(start);
      for (const part of (await start.json()).missing) {
        if (!await store.pending(seq)) {
          forget(profile, id);
          return { cancelled: true };
        }
        const bytes = await encryptPart(data.subarray(part * filePart, (part + 1) * filePart), { key, id, part, parts });
        const saved = await send(id + '/' + part, { method: 'PUT', body: bytes });
        // Gone from the server: deleted by the user meanwhile, or it ran out of time.
        if (saved.status === 404 && !await store.pending(seq)) return { cancelled: true };
        if (!saved.ok) return problem(saved);
      }
    }

    // Returns undefined once the server has it, or the reason it can't be sent.
    async function sendItem({ seq, id, chat, payload: queued }) {
      let devices = (await store.contact(chat))?.devices ?? [];
      let missing = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!devices.length) {
          const reply = await ask('keys:' + chat, 'keys', { profile: chat });
          if (reply.code) return reply;
          devices = reply.devices;
          if (!devices.length) return { code: 'no-device' };
        }
        // The server allows one device per person for now.
        const { id: device, key } = devices.at(-1);
        // The message points to the file, so it has to be there first.
        if (queued.type === 'file') {
          // A failed upload must not end the connection, or the same file would hold up everyone's messages each time.
          const problem = await upload({ seq, id, chat, file: queued.file }).catch(error => {
            if (over) throw error;
            return { code: 'upload' };
          });
          if (problem?.code) return problem;
        }
        const payload = await store.startSending(seq, device);
        if (!payload) {
          if (queued.type === 'file') forget(profile, id);
          return;
        }
        const body = await encryptMessage(payload, {
          id, privateKey: me.privateKey, from: me, to: { profile: chat, device, key },
        });
        // A new sticker is a message like any other, so it makes a notification. Edits and deletes don't.
        const reply = await ask('send:' + id, 'send', { id, to: chat, device, body,
          ...payload.type === 'file' ? { file: true } : payload.type !== 'text' && { quiet: true } });
        if (reply.code === 'file-missing') {
          missing = true;
          continue;
        }
        if (reply.code !== 'device-changed') return reply.code ? reply : undefined;
        devices = reply.devices;
      }
      return { code: missing ? 'upload' : 'no-device' };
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
          const item = (await store.queued()).find(({ chat }) => !skipped.has(chat));
          if (!item) {
            if (again) continue;
            break;
          }
          const problem = await sendItem(item);
          if (problem?.code === 'rate') {
            sendLater(problem.retry);
            return;
          }
          if (!problem) {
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
    let downloading = false;
    async function fetchFile({ chat, id, file, stop }) {
      const parts = Math.ceil(file.size / filePart);
      const data = new Uint8Array(file.size);
      const gone = async () => {
        await store.fileGone(chat, id);
        changed(chat);
      };
      for (let part = 0; part < parts; part++) {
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
        data.set(plain, part * filePart);
      }
      // The sender's copy is no use now. If it can't be deleted, it expires.
      if (await store.saveFile(chat, id, data)) forget(chat, id);
      changed(chat);
    }
    async function runDownloads() {
      if (downloading) return;
      downloading = true;
      try {
        // Files added meanwhile are visited too.
        for (const [name, item] of downloads) {
          if (over) break;
          try { await fetchFile(item); } catch { /* the next connection or the timer tries again */ }
          downloads.delete(name);
        }
      } finally {
        downloading = false;
      }
    }
    function download(chat, id, file) {
      if (over || downloads.has(chat + '/' + id)) return;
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
        if (waiting.has('keys:' + code)) answer('keys:' + code, { devices }); else sendQueue();
      },
      async receipts({ receipts }) {
        for (const chat of await store.receipts(receipts)) changed(chat);
        tell('receipts-saved', { receipts });
        if (receipts.some(({ state }) => state === 'resend')) sendQueue();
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
    remove: act(async (chat, id) => { if (await store.deleteText(chat, id)) forget(profile, id); }), // (code, id)
    retry: act(store.retryText), // (code, id), after "expired" or "failed"
    async markRead(chat) {
      if (!await store.markRead(chat)) return;
      changed(chat);
      push();
    },
  };
}
