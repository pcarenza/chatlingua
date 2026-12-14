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
