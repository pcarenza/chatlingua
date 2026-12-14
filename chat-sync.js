// Keeps saved chats in step with the server: encrypts and sends the queue, receives, confirms and retries.
// The message frames are described at the top of messages.js.
import { decryptMessage, encryptMessage } from './chat-crypto.js';

const pingEvery = 30_000;
const replyWithin = 15_000;
const longestWait = 60_000;
// How often to try again when a contact can't be messaged, for example because they haven't added me back.
const blockedRetry = 5 * 60_000;
const batch = 100;
const day = 86_400_000;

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
    cleaned = Date.now();
  }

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

    const end = code => {
      if (over) return;
      over = true;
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

    // Returns undefined once the server has it, or the reason it can't be sent.
    async function sendItem({ seq, id, chat, payload: { type } }) {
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
        if (!payload) return;
        const body = await encryptMessage(payload, {
          id, privateKey: me.privateKey, from: me, to: { profile: chat, device, key },
        });
        const reply = await ask('send:' + id, 'send', { id, to: chat, device, body, ...type !== 'text' && { quiet: true } });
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

    async function sendRead() {
      const messages = await store.readPending();
      for (let start = 0; start < messages.length; start += batch) tell('read', { messages: messages.slice(start, start + batch) });
    }

    const handlers = {
      ready() {
        ready = true;
        report(true);
        link.push();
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
        await store.receive(from, { id, key, at, payload });
        // Only after saving. If this is lost, the server sends the message again and the repeat is ignored.
        tell('received', { messages: [{ from, id }] });
        changed(from);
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
    remove: act(store.deleteText), // (code, id)
    retry: act(store.retryText), // (code, id), after "expired" or "failed"
    async markRead(chat) {
      if (!await store.markRead(chat)) return;
      changed(chat);
      push();
    },
  };
}
