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
function standIn(files = true) {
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
    // Chat files as in ChatFiles.java, kept in memory: { name: { bytes, saved } }, with part files as name + '.part'.
    ...files && fileStandIn(),
  };
  function fileStandIn() {
    const files = window.standInFiles = {};
    const valid = name => /^[a-f0-9]{12}\.(me|them)\.[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name) || bad();
    const bad = () => { throw new Error('Bad name'); };
    const decode = text => Array.from(atob(text), char => char.charCodeAt(0));
    return {
      fileWrite(name, offset, base64) {
        valid(name);
        const bytes = decode(base64);
        if (bytes.length > 1_000_000) return false;
        const current = offset === 0 ? [] : files[name + '.part']?.bytes ?? [];
        if (offset !== current.length) return false;
        files[name + '.part'] = { bytes: current.concat(bytes), saved: Date.now() };
        return true;
      },
      fileFinish(name, size) {
        valid(name);
        const source = files[name + '.part'];
        if (!source || source.bytes.length !== size || !size) return false;
        delete files[name + '.part'];
        files[name] = { ...source, saved: Date.now() };
        return true;
      },
      fileSize: name => valid(name) && (files[name]?.bytes.length ?? -1),
      fileRead(name, offset, length) {
        valid(name);
        const bytes = files[name]?.bytes.slice(offset, offset + length);
        if (!bytes) return null;
        let text = '';
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.slice(i, i + 8192));
        return btoa(text);
      },
      fileDelete(name) {
        valid(name);
        delete files[name];
        delete files[name + '.part'];
      },
      fileList: () => JSON.stringify(Object.entries(files).filter(([name]) => !name.endsWith('.part')).map(([name, { saved }]) => ({ name, saved }))),
    };
  }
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

