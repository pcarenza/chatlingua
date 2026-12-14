// Stickers in saved chats, in real browsers against the local Worker. See worker.test.js for how to start it.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { browserPath, launch } from './browser.js';

const base = process.env.CHATLINGUA_URL;
const local = base && ['localhost', '127.0.0.1'].includes(new URL(base).hostname);
const options = { skip: !local ? 'set CHATLINGUA_URL to a local Worker' : !browserPath && 'needs Chrome or Edge', timeout: 60_000 };
let browser;
before(async () => { if (!options.skip) browser = await launch(); });
afterEach(() => browser?.clear());
after(() => browser?.close());

async function until(check, what, attempts = 100) {
  let last;
  for (let i = 0; i < attempts; i++) {
    last = await check();
    if (last) return last;
    await sleep(100);
  }
  assert.fail('Timed out: ' + what);
}

// Stands in for the Android app's database (ChatDatabase.java), kept in localStorage. See chat.test.js.
function standIn() {
  const load = () => JSON.parse(localStorage.getItem('standIn')) ?? { revision: 0, records: [] };
  const order = (a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  window.ChatLinguaAndroid = {
    chatRead(json) {
      const { store, key, tag, chat, before, limit } = JSON.parse(json);
      const { revision, records } = load();
      let found = records.filter(record => record.store === store && (key === undefined || record.key === key) &&
        (tag === undefined || record.tag === tag) && (chat === undefined || record.chat === chat) &&
        (!before || order(record, before) < 0)).sort(order);
      if (limit !== undefined) found = found.reverse().slice(0, limit);
      return JSON.stringify({ revision, rows: found.map(({ value }) => JSON.parse(value)) });
    },
    chatCommit(json) {
      const { revision, changes } = JSON.parse(json);
      const data = load();
      if (revision !== null && revision !== data.revision) return 'false';
      for (const change of changes) {
        data.records = data.records.filter(({ store, key }) => store !== change.store || key !== change.key);
        if (change.value !== null) data.records.push(change);
      }
      data.revision++;
      localStorage.setItem('standIn', JSON.stringify(data));
      return 'true';
    },
  };
}

// A file that looks like a WebP to the app, with something recognisable inside.
const webp = (marker, length = 3000) => {
  const body = Buffer.concat([Buffer.from(marker), randomBytes(length)]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8);
  return Buffer.concat([header, body]);
};
const encryptedSize = length => length + 16 * Math.ceil(length / 1_000_000);

// Counts the requests for files that this tab makes.
function countFiles() {
  localStorage.setItem('chatlingua.savedChat', '0');
  const load = window.fetch;
  window.fileRequests = 0;
  window.fetch = (url, ...rest) => {
    if (String(url).startsWith('/api/files/')) window.fileRequests++;
    return load(url, ...rest);
  };
}

// Opens the app's page and starts chat in it, as the app does. The app's own chat is off, so the two don't compete.
async function openTab(open, android) {
  const page = await open(base, { init: countFiles });
  if (android) await page.run(standIn);
  const code = await page.run(async () => {
    const { openChatStore } = await import('/chat-store.js');
    const { createChatSync } = await import('/chat-sync.js');
    const { code } = await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json();
    const store = await openChatStore();
    window.chat = { store, online: false };
    chat.sync = createChatSync({ store, profile: code, onStatus: online => { chat.online = online; } });
    chat.sync.start();
    return code;
  });
  return Object.assign(page, {
    code,
    online: () => until(() => page.run(() => chat.online), 'connecting'),
    history: other => page.run(other => chat.store.history(other), other),
    // Sends a sticker; returns its ID.
    sticker: (other, bytes, details) => page.run((other, base64, details) => chat.sync.sendFile(other,
      { kind: 'sticker', data: Uint8Array.from(atob(base64), char => char.charCodeAt(0)), ...details }).then(({ id }) => id),
    other, bytes.toString('base64'), details),
    send: (other, text) => page.run((other, text) => chat.sync.send(other, { text, locale: 'en-US' }).then(({ id }) => id), other, text),
    act: (name, ...values) => page.run((name, values) => chat.sync[name](...values), name, values),
    // The bytes saved on this device for a message, as a Buffer.
    file: async (other, from, id) => {
      const base64 = await page.run(async (other, from, id) => {
        const data = await chat.store.file(other, from, id);
        return data && btoa(String.fromCharCode(...data));
      }, other, from, id);
      return base64 ? Buffer.from(base64, 'base64') : null;
    },
    fileRequests: () => page.run(() => window.fileRequests),
    save: other => page.run(other => fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code: other, label: 'Friend' }) }).then(() => {}), other),
    // What the server says to an upload of this size: the parts it is missing. Asking starts an upload if there was none,
    // so what it started is deleted again.
    probe: (id, to, length) => page.run(async (id, to, size, me) => {
      const answer = await (await fetch('/api/files/' + id, { method: 'POST', body: JSON.stringify({ to, size, parts: 1 }) })).json();
      if (answer.missing.length) await fetch('/api/files/' + me + '/' + id, { method: 'DELETE' });
      return answer.missing;
    }, id, to, encryptedSize(length), code),
    // Whether a message with this sender can be downloaded right now.
    download: (from, id) => page.run((from, id) => fetch('/api/files/' + from + '/' + id + '/0').then(response => response.status), from, id),
  });
}

