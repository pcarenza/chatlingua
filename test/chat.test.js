// Saved chats in a real browser, against the local Worker. See worker.test.js for how to start it.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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

// Stands in for the Android app's database (ChatDatabase.java), kept in localStorage. Two tabs can
// overwrite each other's changes in it, which the real one prevents. test/android.test.js tests the real one.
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

// Opens the app's page and starts chat in it, as the app does. The app's own chat is off, so the two don't compete.
async function openTab(open, android) {
  const page = await open(base, { init: () => localStorage.setItem('chatlingua.savedChat', '0') });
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
    send: (other, text, details) => page.run((other, message) => chat.sync.send(other, message).then(({ id }) => id), other, { text, locale: 'en-US', ...details }),
    act: (name, ...values) => page.run((name, values) => chat.sync[name](...values), name, values),
    save: other => page.run(other => fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code: other, label: 'Friend' }) }).then(() => {}), other),
  });
}

async function friends(android) {
  const people = [await browser.person(), await browser.person()];
  const [ana, ben] = [await openTab(people[0], android), await openTab(people[1], android)];
  await ana.save(ben.code);
  await ben.save(ana.code);
  await ana.online();
  await ben.online();
  return { ana, ben, openAna: () => openTab(people[0], android), openBen: () => openTab(people[1], android),
    updateBen: () => openTab(people[1], true) };
}
const texts = async (page, other) => (await page.history(other)).map(({ text }) => text);
const stateOf = async (page, other, id) => (await page.history(other)).find(message => message.id === id)?.state;

// Whether the local server's database files contain some text.
async function serverHolds(text) {
  const folder = new URL('../.wrangler/state/v3/do/', import.meta.url);
  const files = (await readdir(folder, { recursive: true })).filter(name => /\.sqlite(-wal)?$/.test(name));
  assert.ok(files.length);
  const contents = await Promise.all(files.map(name => readFile(new URL(name.replaceAll('\\', '/'), folder))));
  return contents.some(data => data.includes(text));
}

