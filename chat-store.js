// Saved chats on this device: the device's key, contacts' keys, message history and the sending queue.
import { createIdentity } from './chat-crypto.js';
import { openAndroidDatabase, openBrowserDatabase } from './chat-database.js';

export const maxText = 4000;
const day = 86_400_000;
const keepDays = 30;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const localePattern = /^[a-z]{2}-[A-Z]{2}$/;
const validText = text => typeof text === 'string' && text.trim() !== '' && text.length <= maxText;

// What an encrypted message may contain. Anything else is kept as "unreadable".
function validPayload(payload) {
  if (!payload || !Number.isFinite(payload.at)) return false;
  if (payload.type === 'delete') return uuidPattern.test(payload.target);
  if (!validText(payload.text) || !localePattern.test(payload.locale)) return false;
  if (payload.type === 'edit') return uuidPattern.test(payload.target);
  return payload.type === 'text' && (payload.replyTo === undefined || uuidPattern.test(payload.replyTo));
}

export async function openChatStore() {
  // The browser's database keeps the key on Android too, because it can't be copied out.
  const browser = await openBrowserDatabase();
  const bridge = globalThis.ChatLinguaAndroid;
  // Changes are on disk before this resolves, because a message is confirmed to the server right after.
  const { transact } = bridge?.chatCommit ? await openAndroidDatabase(bridge, browser) : browser;

  const getOutbox = async (outbox, id) => (await outbox.by('id', id))[0];
  const record = (messages, chat, from, id) => messages.get([chat, from, id]);
  const neverArrived = message => message.state === 'expired' || message.state === 'failed';

  // Remembers every key a contact has used, and leaves a notice in the chat when a new one appears.
  async function learn(contacts, messages, code, keys, changes = {}) {
    const contact = await contacts.get(code) ?? { code, devices: [], keys: [] };
    for (const key of keys) {
      if (contact.keys.includes(key)) continue;
      if (contact.keys.length) messages.put({ chat: code, from: 'them', id: key, at: Date.now(), kind: 'key-changed' });
      contact.keys.push(key);
    }
    contacts.put({ ...contact, ...changes });
  }

  function applyEdit(messages, message, { text, locale, at }) {
    if (!message || message.deleted || message.kind || at < (message.edited ?? 0)) return false;
    const { translation, ...original } = message;
    messages.put({ ...original, text, locale, edited: at });
    return true;
  }
  function applyDelete(messages, message) {
    if (!message || message.kind) return false;
    const { text, locale, replyTo, edited, unread, translation, ...rest } = message;
    messages.put({ ...rest, deleted: true });
    return true;
  }

  return {
    close: () => browser.close(),

    saveTranslation: (original, translation) => transact(['messages'], 'readwrite', async messages => {
      const current = await record(messages, original.chat, 'them', original.id);
      if (!current || current.deleted || current.kind || current.edited !== original.edited ||
          current.text !== original.text || current.locale !== original.locale) return false;
      messages.put({ ...current, translation });
      return true;
    }),

    // This device's keys for a profile. A different profile gets new ones.
    async identity(profile) {
      const current = await browser.transact(['meta'], 'readonly', meta => meta.get('identity'));
      if (current?.profile === profile) return current;
      const created = { profile, ...await createIdentity() };
      return browser.transact(['meta'], 'readwrite', async meta => {
        const latest = await meta.get('identity');
        if (latest?.profile === profile) return latest;
        meta.put(created, 'identity');
        return created;
      });
    },
    resetIdentity: () => browser.transact(['meta'], 'readwrite', meta => { meta.delete('identity'); }),

    contact: code => transact(['contacts'], 'readonly', contacts => contacts.get(code)),
    setDevices: (code, devices) => transact(['contacts', 'messages'], 'readwrite', (contacts, messages) =>
      learn(contacts, messages, code, devices.map(({ key }) => key), { devices, blocked: undefined })),
    // Why messages to this contact can't be sent right now, or undefined.
    setBlocked: (code, blocked) => transact(['contacts', 'messages'], 'readwrite', (contacts, messages) =>
      learn(contacts, messages, code, [], { blocked })),

    // --- Sending -----------------------------------------------------------------------------------------------

    async addText(chat, { text, locale, replyTo }) {
      const at = Date.now();
      const content = { text, locale, ...replyTo && { replyTo } };
      const payload = { type: 'text', at, ...content };
      if (!validPayload(payload)) throw new Error('Invalid message');
      const message = { chat, from: 'me', id: crypto.randomUUID(), at, ...content, state: 'queued' };
      return transact(['messages', 'outbox'], 'readwrite', (messages, outbox) => {
        messages.add(message);
        outbox.add({ id: message.id, chat, payload, state: 'queued' });
        return message;
      });
    },

    async editText(chat, target, { text, locale }) {
      const payload = { type: 'edit', target, text, locale, at: Date.now() };
      if (!validPayload(payload)) throw new Error('Invalid message');
      return transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
        const message = await record(messages, chat, 'me', target);
        if (!applyEdit(messages, message, payload)) throw new Error('Message unavailable');
        // One that never arrived is only changed here; trying again sends the new text.
        if (neverArrived(message)) return;
        outbox.add({ id: crypto.randomUUID(), chat, payload, state: 'queued' });
      });
    },

    deleteText(chat, target) {
      const payload = { type: 'delete', target, at: Date.now() };
      return transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
        const message = await record(messages, chat, 'me', target);
        if (!applyDelete(messages, message)) throw new Error('Message unavailable');
        const items = await outbox.all();
        // The text must not stay in the queue, in the message itself or in an edit. An item with a device may have
        // reached the server already, so it keeps its place but would now repeat the delete.
        for (const item of items) {
          if (item.id !== target && !(item.payload.type === 'edit' && item.payload.target === target)) continue;
          if (item.device) outbox.put({ ...item, payload }); else outbox.delete(item.seq);
        }
        // If it never left this device, nobody needs to hear about it.
        const original = items.find(item => item.id === target);
        if (neverArrived(message) || (original && !original.device)) return;
        outbox.add({ id: crypto.randomUUID(), chat, payload, state: 'queued' });
      });
    },

    retryText: (chat, id) => transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
      const message = await record(messages, chat, 'me', id);
      if (!message || message.deleted || !neverArrived(message)) return;
      const { text, locale, replyTo } = message;
      outbox.add({ id, chat, payload: { type: 'text', at: Date.now(), text, locale, ...replyTo && { replyTo } }, state: 'queued' });
      messages.put({ ...message, state: 'queued' });
    }),

    queued: () => transact(['outbox'], 'readonly', async outbox =>
      (await outbox.all()).filter(({ state }) => state === 'queued')),

    // Call just before sending to a device. Returns the latest contents, or undefined if it was deleted meanwhile.
    startSending: (seq, device) => transact(['outbox'], 'readwrite', async outbox => {
      const item = await outbox.get(seq);
      if (item?.state !== 'queued') return;
      outbox.put({ ...item, device });
      return item.payload;
    }),

    sent: (id, at) => transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
      const item = await getOutbox(outbox, id);
      if (item?.state !== 'queued') return;
      // Kept until it is delivered, in case it has to be sent again.
      outbox.put({ ...item, state: 'sent' });
      const message = await record(messages, item.chat, 'me', id);
      if (message?.state === 'queued') messages.put({ ...message, at, state: 'sent' });
    }),

    failed: id => transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
      const item = await getOutbox(outbox, id);
      if (!item) return;
      outbox.delete(item.seq);
      const message = await record(messages, item.chat, 'me', id);
      if (message) messages.put({ ...message, state: 'failed', saved: Date.now() });
    }),

    // Applies receipts from the server. Returns the chats that changed.
    receipts: list => transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
      const rank = ['queued', 'sent', 'delivered', 'read'];
      const changed = new Set();
      for (const { id, to, device, state } of list) {
        const item = await getOutbox(outbox, id);
        const message = await record(messages, to, 'me', id);
        const arrived = state === 'delivered' || state === 'read';
        // Old news about a copy that has since been sent to another device.
        if (!arrived && item?.device !== device) continue;
        if (item && state === 'resend') outbox.put({ ...item, state: 'queued' });
        else if (item) outbox.delete(item.seq);
        if (!message || (arrived && rank.indexOf(state) <= rank.indexOf(message.state))) continue;
        // The notice that it never arrived is new, however old the message is.
        messages.put({ ...message, state: state === 'resend' ? 'queued' : state, ...state === 'expired' && { saved: Date.now() } });
        changed.add(to);
      }
      return [...changed];
    }),

    // --- Receiving ---------------------------------------------------------------------------------------------

    // Saves a message from a contact. No payload means it could not be decrypted. Repeats change nothing.
    receive: (chat, { id, key, at, payload }) => transact(['contacts', 'messages'], 'readwrite', async (contacts, messages) => {
      await learn(contacts, messages, chat, [key]);
      const known = await record(messages, chat, 'them', id);
      if (!validPayload(payload)) {
        if (!known) messages.add({ chat, from: 'them', id, at, saved: Date.now(), kind: 'unreadable', unread: 1 });
      } else if (payload.type === 'text') {
        const { text, locale, replyTo } = payload;
        if (!known) messages.add({ chat, from: 'them', id, at, saved: Date.now(), text, locale, ...replyTo && { replyTo }, unread: 1 });
      } else {
        const message = await record(messages, chat, 'them', payload.target);
        if (payload.type === 'edit') applyEdit(messages, message, payload); else applyDelete(messages, message);
      }
    }),

    // Returns whether anything was unread.
    markRead: chat => transact(['messages'], 'readwrite', async messages => {
      const unread = (await messages.by('unread')).filter(message => message.chat === chat);
      for (const { unread: _, ...message } of unread) messages.put(message.kind ? message : { ...message, readPending: 1 });
      return unread.length > 0;
    }),
    // Messages read here that the server doesn't know about yet.
    readPending: () => transact(['messages'], 'readonly', async messages =>
      (await messages.by('readPending')).map(({ chat, id }) => ({ from: chat, id }))),
    readSaved: list => transact(['messages'], 'readwrite', async messages => {
      for (const { from, id } of list) {
        const message = await record(messages, from, 'them', id);
        if (!message) continue;
        delete message.readPending;
        messages.put(message);
      }
    }),

    // --- Cleaning up -------------------------------------------------------------------------------------------

    // Deletes messages this device has had for 30 days. now is the server's time. Returns the chats that changed.
    prune: now => transact(['contacts', 'messages', 'outbox'], 'readwrite', async (contacts, messages, outbox) => {
      const oldest = now - keepDays * day;
      const waiting = new Set((await outbox.all()).flatMap(({ id, payload }) => [id, payload.target]));
      const changed = [];
      for (const { code } of await contacts.all()) {
        const old = (await messages.page(code, { before: { chat: code, at: oldest, from: '', id: '' }, limit: 1_000_000 }))
          // A message can wait on the server for weeks, so its days count from when it got here. A time in the future
          // comes from a clock that was wrong then.
          .filter(({ at, saved }) => !(saved <= now + day) || Math.max(at, saved) < oldest)
          .filter(({ from, id, unread, readPending }) => !unread && !readPending && !(from === 'me' && waiting.has(id)));
        for (const { chat, from, id } of old) messages.delete([chat, from, id]);
        if (old.length) changed.push(code);
      }
      return changed;
    }),

    // --- Reading -----------------------------------------------------------------------------------------------

    // The newest messages, oldest first. Pass the first one as before to get the page above it.
    history: (chat, { before, limit = 50 } = {}) => transact(['messages'], 'readonly', async messages =>
      (await messages.page(chat, { before, limit })).reverse()),
    // Unread messages per chat, as { code: count }.
    unread: () => transact(['messages'], 'readonly', async messages => {
      const counts = {};
      for (const { chat } of await messages.by('unread')) counts[chat] = (counts[chat] ?? 0) + 1;
      return counts;
    }),
  };
}
