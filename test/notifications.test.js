// When a new message makes a notification, and what it opens. Needs a local Worker in CHATLINGUA_URL.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { browserPath, launch } from './browser.js';

const base = process.env.CHATLINGUA_URL;
const options = { skip: !(base && browserPath) && 'set CHATLINGUA_URL and install Chrome', timeout: 60_000 };
let browser;
before(async () => { if (!options.skip) browser = await launch(); });
after(() => browser?.close());

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  assert.fail('Timed out: ' + what);
}
const post = async (path, body) => (await fetch('/api/contacts' + path, { method: 'POST', body: JSON.stringify(body) })).json();

// Keeps the frames this page sends, and lets the test hide it.
const watch = () => {
  localStorage.setItem('chatlingua.savedChat', '1');
  window.frames = [];
  window.tabs = new Set();
  new BroadcastChannel('chatlingua-chat').onmessage = ({ data }) => { if (data.visible) tabs.add(data.tab); };
  const { send } = WebSocket.prototype;
  WebSocket.prototype.send = function (data) {
    if (data !== 'ping') frames.push(JSON.parse(data));
    return send.call(this, data);
  };
  window.setHidden = hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };
};
const sent = (page, type) => page.run(type => frames.filter(frame => frame.type === type), type);
const lastVisible = async page => (await sent(page, 'visible')).at(-1)?.visible;

async function friends() {
  const opens = [await browser.person(), await browser.person()];
  const pages = [await opens[0](base), await opens[1](base)];
  const codes = [];
  for (const page of pages) codes.push((await page.run(post, '/profile', {})).code);
  await pages[0].run(post, '/save', { code: codes[1], label: 'Ben' });
  await pages[1].run(post, '/save', { code: codes[0], label: 'Ana' });
  for (const page of pages) await page.close();
  return { openAna: opens[0], openBen: opens[1], anaCode: codes[0], benCode: codes[1] };
}
const title = page => page.run(() => document.querySelector('.conversation').open && document.querySelector('#conversation-title').textContent);

test('the server hears whether any tab is on screen, and which messages are edits or deletes', options, async () => {
  const { openAna, openBen, benCode } = await friends();
  const first = await openAna(base, { init: watch });
  await until(async () => await lastVisible(first) === true, 'on screen');
  const second = await openAna(base, { init: watch });
  await second.run(() => setHidden(false));
  await until(() => first.run(() => tabs.size === 2), 'both tabs to report');
  await first.run(() => setHidden(true));
  await sleep(500);
  assert.equal(await lastVisible(first), true, 'the other tab is still on screen');
  await second.run(() => setHidden(true));
  await until(async () => await lastVisible(first) === false, 'both hidden');
  await second.run(() => setHidden(false));
  await until(async () => await lastVisible(first) === true, 'shown again');
  await second.close();
  await until(async () => await lastVisible(first) === false, 'the tab on screen was closed');
  await first.run(() => setHidden(false));

  const ben = await openBen(base, { init: watch });
  await until(() => lastVisible(ben), 'Ben to connect');
  await first.run(code => chatlinguaOpenChat(code), benCode);
  const write = text => first.run(text => {
    document.querySelector('.conversation textarea').value = text;
    document.querySelector('.conversation form').requestSubmit();
  }, text);
  const tap = label => first.run(label => {
    window.confirm = () => true;
    [...document.querySelectorAll('.conversation article button')].find(({ textContent }) => textContent === label).click();
  }, label);
  const sends = async count => until(async () => {
    const list = await sent(first, 'send');
    return list.length === count && list.map(({ quiet }) => quiet === true);
  }, count + ' messages');
  await write('Helo');
  assert.deepEqual(await sends(1), [false]);
  await tap('Edit');
  await write('Hello');
  assert.deepEqual(await sends(2), [false, true]);
  await tap('Delete');
  assert.deepEqual(await sends(3), [false, true, true]);
  await browser.clear();
});

test('a notification opens the right chat, also before the app has loaded', options, async () => {
  const { openBen, anaCode } = await friends();
  const ben = await openBen(base + '/#chat=' + anaCode, { init: watch });
  await until(async () => await title(ben) === 'Ana', 'the chat');
  assert.equal(await ben.run(() => location.hash), '');
  await ben.run(() => document.querySelector('.conversation').dispatchEvent(new Event('cancel', { cancelable: true })));
  assert.equal(await title(ben), false);
  await ben.run(() => chatlinguaOpenChat('0123456789ab'));
  assert.equal(await title(ben), false, 'not a contact');
  await ben.run(code => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'chat', code } })), anaCode);
  assert.equal(await title(ben), 'Ana');
  await browser.clear();
});

test('the browser shows one notification per contact, and reading the chat clears it', options, async () => {
  const { openBen, anaCode, benCode } = await friends();
  const ben = await openBen(base, { init: watch });
  await ben.allowNotifications();
  const shown = () => ben.run(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(({ title, tag }) => [title, tag]));
  const push = sender => ben.push({ type: 'message', sender, name: 'Ana', id: crypto.randomUUID() });
  assert.deepEqual(await shown(), []);
  await push(anaCode);
  await sleep(500);
  assert.deepEqual(await shown(), [], 'the app is on screen');
  const other = await openBen('about:blank');
  await until(() => ben.run(() => document.visibilityState === 'hidden'), 'another tab in front');
  await push(anaCode);
  await push(anaCode);
  await push(benCode);
  await until(async () => (await shown()).length === 2, 'the notifications');
  assert.deepEqual((await shown()).sort(), [['New message from Ana', 'chat-' + anaCode], ['New message from Ana', 'chat-' + benCode]].sort());
  await other.close();
  await ben.run(code => { setHidden(false); chatlinguaOpenChat(code); }, anaCode);
  await until(async () => (await shown()).length === 1, 'it to clear');
  assert.equal((await shown())[0][1], 'chat-' + benCode);
  await browser.clear();
});