for (const android of [false, true]) {
  const where = android ? ' (Android database)' : '';

  test('chats while one person is away, and keeps the history' + where, options, async () => {
    const { ana, ben, openAna, openBen } = await friends(android);
    await ben.close();
    const secret = 'Readable-' + randomUUID();
    const first = await ana.send(ben.code, secret);
    const second = await ana.send(ben.code, 'Second', { replyTo: first });
    await until(async () => await stateOf(ana, ben.code, second) === 'sent', 'one tick');
    assert.ok(await serverHolds(first), 'the message is waiting on the server');
    assert.ok(!await serverHolds(secret), 'but its text is not');
    await ana.close();

    const benAgain = await openBen();
    await until(async () => (await texts(benAgain, ana.code)).length === 2, 'both messages');
    const [one, two] = await benAgain.history(ana.code);
    assert.deepEqual([one.text, two.text, two.replyTo, one.locale], [secret, 'Second', first, 'en-US']);
    assert.deepEqual(await benAgain.run(() => chat.store.unread()), { [ana.code]: 2 });
    await benAgain.act('markRead', ana.code);
    assert.deepEqual(await benAgain.run(() => chat.store.unread()), {});

    const anaAgain = await openAna();
    assert.deepEqual(await texts(anaAgain, ben.code), [secret, 'Second'], 'history survives closing the app');
    await until(async () => await stateOf(anaAgain, ben.code, second) === 'read', 'coloured ticks');
    await until(() => benAgain.run(async () => !(await chat.store.readPending()).length), 'the server knows they were read');
    assert.deepEqual(await anaAgain.run(() => chat.store.queued()), []);
  });

  test('edits and deletes arrive' + where, options, async () => {
    const { ana, ben } = await friends(android);
    const [kept, gone] = [await ana.send(ben.code, 'Helo'), await ana.send(ben.code, 'Oops')];
    await until(async () => (await texts(ben, ana.code)).length === 2, 'both messages');
    await ana.act('edit', ben.code, kept, { text: 'Hello', locale: 'en-US' });
    await ana.act('remove', ben.code, gone);
    for (const [page, other] of [[ana, ben], [ben, ana]]) {
      const [first, second] = await until(async () => {
        const list = await page.history(other.code);
        return list[1].deleted && list;
      }, 'the delete');
      assert.equal(first.text, 'Hello');
      assert.ok(first.edited);
      assert.equal(second.text, undefined);
    }
    await assert.rejects(ana.act('edit', ben.code, gone, { text: 'Back', locale: 'en-US' }));
    await assert.rejects(ana.send(ben.code, 'x'.repeat(4001)));
  });

  test('a voice message\'s words arrive after it and go with it when deleted' + where, options, async () => {
    const { ana, ben } = await friends(android);
    const voice = await ana.run(async other => {
      const message = await chat.sync.sendFile(other, { kind: 'voice', mime: 'audio/webm', seconds: 3, data: new Uint8Array([26, 69, 223, 163, 1, 2, 3]) });
      await chat.sync.sendTranscript(other, message.id, { text: 'Hola, ¿qué tal?', locale: 'es-ES' });
      return message.id;
    }, ben.code);
    const arrived = await until(async () => (await ben.history(ana.code)).find(message => message.id === voice && message.text), 'the words');
    assert.deepEqual([arrived.file.kind, arrived.text, arrived.locale], ['voice', 'Hola, ¿qué tal?', 'es-ES']);
    // Only once, only for a voice message, only valid text.
    await assert.rejects(ana.act('sendTranscript', ben.code, voice, { text: 'Again', locale: 'es-ES' }));
    const text = await ana.send(ben.code, 'Plain text');
    await assert.rejects(ana.act('sendTranscript', ben.code, text, { text: 'Words', locale: 'es-ES' }));
    const other = await ana.run(async code => (await chat.sync.sendFile(code, { kind: 'voice', mime: 'audio/webm', seconds: 2, data: new Uint8Array([26, 69, 223, 163]) })).id, ben.code);
    await assert.rejects(ana.act('sendTranscript', ben.code, other, { text: 'x'.repeat(4001), locale: 'es-ES' }));
    await assert.rejects(ana.act('sendTranscript', ben.code, other, { text: 'Words', locale: 'spanish' }));
    await ana.act('remove', ben.code, voice);
    await until(async () => (await ben.history(ana.code)).find(message => message.id === voice)?.deleted, 'the delete');
    const gone = (await ben.history(ana.code)).find(message => message.id === voice);
    assert.equal(gone.text, undefined);
  });

  test('a voice message\'s words wait in the queue until the voice message has gone' + where, options, async () => {
    const { ana, ben } = await friends(android);
    await ana.run(() => chat.sync.stop());
    const queue = await ana.run(async other => {
      const message = await chat.store.addFile(other, { kind: 'voice', mime: 'audio/webm', seconds: 2, data: new Uint8Array([26, 69, 223, 163]) });
      await chat.store.addTranscript(other, message.id, { text: 'Words', locale: 'en-US' });
      return (await chat.store.queued()).map(item => item.payload.type);
    }, ben.code);
    assert.deepEqual(queue, ['file', 'transcript']);
    const id = (await ana.history(ben.code)).find(message => message.file)?.id;
    await ana.run((other, id) => chat.store.deleteText(other, id), ben.code, id);
    assert.deepEqual(await ana.run(() => chat.store.queued()), [], 'deleting the voice message takes its words out of the queue');
  });

  test('reactions arrive on either person\'s message, change, and can be taken back' + where, options, async () => {
    const { ana, ben } = await friends(android);
    const id = await ana.send(ben.code, 'Hello');
    const given = async (page, other) => {
      const { reactions } = (await page.history(other.code)).find(message => message.id === id);
      return [reactions?.me?.emoji, reactions?.them?.emoji];
    };
    const shows = (page, other, mine, theirs) => until(async () => {
      const [me, them] = await given(page, other);
      return me === mine && them === theirs;
    }, 'the reactions ' + mine + ' and ' + theirs);
    await until(async () => (await texts(ben, ana.code)).length === 1, 'the message');
    await ben.act('react', ana.code, id, { mine: false, emoji: '👍' });
    await shows(ana, ben, undefined, '👍');
    await ana.act('react', ben.code, id, { mine: true, emoji: '😂' });
    await shows(ben, ana, '👍', '😂');
    await ben.act('react', ana.code, id, { mine: false, emoji: '❤️' });
    await shows(ana, ben, '😂', '❤️');
    await ben.act('react', ana.code, id, { mine: false, emoji: null });
    await shows(ana, ben, '😂', null);
    assert.equal((await ana.history(ben.code)).length, 1, 'a reaction is not a message of its own');
    assert.deepEqual(await ana.run(() => chat.store.unread()), {});
    for (const emoji of ['', 'ok', '👍👍', '<b>', undefined]) {
      await assert.rejects(ana.act('react', ben.code, id, { mine: true, emoji }));
    }
    await assert.rejects(ana.act('react', ben.code, id, { mine: false, emoji: '👍' }), 'not a message of theirs');

    // Only the last choice is sent.
    await ana.run(() => chat.sync.stop());
    const queued = await ana.run(async (other, id) => {
      for (const emoji of ['👎', '😮']) await chat.store.react(other, id, { mine: true, emoji });
      return (await chat.store.queued()).map(({ payload }) => payload.emoji);
    }, ben.code, id);
    assert.deepEqual(queued, ['😮']);
    await ana.run((other, id) => chat.store.deleteText(other, id), ben.code, id);
    assert.deepEqual(await ana.run(async () => (await chat.store.queued()).map(({ payload }) => payload.type)), ['delete']);
    assert.equal((await ana.history(ben.code))[0].reactions, undefined);
  });

  test('a message deleted before it was sent never leaves' + where, options, async () => {
    const { ana, ben } = await friends(android);
    await ana.run(() => chat.sync.stop());
    const queue = () => ana.run(() => chat.store.queued());
    const id = await ana.run(async other => (await chat.store.addText(other, { text: 'Wrong', locale: 'en-US' })).id, ben.code);
    await ana.run((other, id) => chat.store.editText(other, id, { text: 'Still wrong', locale: 'en-US' }), ben.code, id);
    assert.equal((await queue()).length, 2);
    await ana.run((other, id) => chat.store.deleteText(other, id), ben.code, id);
    assert.deepEqual(await queue(), []);
  });

  test('an altered message is rejected and does not block the next one' + where, options, async () => {
    const { ana, ben } = await friends(android);
    await ana.run(() => {
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (data) {
        const frame = data !== 'ping' && JSON.parse(data);
        if (frame?.type === 'send') {
          WebSocket.prototype.send = send;
          const at = frame.body.length - 8;
          frame.body = frame.body.slice(0, at) + (frame.body[at] === 'A' ? 'B' : 'A') + frame.body.slice(at + 1);
          data = JSON.stringify(frame);
        }
        return send.call(this, data);
      };
    });
    await ana.send(ben.code, 'Pay Ana 10');
    await ana.send(ben.code, 'Next');
    const [altered, next] = await until(async () => {
      const list = await ben.history(ana.code);
      return list.length === 2 && list;
    }, 'both messages');
    assert.deepEqual([altered.kind, altered.text, next.text], ['unreadable', undefined, 'Next']);
  });

  test('a person who lost their key gets waiting messages again' + where, options, async () => {
    const { ana, ben, openBen } = await friends(android);
    await ana.send(ben.code, 'Before');
    await until(async () => (await texts(ben, ana.code)).length === 1, 'the first message');
    // Clears saved data as a browser might, without losing the sign-in cookie.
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
    const id = await ana.send(ben.code, 'While away');
    await until(async () => await stateOf(ana, ben.code, id) === 'sent', 'one tick');

    const benAgain = await openBen();
    assert.equal(benAgain.code, ben.code);
    await until(async () => (await texts(benAgain, ana.code)).join() === (android ? 'Before,While away' : 'While away'), 'the message encrypted again');
    await until(async () => await stateOf(ana, ben.code, id) === 'delivered', 'two ticks');
    assert.equal((await ana.history(ben.code)).filter(({ kind }) => kind === 'key-changed').length, 1, 'Ana sees that the key changed');
  });

  test('waits until both people saved each other' + where, options, async () => {
    const [ana, ben] = [await openTab(await browser.person(), android), await openTab(await browser.person(), android)];
    await ana.save(ben.code);
    await ana.online();
    await ben.online();
    await ana.send(ben.code, 'Hi');
    const blocked = () => ana.run(async other => (await chat.store.contact(other))?.blocked, ben.code);
    await until(async () => await blocked() === 'not-mutual', 'the reason');
    await ben.save(ana.code);
    await until(async () => (await texts(ben, ana.code)).join() === 'Hi', 'queued message without another send');
    await until(async () => !await blocked(), 'the reason to clear');
  });

  test('messages are deleted after 30 days on this device' + where, options, async () => {
    const page = await openTab(await browser.person(), android);
    await page.run(() => chat.sync.stop());
    const kept = await page.run(async () => {
      const { store } = chat;
      const day = 86_400_000;
      const start = Date.now();
      let clock = start;
      Date.now = () => clock;
      const ids = {};
      const at = (days, work) => { clock = start + days * day; return work(); };
      const receive = name => {
        ids[name] = crypto.randomUUID();
        return store.receive('c', { id: ids[name], key: 'k1', at: start, payload: { type: 'text', at: start, text: name, locale: 'en-US' } });
      };
      const add = async name => { ids[name] = (await store.addText('c', { text: name, locale: 'en-US' })).id; };
      const receipt = (name, state) => store.receipts([{ id: ids[name], to: 'c', device: 'd', state }]);
      const send = async name => {
        await store.startSending((await store.queued()).find(({ id }) => id === ids[name]).seq, 'd');
        await store.sent(ids[name], start);
      };

      for (const name of ['read', 'not reported']) await receive(name);
      await at(29, () => receive('waited 29 days'));
      await at(-3000, () => receive('clock was behind'));
      await at(3000, () => receive('clock was ahead'));
      await at(0, () => store.markRead('c'));
      await store.readSaved(Object.entries(ids).filter(([name]) => name !== 'not reported').map(([, id]) => ({ from: 'c', id })));
      await receive('unread');
      for (const name of ['arrived', 'expired', 'on its way', 'queued']) await add(name);
      for (const name of ['arrived', 'expired', 'on its way']) await send(name);
      await receipt('arrived', 'read');
      await at(30, () => receipt('expired', 'expired'));

      const names = async () => (await store.history('c')).map(({ text }) => text).sort();
      const results = {};
      const everything = (await names()).length;
      const early = await store.prune(start + 29.9 * day);
      results.early = [early, (await names()).length === everything];
      results.changed = await store.prune(start + 31 * day);
      results.after31 = await names();
      results.again = await store.prune(start + 31 * day);
      await store.prune(start + 61 * day);
      results.after61 = await names();
      results.counts = [await store.unread(), (await store.readPending()).length, (await store.queued()).length];
      // The key is still known, so it doesn't count as a new one.
      await store.receive('c', { id: crypto.randomUUID(), key: 'k1', at: start, payload: undefined });
      results.notices = (await store.history('c')).filter(({ kind }) => kind === 'key-changed').length;
      return results;
    });
    assert.deepEqual(kept, {
      early: [[], true], changed: ['c'], again: [], notices: 0, counts: [{ c: 1 }, 1, 1],
      after31: ['expired', 'not reported', 'on its way', 'queued', 'unread', 'waited 29 days'],
      after61: ['not reported', 'on its way', 'queued', 'unread'],
    });
  });

  test('incoming edits and deletes clear translations and reject stale translation results' + where, options, async () => {
    const { ana, ben } = await friends(android);
    const id = await ana.send(ben.code, 'Original text');
    await until(async () => (await texts(ben, ana.code)).length, 'incoming text');
    const [original] = await ben.history(ana.code);
    const cache = message => ben.run(message => chat.store.saveTranslation(message,
      { target: 'es-ES', text: 'Texto', online: false }), message);
    assert.ok(await cache(original));
    await ana.act('edit', ben.code, id, { text: 'Edited text', locale: 'en-US' });
    await until(async () => (await texts(ben, ana.code))[0] === 'Edited text', 'incoming edit');
    const [edited] = await ben.history(ana.code);
    assert.equal(edited.translation, undefined);
    assert.equal(await cache(original), false);
    assert.ok(await cache(edited));
    await ana.act('remove', ben.code, id);
    await until(async () => (await ben.history(ana.code))[0].deleted, 'incoming delete');
    assert.equal((await ben.history(ana.code))[0].translation, undefined);
    assert.equal(await cache(edited), false);
  });
}