// Counts the requests for files that this tab makes, and keeps the connections so a test can drop one.
function countFiles() {
  localStorage.setItem('chatlingua.savedChat', '0');
  const Socket = window.WebSocket;
  window.sockets = [];
  window.WebSocket = class extends Socket {
    constructor(...details) {
      super(...details);
      sockets.push(this);
    }
  };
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
    // Sends sound or video, with details such as { kind, mime, name }; returns its ID.
    attach: (other, bytes, details) => page.run((other, base64, details) => chat.sync.sendFile(other,
      { data: Uint8Array.from(atob(base64), char => char.charCodeAt(0)), ...details }).then(({ id }) => id),
    other, bytes.toString('base64'), details),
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
        let text = '';
        for (let i = 0; data && i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
        return data && btoa(text);
      }, other, from, id);
      return base64 ? Buffer.from(base64, 'base64') : null;
    },
    fileRequests: () => page.run(() => window.fileRequests),
    save: other => page.run(other => fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code: other, label: 'Friend' }) }).then(() => {}), other),
    // What the server says to an upload of this size: the parts it is missing. Asking starts an upload if there was none,
    // so what it started is deleted again.
    probe: (id, to, length) => page.run(async (id, to, length, me) => {
      const parts = Math.ceil(length / 1_000_000);
      const answer = await (await fetch('/api/files/' + id, { method: 'POST', body: JSON.stringify({ to, size: length + 16 * parts, parts }) })).json();
      if (answer.missing.length) await fetch('/api/files/' + me + '/' + id, { method: 'DELETE' });
      return answer.missing;
    }, id, to, length, code),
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
    const list = await until(async () => {
      const list = await ben.history(ana.code);
      return list.length === 2 && list;
    }, 'both messages');
    // The text can overtake the sticker, which is uploaded first.
    assert.ok(list.some(message => message.id === id) && list.some(({ text }) => text === 'Next'));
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
    await receive({ type: 'file', kind: 'hologram', at, file });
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
async function screens({ viewport } = {}) {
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
  const [ana, ben] = await Promise.all([openAna(base, { viewport }), openBen(base, { viewport })]);
  const screen = {
    ana, ben, anaCode, benCode, openAna, openBen,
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
    // Picks a file in the conversation's file chooser, from bytes or as a file of zeros of this size.
    choose: (page, { name, bytes, size, type = '' }) => page.run((name, base64, size, type) => {
      const data = base64 ? Uint8Array.from(atob(base64), char => char.charCodeAt(0)) : new Uint8Array(size);
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], name, { type }));
      const chooser = document.querySelector('.conversation input[type=file]');
      chooser.files = transfer.files;
      chooser.dispatchEvent(new Event('change'));
    }, name, bytes?.toString('base64'), size, type),
    count: (page, selector) => page.run(selector => document.querySelectorAll(selector).length, selector),
    start: page => until(() => page.run(() => {
      document.querySelector('.contact-line')?.click();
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

// --- Sound and video ---------------------------------------------------------------------------------------------

// Silent MP3 frames (MPEG 1 layer 3, 128 kbit/s, 44.1 kHz: 417 bytes each) after an ID3 tag that holds a marker.
const mp3 = (marker, frames = 40) => {
  const tag = Buffer.alloc(10 + 100);
  tag.write('ID3\x04\x00\x00', 0, 'latin1');
  tag.writeUInt8(100, 9);
  tag.write(marker, 10);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat([tag, ...Array(frames).fill(frame)]);
};

// Real recordings that play, made by the browser from its fake microphone and camera. Made once.
let recorded;
const recordings = () => recorded ??= (async () => {
  const page = await (await browser.person())(base);
  const record = (constraints, type) => page.run(async (constraints, type) => {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const recorder = new MediaRecorder(stream, { mimeType: type });
    const parts = [];
    recorder.ondataavailable = event => parts.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(200);
    await new Promise(resolve => setTimeout(resolve, 2000));
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }, constraints, type);
  const [m4a, mp4] = await Promise.all([record({ audio: true }, 'audio/mp4'), record({ video: true, audio: true }, 'video/mp4;codecs=avc1,mp4a.40.2')]);
  await page.close();
  return { m4a: Buffer.from(m4a, 'base64'), mp4: Buffer.from(mp4, 'base64') };
})();
// What each format is called in a message.
const formats = async () => {
  const { m4a, mp4 } = await recordings();
  const marker = 'Readable-' + randomUUID();
  return {
    marker,
    list: [
      { kind: 'audio', mime: 'audio/mpeg', name: 'song.mp3', bytes: mp3(marker) },
      { kind: 'audio', mime: 'audio/mp4', name: 'voice.m4a', bytes: m4a },
      { kind: 'video', mime: 'video/mp4', name: 'clip.mp4', bytes: mp4 },
    ],
  };
};

// Holds back the first request that the page makes for a part of a file, until it is let go (or the request is cancelled).
// method is 'PUT' for an upload and 'GET' for a download, and part is the part to hold.
function hold(method, part) {
  const load = window.fetch;
  window.puts = [];
  window.aborted = false;
  window.release = () => {};
  window.reached = new Promise(resolve => {
    let held = false;
    window.fetch = async (url, init = {}) => {
      const match = /^\/api\/files\/(?:[^/]+\/)?[^/]+\/(\d+)$/.exec(String(url));
      if (match && (init.method ?? 'GET') === method) {
        if (method === 'PUT') puts.push(Number(match[1]));
        if (Number(match[1]) === part && !held) {
          held = true;
          resolve();
          await new Promise((letGo, fail) => {
            window.release = letGo;
            init.signal?.addEventListener('abort', () => {
              window.aborted = true;
              fail(new DOMException('Aborted', 'AbortError'));
            });
          });
        }
      }
      return load(url, init);
    };
  });
}

// Whether the message is here with a file that has arrived, by the same bytes.
const arrived = async (page, other, id, bytes) => {
  const message = await messageOf(page, other, id);
  return message && !message.file.waiting && !message.file.gone && (await page.file(other, message.from, id))?.equals(bytes);
};

for (const android of [false, true]) {
  const where = android ? ' (Android database)' : '';

  test('MP3, M4A and MP4 sent to someone who is away arrive with the same bytes, and the server keeps no copy' + where, { ...options, timeout: 90_000 }, async () => {
    const { ana, ben, openBen } = await friends(android);
    await ben.close();
    const { marker, list } = await formats();
    const ids = [];
    for (const { bytes, ...details } of list) ids.push(await ana.attach(ben.code, bytes, details));
    for (const id of ids) await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');
    assert.ok(await serverHolds(ids[0]), 'the files are waiting on the server');
    assert.ok(!await serverHolds(marker), 'but not readable');
    if (android) assert.ok(!await ana.run(() => localStorage.getItem('standIn').includes('Readable')), 'the Android database holds no file');

    const benAgain = await openBen();
    for (const [i, id] of ids.entries()) {
      const { bytes, ...details } = list[i];
      await until(() => arrived(benAgain, ana.code, id, bytes), 'the file ' + details.name);
      const message = await messageOf(benAgain, ana.code, id);
      assert.deepEqual(message.file, { key: message.file.key, size: bytes.length, ...details });
      assert.equal(message.text, undefined);
      assert.equal(await benAgain.download(ana.code, id), 404, 'the server copy is gone');
      await until(async () => await stateOf(ana, ben.code, id) === 'delivered', 'two ticks');
      assert.ok((await ana.file(ben.code, 'me', id)).equals(bytes), 'the sender keeps hers');
    }
    assert.deepEqual(await benAgain.run(() => chat.store.unread()), { [ana.code]: 3 });
  });
}

test('texts to the same person and to others go out while a big file uploads, and finishing the upload sends it', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  const cleo = await openTab(await browser.person());
  await ana.save(cleo.code);
  await cleo.save(ana.code);
  await cleo.online();
  await ana.run(hold, 'PUT', 1);
  const bytes = mp3('Slow', 8400);
  const id = await ana.attach(ben.code, bytes, { kind: 'audio', mime: 'audio/mpeg', name: 'slow.mp3' });
  await ana.run(() => window.reached);
  await ana.send(ben.code, 'Same person');
  await ana.send(cleo.code, 'Someone else');
  await until(async () => (await ben.history(ana.code)).length === 1, 'the text to the same person', 50);
  await until(async () => (await cleo.history(ana.code)).length === 1, 'the text to someone else', 50);
  assert.equal(await stateOf(ana, ben.code, id), 'queued', 'the file message waits for its file');
  assert.deepEqual((await ben.history(ana.code)).map(message => message.text), ['Same person']);
  await ana.run(() => window.release());
  await until(() => arrived(ben, ana.code, id, bytes), 'the file, sent once its upload was complete');
  assert.deepEqual((await ben.history(ana.code)).map(message => message.text ?? 'file'), ['Same person', 'file']);
});

test('a connection lost halfway continues with the missing parts', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  await ana.run(hold, 'PUT', 2);
  const bytes = mp3('Halfway', 8400);
  const id = await ana.attach(ben.code, bytes, { kind: 'audio', mime: 'audio/mpeg', name: 'halfway.mp3' });
  await ana.run(() => window.reached);
  await ana.run(() => sockets.at(-1).close());
  await until(() => arrived(ben, ana.code, id, bytes), 'the file, after reconnecting');
  const puts = await ana.run(() => window.puts);
  assert.deepEqual([puts.filter(part => part === 0).length, puts.filter(part => part === 1).length], [1, 1], 'finished parts were not sent again: ' + puts);
  assert.equal((await ben.history(ana.code)).length, 1);
});

test('deleting a file while it uploads stops the upload at once and leaves nothing on the server', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  await ana.run(hold, 'PUT', 1);
  const bytes = mp3('Cancelled', 8400);
  const id = await ana.attach(ben.code, bytes, { kind: 'audio', mime: 'audio/mpeg', name: 'cancelled.mp3' });
  await ana.run(() => window.reached);
  await ana.act('remove', ben.code, id);
  await until(() => ana.run(() => window.aborted), 'the request to stop', 30);
  await until(async () => !(await ana.run(() => chat.store.queued())).length, 'the queue to empty');
  await sleep(700);
  assert.deepEqual(await ana.probe(id, ben.code, bytes.length), [0, 1, 2, 3], 'nothing was left on the server');
  assert.equal((await ben.history(ana.code)).length, 0, 'and nothing was sent');
  assert.equal(await ana.file(ben.code, 'me', id), null);
  assert.equal(await ana.run(() => chat.online), true, 'still connected');
});

