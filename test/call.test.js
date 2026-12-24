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
    await until(() => ana.run(() => document.querySelector('.contact-call')?.disabled === false), 'the Call button');
    await ana.run(() => document.querySelector('.contact-call').click());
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

// ---- Photos in the call chat ----

// A call between two new people with the chat open for both. The guest's page can be changed before it starts.
async function chatCall(guestInit) {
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
  const guest = await openGuest(base + '/?room=' + room, { init: guestInit });
  await guest.run(() => document.querySelector('#start').click());
  await until(async () => await statusOf(host) === 'In call' && await statusOf(guest) === 'In call', 'the call');
  for (const page of [host, guest]) {
    await until(() => page.run(() => !document.querySelector('#media-attach').disabled), 'the chat');
    await page.run(() => document.querySelector('#chat-toggle').click());
  }
  await sleep(1000);
  return { host, guest };
}
// Picks a photo in the call's photo chooser: drawn on a canvas of this size, or the bytes of this GIF.
const pickPhoto = (page, { width, height, type = 'image/jpeg', gif }) => page.run(async (width, height, type, gif) => {
  let data;
  if (gif) data = Uint8Array.from(atob(gif), char => char.charCodeAt(0));
  else {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d');
    context.fillStyle = '#c33';
    context.fillRect(0, 0, width, height);
    data = await new Promise(resolve => canvas.toBlob(resolve, type));
  }
  const transfer = new DataTransfer();
  transfer.items.add(new File([data], gif ? 'wave.gif' : 'picture', { type: gif ? 'application/octet-stream' : type }));
  const chooser = document.querySelector('#photo-file');
  chooser.files = transfer.files;
  chooser.dispatchEvent(new Event('change'));
}, width, height, type, gif);
const shownPhotos = page => page.run(() => [...document.querySelectorAll('#chat-messages img.chat-photo')]
  .filter(image => image.complete && image.naturalWidth > 0).map(image => [image.naturalWidth, image.naturalHeight, image.alt]));

test('a photo and a GIF sent in the call chat show as images for both people, and open full screen', { ...options, timeout: 120_000 }, async () => {
  const { host, guest } = await chatCall();
  const button = await host.run(() => {
    const photo = document.querySelector('#photo-attach');
    const { width, height } = photo.getBoundingClientRect();
    return [width, height, photo.getAttribute('aria-label'), photo.disabled, photo.previousElementSibling.previousElementSibling.id, document.querySelector('#photo-file').accept];
  });
  assert.ok(button[0] >= 44 && button[1] >= 44, 'at least 44 px');
  assert.deepEqual(button.slice(2), ['Send a photo', false, 'media-attach', 'image/*']);

  await pickPhoto(host, { width: 3000, height: 2000, type: 'image/png' });
  await until(async () => (await shownPhotos(host)).length === 1 && (await shownPhotos(guest)).length === 1, 'the photo on both sides');
  assert.deepEqual(await shownPhotos(guest), [[2048, 1365, '🖼️ Photo']], 'made smaller on the way');
  await pickPhoto(host, { gif: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' });
  await until(async () => (await shownPhotos(guest)).length === 2, 'the GIF');
  assert.deepEqual((await shownPhotos(guest))[1], [1, 1, '🖼️ GIF']);

  // The guest answers with a photo of their own.
  await pickPhoto(guest, { width: 80, height: 50 });
  await until(async () => (await shownPhotos(host)).length === 3, 'the answer');

  // A tap opens the photo full screen; Escape closes it.
  const viewer = await guest.run(() => {
    document.querySelector('#chat-messages img.chat-photo').click();
    const dialog = document.querySelector('dialog.photo-viewer');
    return [dialog.open, dialog.querySelector('img').src.startsWith('blob:'), [...dialog.querySelectorAll('button, a')].some(item => !item.hidden && item.textContent === 'Close')];
  });
  assert.deepEqual(viewer, [true, true, true]);
  await guest.press('Escape', 27);
  assert.equal(await guest.run(() => document.querySelector('dialog.photo-viewer').open), false);
});

test('a partner whose app does not know photos gets nothing, and the sender is told', { ...options, timeout: 120_000 }, async () => {
  // This guest leaves out the sign that it can receive photos, as an older version would.
  const { host, guest } = await chatCall(() => {
    const { send } = RTCDataChannel.prototype;
    RTCDataChannel.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"photos"')) {
        const message = JSON.parse(data);
        delete message.photos;
        data = JSON.stringify(message);
      }
      return send.call(this, data);
    };
  });
  await pickPhoto(host, { width: 60, height: 40 });
  await until(async () => await host.run(() => document.querySelector('#chat-status').textContent)
    === 'Your partner needs the latest version of ChatLingua to receive photos.', 'the message about the update');
  await sleep(1500);
  for (const page of [host, guest]) {
    assert.equal(await page.run(() => document.querySelectorAll('#chat-messages .chat-message').length), 0, 'nothing is in the chat');
  }
  // The guest's photos still reach the host, whose app does know photos.
  await pickPhoto(guest, { width: 60, height: 40 });
  await until(async () => (await shownPhotos(host)).length === 1, 'the photo from the other direction');
});

// ---- Companion ----

test('Kiki appears for both people, follows what either does, and stays off for someone who turned it off', { ...options, timeout: 120_000 }, async () => {
  const { host, guest } = await chatCall();
  const choose = (page, name) => page.run(name => [...document.querySelectorAll('#companion-grid button')].find(button => button.textContent === name).click(), name);
  const shown = page => page.run(() => !!document.querySelector('.companion'));
  // Counts the actions that reach a page.
  for (const page of [host, guest]) await page.run(() => {
    window.sent = [];
    const { send } = RTCDataChannel.prototype;
    RTCDataChannel.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"companion"')) window.sent.push(JSON.parse(data).act);
      return send.call(this, data);
    };
  });
  await choose(host, 'Kiki');
  await until(async () => await shown(host) && await shown(guest), 'Kiki on both sides');
  assert.deepEqual(await guest.run(() => window.sent), [], 'an invited Kiki does not invite back');

  await guest.run(() => document.querySelector('.companion-touch').click());
  assert.deepEqual(await guest.run(() => window.sent), ['boop']);
  await sleep(300);
  assert.deepEqual(await host.run(() => window.sent), ['show'], 'a followed poke is not sent back');

  await choose(guest, 'None');
  assert.ok(!await shown(guest) && await shown(host), 'off is only for the person who chose it');
  await choose(host, 'None');
  await choose(host, 'Kiki');
  await until(async () => (await host.run(() => window.sent)).filter(act => act === 'show').length === 2, 'the second invitation');
  await sleep(500);
  assert.ok(!await shown(guest), 'it does not come back uninvited');
  await host.run(() => document.querySelector('#end').click());
  assert.ok(!await shown(host), 'it leaves with the call');
  await browser.clear();
});