test('old messages are only deleted if this device and the server agree on the date', options, async () => {
  const page = await openTab(await browser.person());
  assert.deepEqual(await page.run(async profile => {
    chat.sync.stop();
    const { createChatSync } = await import('/chat-sync.js');
    const now = Date.now();
    const month = 31 * 86_400_000;
    const load = window.fetch;
    const message = { id: crypto.randomUUID(), key: 'k', at: now, payload: { type: 'text', at: now, text: 'Old', locale: 'en-US' } };
    await chat.store.receive('c', message);
    await chat.store.markRead('c');
    await chat.store.readSaved([{ from: 'c', id: message.id }]);
    // Connects once with these clocks, and returns how often it asked for the time and how many messages are left.
    const connect = async (device, server) => {
      let asked = 0;
      Date.now = () => device;
      window.fetch = async (url, ...rest) => {
        if (url !== '/version') return load(url, ...rest);
        asked++;
        if (!server) throw new Error('Offline');
        return new Response('', { headers: { Date: new Date(server).toUTCString() } });
      };
      const sync = await new Promise(resolve => {
        const sync = createChatSync({ store: chat.store, profile, onStatus: online => online && resolve(sync) });
        sync.start();
      });
      await new Promise(resolve => setTimeout(resolve, 500));
      sync.stop();
      return [asked, (await chat.store.history('c')).length];
    };
    return [await connect(now + month, now), await connect(now, now + month), await connect(now + month, undefined),
      await connect(now + month, now + month)];
  }, page.code), [[1, 1], [1, 1], [1, 1], [1, 0]]);
});

test('two tabs share one connection without repeats', options, async () => {
  const { ana, ben, openAna } = await friends();
  const other = await openAna();
  await other.send(ben.code, 'From the second tab');
  await until(async () => (await texts(ben, ana.code)).length === 1, 'the message');
  await other.online();
  await ana.close();
  await other.online();
  await ben.send(ana.code, 'Reply');
  await until(async () => (await texts(other, ben.code)).join() === 'From the second tab,Reply', 'the second tab to take over');
  assert.equal((await texts(ben, ana.code)).length, 2);
});

test('chats move from the browser database to the Android one', options, async () => {
  const { ana, ben, updateBen } = await friends();
  const id = await ana.send(ben.code, 'Before the update');
  await until(async () => (await texts(ben, ana.code)).length === 1, 'the message');
  await ben.send(ana.code, 'Reply');
  await until(async () => (await texts(ana, ben.code)).length === 2, 'the reply');
  await ben.run(() => chat.sync.stop());
  await ben.run(other => chat.store.addText(other, { text: 'Queued', locale: 'en-US' }), ana.code);
  const [before, contact, queue] = [await ben.history(ana.code), await ben.run(other => chat.store.contact(other), ana.code),
    await ben.run(() => chat.store.queued())];
  assert.equal(queue.length, 1);
  await ben.close();

  const inBrowser = page => page.run(async () => {
    const { openBrowserDatabase } = await import('/chat-database.js');
    const database = await openBrowserDatabase();
    const counts = await database.transact(['contacts', 'messages', 'outbox'], 'readonly',
      async (...tables) => Promise.all(tables.map(async table => (await table.all()).length)));
    const key = await database.transact(['meta'], 'readonly', async meta => !!await meta.get('identity'));
    database.close();
    return { counts, key };
  });
  const updated = await updateBen();
  assert.deepEqual((await updated.history(ana.code)).map(({ id }) => id), before.map(({ id }) => id));
  assert.deepEqual((await updated.run(other => chat.store.contact(other), ana.code)).keys, contact.keys);
  assert.deepEqual(await updated.run(() => chat.store.unread()), { [ana.code]: 1 });
  await until(async () => (await texts(ana, ben.code)).length === 3, 'the queued message');
  assert.deepEqual((await inBrowser(updated)).counts, [1, 3, 1], 'the old copy stays at first');
  await updated.close();

  const again = await updateBen();
  assert.deepEqual(await inBrowser(again), { counts: [0, 0, 0], key: true });
  assert.deepEqual(await texts(again, ana.code), ['Before the update', 'Reply', 'Queued']);
  await ana.send(ben.code, 'After');
  await until(async () => (await texts(again, ana.code)).includes('After'), 'a message after the move');
  const all = await ana.history(ben.code);
  assert.equal(all.filter(({ kind }) => kind).length, 0, 'the key did not change');
  assert.equal(all[0].id, id);
});

test('the Android database saves everything or nothing, also with another window open', options, async () => {
  const page = await openTab(await browser.person(), true);
  await page.run(() => chat.sync.stop());
  const results = await page.run(async () => {
    const { openAndroidDatabase, openBrowserDatabase } = await import('/chat-database.js');
    const browser = await openBrowserDatabase();
    const [one, two] = [await openAndroidDatabase(ChatLinguaAndroid, browser), await openAndroidDatabase(ChatLinguaAndroid, browser)];
    const queue = () => one.transact(['outbox'], 'readonly', outbox => outbox.all());
    const item = id => ({ id, chat: 'c', payload: {}, state: 'queued' });

    const failed = await one.transact(['outbox'], 'readwrite', async outbox => {
      outbox.add(item('a'));
      outbox.add(item('a'));
    }).catch(error => error.message);
    const afterFailure = (await queue()).length;

    // Both windows add to the same contact at once. Neither change may be lost.
    const bump = database => database.transact(['contacts'], 'readwrite', async contacts => {
      const contact = await contacts.get('c') ?? { code: 'c', count: 0 };
      await null;
      contacts.put({ ...contact, count: contact.count + 1 });
    });
    await Promise.all(Array.from({ length: 10 }, (_, i) => bump(i % 2 ? one : two)));
    const { count } = await one.transact(['contacts'], 'readonly', contacts => contacts.get('c'));

    await one.transact(['outbox'], 'readwrite', outbox => { for (let i = 0; i < 12; i++) outbox.add(item('i' + i)); });
    const order = (await queue()).map(({ id }) => id);
    const highest = (await queue()).at(-1).seq;
    const seen = await one.transact(['outbox'], 'readwrite', async outbox => {
      outbox.delete(highest);
      return [(await outbox.by('id', 'i11')).length, (await outbox.all()).length];
    });
    await two.transact(['outbox'], 'readwrite', outbox => outbox.add(item('new')));
    return { failed, afterFailure, count, order, seen, reused: (await queue()).at(-1).seq === highest };
  });
  assert.deepEqual(results, {
    failed: 'Already queued', afterFailure: 0, count: 10, order: Array.from({ length: 12 }, (_, i) => 'i' + i), seen: [0, 11], reused: false,
  });
});