test('deleting a file while it downloads leaves nothing behind', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  await ben.run(hold, 'GET', 1);
  const bytes = mp3('Dropped', 8400);
  const id = await ana.attach(ben.code, bytes, { kind: 'audio', mime: 'audio/mpeg', name: 'dropped.mp3' });
  await ben.run(() => window.reached);
  await ana.act('remove', ben.code, id);
  await until(async () => (await messageOf(ben, ana.code, id))?.deleted, 'the delete');
  await ben.run(() => window.release());
  await sleep(700);
  const message = await messageOf(ben, ana.code, id);
  assert.deepEqual([message.file, await ben.file(ana.code, 'them', id), await ben.download(ana.code, id)], [undefined, null, 404]);
  assert.equal(await ben.run(() => chat.store.waitingFiles().then(list => list.length)), 0);
});

test('a download that failed fetches the smallest file first next time', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben, openBen } = await friends();
  await ben.run(() => {
    const load = window.fetch;
    window.fetch = (url, init) => String(url).startsWith('/api/files/') && !init?.method ? Promise.resolve(new Response('', { status: 503 })) : load(url, init);
  });
  const big = await ana.attach(ben.code, mp3('Big', 5000), { kind: 'audio', mime: 'audio/mpeg', name: 'big.mp3' });
  const small = await ana.attach(ben.code, mp3('Small', 40), { kind: 'audio', mime: 'audio/mpeg', name: 'small.mp3' });
  await until(async () => (await ben.history(ana.code)).length === 2, 'both messages');
  await ben.close();
  const benAgain = await openBen();
  await until(async () => (await settled(benAgain, ana.code, big)) && (await settled(benAgain, ana.code, small)), 'both files');
  // The first request for each file, in the order they were made.
  const order = await benAgain.run(() => performance.getEntriesByType('resource')
    .map(({ name }) => /\/api\/files\/[^/]+\/([^/]+)\/0$/.exec(name)?.[1]).filter(Boolean));
  assert.deepEqual(order, [small, big]);
});

test('a device without room keeps the file waiting and does not fetch it again before the next connection', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben, openBen } = await friends();
  await ben.run(() => {
    const { put } = IDBObjectStore.prototype;
    window.full = true;
    IDBObjectStore.prototype.put = function (...details) {
      if (full && this.name === 'files') throw new DOMException('No room', 'QuotaExceededError');
      return put.apply(this, details);
    };
  });
  const bytes = mp3('Full', 40);
  const id = await ana.attach(ben.code, bytes, { kind: 'audio', mime: 'audio/mpeg', name: 'full.mp3' });
  await until(async () => (await ben.history(ana.code)).length === 1, 'the message');
  await until(async () => await ben.fileRequests() >= 1, 'the first try');
  await sleep(1500);
  assert.equal(await ben.fileRequests(), 1, 'tried once');
  assert.equal((await messageOf(ben, ana.code, id)).file.waiting, true, 'still waiting');
  await ben.close();
  const benAgain = await openBen();
  await until(() => arrived(benAgain, ana.code, id, bytes), 'the file on the next connection');
});

test('a file for someone who has not added me back does not hold up others and is not tried in a loop', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  const dana = await openTab(await browser.person());
  await ana.save(dana.code);
  await ana.run(() => {
    window.starts = 0;
    const load = window.fetch;
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && String(url).startsWith('/api/files/')) starts++;
      return load(url, init);
    };
  });
  const id = await ana.attach(dana.code, mp3('Refused', 40), { kind: 'audio', mime: 'audio/mpeg', name: 'refused.mp3' });
  await ana.send(ben.code, 'Hello');
  await until(async () => (await ben.history(ana.code)).length === 1, 'the message to someone else');
  await sleep(1500);
  assert.equal(await stateOf(ana, dana.code, id), 'queued');
  assert.equal(await ana.run(() => window.starts), 1, 'one try, not a loop');
  assert.equal((await ana.run(code => chat.store.contact(code), dana.code)).blocked, 'not-mutual');
  assert.equal(await ana.run(() => chat.online), true);
  // Once she adds me, it goes at once instead of after five minutes.
  await dana.save(ana.code);
  await until(() => settled(dana, ana.code, id), 'the file, once I was added');
});

test('a server that keeps saying the file is missing is asked three times, then left alone', { ...options, timeout: 90_000 }, async () => {
  const { ana, ben } = await friends();
  await ana.run(() => {
    window.starts = 0;
    const load = window.fetch;
    // The parts never reach the server, so it can't have the whole file.
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && String(url).startsWith('/api/files/')) starts++;
      return init?.method === 'PUT' && String(url).startsWith('/api/files/') ? Promise.resolve(new Response('', { status: 200 })) : load(url, init);
    };
  });
  const id = await ana.attach(ben.code, mp3('Lost', 40), { kind: 'audio', mime: 'audio/mpeg', name: 'lost.mp3' });
  await until(async () => await ana.run(() => window.starts) >= 3, 'three tries');
  await sleep(1500);
  assert.equal(await ana.run(() => window.starts), 3, 'then it stopped');
  assert.equal(await stateOf(ana, ben.code, id), 'queued');
  await ana.send(ben.code, 'Still works');
  await until(async () => (await ben.history(ana.code)).length === 1, 'a text to the same person');
  assert.equal(await ana.run(() => chat.online), true);
});

