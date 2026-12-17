// The same delivery through the real Worker. Start `npm run dev:cloudflare`, then set CHATLINGUA_URL, for example
// http://localhost:8787. It creates throwaway profiles, so don't point it at the live site.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { get } from 'node:http';
import { test } from 'node:test';

const base = process.env.CHATLINGUA_URL;
const local = base && ['localhost', '127.0.0.1'].includes(new URL(base).hostname);
const options = { skip: !local && 'set CHATLINGUA_URL to a local Worker', timeout: 60_000 };

async function api(path, body, cookie = '') {
  const response = await fetch(base + '/api/contacts' + path, {
    method: body ? 'POST' : 'GET', headers: { Cookie: cookie }, body: body && JSON.stringify(body),
  });
  return { response, data: await response.json() };
}

async function person() {
  const { response, data } = await api('/profile', {});
  return {
    code: data.code, cookie: response.headers.get('Set-Cookie').split(';')[0], device: randomUUID(),
    key: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url'),
  };
}

function open(headers) {
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/api/messages/socket', { headers });
  const frames = [];
  const waiting = [];
  socket.onmessage = ({ data }) => {
    const frame = data === 'pong' ? { type: 'pong' } : JSON.parse(data);
    const index = waiting.findIndex(item => item.type === frame.type);
    if (index < 0) frames.push(frame); else waiting.splice(index, 1)[0].resolve(frame);
  };
  return {
    socket,
    opened: new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('refused')); }),
    closed: new Promise(resolve => { socket.onclose = resolve; }),
    tell: (type, frame) => socket.send(JSON.stringify({ type, ...frame })),
    next(type) {
      const index = frames.findIndex(frame => frame.type === type);
      return index < 0 ? new Promise(resolve => waiting.push({ type, resolve })) : Promise.resolve(frames.splice(index, 1)[0]);
    },
  };
}

async function connect(who) {
  const link = open({ Cookie: who.cookie, Origin: new URL(base).origin });
  await link.opened;
  link.tell('hello', { device: who.device, key: who.key });
  await link.next('ready');
  return link;
}

test('refuses sockets without the right cookie and origin', options, async () => {
  const ana = await person();
  const { origin } = new URL(base);
  await assert.rejects(open({ Cookie: ana.cookie, Origin: 'https://elsewhere.example' }).opened);
  await assert.rejects(open({ Cookie: ana.cookie }).opened);
  await assert.rejects(open({ Origin: origin }).opened);
  assert.equal((await fetch(base + '/api/messages/socket', { headers: { Cookie: ana.cookie, Origin: origin } })).status, 426);
});

test('authenticated profile, contact save and socket upgrade renew the same one-year cookie', options, async () => {
  const ana = await person(), ben = await person();
  const expected = ana.cookie + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000';
  for (const [path, body] of [['/profile', {}], ['/save', { code: ben.code, label: 'Friend' }]]) {
    const { response } = await api(path, body, ana.cookie);
    assert.ok(response.ok);
    assert.equal(response.headers.get('set-cookie'), expected);
  }
  const renewed = await new Promise((resolve, reject) => {
    const req = get(base + '/api/messages/socket', { headers: {
      Cookie: ana.cookie, Origin: new URL(base).origin, Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
    } });
    req.on('error', reject);
    req.on('response', response => { response.resume(); reject(new Error('Expected an upgrade')); });
    req.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.headers['set-cookie']);
    });
  });
  assert.deepEqual(renewed, [expected]);
});

