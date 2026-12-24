// Saved chats on this device: the device's key, contacts' keys, message history and the sending queue.
import { createIdentity, newFileKey } from './chat-crypto.js';
import { openAndroidDatabase, openBrowserDatabase } from './chat-database.js';
import { openFileStore, openNativeFileStore } from './chat-files.js';
import { validMediaName } from './media.js';
import { validReaction } from './reactions.js';

export const maxText = 4000;
const day = 86_400_000;
const keepDays = 30;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const localePattern = /^[a-z]{2}-[A-Z]{2}$/;
const hour = 3_600_000;
const validText = text => typeof text === 'string' && text.trim() !== '' && text.length <= maxText;
// The kinds of file this version knows, with what they must be. Sound and video also have a name to show,
// and a voice message its length in seconds, because a WebM recording doesn't tell the player.
const fileKinds = {
  sticker: { mimes: ['image/webp'], max: 1_000_000 },
  photo: { mimes: ['image/jpeg', 'image/gif'], max: 10_000_000 },
  audio: { mimes: ['audio/mpeg', 'audio/mp4'], max: 10_000_000, extra: 'name' },
  video: { mimes: ['video/mp4'], max: 10_000_000, extra: 'name' },
  voice: { mimes: ['audio/webm', 'audio/mp4', 'audio/ogg'], max: 10_000_000, extra: 'seconds' },
};
export const voiceMaxSeconds = 300;
const validExtra = (extra, value) => extra === 'name' ? validMediaName(value)
  : Number.isInteger(value) && value >= 1 && value <= voiceMaxSeconds;
const fileKeyPattern = /^[A-Za-z0-9_-]{43}$/;

function validFile({ kind, file, replyTo, ...rest }) {
  const rule = Object.hasOwn(fileKinds, kind) && fileKinds[kind];
  if (!rule || Object.keys(rest).some(name => name !== 'type' && name !== 'at')) return false;
  if (replyTo !== undefined && !uuidPattern.test(replyTo)) return false;
  return Boolean(file) && Object.keys(file).sort().join() === ['key', 'mime', 'size', ...rule.extra ? [rule.extra] : []].sort().join() &&
    fileKeyPattern.test(file.key) && rule.mimes.includes(file.mime) && (!rule.extra || validExtra(rule.extra, file[rule.extra])) &&
    Number.isInteger(file.size) && file.size > 0 && file.size <= rule.max;
}

// Valid, but from a newer version of the app.
const unsupported = payload => typeof payload?.type === 'string' &&
  (payload.type === 'file' ? typeof payload.kind === 'string' && !Object.hasOwn(fileKinds, payload.kind) : !['text', 'edit', 'delete', 'transcript', 'reaction'].includes(payload.type));

// What an encrypted message may contain. Anything else is kept as "unreadable".
function validPayload(payload) {
  if (!payload || !Number.isFinite(payload.at)) return false;
  if (payload.type === 'delete') return uuidPattern.test(payload.target);
  if (payload.type === 'file') return validFile(payload);
  // mine: whether the message belongs to the person reacting. No emoji takes the reaction back.
  if (payload.type === 'reaction') return uuidPattern.test(payload.target) && typeof payload.mine === 'boolean' &&
    (payload.emoji === null || validReaction(payload.emoji)) && Object.keys(payload).sort().join() === 'at,emoji,mine,target,type';
  if (!validText(payload.text) || !localePattern.test(payload.locale)) return false;
  // The words of a voice message (stage 8): sent as its own message, because older versions refuse extra file fields.
  if (payload.type === 'transcript') return uuidPattern.test(payload.target) && Object.keys(payload).sort().join() === 'at,locale,target,text,type';
  if (payload.type === 'edit') return uuidPattern.test(payload.target);
  return payload.type === 'text' && (payload.replyTo === undefined || uuidPattern.test(payload.replyTo));
}