test('sound and video are checked strictly', options, async () => {
  const page = await openTab(await browser.person());
  await page.run(() => chat.sync.stop());
  const results = await page.run(async () => {
    const { store } = chat;
    const at = Date.now();
    const key = 'A'.repeat(43);
    const audio = { key, size: 100, mime: 'audio/mpeg', name: 'song.mp3' };
    let later = 0;
    const receive = payload => store.receive('c', { id: crypto.randomUUID(), key: 'k', at: at + later++, payload }).then(() => {});
    await receive({ type: 'file', kind: 'audio', at, file: audio });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, mime: 'audio/mp4' } });
    await receive({ type: 'file', kind: 'video', at, file: { ...audio, mime: 'video/mp4', size: 10_000_000 } });
    await receive({ type: 'file', kind: 'video', at, file: { ...audio, mime: 'audio/mpeg' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, mime: 'video/mp4' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, size: 10_000_001 } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, name: '' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, name: 'x'.repeat(121) } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, name: 'line\nbreak' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, name: 5 } });
    await receive({ type: 'file', kind: 'audio', at, file: { key, size: 100, mime: 'audio/mpeg' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, extra: 1 } });
    await receive({ type: 'file', kind: 'sticker', at, file: { key, size: 100, mime: 'image/webp', name: 'sticker.webp' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...audio, name: 'x'.repeat(120) } });
    const history = await store.history('c');
    return history.filter(({ kind }) => kind !== 'key-changed').map(({ kind, file }) => kind ?? (file && 'file'));
  });
  assert.deepEqual(results, ['file', 'file', 'file', ...Array(10).fill('unreadable'), 'file']);
});

test('photos are checked strictly', options, async () => {
  const page = await openTab(await browser.person());
  await page.run(() => chat.sync.stop());
  const results = await page.run(async () => {
    const { store } = chat;
    const at = Date.now();
    const key = 'A'.repeat(43);
    const photo = { key, size: 100, mime: 'image/jpeg' };
    let later = 0;
    const receive = payload => store.receive('c', { id: crypto.randomUUID(), key: 'k', at: at + later++, payload }).then(() => {});
    await receive({ type: 'file', kind: 'photo', at, file: photo });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, mime: 'image/gif' } });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, size: 10_000_000 } });
    await receive({ type: 'file', kind: 'photo', at, replyTo: crypto.randomUUID(), file: photo });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, mime: 'image/png' } });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, mime: 'image/webp' } });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, size: 10_000_001 } });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, name: 'photo.jpg' } });
    await receive({ type: 'file', kind: 'photo', at, file: { ...photo, seconds: 3 } });
    await receive({ type: 'file', kind: 'photo', at, file: { key, size: 100 } });
    await receive({ type: 'file', kind: 'sticker', at, file: { ...photo } });
    const history = await store.history('c');
    return history.filter(({ kind }) => kind !== 'key-changed').map(({ kind, file }) => kind ?? (file && 'file'));
  });
  assert.deepEqual(results, ['file', 'file', 'file', 'file', ...Array(7).fill('unreadable')]);
});

// Counts the blob: addresses that are in use on a page.
const trackUrls = page => page.run(() => {
  const live = window.live = new Set();
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = blob => { const url = createObjectURL.call(URL, blob); live.add(url); return url; };
  URL.revokeObjectURL = url => { live.delete(url); revokeObjectURL.call(URL, url); };
});
const liveUrls = page => page.run(() => window.live.size);
const errorText = page => page.run(() => {
  const error = document.querySelector('.conversation [role="alert"]');
  return error.hidden ? '' : error.textContent;
});
// The players on the screen, with what they play and whether they have loaded.
const players = page => page.run(() => [...document.querySelectorAll('.conversation .chat-media')].map(player => ({
  tag: player.tagName, loaded: player.readyState >= 1 && !player.error, label: player.getAttribute('aria-label'),
  controls: player.controls, preload: player.preload, inline: player.playsInline,
  name: player.closest('article').querySelector('.chat-media-name').textContent,
})));
const footer = (page, selector) => page.run(selector => [...document.querySelector(selector).querySelectorAll('footer button')].map(button => button.textContent), selector);

