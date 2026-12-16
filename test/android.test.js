// Saved chats in the real Android app, on an emulator. Never on a phone: it clears the test app's data.
//   gradle -p android assembleDebug -PchatlinguaTestOrigin=http://localhost:8787
// Start the local Worker and an emulator, then set CHATLINGUA_URL and CHATLINGUA_EMULATOR (for example emulator-5554).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const base = process.env.CHATLINGUA_URL;
const emulator = process.env.CHATLINGUA_EMULATOR;
const ready = base && /^emulator-\d+$/.test(emulator ?? '');
const options = { skip: !ready && 'set CHATLINGUA_URL and CHATLINGUA_EMULATOR', timeout: 600_000 };
const app = 'com.chatlingua.app.test';
const output = 'android/app/build/outputs/apk/debug/';

const run = promisify(execFile);
const adb = async (...args) => (await run('adb', ['-s', emulator, ...args], { maxBuffer: 1e8 })).stdout.trim();
const shell = (...args) => adb('shell', ...args);
const pid = () => shell('pidof', app).catch(() => '');

async function until(check, what, attempts = 240) {
  for (let i = 0; i < attempts; i++) {
    const value = await Promise.resolve().then(check).catch(() => {});
    if (value) return value;
    await sleep(250);
  }
  assert.fail('Timed out: ' + what);
}

