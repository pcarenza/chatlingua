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
  await until(() => caller.run(() => !!document.querySelector('.contact-line')), 'the contact');
  const calling = await caller.run(() => {
    document.querySelector('.contact-line').click();
    document.querySelector('#profile-call').click();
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

test('rings, declines, hang-ups and answers reach open apps within two seconds', options, async t => {
  const [openAna, openBen] = [await browser.person(), await browser.person()];
  // Counts how often the app starts showing a ring.
  const watch = () => {
    window.rings = 0;
    new BroadcastChannel('chatlingua-chat').onmessage = ({ data }) => { if (data.online) window.connected = true; };
    addEventListener('DOMContentLoaded', () => {
      const panel = document.querySelector('#incoming-call');
      let before = false;
      new MutationObserver(() => {
        const now = !panel.hidden;
        if (now && !before) rings++;
        before = now;
      }).observe(panel, { attributeFilter: ['hidden'] });
    });
  };
  const [ana0, ben0] = [await openAna(base), await openBen(base)];
  const [anaCode, benCode] = [(await ana0.run(post, '/profile', {})).code, (await ben0.run(post, '/profile', {})).code];
  await ana0.run(post, '/save', { code: benCode, label: 'Ben' });
  await ben0.run(post, '/save', { code: anaCode, label: 'Ana' });
  await ana0.close();
  await ben0.close();
  const ana = await openAna(base, { init: watch });
  const tabs = [await openBen(base, { init: watch }), await openBen(base, { init: watch })];
  await until(async () => (await Promise.all(tabs.map(page => page.run(() => window.connected)))).every(Boolean), 'the connection');
  // The check that comes with connecting must be over, so it can't be what finds the call.
  await sleep(2000);

  const ringing = page => page.run(() => !document.querySelector('#incoming-call').hidden);
  const within = async (what, check) => {
    const started = Date.now();
    await until(check, what);
    const took = Date.now() - started;
    t.diagnostic(what + ': ' + took + ' ms');
    assert.ok(took < 2000, what + ' took ' + took + ' ms');
  };
  const both = async shown => (await Promise.all(tabs.map(ringing))).every(value => value === shown);
  const dial = async () => {
    await until(() => ana.run(() => !!document.querySelector('.contact-line') && !document.querySelector('#start').disabled), 'the Call button');
    await ana.run(() => {
      document.querySelector('.contact-line').click();
      document.querySelector('#profile-call').click();
    });
    await until(async () => await statusOf(ana) === 'Ringing', 'the call to start');
  };

  await dial();
  await within('ring', () => both(true));
  await tabs[1].run(() => document.querySelector('#decline-call').click());
  await within('decline, at the caller and in the other tab', async () => await statusOf(ana) === 'Call declined' && both(false));

  await dial();
  await within('second ring', () => both(true));
  await ana.run(() => document.querySelector('#end').click());
  await within('hang-up', () => both(false));

  await dial();
  await within('third ring', () => both(true));
  await tabs[0].run(() => document.querySelector('#accept-call').click());
  await within('answer, in the other tab', async () => !await ringing(tabs[1]));
  await until(async () => await statusOf(ana) === 'In call', 'the call to connect');
  assert.deepEqual(await Promise.all(tabs.map(page => page.run(() => rings))), [3, 3], 'each call rang once');
  await browser.clear();
});

test('without a connection, the app still looks for calls every 20 seconds', options, async () => {
  const open = await browser.person();
  await (await open(base)).run(post, '/profile', {});
  const page = await open(base, { init: () => {
    window.reads = [];
    window.refused = 0;
    window.WebSocket = class { constructor() { refused++; throw new Error('No connection'); } };
    const load = window.fetch;
    window.fetch = (...args) => {
      if (args[0] === '/api/contacts') reads.push(performance.now());
      return load(...args);
    };
  } });
  await sleep(22_000);
  const { refused, reads } = await page.run(() => ({ refused, reads }));
  assert.ok(refused > 0, 'it tried to connect');
  const gap = reads.at(-1) - reads[0];
  assert.ok(reads.length === 2 && gap >= 19_000, 'one more check, about 20 seconds later: ' + reads.map(Math.round));
  await browser.clear();
});