async function friends(android) {
  const people = [await browser.person(), await browser.person()];
  const [ana, ben] = [await openTab(people[0], android), await openTab(people[1], android)];
  await ana.save(ben.code);
  await ben.save(ana.code);
  await ana.online();
  await ben.online();
  return { ana, ben, openAna: () => openTab(people[0], android), openBen: () => openTab(people[1], android) };
}
const stateOf = async (page, other, id) => (await page.history(other)).find(message => message.id === id)?.state;
const messageOf = async (page, other, id) => (await page.history(other)).find(message => message.id === id);

// Whether the message is here and its file isn't awaited any more.
const settled = async (page, other, id) => {
  const message = await messageOf(page, other, id);
  return message && !message.file.waiting;
};

// Whether the local server's database files contain some text or bytes.
async function serverHolds(data) {
  const folder = new URL('../.wrangler/state/v3/do/', import.meta.url);
  const files = (await readdir(folder, { recursive: true })).filter(name => /\.sqlite(-wal)?$/.test(name));
  assert.ok(files.length);
  const contents = await Promise.all(files.map(name => readFile(new URL(name.replaceAll('\\', '/'), folder))));
  return contents.some(content => content.includes(data));
}

for (const android of [false, true]) {
  const where = android ? ' (Android database)' : '';

  test('a sticker sent while the other person is away arrives later, and the server keeps nothing readable' + where, options, async () => {
    const { ana, ben, openBen } = await friends(android);
    await ben.close();
    const marker = 'Readable-' + randomUUID();
    const bytes = webp(marker);
    const id = await ana.sticker(ben.code, bytes);
    await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');
    assert.ok(await serverHolds(id), 'the sticker is waiting on the server');
    assert.ok(!await serverHolds(marker), 'but not readable');
    assert.ok(!await serverHolds(bytes.subarray(12, 76)), 'not even a piece of it');
    assert.deepEqual(await ana.probe(id, ben.code, bytes.length), [], 'the whole file is there');

    const benAgain = await openBen();
    const message = await until(async () => {
      const found = await messageOf(benAgain, ana.code, id);
      return found && !found.file.waiting && found;
    }, 'the sticker');
    assert.deepEqual([message.text, message.from, Object.keys(message.file).sort()], [undefined, 'them', ['key', 'kind', 'mime', 'size']]);
    assert.ok(!JSON.stringify(message).includes(marker), 'no bytes in the message record');
    assert.deepEqual(await benAgain.file(ana.code, 'them', id), bytes);
    assert.deepEqual(await benAgain.run(() => chat.store.unread()), { [ana.code]: 1 });
    assert.equal(await benAgain.download(ana.code, id), 404, 'the server copy is gone');
    await until(async () => await stateOf(ana, ben.code, id) === 'delivered', 'two ticks');
    assert.deepEqual(await ana.file(ben.code, 'me', id), bytes, 'the sender keeps hers');
    if (android) assert.ok(!await benAgain.run(() => localStorage.getItem('standIn').includes('Readable')), 'the Android database holds no file');
    assert.equal(await benAgain.run(() => chat.store.waitingFiles().then(list => list.length)), 0);
  });

  test('an altered part is rejected and does not hold up the next message' + where, options, async () => {
    const { ana, ben } = await friends(android);
    await ana.run(() => {
      const load = window.fetch;
      window.fetch = (url, init) => {
        if (init?.method === 'PUT' && String(url).startsWith('/api/files/')) {
          const body = Uint8Array.from(init.body);
          body[5] ^= 1;
          init = { ...init, body };
        }
        return load(url, init);
      };
    });
    const id = await ana.sticker(ben.code, webp('Altered'));
    await ana.send(ben.code, 'Next');
    const [sticker, next] = await until(async () => {
      const list = await ben.history(ana.code);
      return list.length === 2 && list;
    }, 'both messages');
    assert.deepEqual([sticker.id, next.text], [id, 'Next']);
    await until(async () => (await messageOf(ben, ana.code, id)).file.gone, 'the sticker to be given up');
    const gone = await messageOf(ben, ana.code, id);
    assert.deepEqual([gone.file.waiting, await ben.file(ana.code, 'them', id)], [undefined, null]);
    assert.equal(await ben.download(ana.code, id), 404, 'the useless copy was deleted');
  });

  test('a sticker deleted after it arrived is gone for both people' + where, options, async () => {
    const { ana, ben } = await friends(android);
    const id = await ana.sticker(ben.code, webp('Delete me'));
    await until(() => settled(ben, ana.code, id), 'the download');
    assert.ok(await ben.file(ana.code, 'them', id));
    await ana.act('remove', ben.code, id);
    await until(async () => (await messageOf(ben, ana.code, id)).deleted, 'the delete');
    for (const [page, other, from] of [[ana, ben, 'me'], [ben, ana, 'them']]) {
      const message = await messageOf(page, other.code, id);
      assert.deepEqual([message.deleted, message.file, await page.file(other.code, from, id)], [true, undefined, null]);
    }
  });

  test('a sticker deleted before the other person came back never shows up' + where, options, async () => {
    const { ana, ben, openBen } = await friends(android);
    await ben.close();
    const bytes = webp('Deleted while away');
    const id = await ana.sticker(ben.code, bytes);
    await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');
    await ana.act('remove', ben.code, id);
    await sleep(500);
    assert.deepEqual(await ana.probe(id, ben.code, bytes.length), [0], 'the server copy was deleted');
    const benAgain = await openBen();
    await until(async () => (await messageOf(benAgain, ana.code, id))?.deleted, 'the delete');
    const message = await messageOf(benAgain, ana.code, id);
    assert.deepEqual([message.file, await benAgain.file(ana.code, 'them', id)], [undefined, null]);
  });

  // The upload is held up at the first request of this kind while the message is deleted, then let go.
  for (const method of ['POST', 'PUT']) {
    test('a sticker deleted during its ' + (method === 'POST' ? 'start' : 'upload') + ' leaves nothing on the server' + where, options, async () => {
      const { ana, ben } = await friends(android);
      await ana.run(method => {
        const load = window.fetch;
        let release;
        const held = new Promise(resolve => { release = resolve; });
        window.release = release;
        window.reached = new Promise(resolve => {
          window.fetch = async (url, init) => {
            if (init?.method === method && String(url).startsWith('/api/files/')) {
              window.fetch = load;
              resolve();
              await held;
            }
            return load(url, init);
          };
        });
      }, method);
      const bytes = webp('Deleted during');
      const id = await ana.sticker(ben.code, bytes);
      await ana.run(() => window.reached);
      await ana.act('remove', ben.code, id);
      await ana.run(() => window.release());
      await until(async () => !(await ana.run(() => chat.store.queued())).length, 'the queue to empty');
      await sleep(700);
      assert.deepEqual(await ana.probe(id, ben.code, bytes.length), [0], 'nothing was left on the server');
      assert.equal((await ben.history(ana.code)).length, 0, 'and nothing was sent');
      assert.equal(await ana.file(ben.code, 'me', id), null);
    });
  }

  test('a person who lost their key gets a waiting sticker again' + where, options, async () => {
    const { ana, ben, openBen } = await friends(android);
    await ana.send(ben.code, 'Before');
    await until(async () => (await ben.history(ana.code)).length === 1, 'the first message');
    await ben.run(async () => {
      chat.sync.stop();
      chat.store.close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase('chatlingua-chat');
        request.onsuccess = resolve;
        request.onerror = request.onblocked = reject;
      });
    });
    await ben.close();
    const bytes = webp('New key');
    const id = await ana.sticker(ben.code, bytes);
    await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');

    const benAgain = await openBen();
    await until(() => benAgain.file(ana.code, 'them', id), 'the sticker, encrypted again');
    assert.deepEqual(await benAgain.file(ana.code, 'them', id), bytes);
    await until(async () => await stateOf(ana, ben.code, id) === 'delivered', 'two ticks');
  });
}