test('conversation screen shows offline delivery, unread counts and read ticks', options, async () => {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  const [setupAna, setupBen] = await Promise.all([openAna(base), openBen(base)]);
  const setup = page => page.run(async () => {
    localStorage.setItem('chatlingua.savedChat', '1');
    return (await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json()).code;
  });
  const [anaCode, benCode] = await Promise.all([setup(setupAna), setup(setupBen)]);
  const save = (page, code, label) => page.run(async (code, label) => {
    const response = await fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code, label }) });
    return response.ok;
  }, code, label);
  assert.ok(await save(setupAna, benCode, 'Ben'));
  assert.ok(await save(setupBen, anaCode, 'Ana'));
  await Promise.all([setupAna.close(), setupBen.close()]);

  const [ana, ben] = await Promise.all([openAna(base), openBen(base)]);
  const start = page => until(() => page.run(() => {
    document.querySelector('.contact-line')?.click();
    const button = document.querySelector('.conversation-open');
    button?.click();
    return !!button;
  }), 'opening the conversation');
  const write = (page, text) => page.run(text => {
    document.querySelector('.conversation textarea').value = text;
    document.querySelector('.conversation form').requestSubmit();
  }, text);
  const seen = (page, text) => page.run(text =>
    document.querySelector('.conversation-log').textContent.includes(text), text);
  const receipt = (page, state) => page.run(state =>
    [...document.querySelectorAll('.conversation-receipt')].at(-1)?.dataset.state === state, state);
  await Promise.all([start(ana), start(ben)]);
  await until(() => ben.run(() => document.querySelector('.conversation details p').textContent
    && !document.querySelector('.conversation [role="status"]').textContent), 'Ben is connected');
  await ana.run(() => {
    document.querySelector('.conversation textarea').value = 'Hello from the conversation';
    document.querySelector('.conversation form').requestSubmit();
    document.querySelector('.conversation header button:last-child').click();
    document.querySelector('.conversation-open').click();
  });
  await until(() => ana.run(() => document.querySelector('.conversation textarea').value === ''), 'saved message cleared after reopening');
  await until(() => seen(ben, 'Hello from the conversation'), 'first message in the screen');
  await ben.close();

  await write(ana, 'Sent while Ben was away');
  await until(() => receipt(ana, 'sent'), 'the offline message has one tick');
  const back = await openBen(base);
  await until(() => back.run(() => document.querySelector('.contact-message .badge')?.textContent === '1'), 'unread badge');
  await start(back);
  await until(() => seen(back, 'Sent while Ben was away'), 'offline message in the screen');
  const safety = page => page.run(() => document.querySelector('.conversation details p').textContent);
  assert.match(await safety(back), /^(\d{5} ){7}\d{5}$/);
  assert.equal(await safety(back), await safety(ana));
  await until(() => receipt(ana, 'read'), 'read receipt in the screen');
  await until(() => back.run(() => document.querySelector('.conversation-open').textContent === 'Message' && document.querySelector('.contact-message .badge').hidden), 'cleared unread badge');

  await back.run(() => [...document.querySelectorAll('.conversation article:last-child button')]
    .find(button => button.textContent === 'Reply').click());
  await write(back, 'I am back');
  await until(() => seen(ana, 'I am back'), 'reply in the screen');
  assert.equal(await ana.run(() => document.querySelector('.conversation article:last-child blockquote').textContent),
    'Sent while Ben was away');
  // A long press on the message opens the reactions, and tapping one shows it on both sides.
  await back.run(async () => {
    const row = [...document.querySelectorAll('.conversation article')].find(row => row.textContent.includes('Sent while Ben was away'));
    document.activeElement.blur();
    const press = type => row.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0 }));
    press('pointerdown');
    await new Promise(resolve => setTimeout(resolve, 700));
    press('pointerup');
    if (document.activeElement !== row) throw new Error('The long press did not open the message');
    [...row.querySelectorAll('.reaction-bar button')].find(button => button.textContent === '👍').click();
  });
  for (const page of [back, ana]) {
    await until(() => page.run(() => document.querySelector('.conversation .chat-reactions')?.textContent === '👍'), 'the reaction on the screen');
  }
  const otherTab = await openBen(base);
  for (const enabled of [true, false]) {
    await otherTab.run(value => localStorage.setItem('chatlingua.savedChatOnlineTranslation', value), enabled ? '1' : '0');
    await until(() => back.run(value => document.querySelector('.conversation input[type=checkbox]').checked === value, enabled), 'translation choice matches other tab');
  }
  await otherTab.close();
  await back.run(() => {
    window.translationChecks = { requests: 0, creates: 0, calls: 0, active: 0, maxActive: 0, destroys: 0 };
    const originalFetch = window.fetch;
    window.fetch = (...args) => {
      if (args[0] === '/api/translate') {
        translationChecks.requests++;
        throw new Error('Unexpected online translation');
      }
      return originalFetch(...args);
    };
    Object.defineProperty(globalThis, 'Translator', { configurable: true, value: undefined });
    document.getElementById('target').value = 'es-ES';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(() => back.run(() => document.querySelector('.conversation [role="alert"]').textContent.includes('Allow online')), 'online opt-in guidance');
  assert.equal(await back.run(() => translationChecks.requests), 0);

  await back.run(() => {
    Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
      availability: async () => 'downloadable',
      create: async ({ signal }) => {
        if (++translationChecks.creates === 1) throw new DOMException('Interrupted download', 'NetworkError');
        await new Promise(resolve => setTimeout(resolve, 10500));
        signal.throwIfAborted();
        return {
          async translate(text) {
            const check = translationChecks;
            check.calls++;
            check.maxActive = Math.max(check.maxActive, ++check.active);
            await new Promise(resolve => setTimeout(resolve, 50));
            check.active--;
            return 'Translated ' + text;
          },
          destroy() { translationChecks.destroys++; },
        };
      },
    } });
    document.querySelector('.conversation header button:last-child').click();
    document.querySelector('.conversation-open').click();
  });
  await sleep(10500);
  await until(() => seen(back, 'Translated Sent while Ben was away'), 'automatic translation after slow model download');
  await back.run(() => {
    document.querySelector('.conversation header button:last-child').click();
    document.querySelector('.conversation-open').click();
  });
  await until(() => seen(back, 'Translated Sent while Ben was away'), 'saved translation');
  const checks = await back.run(() => translationChecks);
  assert.deepEqual([checks.requests, checks.creates, checks.calls, checks.maxActive, checks.destroys], [0, 2, 2, 1, 1]);
});

