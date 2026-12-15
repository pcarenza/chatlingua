// The files of saved chats on this device, in a database of their own so the chat database needs no change.
// Records are { chat, from, id, data, saved }, where from is "me" or "them" like for messages and data is the plain bytes.
// chat-store.js decides which files are kept.

const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openFileStore() {
  const opening = indexedDB.open('chatlingua-files', 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore('files', { keyPath: ['chat', 'from', 'id'] }).createIndex('saved', 'saved');
  };
  const db = await result(opening);
  db.onversionchange = () => db.close();

  // Resolves once the change is on disk.
  const run = (mode, work) => new Promise((resolve, reject) => {
    const transaction = db.transaction('files', mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    let value;
    work(transaction.objectStore('files'), found => { value = found; });
    transaction.oncomplete = () => resolve(value);
    transaction.onabort = () => reject(transaction.error ?? new Error('Not saved'));
  });

  return {
    close: () => db.close(),
    put: (chat, from, id, data) => run('readwrite', store => { store.put({ chat, from, id, data, saved: Date.now() }); }),
    // The bytes, or undefined.
    get: (chat, from, id) => run('readonly', (store, done) => {
      store.get([chat, from, id]).onsuccess = ({ target }) => done(target.result && new Uint8Array(target.result.data));
    }),
    delete: (chat, from, id) => run('readwrite', store => { store.delete([chat, from, id]); }),
    // The keys, [chat, from, id], of files saved before this time.
    olderThan: time => run('readonly', (store, done) => {
      store.index('saved').getAllKeys(IDBKeyRange.upperBound(time)).onsuccess = ({ target }) => done(target.result);
    }),
  };
}

// The files in the Android app's own storage (ChatFiles.java), with the same calls. The bytes cross the bridge as base64
// in parts, so a big file never becomes one huge string. Files from before (in IndexedDB, passed as old) move over once,
// in the background; until one has moved it is still found there.
const part = 1_000_000;
const nameOf = (chat, from, id) => chat + '.' + from + '.' + id;
const toBase64 = bytes => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};
const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export function openNativeFileStore(bridge, old) {
  const native = {
    async put(chat, from, id, data) {
      const name = nameOf(chat, from, id);
      for (let offset = 0; offset < data.length || offset === 0; offset += part) {
        if (!bridge.fileWrite(name, offset, toBase64(data.subarray(offset, offset + part)))) throw new Error('Not saved');
        if (!data.length) break;
      }
      if (!bridge.fileFinish(name, data.length)) throw new Error('Not saved');
    },
    get(chat, from, id) {
      const name = nameOf(chat, from, id);
      const size = bridge.fileSize(name);
      if (size < 0) return;
      const data = new Uint8Array(size);
      for (let offset = 0; offset < size; offset += part) {
        const text = bridge.fileRead(name, offset, part);
        if (text == null) return;
        data.set(fromBase64(text), offset);
      }
      return data;
    },
  };
  const store = {
    close: () => old.close(),
    put: async (chat, from, id, data) => native.put(chat, from, id, data),
    get: async (chat, from, id) => native.get(chat, from, id) ?? await old.get(chat, from, id),
    async delete(chat, from, id) {
      bridge.fileDelete(nameOf(chat, from, id));
      await old.delete(chat, from, id);
    },
    async olderThan(time) {
      const here = JSON.parse(bridge.fileList()).filter(({ saved }) => saved <= time).map(({ name }) => name.split('.'));
      return [...here, ...await old.olderThan(time)];
    },
    // Moves the files from before, one at a time. Safe to stop at any point and run again.
    move: () => navigator.locks.request('chatlingua-file-move', async () => {
      for (const [chat, from, id] of await old.olderThan(Infinity)) {
        const data = await old.get(chat, from, id);
        if (data && bridge.fileSize(nameOf(chat, from, id)) !== data.length) await native.put(chat, from, id, data);
        await old.delete(chat, from, id);
      }
    }),
  };
  return store;
}