test('a sticker that expired on the server is sent again, file and all', options, async () => {
  const { ana, ben, openBen } = await friends();
  await ben.close();
  const bytes = webp('Expired');
  const id = await ana.sticker(ben.code, bytes);
  await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');
  // The server ran out of patience: the file is gone, and Ana is told so.
  await ana.run(async (id, other, me) => {
    await fetch('/api/files/' + me + '/' + id, { method: 'DELETE' });
    const { devices } = await chat.store.contact(other);
    await chat.store.receipts([{ id, to: other, device: devices.at(-1).id, state: 'expired' }]);
  }, id, ben.code, ana.code);
  assert.equal(await stateOf(ana, ben.code, id), 'expired');
  await ana.act('retry', ben.code, id);
  await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'sent again');
  assert.deepEqual(await ana.probe(id, ben.code, bytes.length), [], 'the file is on the server again');
  const benAgain = await openBen();
  await until(() => benAgain.file(ana.code, 'them', id), 'the sticker');
  assert.deepEqual(await benAgain.file(ana.code, 'them', id), bytes);
  assert.equal((await benAgain.history(ana.code)).length, 1);
});

test('two tabs share one connection, and only one of them transfers files', options, async () => {
  const { ana, ben, openAna, openBen } = await friends();
  const [anaTwo, benTwo] = [await openAna(), await openBen()];
  const bytes = webp('Two tabs');
  const id = await anaTwo.sticker(ben.code, bytes);
  await until(() => settled(ben, ana.code, id), 'the sticker');
  await until(() => settled(benTwo, ana.code, id), 'the sticker in the second tab');
  assert.deepEqual(await benTwo.file(ana.code, 'them', id), bytes);
  await until(async () => await stateOf(anaTwo, ben.code, id) === 'delivered', 'two ticks');
  const requests = await Promise.all([ana, anaTwo, ben, benTwo].map(page => page.fileRequests()));
  assert.deepEqual(requests.map(count => count > 0), [true, false, true, false]);
  assert.deepEqual(await ana.file(ben.code, 'me', id), bytes);
});