test('phone chat toggle, incoming call controls and draft restoration', { ...options, timeout: 90_000 }, async () => {
  const openPhone = await browser.person();
  const caller = await openTab(await browser.person());
  const setup = await openPhone(base);
  const code = await setup.run(async other => {
    const post = (path, body) => fetch('/api/contacts/' + path, { method: 'POST', body: JSON.stringify(body) });
    const { code } = await (await post('profile', {})).json();
    await post('save', { code: other, label: 'Caller' });
    localStorage.setItem('chatlingua.savedChat', '0');
    return code;
  }, caller.code);
  await caller.save(code);
  await setup.close();
  const phone = await openPhone(base, { viewport: { width: 375, height: 812 }, init: () => {
    window.chatSockets = 0;
    window.WebSocket = class extends WebSocket {
      constructor(url, ...args) {
        super(url, ...args);
        if (String(url).endsWith('/api/messages/socket')) window.chatSockets++;
      }
    };
  } });
  await until(() => phone.run(() => !!document.querySelector('#contact-list li')), 'saved contact');
  await phone.run(() => document.querySelector('.contact-line').click());
  assert.deepEqual(await phone.run(async () => [
    !!document.querySelector('.conversation-open'), chatSockets,
    (await indexedDB.databases()).some(db => db.name === 'chatlingua-chat'),
  ]), [false, 0, false]);
  const viewport = () => phone.run(() => document.querySelector('meta[name=viewport]').content);
  const baseline = await viewport();
  assert.ok(!baseline.includes('interactive-widget'));
  await phone.run(() => { for (let i = 0; i < 7; i++) document.querySelector('.brand').click(); });
  assert.deepEqual(await phone.run(() => {
    const toast = document.getElementById('toast');
    const rect = toast.getBoundingClientRect();
    return [
      toast.classList.contains('show'),
      toast.textContent,
      getComputedStyle(toast).display !== 'none',
      rect.width > 0 && rect.height > 0,
    ];
  }), [true, 'Saved chat is on.', true, true]);
  await until(() => phone.run(() => {
    document.querySelector('.contact-line')?.click();
    return !!document.querySelector('.conversation-open');
  }), 'logo enabled chat');
  await phone.run(() => {
    document.querySelector('.conversation-open').click();
    document.querySelector('.conversation textarea').value = 'Unsent draft';
  });
  assert.ok((await viewport()).includes('resizes-content'));
  for (const action of ['decline', 'accept']) {
    assert.ok(await caller.run(async code => {
      const room = await (await fetch('/api/rooms', { method: 'POST' })).json();
      return (await fetch('/api/contacts/ring', { method: 'POST', body: JSON.stringify({
        code, room: room.id, hostToken: room.token,
      }) })).ok;
    }, code));
    await until(() => phone.run(() => !document.querySelector('#incoming-call').hidden), 'incoming ring', 400);
    assert.ok(await phone.run(action => {
      const b = document.getElementById(action + '-call');
      b.focus();
      const focused = document.activeElement === b && b.getBoundingClientRect().width > 0;
      b.click();
      return focused;
    }, action));
    if (action === 'decline') await until(() => phone.run(() => document.querySelector('#incoming-call').hidden), 'declined');
  }
  assert.ok(await phone.run(() => !document.querySelector('.conversation').open));
  assert.equal(await viewport(), baseline);
  assert.ok(await phone.run(() => document.querySelector('#incoming-call').nextElementSibling?.id === 'app-update'));
  await phone.run(() => document.querySelector('.conversation-open').click());
  assert.equal(await phone.run(() => document.querySelector('.conversation textarea').value), 'Unsent draft');
});

test('Back on Android closes one thing at a time and leaves calls alone', options, async () => {
  const open = await browser.person();
  const friend = await openTab(await browser.person());
  const setup = await openTab(open);
  await setup.save(friend.code);
  await setup.close();
  const page = await open(base, { init: () => {
    localStorage.setItem('chatlingua.savedChat', '1');
    window.handled = [];
    window.ChatLinguaAndroid = { handleBack: value => handled.push(value) };
  } });
  await until(() => page.run(() => !!document.querySelector('.contact-line')), 'the contact');
  assert.deepEqual(await page.run(() => [handled, androidBack()]), [[], false], 'Android keeps Back while nothing is open');

  assert.deepEqual(await page.run(async () => {
    const opened = () => [...document.querySelectorAll('dialog[open]')].map(({ className }) => className);
    document.querySelector('.contact-line').click();
    document.querySelector('.conversation-open').click();
    const input = document.querySelector('.conversation textarea');
    input.value = 'Not sent';
    const before = opened();
    const closed = androidBack();
    const after = opened();
    document.querySelector('.conversation-open').click();
    const draft = input.value;
    await new Promise(resolve => setTimeout(resolve));
    const whileOpen = handled.at(-1);
    androidBack();
    androidBack();
    const closedAll = opened();
    await new Promise(resolve => setTimeout(resolve));
    return [before, closed, after, draft, whileOpen, closedAll, handled.at(-1)];
  }), [['contact-profile', 'conversation'], true, ['contact-profile'], 'Not sent', true, [], false]);

  // In a call: settings, then effects, then stickers, then the chat, and then nothing that ends the call.
  assert.deepEqual(await page.run(async () => {
    const get = id => document.getElementById(id);
    document.body.classList.add('in-call');
    for (const id of ['chat-toggle', 'effects', 'sticker-toggle', 'settings']) {
      get(id).disabled = false;
      get(id).click();
    }
    const state = () => [document.body.classList.contains('settings-open'), !get('effects-panel').hidden, !get('sticker-picker').hidden,
      !get('chat-panel').hidden].map(Number).join('');
    const steps = [state()];
    while (androidBack()) steps.push(state());
    await new Promise(resolve => setTimeout(resolve));
    return [steps, handled.at(-1), document.body.classList.contains('in-call')];
  }), [['1111', '0111', '0011', '0001', '0000'], true, true]);
});

test('each contact has one line that opens a profile page to rename, remove or close', options, async () => {
  const open = await browser.person();
  const friend = await openTab(await browser.person());
  const setup = await openTab(open);
  await setup.save(friend.code);
  await setup.close();
  const page = await open(base, { viewport: { width: 375, height: 812 }, init: () => localStorage.setItem('chatlingua.savedChat', '1') });
  await until(() => page.run(() => !!document.querySelector('.contact-line')), 'the contact');
  const shown = () => page.run(() => {
    const lines = [...document.querySelectorAll('.contact-line')];
    return [lines.map(line => line.querySelector('.contact-name').textContent), document.querySelector('#contact-profile').open];
  });
  assert.deepEqual(await shown(), [['Friend'], false]);
  assert.ok(await page.run(() => document.querySelector('#contacts').getBoundingClientRect().bottom
    <= document.querySelector('.layout').getBoundingClientRect().top), 'contacts are above the room');

  // The shortcuts skip the profile page.
  assert.deepEqual(await page.run(async () => {
    const opened = () => [...document.querySelectorAll('dialog[open]')].map(({ className }) => className);
    document.querySelector('.contact-message').click();
    const chat = [...opened(), document.querySelector('.conversation h2').textContent];
    document.querySelector('.conversation header button:last-child').click();
    return [chat, opened(), [...document.querySelectorAll('.contact-shortcut')].map(node =>
      [node.getAttribute('aria-label'), node.disabled, node.offsetWidth >= 44 && node.offsetHeight >= 44])];
  }), [['conversation', 'Friend'], [], [['Message Friend', false, true], ['Call Friend', false, true]]]);

  await page.run(() => document.querySelector('.contact-line').click());
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#profile-name, #profile-code, #profile-actions button')].map(node => node.textContent)),
    ['Friend', 'Call', 'Message', friend.code]);
  await page.run(() => {
    document.querySelector('#profile-label').value = 'A much longer name than fits on one line of a small phone';
    document.querySelector('#profile-rename').requestSubmit();
  });
  await until(() => page.run(() => document.querySelector('#profile-status').textContent === 'Contact saved.'), 'the new name');
  assert.equal(await page.run(() => document.querySelector('#profile-name').textContent), 'A much longer name than fits on one line of a small phone');
  assert.ok(await page.run(() => document.querySelector('.contact-line').offsetHeight <= 66 && document.documentElement.scrollWidth <= 375), 'a long name stays on one line');

  // Closing puts the focus back on the line.
  await page.run(() => document.querySelector('#profile-close').click());
  assert.deepEqual(await page.run(() => [document.querySelector('#contact-profile').open, document.activeElement.className]), [false, 'contact-line']);

  await page.run(() => {
    window.confirm = () => true;
    document.querySelector('.contact-line').click();
    document.querySelector('#profile-remove').click();
  });
  await until(async () => JSON.stringify(await shown()) === '[[],false]', 'the contact to go');
});

