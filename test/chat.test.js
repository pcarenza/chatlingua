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

async function until(check, what) {
  let last;
  for (let i = 0; i < 100; i++) {
    last = await check();
    if (last) return last;
    await sleep(100);
  }
  assert.fail('Timed out: ' + what);
}

// Opens the app's page and starts chat in it, as the app will.
async function openTab(open) {
  const page = await open(base);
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

async function friends() {
  const people = [await browser.person(), await browser.person()];
  const [ana, ben] = [await openTab(people[0]), await openTab(people[1])];
  await ana.save(ben.code);
  await ben.save(ana.code);
  await ana.online();
  await ben.online();
  return { ana, ben, openAna: () => openTab(people[0]), openBen: () => openTab(people[1]) };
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

test('chats while one person is away, and keeps the history', options, async () => {
  const { ana, ben, openAna, openBen } = await friends();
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

test('edits and deletes arrive', options, async () => {
  const { ana, ben } = await friends();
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

test('a message deleted before it was sent never leaves', options, async () => {
  const { ana, ben } = await friends();
  await ana.run(() => chat.sync.stop());
  const queue = () => ana.run(() => chat.store.queued());
  const id = await ana.run(async other => (await chat.store.addText(other, { text: 'Wrong', locale: 'en-US' })).id, ben.code);
  await ana.run((other, id) => chat.store.editText(other, id, { text: 'Still wrong', locale: 'en-US' }), ben.code, id);
  assert.equal((await queue()).length, 2);
  await ana.run((other, id) => chat.store.deleteText(other, id), ben.code, id);
  assert.deepEqual(await queue(), []);
});

test('an altered message is rejected and does not block the next one', options, async () => {
  const { ana, ben } = await friends();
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

test('a person who lost their key gets waiting messages again', options, async () => {
  const { ana, ben, openBen } = await friends();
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
  await until(async () => (await texts(benAgain, ana.code)).join() === 'While away', 'the message encrypted again');
  await until(async () => await stateOf(ana, ben.code, id) === 'delivered', 'two ticks');
  assert.equal((await ana.history(ben.code)).filter(({ kind }) => kind === 'key-changed').length, 1, 'Ana sees that the key changed');
});

test('waits until both people saved each other', options, async () => {
  const [ana, ben] = [await openTab(await browser.person()), await openTab(await browser.person())];
  await ana.save(ben.code);
  await ana.online();
  await ben.online();
  await ana.send(ben.code, 'Hi');
  const blocked = () => ana.run(async other => (await chat.store.contact(other))?.blocked, ben.code);
  await until(async () => await blocked() === 'not-mutual', 'the reason');
  await ben.save(ana.code);
  await ana.send(ben.code, 'Again');
  await until(async () => (await texts(ben, ana.code)).join() === 'Hi,Again', 'both, in order');
  await until(async () => !await blocked(), 'the reason to clear');
});

test('two tabs share one connection without repeats', options, async () => {
  const { ana, ben, openAna } = await friends();
  const other = await openAna();
  await other.send(ben.code, 'From the second tab');
  await until(async () => (await texts(ben, ana.code)).length === 1, 'the message');
  assert.equal(await other.run(() => chat.online), false);
  await ana.close();
  await other.online();
  await ben.send(ana.code, 'Reply');
  await until(async () => (await texts(other, ben.code)).join() === 'From the second tab,Reply', 'the second tab to take over');
  assert.equal((await texts(ben, ana.code)).length, 2);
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
  await write(ana, 'Hello from the conversation');
  await until(() => seen(ben, 'Hello from the conversation'), 'first message in the screen');
  await ben.close();

  await write(ana, 'Sent while Ben was away');
  await until(() => receipt(ana, 'sent'), 'the offline message has one tick');
  const back = await openBen(base);
  await until(() => back.run(() => document.querySelector('.conversation-open')?.textContent === 'Message (1)'), 'unread badge');
  await start(back);
  await until(() => seen(back, 'Sent while Ben was away'), 'offline message in the screen');
  const safety = page => page.run(() => document.querySelector('.conversation details p').textContent);
  assert.match(await safety(back), /^(\d{5} ){7}\d{5}$/);
  assert.equal(await safety(back), await safety(ana));
  await until(() => receipt(ana, 'read'), 'read receipt in the screen');
  await until(() => back.run(() => document.querySelector('.conversation-open').textContent === 'Message'), 'cleared unread badge');

  await back.run(() => [...document.querySelectorAll('.conversation article:last-child button')]
    .find(button => button.textContent === 'Reply').click());
  await write(back, 'I am back');
  await until(() => seen(ana, 'I am back'), 'reply in the screen');
  assert.equal(await ana.run(() => document.querySelector('.conversation article:last-child blockquote').textContent),
    'Sent while Ben was away');
  await back.run(() => {
    Object.defineProperty(globalThis, 'Translator', {
      configurable: true, value: {
        create: async () => ({ translate: async () => 'Traducción de prueba', destroy() {} }),
      },
    });
    document.getElementById('target').value = 'es-ES';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(() => back.run(() => {
    const translate = [...document.querySelectorAll('.conversation article button')]
      .find(button => button.textContent === 'Translate');
    translate?.click();
    return !!translate;
  }), 'translation action');
  await until(() => seen(back, 'Traducción de prueba'), 'translated text in the screen');
});