// Connects to one of the app's screens.
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  const saved = [];
  let next = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === 'Runtime.consoleAPICalled' && params.args[0].value === 'saved') saved.push(params.args[1].value);
    if (!waiting.has(id)) return;
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error.message)); else resolve(result);
  };
  socket.onclose = () => { for (const { reject } of waiting.values()) reject(new Error('The app stopped')); };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
    setTimeout(() => reject(new Error('No answer from the app: ' + JSON.stringify(params).slice(0, 200))), 60_000).unref();
  });
  await call('Runtime.enable');
  return {
    saved,
    call,
    async run(work, ...values) {
      const { result, exceptionDetails } = await call('Runtime.evaluate', {
        expression: '(' + work + ')(...' + JSON.stringify(values) + ')', awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
  };
}

async function screens(count) {
  const id = await until(pid, 'the app to start');
  const port = await adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + id);
  const pages = await until(async () => {
    const list = (await (await fetch('http://localhost:' + port + '/json')).json()).filter(({ url }) => url.startsWith(base));
    return list.length >= count && list;
  }, 'the page to load');
  return Promise.all(pages.map(async ({ webSocketDebuggerUrl, description }) => {
    const page = await connect(webSocketDebuggerUrl);
    page.top = JSON.parse(description).screenY;
    await until(() => page.run(() => document.readyState === 'complete'), 'the page to finish');
    return page;
  }));
}
async function open() {
  // Right after a kill, Android can still hand this to the screen that is gone, and warns that nothing was started.
  await until(async () => !(await shell('am', 'start', '-W', '-n', app + '/com.chatlingua.app.MainActivity')).includes('delivered to currently running'), 'the app to open');
  return (await screens(1))[0];
}
// Stops the app without any warning, harder than swiping it away.
async function kill() {
  const id = await pid();
  await shell('run-as', app, 'kill', '-9', id);
  await until(async () => await pid() !== id, 'the app to stop');
  // Only tidying up, and adb sometimes refuses it.
  await adb('forward', '--remove-all').catch(() => {});
}
const reset = async () => {
  await shell('pm', 'clear', app);
  for (const permission of ['POST_NOTIFICATIONS', 'CAMERA', 'RECORD_AUDIO']) await shell('pm', 'grant', app, 'android.permission.' + permission);
};

const openStore = page => page.run(async () => {
  window.store = await (await import('/chat-store.js')).openChatStore();
});
const history = page => page.run(async () => (await store.history('c', { limit: 1e6 })).map(({ text }) => text));

before(async () => {
  if (options.skip) return;
  const { applicationId, elements } = JSON.parse(await readFile(output + 'output-metadata.json', 'utf8'));
  assert.equal(applicationId, app, 'build the test app first');
  await adb('reverse', 'tcp:' + new URL(base).port, 'tcp:' + new URL(base).port);
  await adb('install', '-r', output + elements[0].outputFile);
});
after(async () => {
  if (!options.skip) await shell('am', 'force-stop', app);
});

// Saves messages without pause and stops the app at a random moment. Returns those reported as saved that are gone.
async function stopWhileSaving(rounds, prepare) {
  await reset();
  const reported = [];
  for (let round = 0; round < rounds; round++) {
    const page = await open();
    await prepare(page);
    page.run(async round => {
      for (let i = 0; ; i++) {
        await store.addText('c', { text: round + '-' + i, locale: 'en-US' });
        console.log('saved', round + '-' + i);
      }
    }, round).catch(() => {});
    await until(() => page.saved.length, 'the first message');
    await sleep(Math.random() * 400);
    await kill();
    reported.push(...page.saved);
  }
  const page = await open();
  await prepare(page);
  const kept = new Set(await history(page));
  await kill();
  return { reported: reported.length, lost: reported.filter(text => !kept.has(text)) };
}

test('no saved message is lost when the app is stopped', options, async t => {
  const { reported, lost } = await stopWhileSaving(20, openStore);
  t.diagnostic(reported + ' messages reported as saved, ' + lost.length + ' lost');
  assert.deepEqual(lost, []);
});

test('a message is saved before the tap on Send is over', options, async t => {
  const { openChat } = await chatWithFriend();
  const page = await openChat();
  await sleep(1500);
  for (let round = 0; round < 10; round++) {
    assert.ok(await page.run(async text => {
      const next = new MessageChannel();
      const afterTap = new Promise(resolve => {
        next.port1.onmessage = () => resolve(ChatLinguaAndroid.chatRead(JSON.stringify({ store: 'messages' })).includes(text));
      });
      document.querySelector('.conversation textarea').value = text;
      next.port2.postMessage('');
      document.querySelector('.conversation form').requestSubmit();
      return afterTap;
    }, 'Tap ' + round));
    await sleep(300);
  }
  const times = await page.run(async () => {
    const { openChatStore } = await import('/chat-store.js');
    const measure = async () => {
      const store = await openChatStore();
      const times = [];
      for (let i = 0; i < 100; i++) {
        const started = performance.now();
        await store.addText('t', { text: 'Time ' + i, locale: 'en-US' });
        times.push(performance.now() - started);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      times.sort((a, b) => a - b);
      return [times[50], times[94], times[99]].map(Math.round);
    };
    const android = await measure();
    window.ChatLinguaAndroid = undefined;
    return { android, browser: await measure() };
  });
  t.diagnostic('ms to save (middle, 95%, longest): Android ' + times.android + ', browser ' + times.browser);
  await kill();
});

// Only for comparison: how apps before 0.1.7 kept chats.
test('the browser database in the app, for comparison', { ...options, skip: options.skip || !process.env.CHATLINGUA_COMPARE && 'set CHATLINGUA_COMPARE' }, async t => {
  const { reported, lost } = await stopWhileSaving(20, page => page.run(async () => {
    window.ChatLinguaAndroid = undefined;
    window.store = await (await import('/chat-store.js')).openChatStore();
  }));
  t.diagnostic(reported + ' messages reported as saved, ' + lost.length + ' lost');
});

// Clears the app and returns a function that opens it with a contact's conversation on screen.
async function chatWithFriend() {
  // Android's browser refuses the sign-in cookie without https, so the page gets a real contact list from here instead.
  const request = (path, cookie, body) => fetch(base + '/api/contacts' + path,
    { headers: { origin: base, ...cookie && { cookie } }, ...body && { method: 'POST', body: JSON.stringify(body) } });
  const person = async () => {
    const response = await request('/profile', undefined, {});
    return { cookie: response.headers.getSetCookie()[0].split(';')[0], code: (await response.json()).code };
  };
  const [me, friend] = [await person(), await person()];
  await request('/save', me.cookie, { code: friend.code, label: 'Ben' });
  const contacts = await (await request('', me.cookie)).text();
  const friendCode = friend.code;
  await reset();
  const openChat = async () => {
    const page = await open();
    await page.call('Page.enable');
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('chatlingua.savedChat', '1');
      const load = window.fetch;
      window.fetch = (url, ...rest) => String(url).startsWith('/api/contacts')
        ? Promise.resolve(new Response(${JSON.stringify(contacts)}, { headers: { 'Content-Type': 'application/json' } })) : load(url, ...rest);` });
    await page.call('Page.reload');
    await sleep(1000);
    await until(() => page.run(() => {
      document.querySelector('.contact-line')?.click();
      document.querySelector('.conversation-open')?.click();
      return !!document.querySelector('.conversation textarea')?.offsetParent;
    }), 'the conversation');
    return page;
  };
  return { openChat, friendCode };
}

// Types in a conversation, taps Send and stops the app within about half a second, before or after it was saved.
test('a message sent right before the app is stopped is kept', options, async t => {
  const { openChat, friendCode } = await chatWithFriend();
  const results = [];
  for (let round = 0; round < 20; round++) {
    const page = await openChat();
    await sleep(1500);
    const text = 'Round ' + round;
    const stopping = shell('sleep 0.6; run-as ' + app + ' kill -9 ' + await pid());
    page.run((text, delay) => {
      const log = document.querySelector('.conversation-log');
      new MutationObserver(() => { if (log.textContent.includes(text)) console.log('saved', 'shown'); })
        .observe(log, { childList: true, subtree: true, characterData: true });
      const input = document.querySelector('.conversation textarea');
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => {
        console.log('saved', 'tapped');
        document.querySelector('.conversation form').requestSubmit();
      }, delay);
    }, text, 450 + Math.random() * 400).catch(() => {});
    await stopping.catch(() => {});
    await sleep(500);
    await adb('forward', '--remove-all');

    const after = await open();
    await openStore(after);
    const kept = await after.run(async (code, text) => (await store.history(code)).some(message => message.text === text), friendCode, text);
    const draft = await after.run(text => Object.entries(localStorage).some(([key, value]) => key.includes('savedChatDrafts') && value.includes(text)), text);
    results.push({ tapped: page.saved.includes('tapped'), shown: page.saved.includes('shown'), kept, draft });
    await kill();
  }
  const count = check => results.filter(check).length;
  t.diagnostic(count(r => r.tapped) + ' sent, ' + count(r => r.shown) + ' shown, ' + count(r => r.kept) + ' kept, '
    + count(r => r.tapped && !r.kept) + ' sent but lost, ' + count(r => r.shown && !r.kept) + ' shown but lost, '
    + count(r => r.kept && r.draft) + ' kept but also still in the draft, ' + count(r => !r.kept && r.draft) + ' only in the draft');
  assert.ok(count(r => r.tapped) > 5);
  // Stopped during the save itself, a message that never appeared can still be lost. The next test keeps that moment short.
  assert.equal(count(r => r.shown && !r.kept), 0);
});

test('moves a long history, and keeps the key', options, async t => {
  await reset();
  let page = await open();
  await page.run(async () => {
    const { openBrowserDatabase } = await import('/chat-database.js');
    const { createIdentity } = await import('/chat-crypto.js');
    const identity = { profile: 'p', ...await createIdentity() };
    const database = await openBrowserDatabase();
    await database.transact(['meta', 'contacts', 'messages', 'outbox'], 'readwrite', (meta, contacts, messages, outbox) => {
      meta.put(identity, 'identity');
      contacts.put({ code: 'c', devices: [], keys: ['k1', 'k2'] });
      for (let i = 0; i < 20_000; i++) {
        messages.put({ chat: 'c', from: i % 2 ? 'me' : 'them', id: 'm' + i, at: 1.7e12 + i,
          text: i + ' ' + '¿Qué tal? 😀 "\\\n\0 \ud800'.repeat(10), locale: 'es-ES', ...i > 19_990 && { [i % 2 ? 'readPending' : 'unread']: 1 } });
      }
      outbox.put({ seq: 41, id: 'q', chat: 'c', payload: { type: 'text' }, state: 'queued' });
    });
    database.close();
  });
  // Stopped in the middle of the move, it has to start over.
  for (const delay of [0, 150, 400]) {
    openStore(page).catch(() => {});
    await sleep(delay);
    await kill();
    page = await open();
  }
  const started = Date.now();
  await openStore(page);
  t.diagnostic('opened after ' + (Date.now() - started) + ' ms');
  for (let launch = 0; launch < 2; launch++) {
    const found = await page.run(async () => {
      const list = await store.history('c', { limit: 1e6 });
      const before = list[10_000];
      const started = performance.now();
      const newest = await store.history('c', { limit: 50 });
      const took = performance.now() - started;
      return {
        count: list.length,
        wrong: list.filter(({ id, text }, i) => id !== 'm' + i || text !== i + ' ' + '¿Qué tal? 😀 "\\\n\0 \ud800'.repeat(10)).length,
        page: (await store.history('c', { before, limit: 2 })).map(({ id }) => id), last: newest.at(-1).id, took,
        unread: await store.unread(), readPending: (await store.readPending()).length,
        keys: (await store.contact('c')).keys, queue: (await store.queued()).map(({ seq }) => seq), profile: (await store.identity('p')).profile,
        device: (await store.identity('p')).device,
      };
    });
    t.diagnostic('the newest 50 of 20,000 took ' + Math.round(found.took) + ' ms');
    const { took, device, ...rest } = found;
    assert.deepEqual(rest, { count: 20_000, wrong: 0, page: ['m9998', 'm9999'], last: 'm19999', unread: { c: 4 }, readPending: 5,
      keys: ['k1', 'k2'], queue: [41], profile: 'p' });
    await kill();
    page = await open();
    await openStore(page);
  }
  assert.equal(await page.run(async () => {
    const { openBrowserDatabase } = await import('/chat-database.js');
    return (await openBrowserDatabase()).transact(['messages'], 'readonly', async messages => (await messages.all()).length);
  }), 0, 'the old copy is deleted');
  // All of them are from 2023, so only the unread ones and those not reported as read may stay.
  const { took, left } = await page.run(async () => {
    const started = performance.now();
    await store.prune(Date.now());
    return { took: performance.now() - started, left: (await store.history('c', { limit: 1e6 })).filter(({ unread, readPending }) => unread || readPending).length
      + '/' + (await store.history('c', { limit: 1e6 })).length };
  });
  t.diagnostic('deleting the old ones took ' + Math.round(took) + ' ms');
  assert.equal(left, '9/9');
  await kill();
});

test('two windows never undo each other', options, async () => {
  await reset();
  await open();
  // Opens a second copy of the screen, as a link in another app can. From the app itself it would only return to the first.
  await shell('input', 'keyevent', 'HOME');
  await sleep(2000);
  await shell('am', 'start', '-W', '-f', '0x18000000', '-n', app + '/com.chatlingua.app.MainActivity');
  const pages = await screens(2);
  assert.equal(pages.length, 2);
  for (const page of pages) await openStore(page);
  await Promise.all(pages.map((page, window) => page.run(async window => {
    for (let i = 0; i < 200; i++) await store.addText('c', { text: window + '-' + i, locale: 'en-US' });
  }, window)));
  for (const page of pages) assert.equal(new Set(await history(page)).size, 400);
  const numbers = await pages[0].run(async () => (await store.queued()).map(({ seq }) => seq));
  assert.equal(new Set(numbers).size, 400);
  await kill();
});

test('a failed change saves nothing, and deleted text is overwritten', options, async () => {
  await reset();
  const page = await open();
  await openStore(page);
  const error = await page.run(() => {
    const change = { store: 'contacts', key: '"x"', value: '{"code":"x"}' };
    try {
      ChatLinguaAndroid.chatCommit(JSON.stringify({ revision: null, changes: [change, { store: 'contacts', value: '{}' }] }));
    } catch (error) { return error.message; }
  });
  assert.ok(error, 'the page is told');
  assert.equal(await page.run(() => store.contact('x')), undefined);

  const id = await page.run(async () => (await store.addText('c', { text: 'Find-this-secret', locale: 'en-US' })).id);
  // Files are read from this device as they are on disk.
  const holds = async () => (await shell('run-as', app, 'sh', '-c', "'cat databases/chat.db*'")).includes('Find-this-secret');
  assert.ok(await holds());
  await page.run(id => store.deleteText('c', id), id);
  assert.ok(!await holds());
  await kill();
});

for (const style of ['button', 'gesture']) {
  test('Back closes the conversation, then leaves the app, and shrinks a call (' + style + ')', options, async () => {
    const gestures = 'com.android.internal.systemui.navbar.gestural';
    await shell('cmd', 'overlay', style === 'gesture' ? 'enable' : 'disable', gestures);
    await shell('settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1');
    await sleep(4000);
    const { openChat } = await chatWithFriend();
    const page = await openChat();
    await sleep(1500);
    const opened = () => page.run(() => !!document.querySelector('.conversation').open);
    const back = async () => {
      // A swipe in from the edge of the screen, or the button.
      await (style === 'gesture' ? shell('input', 'swipe', '2', '700', '600', '700', '150') : shell('input', 'keyevent', 'BACK'));
      await sleep(1500);
    };
    const onScreen = async () => (await shell('dumpsys', 'activity', 'activities')).split('\n')
      .some(line => line.includes('topResumedActivity') && line.includes(app));
    const keyboard = async () => (await shell('dumpsys', 'input_method')).includes('mInputShown=true');

    const { x, y } = await page.run(() => {
      const box = document.querySelector('.conversation textarea').getBoundingClientRect();
      return { x: (box.x + box.width / 2) * devicePixelRatio, y: (box.y + box.height / 2) * devicePixelRatio };
    });
    await shell('input', 'tap', Math.round(x), Math.round(y + page.top));
    await until(keyboard, 'the keyboard', 40);
    await sleep(1000);
    await back();
    assert.ok(!await keyboard(), 'the keyboard closed');
    assert.ok(await opened(), 'only the keyboard closed');

    await back();
    assert.ok(!await opened(), 'the conversation closed');
    assert.ok(await onScreen(), 'the app stays');
    await back();
    assert.ok(!await onScreen(), 'nothing is open, so Back leaves the app');

    // Android hides an app that was opened from the home screen, but closes the screen if it was opened any other way,
    // as here. That would end a call, so during a call it must stay.
    const calling = await open();
    await until(() => calling.run(() => typeof androidBack === 'function'), 'the page');
    const here = () => calling.run(() => window.sameCall);
    await calling.run(() => {
      window.sameCall = true;
      document.body.classList.add('in-call');
    });
    await sleep(1000);
    await back();
    assert.ok(!await onScreen(), 'Back leaves the app during a call');
    assert.ok(await here(), 'a call that is not connected yet goes on in the background');

    await open();
    await calling.run(() => ChatLinguaAndroid.callStarted());
    await sleep(1500);
    await back();
    assert.ok(await calling.run(() => document.body.classList.contains('android-pip')), 'a connected call is in a small window');
    assert.ok(await here(), 'and goes on');
    await calling.run(() => ChatLinguaAndroid.callEnded());
    await kill();
    if (style === 'gesture') await shell('cmd', 'overlay', 'disable', gestures);
  });
}

test('a call answered while the app is closed opens on the call', options, async () => {
  await reset();
  await kill().catch(() => {});
  await shell('am', 'start', '-n', app + '/com.chatlingua.app.MainActivity', '--es', 'action', 'answer', '--es', 'room', 'a'.repeat(36));
  const [page] = await screens(1);
  const shown = () => page.run(() => document.body.classList.contains('in-call') ? document.querySelector('#stage-title').textContent : '');
  await until(async () => await shown() === 'Connecting…', 'the call screen');
  // Nobody is calling, so it has to go back to the start screen.
  await until(async () => await shown() === '', 'the start screen');
  assert.equal(await page.run(() => document.querySelector('#status').textContent), 'Call ended');
  await kill();
});

test('chat files are kept in the app’s own folder, survive losing the web storage, and older ones move there', options, async () => {
  await reset();
  let page = await open();
  // A file from before 0.2.0, in IndexedDB.
  const oldId = await page.run(async () => {
    const { openFileStore } = await import('/chat-files.js');
    const old = await openFileStore();
    const id = crypto.randomUUID();
    await old.put('a1b2c3d4e5f6', 'them', id, Uint8Array.from({ length: 1_500_000 }, (_, i) => i % 251));
    old.close();
    return id;
  });
  await openStore(page);
  const id = await page.run(async () => {
    const data = Uint8Array.from({ length: 2_200_000 }, (_, i) => (i * 3) % 256);
    return (await store.addFile('a1b2c3d4e5f6', { kind: 'voice', mime: 'audio/webm', seconds: 9, data })).id;
  });
  const onDisk = async () => (await shell('run-as', app, 'ls', '-l', 'files/chat-files')).split('\n').slice(1).map(line => line.trim().split(/\s+/)).map(parts => [parts.at(-1), Number(parts[4])]);
  await until(async () => (await onDisk()).length === 2, 'the old file to move');
  assert.deepEqual(Object.fromEntries(await onDisk()), {
    ['a1b2c3d4e5f6.me.' + id]: 2_200_000, ['a1b2c3d4e5f6.them.' + oldId]: 1_500_000,
  });
  await kill();

  // Android or the WebView may clear the web storage on their own.
  await shell('run-as', app, 'rm', '-rf', 'app_webview/Default/IndexedDB');
  page = await open();
  await openStore(page);
  const check = await page.run(async (id, oldId) => {
    const mine = await store.file('a1b2c3d4e5f6', 'me', id);
    const theirs = await store.file('a1b2c3d4e5f6', 'them', oldId);
    return [mine?.length, mine?.every((value, i) => value === (i * 3) % 256), theirs?.length, theirs?.every((value, i) => value === i % 251)];
  }, id, oldId);
  assert.deepEqual(check, [2_200_000, true, 1_500_000, true]);
  const refused = await page.run(() => { try { ChatLinguaAndroid.fileSize('../shared_prefs/chatlingua.xml'); return false; } catch { return true; } });
  assert.ok(refused, 'a name outside the folder is refused');
  await page.run(id => store.deleteText('a1b2c3d4e5f6', id), id);
  await until(async () => (await onDisk()).length === 1, 'the deleted file to go');
  await kill();
});