test('a chosen photo becomes a small square picture that a contact sees', options, async () => {
  const openAna = await browser.person();
  const openBen = await browser.person();
  const ana = await openTab(openAna);
  const ben = await openTab(openBen);
  await ana.save(ben.code);
  await ben.save(ana.code);
  await ana.close();
  await ben.close();
  const page = await openAna(base, { viewport: { width: 375, height: 812 } });
  await until(() => page.run(() => !document.querySelector('#my-picture-open').hidden), 'the picture button');
  const choose = kind => page.run(async kind => {
    if (!document.querySelector('#my-picture').open) document.querySelector('#my-picture-open').click();
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    context.fillStyle = 'red';
    context.fillRect(0, 0, 900, 600);
    context.fillStyle = 'blue';
    context.fillRect(150, 0, 600, 600);
    const blob = kind === 'photo' ? await new Promise(resolve => canvas.toBlob(resolve, 'image/png')) : new Blob(['not a photo']);
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector('#my-picture-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, kind);
  const said = text => until(() => page.run(text => document.querySelector('#my-picture-status').textContent === text, text), text);
  await choose('other');
  await said('This photo can’t be opened. Choose another one.');
  await choose('photo');
  await said('Picture saved.');

  // The red sides are cut off.
  const look = (page, selector) => until(() => page.run(selector => {
    const image = document.querySelector(selector + ' img');
    if (!image?.complete || !image.naturalWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const [red, , blue] = context.getImageData(4, 160, 1, 1).data;
    return [canvas.width, canvas.height, red < 40 && blue > 200];
  }, selector), selector);
  assert.deepEqual(await look(page, '#my-picture-large'), [320, 320, true]);
  assert.deepEqual(await look(page, '#my-picture-small'), [320, 320, true]);

  const other = await openBen(base, { viewport: { width: 375, height: 812 } });
  assert.deepEqual(await look(other, '.contact-line'), [320, 320, true]);
  await other.run(() => document.querySelector('.contact-line').click());
  assert.deepEqual(await look(other, '#profile-initial'), [320, 320, true]);

  assert.deepEqual(await page.run(() => {
    // A file chooser that was closed leaves the page open; Back closes it.
    document.querySelector('#my-picture-file').dispatchEvent(new Event('cancel', { bubbles: true }));
    const open = document.querySelector('#my-picture').open;
    return [open, androidBack(), document.querySelector('#my-picture').open];
  }), [true, true, false]);
  await page.run(() => {
    window.confirm = () => true;
    document.querySelector('#my-picture-open').click();
    document.querySelector('#my-picture-remove').click();
  });
  await said('Picture removed.');
  assert.deepEqual(await page.run(() => [document.querySelector('#my-picture img'), document.querySelector('#my-picture-remove').checkVisibility()]), [null, false]);
  await other.run(() => document.dispatchEvent(new Event('visibilitychange')));
  await until(() => other.run(() => !document.querySelector('.contact-line img, #profile-initial img')), 'the picture to go', 300);
});

test('opening a shared contact link adds both people, even someone without a contact code', options, async () => {
  const openAna = await browser.person();
  const ana = await openAna(base, { viewport: { width: 375, height: 812 } });
  await until(() => ana.run(() => !document.querySelector('#setup-contacts').hidden || !document.querySelector('#contact-details').hidden), 'the contacts');
  await ana.run(() => document.querySelector('#setup-contacts').click());
  await until(() => ana.run(() => !document.querySelector('#share-contact').closest('[hidden]')), 'the share button');
  const link = await ana.run(async () => {
    delete navigator.share;
    let copied;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { copied = text; } } });
    document.querySelector('#share-contact').click();
    for (let i = 0; i < 50 && !copied; i++) await new Promise(resolve => setTimeout(resolve, 100));
    return [copied, document.querySelector('#contact-status').textContent];
  });
  assert.match(link[0], /^http:\/\/localhost:8787\/#add=[a-f0-9]{12}\.[a-f0-9]{24}$/);
  assert.equal(link[1], 'Link copied. Send it to the person you want to add.');

  const ben = await (await browser.person())(link[0], { viewport: { width: 375, height: 812 } });
  await until(() => ben.run(() => document.querySelector('#add-shared').open), 'the add page');
  assert.equal(await ben.run(() => location.hash), '');
  await ben.run(() => {
    document.querySelector('#add-shared-name').value = 'Ana';
    document.querySelector('#add-shared-mine').value = 'Ben';
    document.querySelector('#add-shared-form').requestSubmit();
  });
  await until(() => ben.run(() => document.querySelector('#contact-status').textContent === 'Ana is now in your contacts, and you are in theirs.'), 'saved');
  assert.deepEqual(await ben.run(() => [document.querySelector('#add-shared').open, [...document.querySelectorAll('.contact-name')].map(node => node.textContent)]), [false, ['Ana']]);
  // Ana's open page hears about it without a reload.
  await until(() => ana.run(() => [...document.querySelectorAll('.contact-name')].map(node => node.textContent).join() === 'Ben'), 'Ben on Ana’s list');

  // The same link again opens the profile.
  await ben.run(link => { location.hash = link.split('#')[1]; }, link[0]);
  await until(() => ben.run(() => document.querySelector('#contact-profile').open && document.querySelector('#profile-name').textContent === 'Ana'), 'the profile');
});

test('unsent conversation draft persists across tab reload and clears after send', options, async () => {
  const openAna = await browser.person();
  const ben = await openTab(await browser.person());
  const setup = await openAna(base);
  const anaCode = await setup.run(async other => {
    localStorage.setItem('chatlingua.savedChat', '1');
    const post = (path, body) => fetch('/api/contacts/' + path, { method: 'POST', body: JSON.stringify(body) });
    const { code } = await (await post('profile', {})).json();
    await post('save', { code: other, label: 'Ben' });
    return code;
  }, ben.code);
  await ben.save(anaCode);
  await setup.close();

  const openConversation = page => until(() => page.run(() => {
    document.querySelector('.contact-line')?.click();
    const button = document.querySelector('.conversation-open');
    button?.click();
    return !!button;
  }), 'opening the conversation');

  const first = await openAna(base);
  await openConversation(first);
  await first.run(() => {
    const area = document.querySelector('.conversation textarea');
    area.value = 'Draft that survives reload';
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const stored = await first.run(profile => localStorage.getItem('chatlingua.savedChatDrafts.' + profile), anaCode);
  assert.deepEqual(JSON.parse(stored), { [ben.code]: { text: 'Draft that survives reload' } });
  await first.close();

  const second = await openAna(base);
  await openConversation(second);
  assert.equal(await second.run(() => document.querySelector('.conversation textarea').value), 'Draft that survives reload');
  await second.run(() => document.querySelector('.conversation form').requestSubmit());
  await until(() => second.run(() => document.querySelector('.conversation textarea').value === ''), 'draft sent and cleared');
  assert.equal(await second.run(profile => localStorage.getItem('chatlingua.savedChatDrafts.' + profile), anaCode), null);
  await second.close();

  const third = await openAna(base);
  await openConversation(third);
  assert.equal(await third.run(() => document.querySelector('.conversation textarea').value), '');
  await third.close();
});


test('Android single-translator cache switches source languages without breaking subsequent translations', options, async () => {
  const ana = await openTab(await browser.person());
  const openBen = await browser.person();
  const setupBen = await openBen(base);
  const benCode = await setupBen.run(async other => {
    localStorage.setItem('chatlingua.savedChat', '1');
    localStorage.setItem('chatlingua-languages', JSON.stringify({ spoken: 'en-US', source: 'en-US', target: 'en-US' }));
    const { code } = await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json();
    const saved = await fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code: other, label: 'Ana' }) });
    if (!saved.ok) throw new Error('Could not save contact');
    return code;
  }, ana.code);
  await setupBen.close();
  await ana.save(benCode);
  await ana.online();

  const ben = await openBen(base, { init: () => {
    window.androidChecks = { requests: 0, prepares: [], releases: [] };
    let translatorId = 0;
    let activeSource = '';
    let activeTarget = '';
    const originalFetch = window.fetch;
    window.fetch = (...args) => {
      if (args[0] === '/api/translate') window.androidChecks.requests++;
      return originalFetch(...args);
    };
    globalThis.ChatLinguaAndroid = {
      prepare(id, source, target) {
        translatorId = id;
        activeSource = source;
        activeTarget = target;
        window.androidChecks.prepares.push([source, target]);
        queueMicrotask(() => {
          if (translatorId !== id) globalThis.androidTranslationError(id, 'Translation session ended.');
          else globalThis.androidTranslationResult(id, '');
        });
      },
      translate(id, owner, text) {
        queueMicrotask(() => {
          if (!translatorId || translatorId !== owner) globalThis.androidTranslationError(id, 'Translation session ended.');
          else globalThis.androidTranslationResult(id, `[${activeSource}->${activeTarget}] ${text}`);
        });
      },
      release(id) {
        window.androidChecks.releases.push(id);
        if (translatorId === id) translatorId = 0;
      },
    };
  } });

  await until(() => ben.run(() => {
    document.querySelector('.contact-line')?.click();
    const button = document.querySelector('.conversation-open');
    button?.click();
    return !!button;
  }), 'opening the conversation');
  await until(() => ben.run(() => document.querySelector('.conversation details p').textContent
    && !document.querySelector('.conversation [role="status"]').textContent), 'Ben is connected');

  const translated = expected => until(() => ben.run(text =>
    [...document.querySelectorAll('.conversation-log article > div:not(.chat-original)')]
      .some(node => node.textContent === text), expected), `translation: ${expected}`);

  await ana.send(benCode, 'Hola', { locale: 'es-ES' });
  await translated('[es->en] Hola');

  await ana.send(benCode, 'Bonjour', { locale: 'fr-FR' });
  await translated('[fr->en] Bonjour');

  await ana.send(benCode, 'Adiós', { locale: 'es-ES' });
  await translated('[es->en] Adiós');

  assert.equal(await ben.run(() => document.querySelector('.conversation [role="alert"]').textContent), '');
  const checks = await ben.run(() => window.androidChecks);
  assert.equal(checks.requests, 0);
  assert.deepEqual(checks.prepares, [['es', 'en'], ['fr', 'en'], ['es', 'en']]);
  assert.equal(checks.releases.length, 2);
});