export async function openChatStore() {
  // The browser's database keeps the key on Android too, because it can't be copied out.
  const browser = await openBrowserDatabase();
  const bridge = globalThis.ChatLinguaAndroid;
  // Changes are on disk before this resolves, because a message is confirmed to the server right after.
  const { transact } = bridge?.chatCommit ? await openAndroidDatabase(bridge, browser) : browser;
  // Files are in the Android app's own folder from 0.2.0 on, and in IndexedDB before that and in browsers.
  const files = bridge?.fileWrite ? openNativeFileStore(bridge, await openFileStore()) : await openFileStore();
  files.move?.().catch(() => {});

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
    if (!message || message.deleted || message.kind || message.file || at < (message.edited ?? 0)) return false;
    const { translation, ...original } = message;
    messages.put({ ...original, text, locale, edited: at });
    return true;
  }
  // Puts the words on a voice message that has none yet. Returns whether it did.
  function applyTranscript(messages, message, { text, locale }) {
    if (!message || message.deleted || message.kind || message.file?.kind !== 'voice' || message.text) return false;
    const { translation, ...rest } = message;
    messages.put({ ...rest, text, locale });
    return true;
  }
  // Each person has one reaction per message. who is the person reacting. One that was taken back stays as null, so an
  // older one that comes late can't replace it.
  function applyReaction(messages, message, who, { emoji, at }) {
    if (!message || message.deleted || message.kind || at < (message.reactions?.[who]?.at ?? 0)) return false;
    messages.put({ ...message, reactions: { ...message.reactions, [who]: { emoji, at } } });
    return true;
  }
  function applyDelete(messages, message) {
    if (!message || message.kind) return false;
    const { text, locale, replyTo, edited, unread, translation, file, reactions, ...rest } = message;
    messages.put({ ...rest, deleted: true });
    return true;
  }

  return {
    close() {
      browser.close();
      files.close();
    },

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

    // Saves the file first: a message without its file would be worse than a file without its message.
    async addFile(chat, { kind, data, replyTo, mime = fileKinds[kind]?.mimes[0], name, seconds }) {
      const at = Date.now();
      const file = { key: newFileKey(), size: data.length, mime, ...name !== undefined && { name }, ...seconds !== undefined && { seconds } };
      const payload = { type: 'file', kind, at, ...replyTo && { replyTo }, file };
      if (!(data instanceof Uint8Array) || !validPayload(payload)) throw new Error('Invalid message');
      const message = { chat, from: 'me', id: crypto.randomUUID(), at, ...replyTo && { replyTo }, file: { kind, ...file }, state: 'queued' };
      await files.put(chat, 'me', message.id, data);
      try {
        return await transact(['messages', 'outbox'], 'readwrite', (messages, outbox) => {
          messages.add(message);
          outbox.add({ id: message.id, chat, payload, state: 'queued' });
          return message;
        });
      } catch (error) {
        await files.delete(chat, 'me', message.id).catch(() => {});
        throw error;
      }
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

    // The words of my voice message, sent after it (the sync waits until the voice message has gone).
    async addTranscript(chat, target, { text, locale }) {
      const payload = { type: 'transcript', target, text, locale, at: Date.now() };
      if (!validPayload(payload)) throw new Error('Invalid message');
      return transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
        const message = await record(messages, chat, 'me', target);
        if (!applyTranscript(messages, message, payload)) throw new Error('Message unavailable');
        if (neverArrived(message)) return;
        outbox.add({ id: crypto.randomUUID(), chat, payload, state: 'queued' });
      });
    },

    // My reaction to a message, or null to take it back. mine: whether it is my own message.
    async react(chat, target, { mine, emoji }) {
      const payload = { type: 'reaction', target, mine, emoji, at: Date.now() };
      if (!validPayload(payload)) throw new Error('Invalid message');
      return transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
        const message = await record(messages, chat, mine ? 'me' : 'them', target);
        if ((mine && message && neverArrived(message)) || !applyReaction(messages, message, 'me', payload)) throw new Error('Message unavailable');
        // Only the last choice matters. An item with a device may have reached the server already.
        for (const item of await outbox.all()) {
          if (item.chat === chat && item.payload.type === 'reaction' && item.payload.target === target && !item.device) outbox.delete(item.seq);
        }
        outbox.add({ id: crypto.randomUUID(), chat, payload, state: 'queued' });
      });
    },

    // Returns whether the message had a file, so the server's copy can be deleted too.
    async deleteText(chat, target) {
      const payload = { type: 'delete', target, at: Date.now() };
      let hadFile = false;
      await transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
        const message = await record(messages, chat, 'me', target);
        hadFile = Boolean(message?.file);
        if (!applyDelete(messages, message)) throw new Error('Message unavailable');
        const items = await outbox.all();
        // The text must not stay in the queue, in the message itself or in an edit. An item with a device may have
        // reached the server already, so it keeps its place but would now repeat the delete.
        for (const item of items) {
          if (item.id !== target && !(['edit', 'transcript', 'reaction'].includes(item.payload.type) && item.payload.target === target)) continue;
          if (item.device) outbox.put({ ...item, payload }); else outbox.delete(item.seq);
        }
        // If it never left this device, nobody needs to hear about it.
        const original = items.find(item => item.id === target);
        if (neverArrived(message) || (original && !original.device)) return;
        outbox.add({ id: crypto.randomUUID(), chat, payload, state: 'queued' });
      });
      if (hadFile) await files.delete(chat, 'me', target);
      return hadFile;
    },

    retryText: (chat, id) => transact(['messages', 'outbox'], 'readwrite', async (messages, outbox) => {
      const message = await record(messages, chat, 'me', id);
      if (!message || message.deleted || !neverArrived(message)) return;
      const { text, locale, replyTo, file } = message;
      const payload = file
        ? { type: 'file', kind: file.kind, at: Date.now(), ...replyTo && { replyTo },
          file: { key: file.key, size: file.size, mime: file.mime, ...file.name !== undefined && { name: file.name },
            ...file.seconds !== undefined && { seconds: file.seconds } } }
        : { type: 'text', at: Date.now(), text, locale, ...replyTo && { replyTo } };
      outbox.add({ id, chat, payload, state: 'queued' });
      // A voice message's words go again after it.
      if (file?.kind === 'voice' && text && locale) {
        outbox.add({ id: crypto.randomUUID(), chat, payload: { type: 'transcript', target: id, text, locale, at: Date.now() }, state: 'queued' });
      }
      messages.put({ ...message, state: 'queued' });
    }),

    queued: () => transact(['outbox'], 'readonly', async outbox =>
      (await outbox.all()).filter(({ state }) => state === 'queued')),

    // Whether this file is still waiting to be sent, rather than deleted meanwhile.
    pending: seq => transact(['outbox'], 'readonly', async outbox => {
      const item = await outbox.get(seq);
      return item?.state === 'queued' && item.payload.type === 'file';
    }),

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
    // Returns { download, removed }: the ID of a file to fetch, and of one that is no longer wanted.
    async receive(chat, { id, key, at, payload }) {
      let download, removed;
      await transact(['contacts', 'messages'], 'readwrite', async (contacts, messages) => {
        download = removed = undefined;
        await learn(contacts, messages, chat, [key]);
        const known = await record(messages, chat, 'them', id);
        if (!validPayload(payload)) {
          if (!known) messages.add({ chat, from: 'them', id, at, saved: Date.now(), kind: unsupported(payload) ? 'unsupported' : 'unreadable', unread: 1 });
        } else if (payload.type === 'text') {
          const { text, locale, replyTo } = payload;
          if (!known) messages.add({ chat, from: 'them', id, at, saved: Date.now(), text, locale, ...replyTo && { replyTo }, unread: 1 });
        } else if (payload.type === 'file') {
          const { kind, file, replyTo } = payload;
          if (known) {
            if (known.file?.waiting) download = id;
            return;
          }
          messages.add({ chat, from: 'them', id, at, saved: Date.now(), ...replyTo && { replyTo }, file: { kind, ...file, waiting: true }, unread: 1 });
          download = id;
        } else if (payload.type === 'reaction') {
          // Dropped if the message is no longer here.
          applyReaction(messages, await record(messages, chat, payload.mine ? 'them' : 'me', payload.target), 'them', payload);
        } else {
          const message = await record(messages, chat, 'them', payload.target);
          // Words for a voice message that isn't here (it was deleted, or never arrived) are dropped.
          if (payload.type === 'transcript') applyTranscript(messages, message, payload);
          else if (payload.type === 'edit') applyEdit(messages, message, payload);
          else if (applyDelete(messages, message) && message.file) removed = payload.target;
        }
      });
      if (removed) await files.delete(chat, 'them', removed);
      return { download, removed };
    },

    // The file of a message, or undefined.
    file: (chat, from, id) => files.get(chat, from, id),

    // Files that came in a message but haven't been downloaded yet.
    waitingFiles: () => transact(['messages'], 'readonly', async messages =>
      (await messages.all()).filter(({ file }) => file?.waiting).map(({ chat, id, file }) => ({ chat, id, file }))),

    // Keeps a downloaded file, unless its message was deleted meanwhile. Returns whether it is kept.
    async saveFile(chat, id, data) {
      await files.put(chat, 'them', id, data);
      const kept = await transact(['messages'], 'readwrite', async messages => {
        const message = await record(messages, chat, 'them', id);
        if (!message?.file?.waiting) return false;
        const { waiting, ...file } = message.file;
        messages.put({ ...message, file });
        return true;
      });
      if (!kept) await files.delete(chat, 'them', id);
      return kept;
    },

    // The file can't be fetched or read: it expired or was deleted, or it was altered.
    fileGone: (chat, id) => transact(['messages'], 'readwrite', async messages => {
      const message = await record(messages, chat, 'them', id);
      if (!message?.file?.waiting) return;
      const { waiting, ...file } = message.file;
      messages.put({ ...message, file: { ...file, gone: true } });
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

    // Deletes files whose message is gone. A new file may be saved a moment before its message, so those are left alone.
    async pruneFiles() {
      const keys = await files.olderThan(Date.now() - hour);
      if (!keys.length) return;
      const found = await transact(['messages'], 'readonly', messages =>
        Promise.all(keys.map(async ([chat, from, id]) => Boolean((await record(messages, chat, from, id))?.file))));
      for (const [i, [chat, from, id]] of keys.entries()) if (!found[i]) await files.delete(chat, from, id);
    },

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
