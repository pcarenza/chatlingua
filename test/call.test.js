// Answering a call from its notification, with two real browsers. Needs a local Worker in CHATLINGUA_URL.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { browserPath, launch } from './browser.js';

const base = process.env.CHATLINGUA_URL;
const options = { skip: !(base && browserPath) && 'set CHATLINGUA_URL and install Chrome', timeout: 90_000 };
let browser;
before(async () => { if (!options.skip) browser = await launch(); });
after(() => browser?.close());

// Notes everything the screen says from the moment the page starts, and whether it rang.
const record = () => {
  window.screens = [];
  setInterval(() => {
    const title = document.querySelector('#stage-title')?.textContent;
    const now = document.body?.classList.contains('in-call') ? title : 'lobby';
    if (title && screens.at(-1) !== now) screens.push(now);
    if (document.querySelector('#incoming-call')?.hidden === false) window.rang = true;
  }, 20);
};
async function until(check, what, explain) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  assert.fail('Timed out: ' + what + (explain ? '\n' + await explain() : ''));
}
const post = async (path, body) => (await fetch('/api/contacts' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})).json();
// The page itself starts with the start screen, for the moment until its code runs.
const screensOf = async page => {
  const screens = await page.run(() => window.screens);
  return screens[0] === 'lobby' ? screens.slice(1) : screens;
};
const statusOf = page => page.run(() => document.querySelector('#status').textContent);

test('a call answered from its notification shows that it is connecting, and connects', options, async t => {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  const [ana, ben] = [await openAna(base), await openBen(base)];
  const [anaCode, benCode] = [(await ana.run(post, '/profile', {})).code, (await ben.run(post, '/profile', {})).code];
  await ana.run(post, '/save', { code: benCode, label: 'Ben' });
  await ben.run(post, '/save', { code: anaCode, label: 'Ana' });
  await ana.close();
  await ben.close();

  const caller = await openAna(base);
  await until(() => caller.run(() => !!document.querySelector('#contact-list button')), 'the contact');
  const calling = await caller.run(() => {
    document.querySelector('#contact-list button').click();
    return [document.body.classList.contains('in-call'), document.querySelector('#stage-title').textContent];
  });
  assert.deepEqual(calling, [true, 'Calling Ben'], 'the call screen opens with the tap');

  const waiting = await openBen(base + '/vendor/qrcode.js');
  const room = await until(() => waiting.run(async () => (await (await fetch('/api/contacts')).json()).incoming[0]?.room), 'the ring');
  await waiting.close();
  const started = Date.now();
  const answerer = await openBen(base + '/?answer=' + room, { init: record });
  await until(async () => await statusOf(answerer) === 'In call' && await statusOf(caller) === 'In call', 'the call to connect',
    async () => JSON.stringify(await Promise.all([caller, answerer].map(page => page.run(() => [window.screens, document.querySelector('#status').textContent])))));
  t.diagnostic('connected ' + (Date.now() - started) + ' ms after opening the page');
  const shown = await screensOf(answerer);
  assert.equal(shown[0], 'Connecting…');
  assert.ok(!shown.includes('lobby'), 'it never goes back to the start screen');
  assert.ok(!await answerer.run(() => window.rang), 'an answered call does not ring again');
  await caller.run(() => document.querySelector('#end').click());
  await browser.clear();
});

test('answering a call that is gone returns to the start screen', options, async () => {
  const open = await browser.person();
  await (await open(base)).run(post, '/profile', {});
  const page = await open(base + '/?answer=' + 'a'.repeat(36), { init: record });
  await until(async () => await statusOf(page) === 'Call ended', 'the message');
  await sleep(100);
  assert.deepEqual(await screensOf(page), ['Connecting…', 'lobby']);
  assert.ok(await page.run(() => !document.querySelector('#start').hidden && !document.querySelector('#start').disabled));
  await browser.clear();
});