test('an upload that fails does not hold up messages to someone else', options, async () => {
  const { ana, ben } = await friends();
  const cleo = await openTab(await browser.person());
  await ana.save(cleo.code);
  await cleo.save(ana.code);
  await cleo.online();
  await ana.run(() => {
    const load = window.fetch;
    window.fetch = (url, init) => init?.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : load(url, init);
  });
  const id = await ana.sticker(ben.code, webp('Stuck'));
  await ana.send(cleo.code, 'Hello');
  await until(async () => (await cleo.history(ana.code)).length === 1, 'the message to someone else', 50);
  assert.equal(await stateOf(ana, ben.code, id), 'queued');
  assert.equal(await ana.run(() => chat.online), true, 'still connected');
});

test('a download that fails is tried again on the next connection', options, async () => {
  const { ana, ben, openBen } = await friends();
  await ben.run(() => {
    const load = window.fetch;
    window.fetch = (url, init) => String(url).startsWith('/api/files/') && !init?.method ? Promise.resolve(new Response('', { status: 503 })) : load(url, init);
  });
  const bytes = webp('Again');
  const id = await ana.sticker(ben.code, bytes);
  await until(async () => (await ben.history(ana.code)).length === 1, 'the message');
  await sleep(500);
  assert.equal((await messageOf(ben, ana.code, id)).file.waiting, true, 'still waiting');
  await ben.close();
  const benAgain = await openBen();
  await until(async () => (await messageOf(benAgain, ana.code, id)).file.waiting === undefined, 'the retry');
  assert.deepEqual(await benAgain.file(ana.code, 'them', id), bytes);
});