test('the conversation screen sends sound and video, shows a player on both screens, and says no to what does not fit', { ...options, timeout: 150_000 }, async () => {
  const { ana, ben, start, connected, choose, write, act, count } = await screens();
  const { list: [song, voice, clip] } = await formats();
  await Promise.all([trackUrls(ana), trackUrls(ben)]);
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);

  const button = await ana.run(() => {
    const attach = document.querySelector('.conversation .media-attach');
    const { width, height } = attach.getBoundingClientRect();
    return [width, height, attach.getAttribute('aria-label'), attach.disabled, attach.previousElementSibling.className];
  });
  assert.ok(button[0] >= 44 && button[1] >= 44, 'at least 44 px');
  assert.deepEqual(button.slice(2), ['Send music or video', false, 'sticker-toggle'], 'a button next to the sticker button');

  // What doesn't fit says so, and nothing is queued.
  await choose(ana, { name: 'big.mp3', size: 10_000_001, type: 'audio/mpeg' });
  await until(async () => await errorText(ana) === 'Files in saved chat can be up to 10 MB.', 'the size text');
  await choose(ana, { name: 'notes.mp3', size: 3000, type: 'audio/mpeg' });
  await until(async () => await errorText(ana) === 'Choose an MP3, M4A or MP4 file.', 'the type text');
  await ana.run(() => {
    const { put } = IDBObjectStore.prototype;
    window.full = true;
    IDBObjectStore.prototype.put = function (...details) {
      if (full && this.name === 'files') throw new DOMException('No room', 'QuotaExceededError');
      return put.apply(this, details);
    };
  });
  await choose(ana, { name: song.name, bytes: song.bytes, type: song.mime });
  await until(async () => await errorText(ana) === 'There is not enough space on this device.', 'the space text');
  await ana.run(() => { window.full = false; });
  assert.equal(await count(ana, '.conversation .chat-message'), 0, 'nothing is on the screen');
  assert.equal(await ana.run(async () => {
    const { openChatStore } = await import('/chat-store.js');
    const store = await openChatStore();
    const queued = await store.queued();
    store.close();
    return queued.length;
  }), 0, 'and nothing is queued');

  // The text being written stays, and a file is sent at once.
  await ana.run(() => {
    const input = document.querySelector('.conversation textarea');
    input.value = 'keep me';
    input.dispatchEvent(new Event('input'));
  });
  for (const [i, { bytes, mime, name }] of [song, clip].entries()) {
    await choose(ana, { name, bytes, type: mime });
    await until(async () => (await players(ana)).length === i + 1 && (await players(ben)).length === i + 1, 'the players');
  }
  assert.equal(await errorText(ana), '');
  assert.equal(await ana.run(() => document.querySelector('.conversation textarea').value), 'keep me');
  await until(async () => [...await players(ana), ...await players(ben)].every(player => player.loaded), 'the files to load');
  for (const screen of [ana, ben]) {
    assert.deepEqual((await players(screen)).map(({ loaded, ...rest }) => rest), [
      { tag: 'AUDIO', label: 'song.mp3', controls: true, preload: 'metadata', inline: true, name: '🎵 song.mp3' },
      { tag: 'VIDEO', label: 'clip.mp4', controls: true, preload: 'metadata', inline: true, name: '🎬 clip.mp4' },
    ]);
  }
  await until(() => ana.run(() => [...document.querySelectorAll('.conversation-receipt')].every(receipt => receipt.dataset.state === 'read')), 'read ticks');
  assert.deepEqual(await footer(ana, '.conversation article:last-child'), ['Reply', 'Delete']);
  assert.deepEqual(await footer(ben, '.conversation article:last-child'), ['Reply']);

  // Only one plays at a time, and tapping the controls does not do what the row does.
  const result = await ben.run(async () => {
    const [first, second] = document.querySelectorAll('.conversation .chat-media');
    first.muted = second.muted = true;
    await first.play();
    await second.play();
    const textarea = document.querySelector('.conversation textarea');
    textarea.focus();
    first.click();
    return [first.paused, second.paused, document.activeElement === textarea];
  });
  assert.deepEqual(result, [true, false, true]);

  // A quote shows the name, and a file can answer a reply.
  await act(ben, 'Reply');
  assert.equal(await ben.run(() => document.querySelector('.conversation form blockquote').textContent), '🎬 clip.mp4');
  await ben.run(() => { document.querySelector('.conversation textarea').value = 'still writing'; });
  await choose(ben, { name: voice.name, bytes: voice.bytes, type: voice.mime });
  await until(async () => (await players(ana)).length === 3, 'the answer');
  assert.equal(await ana.run(() => document.querySelector('.conversation article:last-child blockquote').textContent), '🎬 clip.mp4');
  assert.equal(await ben.run(() => document.querySelector('.conversation form').firstElementChild.children.length), 0, 'the reply was used up');
  assert.equal(await ben.run(() => document.querySelector('.conversation textarea').value), 'still writing');

  // Editing is for text, and a file has no use for the button then.
  await write(ana, 'Hello');
  await until(() => ana.run(() => document.querySelector('.conversation-log').textContent.includes('Hello')), 'the text');
  await act(ana, 'Edit');
  assert.deepEqual(await ana.run(() => [document.querySelector('.conversation .media-attach').disabled, document.querySelector('.conversation .sticker-toggle').disabled]), [true, true]);
  await ana.run(() => [...document.querySelectorAll('.conversation form button')].find(item => item.textContent === 'Cancel editing').click());
  assert.equal(await ana.run(() => document.querySelector('.conversation .media-attach').disabled), false);

  // A file that can't be played says so, and the row has actions for the keyboard.
  const broken = Buffer.concat([Buffer.from('ID3'), randomBytes(2000)]);
  await choose(ana, { name: 'broken.mp3', bytes: broken, type: 'audio/mpeg' });
  await until(async () => {
    const notes = await Promise.all([ana, ben].map(page => page.run(() => document.querySelector('.conversation article:last-child .chat-media-status')?.textContent)));
    return notes.every(note => note === 'This device can’t play this file.') && notes;
  }, 'the text about a file that does not play');
  const row = await ben.run(() => {
    const article = document.querySelector('.conversation article:last-child');
    article.focus();
    const reply = article.querySelector('footer button');
    const { height } = reply.getBoundingClientRect();
    return [article.tabIndex, article.querySelector('audio').getAttribute('aria-label'), height];
  });
  assert.deepEqual(row.slice(0, 2), [0, 'broken.mp3']);
  assert.ok(row[2] >= 44, 'the buttons are big enough');

  // Deleting takes the file from the other screen too, and nothing is left on either.
  await ana.run(() => { window.confirm = () => true; });
  await ana.run(() => [...document.querySelectorAll('.conversation .chat-file.from-self')].at(-1).querySelector('footer').querySelectorAll('button')[1].click());
  await until(() => ben.run(() => document.querySelectorAll('.conversation article.deleted').length === 1), 'the delete');
  assert.equal(await count(ben, '.conversation .chat-media'), 3);
  for (const screen of [ana, ben]) await screen.run(() => document.querySelector('.conversation header button:last-child').click());
  assert.deepEqual([await liveUrls(ana), await liveUrls(ben)], [0, 0], 'no blob address is left after closing');
});