// ---- Photos and GIFs in the conversation screen ----

// Two people who have each other as contacts, with the app's own conversation screen open for both.
async function photoScreens() {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  const [setupAna, setupBen] = await Promise.all([openAna(base), openBen(base)]);
  const setup = page => page.run(async () => {
    localStorage.setItem('chatlingua.savedChat', '1');
    return (await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json()).code;
  });
  const [anaCode, benCode] = await Promise.all([setup(setupAna), setup(setupBen)]);
  const save = (page, code) => page.run(async code => (await fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code, label: 'Friend' }) })).ok, code);
  assert.ok(await save(setupAna, benCode));
  assert.ok(await save(setupBen, anaCode));
  await Promise.all([setupAna.close(), setupBen.close()]);
  const [ana, ben] = await Promise.all([openAna(base), openBen(base)]);
  return {
    ana, ben, anaCode, benCode, openBen,
    start: page => until(() => page.run(() => {
      document.querySelector('.contact-line')?.click();
      const button = document.querySelector('.conversation-open');
      button?.click();
      return !!button;
    }), 'opening the conversation'),
    connected: page => until(() => page.run(() => document.querySelector('.conversation details p').textContent
      && !document.querySelector('.conversation [role="status"]').textContent), 'a connection'),
    // Picks a file in the photo button's chooser. Bytes come from the test, or from a canvas of this size, or are zeros after a head.
    choose: (page, { name, base64, canvas, head, size, type = '' }) => page.run(async (name, base64, canvas, head, size, type) => {
      let data;
      if (canvas) {
        const picture = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
        const context = picture.getContext('2d');
        context.fillStyle = '#c33';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#36c';
        context.fillRect(0, 0, canvas.width / 2, canvas.height / 2);
        data = await new Promise(resolve => picture.toBlob(resolve, type));
      } else if (base64) data = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      else {
        data = new Uint8Array(size);
        data.set(new TextEncoder().encode(head));
      }
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], name, { type }));
      const chooser = document.querySelector('.conversation .photo-attach + input[type=file]');
      chooser.files = transfer.files;
      chooser.dispatchEvent(new Event('change'));
    }, name, base64, canvas, head, size, type),
    // The photos on the screen that really show something.
    photos: page => page.run(() => [...document.querySelectorAll('.conversation .chat-photo')]
      .filter(image => image.complete && image.naturalWidth > 0).map(image => [image.naturalWidth, image.naturalHeight, image.alt])),
    error: page => page.run(() => {
      const error = document.querySelector('.conversation [role="alert"]');
      return error.hidden ? '' : error.textContent;
    }),
    // The newest file saved on this device for this contact: its type and bytes.
    saved: (page, other) => page.run(async other => {
      const { openChatStore } = await import('/chat-store.js');
      const store = await openChatStore();
      const message = (await store.history(other)).filter(({ file }) => file).at(-1);
      const data = await store.file(other, message.from, message.id);
      store.close();
      let text = '';
      for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
      return { kind: message.file.kind, mime: message.file.mime, base64: btoa(text) };
    }, other),
  };
}
const tinyGif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