test('a message of a kind this version does not know is kept, and files are checked strictly', options, async () => {
  const page = await openTab(await browser.person());
  await page.run(() => chat.sync.stop());
  const results = await page.run(async () => {
    const { store } = chat;
    const at = Date.now();
    const key = 'A'.repeat(43);
    const file = { key, size: 100, mime: 'image/webp' };
    let later = 0;
    const receive = payload => store.receive('c', { id: crypto.randomUUID(), key: 'k', at: at + later++, payload }).then(() => {});
    await receive({ type: 'hologram', at });
    await receive({ type: 'file', kind: 'video', at, file });
    await receive({ type: 'file', kind: 'sticker', at, file: { ...file, size: 1_000_001 } });
    await receive({ type: 'file', kind: 'sticker', at, file: { ...file, mime: 'image/png' } });
    await receive({ type: 'file', kind: 'sticker', at, file: { ...file, key: 'short' } });
    await receive({ type: 'file', kind: 'sticker', at, file, extra: 1 });
    await receive({ type: 'file', kind: 'sticker', at, replyTo: 'nope', file });
    await receive({ type: 'file', kind: 'sticker', at, file });
    const history = await store.history('c');
    return history.filter(({ kind }) => kind !== 'key-changed').map(({ kind, file }) => kind ?? (file && 'file'));
  });
  assert.deepEqual(results, ['unsupported', 'unsupported', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'file']);
});


// Two people who have each other as contacts, with the app itself (not a test harness) open on the other person's chat.
async function screens() {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  const [setupAna, setupBen] = await Promise.all([openAna(base), openBen(base)]);
  const setup = page => page.run(async () => {
    localStorage.setItem('chatlingua.savedChat', '1');
    return (await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json()).code;
  });
  const [anaCode, benCode] = await Promise.all([setup(setupAna), setup(setupBen)]);
  const save = (page, code, label) => page.run(async (code, label) => (await fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code, label }) })).ok, code, label);
  assert.ok(await save(setupAna, benCode, 'Ben'));
  assert.ok(await save(setupBen, anaCode, 'Ana'));
  await Promise.all([setupAna.close(), setupBen.close()]);
  const [ana, ben] = await Promise.all([openAna(base), openBen(base)]);
  const screen = {
    ana, ben, anaCode, benCode,
    // Real images in a person's library, so they can be shown.
    library: (page, colors) => page.run(async colors => {
      const { addSticker } = await import('/stickers.js');
      for (const color of colors) {
        const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 40 });
        const context = canvas.getContext('2d');
        context.fillStyle = color;
        context.fillRect(0, 0, 40, 40);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'));
        await addSticker(new Uint8Array(await blob.arrayBuffer()));
      }
    }, colors),
    count: (page, selector) => page.run(selector => document.querySelectorAll(selector).length, selector),
    start: page => until(() => page.run(() => {
      const button = document.querySelector('.conversation-open');
      button?.click();
      return !!button;
    }), 'opening the conversation'),
    dialogOpen: page => page.run(() => document.querySelector('.conversation').open),
    pickerOpen: page => page.run(() => !document.querySelector('.conversation .sticker-picker').hidden),
    toggle: page => page.run(() => document.querySelector('.conversation .sticker-toggle').click()),
    write: (page, text) => page.run(text => {
      document.querySelector('.conversation textarea').value = text;
      document.querySelector('.conversation form').requestSubmit();
    }, text),
    connected: page => until(() => page.run(() => document.querySelector('.conversation details p').textContent
      && !document.querySelector('.conversation [role="status"]').textContent), 'a connection'),
    // Stickers that are on screen as real images.
    shown: page => page.run(() => [...document.querySelectorAll('.conversation .chat-sticker')].filter(image => image.complete && image.naturalWidth > 0).length),
    // Presses a button in the footer of the last message.
    act: (page, name) => page.run(name => [...document.querySelectorAll('.conversation article:last-child footer button')].find(button => button.textContent === name)?.click(), name),
  };
  return screen;
}

