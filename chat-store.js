// Saved chats on this device (IndexedDB): the device's key, contacts' keys, message history and the sending queue.
import { createIdentity } from './chat-crypto.js';

export const maxText = 4000;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const localePattern = /^[a-z]{2}-[A-Z]{2}$/;
const validText = text => typeof text === 'string' && text.trim() !== '' && text.length <= maxText;

const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

// What an encrypted message may contain. Anything else is kept as "unreadable".
function validPayload(payload) {
  if (!payload || !Number.isFinite(payload.at)) return false;
  if (payload.type === 'delete') return uuidPattern.test(payload.target);
  if (!validText(payload.text) || !localePattern.test(payload.locale)) return false;
  if (payload.type === 'edit') return uuidPattern.test(payload.target);
  return payload.type === 'text' && (payload.replyTo === undefined || uuidPattern.test(payload.replyTo));
}

export async function openChatStore(name = 'chatlingua-chat') {
  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore('meta');
    db.createObjectStore('contacts', { keyPath: 'code' });
    // from is "me" or "them", so a contact can never replace one of my messages by reusing its ID.
    const messages = db.createObjectStore('messages', { keyPath: ['chat', 'from', 'id'] });
    messages.createIndex('time', ['chat', 'at', 'from', 'id']);
    messages.createIndex('unread', 'unread');
    messages.createIndex('readPending', 'readPending');
    db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex('id', 'id', { unique: true });
  };
  const db = await result(opening);
  // Lets a newer version of the app in another tab upgrade the database.
  db.onversionchange = () => db.close();

  // Changes are on disk before this resolves, because a message is confirmed to the server right after.
  async function transact(names, mode, work) {
    const transaction = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error ?? new Error('Not saved'));
    });
    done.catch(() => {});
    try {
      const value = await work(...names.map(store => transaction.objectStore(store)));
      await done;
      return value;
    } catch (error) {
      try { transaction.abort(); } catch { /* already finished */ }
      throw error;
    }
  }

  const getOutbox = (outbox, id) => result(outbox.index('id').get(id));
  const record = (messages, chat, from, id) => result(messages.get([chat, from, id]));
  const neverArrived = message => message.state === 'expired' || message.state === 'failed';

  // Remembers every key a contact has used, and leaves a notice in the chat when a new one appears.
  async function learn(contacts, messages, code, keys, changes = {}) {
    const contact = await result(contacts.get(code)) ?? { code, devices: [], keys: [] };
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
    close: () => db.close(),

    saveTranslation: (original, translation) => transact(['messages'], 'readwrite', async messages => {
      const current = await record(messages, original.chat, 'them', original.id);
      if (!current || current.deleted || current.kind || current.edited !== original.edited ||
          current.text !== original.text || current.locale !== original.locale) return false;
      messages.put({ ...current, translation });
      return true;
    }),

    // This device's keys for a profile. A different profile gets new ones.
    async identity(profile) {
      const current = await transact(['meta'], 'readonly', meta => result(meta.get('identity')));
      if (current?.profile === profile) return current;
      const created = { profile, ...await createIdentity() };
      return transact(['meta'], 'readwrite', async meta => {
        const latest = await result(meta.get('identity'));
        if (latest?.profile === profile) return latest;
        meta.put(created, 'identity');
        return created;
      });
    },
    resetIdentity: () => transact(['meta'], 'readwrite', meta => { meta.delete('identity'); }),

    contact: code => transact(['contacts'], 'readonly', contacts => result(contacts.get(code))),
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
        const items = await result(outbox.getAll());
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
      (await result(outbox.getAll())).filter(({ state }) => state === 'queued')),

    // Call just before sending to a device. Returns the latest contents, or undefined if it was deleted meanwhile.
    startSending: (seq, device) => transact(['outbox'], 'readwrite', async outbox => {
      const item = await result(outbox.get(seq));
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
      if (message) messages.put({ ...message, state: 'failed' });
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
        messages.put({ ...message, state: state === 'resend' ? 'queued' : state });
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
        if (!known) messages.add({ chat, from: 'them', id, at, kind: 'unreadable', unread: 1 });
      } else if (payload.type === 'text') {
        const { text, locale, replyTo } = payload;
        if (!known) messages.add({ chat, from: 'them', id, at, text, locale, ...replyTo && { replyTo }, unread: 1 });
      } else {
        const message = await record(messages, chat, 'them', payload.target);
        if (payload.type === 'edit') applyEdit(messages, message, payload); else applyDelete(messages, message);
      }
    }),

    // Returns whether anything was unread.
    markRead: chat => transact(['messages'], 'readwrite', async messages => {
      const unread = (await result(messages.index('unread').getAll())).filter(message => message.chat === chat);
      for (const { unread: _, ...message } of unread) messages.put(message.kind ? message : { ...message, readPending: 1 });
      return unread.length > 0;
    }),
    // Messages read here that the server doesn't know about yet.
    readPending: () => transact(['messages'], 'readonly', async messages =>
      (await result(messages.index('readPending').getAllKeys())).map(([from, , id]) => ({ from, id }))),
    readSaved: list => transact(['messages'], 'readwrite', async messages => {
      for (const { from, id } of list) {
        const message = await record(messages, from, 'them', id);
        if (!message) continue;
        delete message.readPending;
        messages.put(message);
      }
    }),

    // --- Reading -----------------------------------------------------------------------------------------------

    // The newest messages, oldest first. Pass the first one as before to get the page above it.
    history: (chat, { before, limit = 50 } = {}) => transact(['messages'], 'readonly', messages => {
      const end = before ? [chat, before.at, before.from, before.id] : [chat, []];
      return new Promise((resolve, reject) => {
        const page = [];
        const request = messages.index('time').openCursor(IDBKeyRange.bound([chat], end, false, true), 'prev');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || page.length >= limit) return resolve(page.reverse());
          page.push(cursor.value);
          cursor.continue();
        };
      });
    }),
    // Unread messages per chat, as { code: count }.
    unread: () => transact(['messages'], 'readonly', async messages => {
      const counts = {};
      for (const [chat] of await result(messages.index('unread').getAllKeys())) counts[chat] = (counts[chat] ?? 0) + 1;
      return counts;
    }),
  };
}