test('a photo sent in saved chat shows as an image on the other side, also when they were away, and answers a reply', { ...options, timeout: 120_000 }, async () => {
  const { ana, ben, openBen, start, connected, choose, photos } = await photoScreens();
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);
  const button = await ana.run(() => {
    const photo = document.querySelector('.conversation .photo-attach');
    const { width, height } = photo.getBoundingClientRect();
    return [width, height, photo.getAttribute('aria-label'), photo.disabled, photo.previousElementSibling.previousElementSibling.className,
      photo.nextElementSibling.accept];
  });
  assert.ok(button[0] >= 44 && button[1] >= 44, 'at least 44 px');
  assert.deepEqual(button.slice(2), ['Send a photo', false, 'media-attach', 'image/*'], 'a button next to the music button');

  // Sent at once, and the text being written stays.
  await ana.run(() => { document.querySelector('.conversation textarea').value = 'keep me'; });
  await choose(ana, { name: 'one.jpg', canvas: { width: 60, height: 40 }, type: 'image/jpeg' });
  await until(async () => (await photos(ana)).length === 1 && (await photos(ben)).length === 1, 'the photo on both sides');
  assert.deepEqual(await photos(ben), [[60, 40, '🖼️ Photo']]);
  assert.equal(await ana.run(() => document.querySelector('.conversation textarea').value), 'keep me');
  // Someone who was away gets it when they come back.
  await ben.close();
  await choose(ana, { name: 'two.jpg', canvas: { width: 50, height: 30 }, type: 'image/jpeg' });
  await until(() => ana.run(() => document.querySelectorAll('.conversation .chat-photo').length === 2), 'the second photo');
  const back = await openBen(base);
  await start(back);
  await until(async () => (await photos(back)).length === 2, 'both photos after coming back');
  assert.deepEqual((await photos(back)).map(([width, height]) => [width, height]), [[60, 40], [50, 30]]);
  // A photo can answer a message, and a quote of it says what it is.
  await back.run(() => [...document.querySelectorAll('.conversation article:last-child footer button')].find(item => item.textContent === 'Reply').click());
  assert.equal(await back.run(() => document.querySelector('.conversation form blockquote').textContent), '🖼️ Photo');
  await choose(back, { name: 'three.jpg', canvas: { width: 40, height: 40 }, type: 'image/jpeg' });
  await until(async () => (await photos(ana)).length === 3, 'the answering photo');
  assert.equal(await ana.run(() => document.querySelector('.conversation article:last-child blockquote').textContent), '🖼️ Photo');
  assert.equal(await back.run(() => document.querySelector('.conversation form').firstElementChild.children.length), 0, 'the reply was used up');

  // Tapping a photo shows it full screen; Escape closes it first. Opened with a real key, because Chrome lets one Escape
  // close every dialog that a script opened without the person's input.
  await ana.run(() => document.querySelector('.conversation .chat-photo').focus());
  await ana.press('Enter', 13);
  const viewer = await ana.run(() => {
    const dialog = document.querySelector('dialog.photo-viewer');
    const image = dialog.querySelector('img');
    const controls = [...dialog.querySelectorAll('button, a')].filter(item => !item.hidden);
    return [dialog.open, image.src.startsWith('blob:'), controls.map(item => item.textContent), controls.every(item => item.getBoundingClientRect().height >= 44),
      document.querySelector('.conversation').open];
  });
  assert.equal(viewer[0] && viewer[1] && viewer[3] && viewer[4], true);
  assert.equal(viewer[2][0], 'Close');
  assert.equal(viewer[2].length, 2, 'Close and one of Share or Save');
  await ana.press('Escape', 27);
  assert.deepEqual(await ana.run(() => [document.querySelector('dialog.photo-viewer').open, document.querySelector('.conversation').open]), [false, true]);
  assert.equal(await ana.run(() => document.querySelector('dialog.photo-viewer img').hasAttribute('src')), false, 'its picture is let go');
  assert.equal(await ana.run(() => {
    document.querySelector('.conversation .chat-photo').click();
    const open = androidBack() && !document.querySelector('dialog.photo-viewer').open && document.querySelector('.conversation').open;
    return open;
  }), true, 'Back on Android closes the photo before the conversation');
});

test('a large PNG arrives as a JPEG of at most 2048 px, a GIF arrives byte for byte, and what is not a photo says so', { ...options, timeout: 120_000 }, async () => {
  const { ana, ben, anaCode, benCode, start, connected, choose, photos, error, saved } = await photoScreens();
  await Promise.all([start(ana), start(ben)]);
  await Promise.all([connected(ana), connected(ben)]);

  await choose(ana, { name: 'big.png', canvas: { width: 3000, height: 2000 }, type: 'image/png' });
  await until(async () => (await photos(ben)).length === 1, 'the big photo');
  assert.deepEqual((await photos(ben))[0].slice(0, 2), [2048, 1365], 'the longest side is 2048');
  const jpeg = await saved(ben, anaCode);
  assert.deepEqual([jpeg.kind, jpeg.mime, Buffer.from(jpeg.base64, 'base64').subarray(0, 3).toString('hex')], ['photo', 'image/jpeg', 'ffd8ff']);
  // Small ones are not made bigger.
  await choose(ana, { name: 'small.png', canvas: { width: 30, height: 20 }, type: 'image/png' });
  await until(async () => (await photos(ben)).length === 2, 'the small photo');
  assert.deepEqual((await photos(ben))[1].slice(0, 2), [30, 20]);

  // A GIF is not touched, even if the file's type is wrong.
  await choose(ana, { name: 'wave.gif', base64: tinyGif, type: 'application/octet-stream' });
  await until(async () => (await photos(ben)).length === 3, 'the GIF');
  assert.equal((await photos(ben))[2][2], '🖼️ GIF');
  const gif = await saved(ben, anaCode);
  assert.deepEqual([gif.mime, gif.base64], ['image/gif', tinyGif]);
  assert.deepEqual(await saved(ana, benCode).then(({ base64 }) => base64), tinyGif, 'the sender keeps the same bytes');

  // What is not a photo, or does not fit, says so and sends nothing.
  const articles = () => ana.run(() => document.querySelectorAll('.conversation article').length);
  const before = await articles();
  await choose(ana, { name: 'notes.txt', base64: Buffer.from('just some text').toString('base64'), type: 'text/plain' });
  await until(async () => await error(ana) === 'Choose a photo (JPEG, PNG, WebP or GIF).', 'the type text');
  await choose(ana, { name: 'huge.gif', head: 'GIF89a', size: 10_000_001, type: 'image/gif' });
  await until(async () => await error(ana) === 'GIFs can be up to 10 MB.', 'the GIF size text');
  assert.equal(await articles(), before, 'nothing was sent');
  await until(async () => (await photos(ana)).length === 3, 'the sender shows all three');
  assert.deepEqual(await photos(ana), [[2048, 1365, '🖼️ Photo'], [30, 20, '🖼️ Photo'], [1, 1, '🖼️ GIF']]);
  assert.equal((await photos(ben)).length, 3, 'and nothing more arrived');
});

test('a file that says it is a photo but is not never becomes an image', { ...options, timeout: 90_000 }, async () => {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  const [ana, setup] = [await openTab(openAna), await openBen(base)];
  const benCode = await setup.run(async () => {
    localStorage.setItem('chatlingua.savedChat', '1');
    return (await (await fetch('/api/contacts/profile', { method: 'POST', body: '{}' })).json()).code;
  });
  await ana.save(benCode);
  await setup.run(code => fetch('/api/contacts/save', { method: 'POST', body: JSON.stringify({ code, label: 'Friend' }) }), ana.code);
  await setup.close();
  const ben = await openBen(base);
  await until(() => ben.run(() => {
    document.querySelector('.contact-line')?.click();
    const button = document.querySelector('.conversation-open');
    button?.click();
    return !!button;
  }), 'opening the conversation');
  await ana.online();
  // The sender here is a bare test tab, which sends the bytes it is given.
  await ana.run((code, text) => chat.sync.sendFile(code, { kind: 'photo', mime: 'image/jpeg', data: new TextEncoder().encode(text) }), benCode, 'this is not a picture at all');
  await until(() => ben.run(() => document.querySelector('.conversation .chat-file .chat-media-status')?.textContent === 'This device can’t show this photo.'), 'the note');
  assert.equal(await ben.run(() => document.querySelectorAll('.conversation .chat-file img').length), 0, 'no image was made');
});