test('the conversation screen sends a sticker, shows it to both, quotes it, and Escape closes the picker first', { ...options, timeout: 120_000 }, async () => {
  const { ana, ben, library, count, start, dialogOpen, pickerOpen, toggle, write, connected, shown, act } = await screens();
  // Counts the blob: addresses that are in use.
  const track = page => page.run(() => {
    const live = window.live = new Set();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = blob => { const url = createObjectURL.call(URL, blob); live.add(url); return url; };
    URL.revokeObjectURL = url => { live.delete(url); revokeObjectURL.call(URL, url); };
  });
  const live = page => page.run(() => window.live.size);
  await Promise.all([track(ana), track(ben)]);
  const before = await live(ana);
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);

  // The button has a label and a big enough target. With no stickers the picker says so, and Settings is behind the dialog.
  const button = await ana.run(() => {
    const toggle = document.querySelector('.conversation .sticker-toggle');
    const { width, height } = toggle.getBoundingClientRect();
    return [width, height, toggle.getAttribute('aria-label'), toggle.getAttribute('aria-expanded')];
  });
  assert.ok(button[0] >= 44 && button[1] >= 44, 'at least 44 px');
  assert.deepEqual(button.slice(2), ['Stickers', 'false']);
  await toggle(ana);
  await until(() => ana.run(() => !document.querySelector('.conversation .sticker-empty').hidden), 'the empty text');
  await ana.run(() => [...document.querySelectorAll('.conversation .sticker-empty button')].find(item => item.textContent === 'Settings').click());
  assert.ok(!await dialogOpen(ana), 'the conversation closed first');
  assert.ok(await ana.run(() => document.body.classList.contains('settings-open')), 'Settings opened');
  await ana.run(() => document.getElementById('settings-close').click());
  await library(ana, ['#c00', '#0a0']);
  await library(ben, ['#00c']);
  await start(ana);
  await connected(ana);

  // Escape closes the picker, and only then the conversation.
  await ana.run(() => {
    const input = document.querySelector('.conversation textarea');
    input.value = 'keep me';
    input.dispatchEvent(new Event('input'));
  });
  await toggle(ana);
  await until(() => count(ana, '.conversation .sticker-grid button').then(n => n === 2), 'the stickers');
  await ana.press('Escape', 27);
  assert.deepEqual([await pickerOpen(ana), await dialogOpen(ana)], [false, true], 'Escape closed the picker only');
  assert.equal(await ana.run(() => document.activeElement.className), 'sticker-toggle', 'focus went back to the button');
  await toggle(ana);
  await until(() => pickerOpen(ana), 'the picker again');
  await ana.run(() => globalThis.androidBack());
  assert.deepEqual([await pickerOpen(ana), await dialogOpen(ana)], [false, true], 'Back closed the picker only');
  await ana.press('Escape', 27);
  assert.ok(!await dialogOpen(ana), 'the second Escape closed the conversation');
  assert.equal(await live(ana), before, 'every blob address was released');
  await start(ana);
  await connected(ana);
  assert.equal(await ana.run(() => document.querySelector('.conversation textarea').value), 'keep me', 'the draft survived');

  // Tapping a sticker sends it at once and keeps the text.
  await toggle(ana);
  await until(() => count(ana, '.conversation .sticker-grid button').then(n => n === 2), 'the stickers again');
  await ana.run(() => document.querySelector('.conversation .sticker-grid button').click());
  assert.ok(!await pickerOpen(ana), 'the picker closed');
  await until(async () => await shown(ana) === 1, 'the sticker on the sender\'s screen');
  await until(async () => await shown(ben) === 1, 'the sticker on the other screen');
  assert.equal(await ana.run(() => document.querySelector('.conversation textarea').value), 'keep me');
  assert.ok(await ben.run(() => document.querySelector('.conversation .chat-sticker').src.startsWith('blob:')));
  await until(() => ana.run(() => document.querySelector('.conversation-receipt')?.dataset.state === 'read'), 'read ticks');

  // The other person replies to the sticker with text, then answers a text with a sticker.
  await act(ben, 'Reply');
  assert.equal(await ben.run(() => document.querySelector('.conversation form blockquote').textContent), 'Sticker');
  await write(ben, 'Nice one');
  await until(() => ana.run(() => document.querySelector('.conversation article:last-child blockquote')?.textContent === 'Sticker'), 'the quote of a sticker');
  await write(ana, 'Hello');
  await until(() => ben.run(() => document.querySelector('.conversation-log').textContent.includes('Hello')), 'the text');
  await ben.run(() => { document.querySelector('.conversation textarea').value = 'still writing'; });
  await act(ben, 'Reply');
  await toggle(ben);
  await until(() => count(ben, '.conversation .sticker-grid button').then(n => n === 1), 'their stickers');
  await ben.run(() => document.querySelector('.conversation .sticker-grid button').click());
  await until(async () => await shown(ben) === 2, 'their sticker on screen');
  assert.equal(await ben.run(() => document.querySelector('.conversation form').firstElementChild.children.length), 0, 'the reply was used up');
  assert.equal(await ben.run(() => document.querySelector('.conversation textarea').value), 'still writing');
  await until(async () => await shown(ana) === 2, 'the sticker from Ben on the other screen');
  assert.equal(await ana.run(() => [...document.querySelectorAll('.conversation article')].at(-1).querySelector('blockquote')?.textContent), 'Hello', 'the sticker is the reply');

  // Saving a sticker from the chat adds it to the library.
  const saved = page => page.run(async () => (await import('/stickers.js')).countStickers());
  assert.equal(await saved(ben), 1);
  await ben.run(() => [...document.querySelectorAll('.conversation .chat-file:not(.from-self) footer button')].find(item => item.textContent === 'Save sticker').click());
  await until(async () => await saved(ben) === 2, 'the saved sticker');

  // Deleting your own sticker takes it from both screens.
  await ana.run(() => { window.confirm = () => true; });
  await ana.run(() => [...document.querySelectorAll('.conversation .chat-file.from-self footer button')].find(item => item.textContent === 'Delete').click());
  await until(() => ben.run(() => document.querySelectorAll('.conversation article.deleted').length === 1), 'the sticker deleted on the other screen');
  await ana.run(() => document.querySelector('.conversation header button:last-child').click());
  await ben.run(() => document.querySelector('.conversation header button:last-child').click());
  assert.equal(await live(ana), before, 'no blob address is left after closing');
});