test('a player that is playing keeps playing while ticks, progress, new messages, a retry and a new order change the screen', { ...options, timeout: 150_000 }, async () => {
  const { ana, benCode, ben, start, connected, choose, write } = await screens();
  const { list: [, , clip] } = await formats();
  // Ben needs to have been online once, or nothing can be sent to him.
  await start(ben);
  await connected(ben);
  await ben.close();
  await trackUrls(ana);
  await start(ana);
  await connected(ana);
  await ana.run(hold, 'PUT', 0);
  await choose(ana, { name: clip.name, bytes: clip.bytes, type: clip.mime });
  await ana.run(() => window.reached);
  await until(async () => (await players(ana))[0]?.loaded, 'the player');
  await until(() => ana.run(() => document.querySelector('.conversation .chat-media-status')?.textContent === 'Sending… 0%'), 'the progress');
  await ana.run(() => {
    const player = document.querySelector('.conversation .chat-media');
    player.dataset.mark = 'same';
    player.muted = player.loop = true;
    window.events = [];
    for (const name of ['pause', 'emptied', 'loadstart', 'abort', 'error']) player.addEventListener(name, () => events.push(name));
    return player.play();
  });
  await until(() => ana.run(() => document.querySelector('.conversation .chat-media').currentTime > 0.3), 'playing');
  const intact = async what => assert.deepEqual(await ana.run(() => {
    const player = document.querySelector('.conversation .chat-media');
    return [player.dataset.mark, player.paused, window.events.join(), player.isConnected, document.querySelectorAll('.conversation .chat-media').length];
  }), ['same', false, '', true, 1], what);
  const ticks = () => ana.run(() => [...document.querySelectorAll('.conversation article')].map(article => article.querySelector('.conversation-receipt')?.dataset.state));
  const order = () => ana.run(() => [...document.querySelectorAll('.conversation .chat-message')].map(article => article.classList.contains('chat-file') ? 'file' : article.querySelector('div').textContent));

  // A text goes out while the file uploads, and then the file is sent, with a later time than the text.
  await write(ana, 'First');
  await until(async () => (await ticks()).join() === 'queued,sent', 'the text to go out');
  assert.deepEqual(await order(), ['file', 'First']);
  await intact('a new message');
  await ana.run(() => window.release());
  await until(async () => (await order()).join() === 'First,file' && (await ticks()).join() === 'sent,sent', 'the file to be sent, after the text');
  await intact('a tick and a new order');
  assert.equal(await ana.run(() => document.querySelector('.conversation .chat-media-status').hidden), true, 'the progress went away');

  // The server could not keep it: Retry shows, and the player is still there.
  await ana.run(async code => {
    const { openChatStore } = await import('/chat-store.js');
    const store = await openChatStore();
    const message = (await store.history(code)).find(({ file }) => file);
    const { devices } = await store.contact(code);
    await store.receipts([{ id: message.id, to: code, device: devices.at(-1).id, state: 'expired' }]);
    store.close();
    document.dispatchEvent(new Event('visibilitychange'));
  }, benCode);
  await until(async () => (await footer(ana, '.conversation .chat-file')).includes('Retry'), 'the Retry button');
  assert.equal((await ticks()).join(), 'sent,expired');
  await intact('Retry showing');
  await ana.run(() => [...document.querySelectorAll('.conversation .chat-file footer button')].find(item => item.textContent === 'Retry').click());
  await until(async () => (await ticks()).join() === 'sent,sent' && !(await footer(ana, '.conversation .chat-file')).includes('Retry'), 'sent again, and no Retry');
  await write(ana, 'Third');
  await until(async () => (await ticks()).length === 3, 'a third message');
  await intact('everything together');
  assert.equal(await liveUrls(ana), 1, 'one address in use, for the one player');
});

test('a file that is downloading shows its progress in place, without refreshing the screen or writing for each part', { ...options, timeout: 150_000 }, async () => {
  const { ana, ben, start, connected, choose } = await screens();
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);
  await ben.run(hold, 'GET', 1);
  await ben.run(() => {
    window.writes = 0;
    window.rows = 0;
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...details) {
      if (this.name === 'messages') writes++;
      return put.apply(this, details);
    };
  });
  const bytes = mp3('Progress', 8400);
  await choose(ana, { name: 'long.mp3', bytes, type: 'audio/mpeg' });
  await ben.run(() => window.reached);
  const note = () => ben.run(() => document.querySelector('.conversation .chat-file .chat-media-status')?.textContent);
  await until(async () => await note() === 'Receiving… 25%', 'the progress');
  await until(() => ana.run(() => /^Sending… \d+%$/.test(document.querySelector('.conversation .chat-media-status')?.textContent ?? '') || document.querySelector('.conversation .chat-media-status')?.hidden), 'the sender\'s text');
  await ben.run(() => {
    document.querySelector('.conversation .chat-file').dataset.mark = 'same';
    new MutationObserver(list => { rows += list.length; }).observe(document.querySelector('.conversation-log'), { childList: true });
    window.writes = 0;
    window.release();
  });
  await until(async () => (await players(ben))[0]?.loaded, 'the player');
  assert.deepEqual(await ben.run(() => [document.querySelector('.conversation .chat-file').dataset.mark, window.rows, window.writes <= 2,
    document.querySelector('.conversation .chat-media-status').hidden]), ['same', 0, true, true]);
});

test('a row fits a 375 px screen, with a name of 120 characters', { ...options, timeout: 120_000 }, async () => {
  const { ana, ben, start, connected, choose } = await screens({ viewport: { width: 375, height: 700 } });
  const { list: [song] } = await formats();
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);
  const name = 'n'.repeat(116) + '.mp3';
  assert.equal(name.length, 120);
  await choose(ana, { name, bytes: song.bytes, type: song.mime });
  await until(async () => (await players(ana)).length === 1 && (await players(ben)).length === 1, 'the players');
  for (const screen of [ana, ben]) {
    const fits = await screen.run(() => {
      const log = document.querySelector('.conversation-log');
      const dialog = document.querySelector('.conversation');
      const { right } = log.getBoundingClientRect();
      const article = document.querySelector('.conversation .chat-file').getBoundingClientRect();
      const player = document.querySelector('.conversation .chat-media').getBoundingClientRect();
      return [log.scrollWidth <= log.clientWidth, dialog.scrollWidth <= dialog.clientWidth,
        document.documentElement.scrollWidth <= innerWidth, article.right <= right, player.right <= right, innerWidth,
        document.querySelector('.conversation .chat-media-name').textContent.includes(name)];
    });
    assert.deepEqual(fits, [true, true, true, true, true, 375, true]);
  }
});