test('delivers offline and live, and carries on after the server sleeps', options, async () => {
  const [ana, ben] = [await person(), await person()];
  await api('/save', { code: ben.code, label: 'Ben' }, ana.cookie);
  await api('/save', { code: ana.code, label: 'Ana' }, ben.cookie);
  const brief = await connect(ben);
  brief.socket.close();
  assert.ok((await brief.closed).wasClean, 'the server completes the closing handshake');

  const anaLink = await connect(ana);
  const send = async () => {
    const id = randomUUID();
    anaLink.tell('send', { id, to: ben.code, device: ben.device, body: '1.aXY.c2VjcmV0' });
    assert.equal((await anaLink.next('sent')).id, id);
    return id;
  };
  const offline = await send();
  const benLink = await connect(ben);
  const receive = async id => {
    assert.equal((await benLink.next('message')).id, id);
    benLink.tell('received', { messages: [{ from: ana.code, id }] });
    const { receipts } = await anaLink.next('receipts');
    assert.deepEqual([receipts[0].id, receipts[0].state], [id, 'delivered']);
    anaLink.tell('receipts-saved', { receipts });
  };
  await receive(offline);
  benLink.socket.send('ping');
  await benLink.next('pong');

  // Idle sockets let the Durable Object leave memory after about 10 seconds, unless an open app keeps it busy.
  await sleep(15_000);
  await receive(await send());

  const replacement = await connect(ben);
  assert.equal((await benLink.closed).code, 4001);
  replacement.socket.close();
  anaLink.socket.close();
  await Promise.all([replacement.closed, anaLink.closed]);
});

test('shows a profile picture only to people who have added each other', options, async () => {
  const [ana, ben, eve] = [await person(), await person(), await person()];
  const picture = (who, method, body, path = '') => fetch(base + '/api/contacts/picture' + path, { method, headers: { Cookie: who.cookie }, body });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(500)]);
  const seen = async who => (await api('', undefined, who.cookie)).data.contacts.find(({ code }) => code === ana.code).picture;

  assert.equal((await picture(ana, 'PUT', Buffer.from('<svg onload=alert(1)>'))).status, 400);
  assert.equal((await picture(ana, 'PUT', Buffer.concat([jpeg, Buffer.alloc(100_000)]))).status, 413);
  assert.equal((await picture({ cookie: '' }, 'PUT', jpeg)).status, 401);
  const { picture: version } = await (await picture(ana, 'PUT', jpeg)).json();
  assert.equal((await api('', undefined, ana.cookie)).data.picture, version);
  const path = '/' + ana.code + '/' + version;

  // Knowing the code and adding it is not enough.
  for (const who of [ben, eve]) await api('/save', { code: ana.code, label: 'Ana' }, who.cookie);
  await api('/save', { code: ben.code, label: 'Ben' }, ana.cookie);
  assert.deepEqual([await seen(ben), await seen(eve)], [version, null]);
  assert.equal((await picture(eve, 'GET', undefined, path)).status, 404);
  const response = await picture(ben, 'GET', undefined, path);
  assert.deepEqual([response.status, response.headers.get('Content-Type')], [200, 'image/jpeg']);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg);

  const { picture: next } = await (await picture(ana, 'PUT', jpeg)).json();
  assert.notEqual(next, version);
  assert.equal((await picture(ben, 'GET', undefined, path)).status, 404);
  assert.equal((await picture(ana, 'DELETE')).status, 200);
  assert.equal(await seen(ben), null);
});

test('a shared contact link adds both people at once, for seven days', options, async () => {
  const [ana, ben, eve] = [await person(), await person(), await person()];
  const { data: { code, token } } = await api('/invite', {}, ana.cookie);
  assert.equal(code, ana.code);
  const list = async who => (await api('', undefined, who.cookie)).data.contacts.map(({ code, label }) => [code, label]);

  // A made-up token only adds one way.
  assert.deepEqual((await api('/save', { code: ana.code, label: 'Ana', invite: 'a'.repeat(24), myLabel: 'Eve' }, eve.cookie)).data, { both: false });
  assert.deepEqual(await list(ana), []);
  assert.deepEqual((await api('/save', { code: ana.code, label: 'Ana', invite: token, myLabel: 'Ben' }, ben.cookie)).data, { both: true });
  assert.deepEqual([await list(ana), await list(ben)], [[[ben.code, 'Ben']], [[ana.code, 'Ana']]]);
  // Someone else's token for Ana's code doesn't work for Ben's.
  assert.deepEqual((await api('/save', { code: ben.code, label: 'Ben', invite: token, myLabel: 'Eve' }, eve.cookie)).data, { both: false });
  // Ana's own name for Ben is kept when he opens it again.
  await api('/save', { code: ana.code, label: 'Ana', invite: token, myLabel: 'Benjamin' }, ben.cookie);
  assert.deepEqual(await list(ana), [[ben.code, 'Ben']]);
});