test('a sticker still downloading says so, and one that is gone says that', options, async () => {
  const { ana, ben, anaCode, library, start, toggle, connected } = await screens();
  // Ben's downloads wait until he lets them go.
  await ben.run(() => {
    const load = window.fetch;
    const held = new Promise(resolve => { window.letGo = resolve; });
    window.fetch = async (url, init) => {
      if (String(url).startsWith('/api/files/') && !init?.method) await held;
      return load(url, init);
    };
  });
  await library(ana, ['#c00']);
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);
  await toggle(ana);
  await until(() => ana.run(() => document.querySelector('.conversation .sticker-grid button')), 'the sticker');
  await ana.run(() => document.querySelector('.conversation .sticker-grid button').click());
  const body = () => ben.run(() => document.querySelector('.conversation .chat-file div')?.textContent);
  await until(async () => await body() === 'Loading…', 'the loading text');
  const id = await ben.run(async from => {
    const { openChatStore } = await import('/chat-store.js');
    const store = await openChatStore();
    const [message] = await store.history(from);
    store.close();
    return message.id;
  }, anaCode);
  await ana.run((from, id) => fetch('/api/files/' + from + '/' + id, { method: 'DELETE' }), anaCode, id);
  await ben.run(() => window.letGo());
  await until(async () => await body() === 'This file is no longer available.', 'the gone text');
  assert.equal(await ben.run(() => document.querySelectorAll('.conversation .chat-file img').length), 0);
});

test('a long chat only reads the files of the rows that are close to being seen', options, async () => {
  const { ben, anaCode, start, connected } = await screens();
  const total = 60;
  await ben.run(async (from, total) => {
    const { openChatStore } = await import('/chat-store.js');
    const store = await openChatStore();
    const key = 'A'.repeat(43);
    const start = Date.now() - 100_000;
    for (let i = 0; i < total; i++) {
      const id = crypto.randomUUID();
      const file = { key, size: 100, mime: 'image/webp' };
      await store.receive(from, { id, key: 'k', at: start + i, payload: { type: 'file', kind: 'sticker', at: start + i, file } });
      await store.saveFile(from, id, new Uint8Array(100));
    }
    store.close();
    window.reads = 0;
    const { get } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.get = function (...details) {
      if (this.name === 'files') window.reads++;
      return get.apply(this, details);
    };
  }, anaCode, total);
  await start(ben);
  await connected(ben);
  await until(() => ben.run(() => document.querySelectorAll('.conversation .chat-file').length >= 50), 'the rows');
  await sleep(1000);
  const reads = await ben.run(() => window.reads);
  assert.ok(reads > 0 && reads < 30, reads + ' files were read for 50 rows');
});