test('a file and a sticker sent in a call show up for both people', { ...options, timeout: 150_000 }, async () => {
  const [openHost, openGuest] = [await browser.person(), await browser.person()];
  const host = await openHost(base, { init: () => {
    const load = window.fetch;
    window.fetch = async (url, init) => {
      const response = await load(url, init);
      if (url === '/api/rooms' && init?.method === 'POST') response.clone().json().then(({ id }) => { window.room = id; });
      return response;
    };
  } });
  await host.run(() => document.querySelector('#start').click());
  const room = await until(() => host.run(() => window.room), 'the room');
  const guest = await openGuest(base + '/?room=' + room);
  await guest.run(() => document.querySelector('#start').click());
  const status = page => page.run(() => document.querySelector('#status').textContent);
  await until(async () => await status(host) === 'In call' && await status(guest) === 'In call', 'the call');
  for (const page of [host, guest]) {
    await until(() => page.run(() => !document.querySelector('#media-attach').disabled), 'the chat');
    await page.run(() => document.querySelector('#chat-toggle').click());
  }
  await sleep(1000);

  // A song, from a file chosen in the call.
  const { list: [song] } = await formats();
  await host.run((base64, name) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, { type: 'audio/mpeg' }));
    const chooser = document.querySelector('#media-file');
    chooser.files = transfer.files;
    chooser.dispatchEvent(new Event('change'));
  }, song.bytes.toString('base64'), song.name);
  const loaded = page => page.run(() => [...document.querySelectorAll('#chat-messages audio.chat-media')].filter(player => player.readyState >= 1 && !player.error).length);
  await until(async () => await loaded(host) === 1 && await loaded(guest) === 1, 'the player on both sides');
  assert.equal(await guest.run(() => document.querySelector('#chat-messages .chat-media-name').textContent), '🎵 song.mp3');

  // A sticker, from the host's library.
  await host.run(async () => {
    const { addSticker } = await import('/stickers.js');
    const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 40 });
    canvas.getContext('2d').fillRect(0, 0, 40, 40);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'));
    await addSticker(new Uint8Array(await blob.arrayBuffer()));
    document.querySelector('#sticker-toggle').click();
  });
  await until(() => host.run(() => {
    const button = document.querySelector('#sticker-grid button');
    button?.click();
    return Boolean(button);
  }), 'the sticker picker');
  const stickers = page => page.run(() => [...document.querySelectorAll('#chat-messages .chat-sticker')].filter(image => image.complete && image.naturalWidth > 0).length);
  await until(async () => await stickers(host) === 1 && await stickers(guest) === 1, 'the sticker on both sides');
});

test('voice messages are checked strictly', options, async () => {
  const page = await openTab(await browser.person());
  await page.run(() => chat.sync.stop());
  const results = await page.run(async () => {
    const { store } = chat;
    const at = Date.now();
    const voice = { key: 'A'.repeat(43), size: 100, mime: 'audio/webm', seconds: 12 };
    let later = 0;
    const receive = payload => store.receive('c', { id: crypto.randomUUID(), key: 'k', at: at + later++, payload }).then(() => {});
    for (const mime of ['audio/webm', 'audio/mp4', 'audio/ogg']) await receive({ type: 'file', kind: 'voice', at, file: { ...voice, mime } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, seconds: 300, size: 10_000_000 } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, mime: 'audio/mpeg' } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, mime: 'audio/webm;codecs=opus' } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, seconds: 0 } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, seconds: 301 } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, seconds: 1.5 } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, seconds: '12' } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, size: 10_000_001 } });
    await receive({ type: 'file', kind: 'voice', at, file: { key: voice.key, size: 100, mime: 'audio/webm' } });
    await receive({ type: 'file', kind: 'voice', at, file: { ...voice, name: 'voice.webm' } });
    await receive({ type: 'file', kind: 'audio', at, file: { ...voice, mime: 'audio/mp4' } });
    const history = await store.history('c');
    return history.filter(({ kind }) => kind !== 'key-changed').map(({ kind, file }) => kind ?? (file && 'file'));
  });
  assert.deepEqual(results, [...Array(4).fill('file'), ...Array(10).fill('unreadable')]);
});

// Counts the microphones that are open on a page.
const trackMicrophones = page => page.run(() => {
  window.microphones = [];
  const { getUserMedia } = MediaDevices.prototype;
  MediaDevices.prototype.getUserMedia = async function (...details) {
    const stream = await getUserMedia.apply(this, details);
    microphones.push(...stream.getAudioTracks());
    return stream;
  };
});
const openMicrophones = page => page.run(() => microphones.filter(track => track.readyState === 'live').length);
const voiceButtons = page => page.run(() => ['.voice-record', 'form > button:not([class])', '.voice-recorder']
  .map(selector => document.querySelector('.conversation ' + selector).checkVisibility()));
const recorder = (page, name) => page.run(name => [...document.querySelectorAll('.conversation .voice-recorder button')].find(button => button.textContent === name).click(), name);
const recordingTime = page => page.run(() => document.querySelector('.conversation .voice-recorder [role=timer]').textContent);
const record = async (page, seconds) => {
  await page.run(() => document.querySelector('.conversation .voice-record').click());
  await until(async () => /^0:00 \/ 5:00$/.test(await recordingTime(page)), 'the recording to start');
  await sleep(seconds * 1000);
};

