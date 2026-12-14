// The sticker library on this device, in its own IndexedDB database, and the grid that shows it. Calls and saved chats
// use the same library.

export const stickerMaxBytes = 1_000_000;
const stickerMaxCount = 1000;
let databasePromise;

function database() {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('chatlingua-stickers', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('stickers', { keyPath: 'hash' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  databasePromise.catch(() => { databasePromise = undefined; });
  return databasePromise;
}

function request(mode, work) {
  return database().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('stickers', mode);
    let result;
    work(tx.objectStore('stickers'), value => { result = value; });
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  }));
}

export function validWebp(bytes) {
  const ascii = (start, text) => [...text].every((char, i) => bytes[start + i] === char.charCodeAt(0));
  return bytes.length >= 12 && bytes.length <= stickerMaxBytes && ascii(0, 'RIFF') && ascii(8, 'WEBP');
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Resolves 'added', 'duplicate', 'full' or 'invalid'.
export async function addSticker(bytes) {
  if (!validWebp(bytes)) return 'invalid';
  const hash = await sha256Hex(bytes);
  const blob = new Blob([bytes], { type: 'image/webp' });
  return request('readwrite', (store, done) => {
    store.get(hash).onsuccess = found => {
      if (found.target.result) return done('duplicate');
      store.count().onsuccess = counted => {
        if (counted.target.result >= stickerMaxCount) return done('full');
        store.put({ hash, blob, added: Date.now() });
        done('added');
      };
    };
  });
}

export const countStickers = () => request('readonly', (store, done) => { store.count().onsuccess = event => done(event.target.result); });
export const allStickers = () => request('readonly', (store, done) => { store.getAll().onsuccess = event => done(event.target.result); });
export const clearStickers = () => request('readwrite', store => { store.clear(); });

// Fills the grid with a button for every sticker, newest first, or shows the empty text instead. pick(sticker) runs on a tap.
// Returns { buttons, urls }, where urls are blob: addresses for the caller to release, or nothing if stillOpen() says the
// picker was closed while the library loaded.
export async function showStickers({ grid, empty, label, pick, stillOpen }) {
  let stickers = [];
  try { stickers = await allStickers(); } catch {}
  if (!stillOpen()) return;
  stickers.sort((a, b) => b.added - a.added);
  empty.hidden = stickers.length > 0;
  grid.hidden = stickers.length === 0;
  const urls = [];
  const buttons = stickers.map(sticker => {
    const url = URL.createObjectURL(sticker.blob);
    urls.push(url);
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    const image = document.createElement('img');
    image.src = url;
    image.alt = '';
    image.decoding = 'async';
    button.append(image);
    button.addEventListener('click', () => pick(sticker));
    return button;
  });
  grid.replaceChildren(...buttons);
  return { buttons, urls };
}