test('the conversation screen records a voice message, sends it as a reply, and plays it on both screens', { ...options, timeout: 150_000 }, async () => {
  const { ana, ben, start, connected, write, act } = await screens();
  await Promise.all([trackMicrophones(ana), start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);

  // The microphone stands where Send is while there is no text, and not while editing.
  assert.deepEqual(await voiceButtons(ana), [true, false, false]);
  const size = await ana.run(() => {
    const { width, height } = document.querySelector('.conversation .voice-record').getBoundingClientRect();
    return width >= 44 && height >= 44;
  });
  assert.ok(size, 'at least 44 px');
  await ana.run(() => {
    const input = document.querySelector('.conversation textarea');
    input.value = 'hello';
    input.dispatchEvent(new Event('input'));
  });
  assert.deepEqual(await voiceButtons(ana), [false, true, false]);
  await write(ana, 'hello');
  await until(async () => (await voiceButtons(ana))[0], 'the microphone after sending');
  await until(() => ben.run(() => document.querySelectorAll('.conversation .chat-message').length === 1), 'the text');
  await act(ana, 'Edit');
  assert.deepEqual(await voiceButtons(ana), [false, true, false], 'no microphone while editing');
  await ana.run(() => [...document.querySelectorAll('.conversation form div button')].find(button => button.textContent === 'Cancel editing').click());
  await ana.run(() => { document.querySelector('.conversation textarea').value = ''; document.querySelector('.conversation textarea').dispatchEvent(new Event('input')); });

  // Cancel sends nothing and lets go of the microphone; so does a recording under a second.
  await record(ana, 1.5);
  assert.deepEqual(await voiceButtons(ana), [false, false, true], 'only the recorder while recording');
  assert.equal(await openMicrophones(ana), 1);
  await recorder(ana, 'Cancel');
  assert.equal(await openMicrophones(ana), 0, 'the microphone is released');
  await record(ana, 0);
  await recorder(ana, 'Send');
  await until(async () => await errorText(ana) === 'The recording was too short.', 'the too-short text');
  assert.equal(await openMicrophones(ana), 0);

  // Ben replies to the text with a voice message.
  await act(ben, 'Reply');
  await record(ben, 2.2);
  await recorder(ben, 'Send');
  await until(async () => (await players(ana)).length === 1 && (await players(ben)).length === 1, 'the players');
  await until(async () => [...await players(ana), ...await players(ben)].every(player => player.loaded), 'the recordings to load');
  for (const screen of [ana, ben]) {
    assert.deepEqual((await players(screen)).map(({ loaded, ...rest }) => rest), [
      { tag: 'AUDIO', label: '🎤 Voice message · 0:02', controls: true, preload: 'metadata', inline: true, name: '🎤 Voice message · 0:02' },
    ]);
  }
  const quoted = await ana.run(() => document.querySelector('.conversation article:last-child blockquote')?.textContent);
  assert.equal(quoted, 'hello', 'it answers the text');
  assert.equal(await ana.run(() => document.querySelector('.conversation .chat-media').play().then(() => true, () => false)), true, 'it plays');
  assert.equal(await errorText(ben), '');
});

test('a voice message stops at 5 minutes and is sent, and reaches someone who was away', { ...options, timeout: 150_000 }, async () => {
  const { ana, ben, openBen, start, connected } = await screens();
  await ben.close();
  await start(ana);
  await connected(ana);
  await record(ana, 1);
  // Five minutes later.
  await ana.run(() => {
    const now = window.realNow = Date.now;
    Date.now = () => now() + 299_000;
  });
  await until(async () => (await players(ana)).length === 1, 'the recording to stop and be sent');
  assert.equal(await ana.run(() => document.querySelector('.conversation .voice-recorder').hidden), true);
  assert.equal((await players(ana))[0].name, '🎤 Voice message · 5:00');
  await ana.run(() => { Date.now = window.realNow; });

  const back = await openBen(base);
  await start(back);
  await until(async () => (await players(back))[0]?.loaded, 'the recording on Ben’s screen', 300);
  assert.equal((await players(back))[0].name, '🎤 Voice message · 5:00');
});

test('the Android app keeps files in its own storage, in parts, and moves the ones from before', { ...options, timeout: 90_000 }, async () => {
  const page = await (await browser.person())(base);
  // The stand-in goes in under another name, so the page keeps using IndexedDB until the test switches.
  await page.run(standIn);
  await page.run(() => { window.standInBridge = window.ChatLinguaAndroid; delete window.ChatLinguaAndroid; });
  const result = await page.run(async () => {
    const { openFileStore, openNativeFileStore } = await import('/chat-files.js');
    const chat = 'a1b2c3d4e5f6';
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const big = Uint8Array.from({ length: 2_500_001 }, (_, i) => (i * 7) % 256);
    const small = Uint8Array.from([1, 2, 3]);
    const same = (a, b) => Boolean(a && b) && a.length === b.length && a.every((value, i) => value === b[i]);
    const old = await openFileStore();
    await old.put(chat, 'them', ids[0], big);
    await old.put(chat, 'me', ids[1], small);

    const bridge = window.standInBridge;
    const files = openNativeFileStore(bridge, old);
    const before = same(await files.get(chat, 'them', ids[0]), big);
    // A move that stops halfway finishes the next time.
    const finish = bridge.fileFinish;
    let calls = 0;
    bridge.fileFinish = (...details) => { if (calls++ === 1) throw new Error('stopped'); return finish(...details); };
    const stopped = await files.move().then(() => false, () => true);
    bridge.fileFinish = finish;
    await files.move();
    const moved = [same(await files.get(chat, 'them', ids[0]), big), same(await files.get(chat, 'me', ids[1]), small)];
    const leftInIndexedDB = (await old.olderThan(Infinity)).length;
    const native = Object.keys(window.standInFiles).sort();

    await files.put(chat, 'them', ids[2], big);
    const writes = [];
    const write = bridge.fileWrite;
    bridge.fileWrite = (name, offset, base64) => { writes.push(offset); return write(name, offset, base64); };
    await files.put(chat, 'them', ids[2], big);
    bridge.fileWrite = write;
    const roundTrip = same(await files.get(chat, 'them', ids[2]), big);
    const older = (await files.olderThan(Date.now())).map(key => key.join('.')).sort();
    await files.delete(chat, 'them', ids[2]);
    const deleted = await files.get(chat, 'them', ids[2]);
    const badName = await files.get('../../etc', 'them', ids[0]).then(() => 'read', () => 'refused');
    return { before, stopped, moved, leftInIndexedDB, native, writes, roundTrip, older, deleted, badName,
      expectedNative: [chat + '.me.' + ids[1], chat + '.them.' + ids[0]].sort(),
      expectedOlder: [chat + '.me.' + ids[1], chat + '.them.' + ids[0], chat + '.them.' + ids[2]].sort() };
  });
  assert.equal(result.before, true, 'found in IndexedDB before the move');
  assert.equal(result.stopped, true, 'the first move stopped');
  assert.deepEqual(result.moved, [true, true], 'both files moved with the same bytes');
  assert.equal(result.leftInIndexedDB, 0, 'nothing is left in IndexedDB');
  assert.deepEqual(result.native, result.expectedNative);
  assert.deepEqual(result.writes, [0, 1_000_000, 2_000_000], 'written in parts of 1,000,000 bytes');
  assert.equal(result.roundTrip, true);
  assert.deepEqual(result.older, result.expectedOlder);
  assert.equal(result.deleted, undefined);
  assert.equal(result.badName, 'refused');
});
